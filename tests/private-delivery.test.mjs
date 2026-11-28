import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import crypto from 'node:crypto';

process.env.SESSION_SECRET = 'private-delivery-tests-stable-session-secret';
process.env.SMTP_HOST = '';
process.env.SMTP_USER = '';
const { config } = await import('../server/config.js');
config.supabase.url = 'https://test.supabase.co';
config.supabase.secretKey = 'sb_secret_test';
config.requireManualApproval = true;
const { default: deliveryRoutes } = await import('../server/routes/delivery.js');
const { initializeProducts } = await import('../server/products.js');
const { createOrder, confirmOrder, approveOrder, resolveDownload, buildLinks } = await import('../server/orders.js');
const { signPayload } = await import('../server/util.js');

test('private uploads, receipts, ownership and persistent payment authorization', async () => {
  const nativeFetch = globalThis.fetch;
  const buyer = { id: crypto.randomUUID(), email: 'buyer@example.test' };
  const admin = { id: crypto.randomUUID(), email: 'admin@example.test' };
  const orders = new Map();
  const objects = new Map();
  const products = [{ id: 'fixture-product', name: 'Fixture', category: 'Test', price: 1, file_name: 'test.zip', file_path: 'downloads/fixture/test.zip', file_type: 'ZIP', is_active: true, sales: 0 }];
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
  globalThis.fetch = async (raw, options = {}) => {
    const url = new URL(raw);
    if (url.hostname !== 'test.supabase.co') return nativeFetch(raw, options);
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : null;
    if (url.pathname === '/rest/v1/orders') {
      let rows = [...orders.values()];
      for (const [query, field] of [['id', 'id'], ['status', 'status'], ['user_id', 'user_id']]) {
        if (url.searchParams.has(query)) rows = rows.filter(row => row[field] === url.searchParams.get(query).slice(3));
      }
      if (method === 'POST') { orders.set(body.id, structuredClone(body)); rows = [body]; }
      if (method === 'PATCH') rows = rows.map(row => { const saved = { ...row, ...body }; orders.set(row.id, structuredClone(saved)); return saved; });
      return json(rows);
    }
    if (url.pathname === '/rest/v1/products') {
      if (method === 'PATCH') Object.assign(products[0], body);
      return json(products);
    }
    if (url.pathname === '/rest/v1/users') return json([{ id: buyer.id, email: buyer.email, name: 'Buyer', provider: 'google' }]);
    if (url.pathname.startsWith('/storage/v1/bucket/')) return json({});
    const uploadPrefix = '/storage/v1/object/upload/sign/';
    if (url.pathname.startsWith(uploadPrefix)) return json({ url: url.pathname.slice('/storage/v1'.length) + '?token=test' });
    const infoPrefix = '/storage/v1/object/info/';
    if (url.pathname.startsWith(infoPrefix)) {
      const stored = objects.get(url.pathname.slice(infoPrefix.length));
      return stored ? json({ size: stored.length }) : json({}, 404);
    }
    const signPrefix = '/storage/v1/object/sign/';
    if (url.pathname.startsWith(signPrefix)) {
      if (method === 'POST') return json({ signedURL: url.pathname.slice('/storage/v1'.length) + '?token=test' });
      return new Response(objects.get(url.pathname.slice(signPrefix.length))?.subarray(0, 16) || '');
    }
    throw new Error('Unexpected Supabase call: ' + method + ' ' + url.pathname);
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = req.get('x-test-user') === 'admin' ? admin : req.get('x-test-user') === 'buyer' ? buyer : null; next(); });
  const requireAuth = (req, res, next) => req.user ? next() : res.sendStatus(401);
  const requireAdmin = (req, res, next) => req.user?.id === admin.id ? next() : res.sendStatus(401);
  app.use(deliveryRoutes({ requireAuth, requireAdmin }));
  app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (path, body, user = 'buyer') => {
    const response = await nativeFetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-user': user }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  try {
    await initializeProducts();
    const created = await createOrder(buyer, ['fixture-product']);
    const id = created.order.id;
    assert(orders.has(id));
    const token = signPayload({ o: id, p: 'fixture-product', exp: Date.now() + 60000 }, config.sessionSecret);
    await assert.rejects(() => resolveDownload(token), error => error.status === 403);
    await assert.rejects(() => confirmOrder(buyer, id, '123456789'), error => error.status === 400);
    assert.equal((await call('/api/admin/upload/file/authorize', { fileName: 'test.zip', size: 22 })).status, 401);
    const zip = await call('/api/admin/upload/file/authorize', { fileName: 'test.zip', size: 22 }, 'admin');
    assert.equal(zip.status, 200);
    const zipPath = new URL(zip.body.uploadUrl).pathname.split('/product-files/')[1];
    const bytes = Buffer.alloc(22); bytes.writeUInt32LE(0x06054b50);
    objects.set('product-files/' + zipPath, bytes);
    assert.equal((await call('/api/admin/upload/file/complete', { ticket: zip.body.ticket }, 'buyer')).status, 401);
    const completed = await call('/api/admin/upload/file/complete', { ticket: zip.body.ticket }, 'admin');
    assert.equal(completed.status, 200);
    assert.equal(completed.body.filePath, zipPath);
    const png = Buffer.from('89504e470d0a1a0a000000000000000000000000', 'hex');
    assert.equal((await call('/api/orders/' + id + '/receipt/authorize', { fileName: 'proof.png', size: png.length }, 'admin')).status, 404);
    const receipt = await call('/api/orders/' + id + '/receipt/authorize', { fileName: 'proof.png', size: png.length });
    assert.equal(receipt.status, 200);
    const receiptPath = new URL(receipt.body.uploadUrl).pathname.split('/payment-receipts/')[1];
    objects.set('payment-receipts/' + receiptPath, png);
    assert.equal((await call('/api/orders/' + id + '/receipt/complete', { ticket: 'tampered' })).status, 403);
    assert.equal((await call('/api/orders/' + id + '/receipt/complete', { ticket: receipt.body.ticket })).status, 200);
    const confirmed = await confirmOrder(buyer, id, '123456789');
    assert.equal(confirmed.pendingApproval, true);
    assert.equal(orders.get(id).status, 'verifying');
    await assert.rejects(() => resolveDownload(token), error => error.status === 403);
    // Skip sending an email during this test; no SMTP or real order is used.
    const { readOrder, storeOrder } = await import('../server/delivery.js');
    const stored = await readOrder(id); stored.status = 'paid'; stored.paidAt = new Date().toISOString();
    await storeOrder(stored, 'verifying');
    await assert.rejects(() => storeOrder(stored, 'verifying'), error => error.status === 409);
    products[0].file_path = zipPath;
    const result = await resolveDownload(token);
    assert.match(result.url, /product-files/);
    assert((await approveOrder(id)).alreadyPaid);
    const foreignProduct = signPayload({ o: id, p: 'unbought', exp: Date.now() + 60000 }, config.sessionSecret);
    await assert.rejects(() => resolveDownload(foreignProduct), error => error.status === 403);
    assert.equal(buildLinks({ id, items: [{ productId: 'fixture-product' }] }).length, 1);
    // A second process can reload the order from REST; there is no disk dependency.
    const { getDb } = await import('../server/models/db.js'); getDb().orders = [];
    assert((await resolveDownload(token)).url);
  } finally {
    globalThis.fetch = nativeFetch;
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
