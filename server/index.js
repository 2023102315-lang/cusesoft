import { beginSignup, resendSignup, beginPasswordReset, beginPasswordSetup, finishEmailChallenge } from './email-auth.js';
import { buildHomeSeo } from './seo/seo.js';
import express from 'express';
import createDeliveryRoutes from './routes/delivery.js';
import { fileURLToPath } from 'node:url';
import { getRobots, getSitemap, renderProductPage } from './controllers/productsController.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  attachUser,
  endSession,
  loginWithGoogle,
  loginWithPassword,
  me,
  requestOtp,
  requireAuth,
  startSession,
  updateBirthYear,
  verifyOtp,
} from './auth.js';
import { config, filesDir, publicDir } from './config.js';
import { getDb, initializeOrders, initializeUsers, isAdminUser, publicUser, refreshUsers, setUserRole } from './models/db.js';
import { listOutbox, readOutbox } from './mailer.js';
import {
  approveOrder,
  confirmOrder,
  createOrder,
  getOrderForUser,
  listAllOrders,
  listMyOrders,
  rejectOrder,
  resendOrderEmail,
  resolveDownload,
} from './orders.js';
import {
  createProduct,
  deleteProduct,
  duplicateProduct,
  getCategories,
  initializeProducts,
  isCoverPathInUse,
  listAdminProducts,
  listAvailableCovers,
  listAvailableFiles,
  listProducts,
  refreshProducts,
  updateProduct,
} from './products.js';
import { getSettings, refreshSettings, updateSettings } from './models/settings.js';
import { deleteCoverFromStorage, uploadCoverToStorage } from './supabase.js';
import {
  createRateLimiter,
  escapeHtml,
  HttpError,
  normalizeEmail,
  signPayload,
  verifyPayload,
} from './util.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', fileURLToPath(new URL('./views', import.meta.url)));

let supabaseOrigin = '';
try {
  if (config.supabase?.url) supabaseOrigin = new URL(config.supabase.url).origin;
} catch {
  supabaseOrigin = '';
}

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      `img-src 'self' data: blob:${supabaseOrigin ? ` ${supabaseOrigin}` : ''} https:`,
      "style-src 'self' 'unsafe-inline' https://accounts.google.com",
      "script-src 'self' https://accounts.google.com https://www.gstatic.com",
      "frame-src https://accounts.google.com https://www.youtube-nocookie.com https://player.vimeo.com",
      "media-src 'self' https:",
      `connect-src 'self' https://accounts.google.com${supabaseOrigin ? ` ${supabaseOrigin}` : ''}`,
      "font-src 'self' data:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
  );
  next();
});

app.use(express.json({ limit: '64kb' }));
app.use(attachUser);

app.use('/api', (req, res, next) => {
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (!origin) return next();
  try {
    if (new URL(origin).host === req.headers.host) return next();
  } catch {
    /* origen inválido */
  }
  return next(new HttpError(403, 'Origen no permitido.', 'BAD_ORIGIN'));
});

const emailKey = (req) => normalizeEmail(req.body?.email) || req.ip;
const otpRequestLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 8,
  key: (req) => `${req.ip}:${emailKey(req)}`,
});
const otpVerifyLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 12,
  key: (req) => `${req.ip}:${emailKey(req)}`,
});
const orderLimiter = createRateLimiter({
  windowMs: 10 * 60 * 1000,
  max: 20,
  key: (req) => req.user?.id || req.ip,
});

function safeEquals(a, b) {
  const hashA = crypto.createHash('sha256').update(String(a || '')).digest();
  const hashB = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function requireAdmin(req, _res, next) {
  if (req.user && isAdminUser(req.user)) {
    req.adminUser = req.user.email;
    return next();
  }

  if (!config.adminToken && !config.adminPassword) {
    return next(
      new HttpError(
        503,
        'El panel de administración no está configurado. Define ADMIN_TOKEN o ADMIN_PASSWORD en .env.',
        'ADMIN_DISABLED',
      ),
    );
  }
  const provided = String(req.get('x-admin-token') || '');
  if (!provided) {
    return next(new HttpError(401, 'Sesión de administración inválida.', 'ADMIN_UNAUTHORIZED'));
  }

  const session = verifyPayload(provided, config.sessionSecret);
  if (session && session.role === 'admin') {
    req.adminUser = session.user || config.adminUser;
    return next();
  }

  if (config.adminToken && safeEquals(provided, config.adminToken)) {
    req.adminUser = 'token';
    return next();
  }

  return next(new HttpError(401, 'Credenciales o token de administración inválidos.', 'ADMIN_UNAUTHORIZED'));
}

app.use(createDeliveryRoutes({ requireAdmin, requireAuth }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

app.get('/api/config', async (_req, res) => {
  await refreshSettings();
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    storeName: config.storeName,
    currency: 'PEN',
    googleClientId: config.googleClientId,
    googleEnabled: Boolean(config.googleClientId),
    mailerConfigured: config.mailerConfigured,
    devMode: config.devMode,
    exposeOtp: config.exposeOtp,
    yape: { name: config.yape.name, phone: config.yape.phone, qrImage: config.yape.qrImage },
    featuredIds: getSettings().featuredIds,
    supportEmail: config.supportEmail,
    adminDefaultCredentialsActive: config.adminDefaultCredentialsActive,
    ...(config.adminDefaultCredentialsActive ? { adminDefaultUser: config.adminUser } : {}),
  });
});

app.get('/api/products', (_req, res) => {
  res.json({ products: listProducts(), categories: getCategories() });
});

app.get('/api/auth/me', me);

app.post('/api/auth/register', otpRequestLimiter, async (req, res) => {
  res.status(202).json({ verificationRequired: true, ...await beginSignup(req.body || {}) });
});
app.post('/api/auth/register/resend', otpRequestLimiter, async (req, res) => {
  res.json(await resendSignup(req.body || {}));
});
app.post('/api/auth/register/verify', otpVerifyLimiter, async (req, res) => {
  const user = await finishEmailChallenge({ ...req.body, purpose: 'signup' });
  startSession(res, user);
  res.status(201).json({ user: publicUser(user) });
});
app.post('/api/auth/password/setup/request', requireAuth, otpRequestLimiter, async (req, res) => {
  res.json(await beginPasswordSetup(req.user));
});
app.post('/api/auth/password/setup/verify', requireAuth, otpVerifyLimiter, async (req, res) => {
  const user = await finishEmailChallenge({ ...req.body, email: req.user.email, purpose: 'reset', actor: req.user, setupOnly: true });
  if (!user) throw new HttpError(400, 'Solicita un código desde tu perfil.');
  startSession(res, user);
  res.json({ user: publicUser(user) });
});
app.post('/api/auth/password/request', otpRequestLimiter, async (req, res) => {
  res.json({ ok: true, ...await beginPasswordReset(req.body || {}) });
});
app.post('/api/auth/password/reset', otpVerifyLimiter, async (req, res) => {
  await finishEmailChallenge({ ...req.body, purpose: 'reset' });
  endSession(res);
  res.json({ ok: true });
});

app.post('/api/auth/login', otpVerifyLimiter, async (req, res) => {
  const user = await loginWithPassword({
    email: req.body?.email,
    password: req.body?.password,
  });
  startSession(res, user);
  res.json({ user: publicUser(user) });
});

app.post('/api/auth/otp/request', otpRequestLimiter, async (req, res) => {
  const result = await requestOtp({
    email: req.body?.email,
    mode: req.body?.mode,
    name: req.body?.name,
    lastName: req.body?.lastName,
    birthYear: req.body?.birthYear,
  });
  res.json({ ok: true, ...result });
});

app.post('/api/auth/otp/verify', otpVerifyLimiter, async (req, res) => {
  const user = await verifyOtp({ email: req.body?.email, code: req.body?.code });
  startSession(res, user);
  res.json({ user: publicUser(user) });
});

app.post('/api/auth/google', otpVerifyLimiter, async (req, res) => {
  const user = await loginWithGoogle(req.body?.credential);
  startSession(res, user);
  res.json({ user: publicUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  endSession(res);
  res.json({ ok: true });
});

app.patch('/api/auth/profile', requireAuth, async (req, res) => {
  const user = await updateBirthYear(req.user, req.body?.birthYear);
  res.json({ user: publicUser(user) });
});

app.post('/api/orders', requireAuth, orderLimiter, async (req, res) => {
  const result = await createOrder(req.user, req.body?.items);
  res.status(201).json(result);
});

app.get('/api/orders', requireAuth, async (req, res) => {
  res.json({ orders: await listMyOrders(req.user.id) });
});

app.get('/api/orders/:id', requireAuth, async (req, res) => {
  res.json(await getOrderForUser(req.user.id, req.params.id));
});

app.post('/api/orders/:id/confirm', requireAuth, orderLimiter, async (req, res) => {
  const result = await confirmOrder(req.user, req.params.id, req.body?.operationCode);
  res.json(result);
});

app.post('/api/admin/login', otpVerifyLimiter, (req, res, next) => {
  if (!config.adminToken && !config.adminPassword) {
    return next(
      new HttpError(
        503,
        'El panel de administración no está configurado. Define ADMIN_TOKEN o ADMIN_PASSWORD en .env.',
        'ADMIN_DISABLED',
      ),
    );
  }

  const rawToken = String(req.body?.token || '').trim();
  if (rawToken) {
    if (config.adminToken && safeEquals(rawToken, config.adminToken)) {
      const token = signPayload(
        { role: 'admin', user: 'token', exp: Date.now() + 24 * 60 * 60 * 1000 },
        config.sessionSecret,
      );
      return res.json({ token, user: 'token' });
    }
    return next(new HttpError(401, 'Token de administración inválido.', 'ADMIN_UNAUTHORIZED'));
  }

  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (!config.adminPassword || !username || !password) {
    return next(new HttpError(401, 'Ingresa usuario y contraseña válidos.', 'ADMIN_UNAUTHORIZED'));
  }

  if (!safeEquals(username, config.adminUser) || !safeEquals(password, config.adminPassword)) {
    return next(new HttpError(401, 'Usuario o contraseña incorrectos.', 'ADMIN_UNAUTHORIZED'));
  }

  const token = signPayload(
    { role: 'admin', user: config.adminUser, exp: Date.now() + 24 * 60 * 60 * 1000 },
    config.sessionSecret,
  );
  return res.json({ token, user: config.adminUser });
});

function csvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replaceAll('"', '""')}"`;
}

function sanitizeUploadFileName(rawHeader, allowedExts, fallbackPrefix) {
  let decoded = '';
  try {
    decoded = decodeURIComponent(String(rawHeader || '').trim());
  } catch {
    decoded = String(rawHeader || '').trim();
  }
  const baseName = path.basename(decoded);
  const ext = path.extname(baseName).toLowerCase();
  if (!ext || !allowedExts.includes(ext)) {
    throw new HttpError(
      400,
      `Tipo de archivo no permitido (${ext || 'sin extensión'}). Permitidos: ${allowedExts.join(', ')}`,
      'INVALID_FILE_TYPE',
    );
  }
  const stem = baseName
    .slice(0, baseName.length - ext.length)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  return `${stem || `${fallbackPrefix}-${Date.now()}`}${ext}`;
}

app.get('/api/admin/overview', requireAdmin, async (_req, res) => {
  const db = getDb();
  const orders = await listAllOrders();
  const products = listAdminProducts();
  const paidOrders = orders.filter((order) => order.status === 'paid');
  const verifyingOrders = orders.filter((order) => order.status === 'verifying');
  const revenue = paidOrders.reduce((sum, order) => sum + Number(order.total || 0), 0);
  const avgTicket = paidOrders.length ? Math.round((revenue / paidOrders.length) * 100) / 100 : 0;
  const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const revenue7d = paidOrders
    .filter((order) => {
      const ts = new Date(order.paidAt || order.createdAt).getTime();
      return Number.isFinite(ts) && ts >= sevenDaysAgo;
    })
    .reduce((sum, order) => sum + Number(order.total || 0), 0);
  const todayIso = new Date().toISOString().slice(0, 10);
  const ordersToday = orders.filter((order) => String(order.createdAt || '').startsWith(todayIso)).length;
  const productsActive = products.filter((product) => product.active !== false).length;
  const productsPaused = products.length - productsActive;
  const productsMissingFile = products.filter((product) => product.active !== false && !product.fileExists).length;
  const buyersTotal = new Set(
    db.orders.filter((order) => order.status === 'paid' && order.userId).map((order) => order.userId),
  ).size;
  const outboxCount = config.devMode || process.env.ALLOW_DEV_OUTBOX === 'true' ? listOutbox().length : 0;

  const productStats = new Map();
  for (const order of paidOrders) {
    for (const item of order.items || []) {
      const id = item.productId || item.name;
      const entry = productStats.get(id) || { id, name: item.name, units: 0, revenue: 0 };
      entry.units += 1;
      entry.revenue += Number(item.price || 0);
      productStats.set(id, entry);
    }
  }
  const topProducts = productStats.size
    ? [...productStats.values()].sort((a, b) => b.revenue - a.revenue || b.units - a.units).slice(0, 5)
    : [...products]
        .sort((a, b) => (Number(b.sales) || 0) - (Number(a.sales) || 0))
        .slice(0, 5)
        .map((product) => ({
          id: product.id,
          name: product.name,
          units: 0,
          revenue: 0,
          catalogSales: Number(product.sales) || 0,
        }));

  const alerts = [];
  if (verifyingOrders.length > 0) {
    alerts.push({
      level: 'warning',
      message: `Tienes ${verifyingOrders.length} ${verifyingOrders.length === 1 ? 'pago' : 'pagos'} Yape esperando aprobación manual.`,
      tab: 'orders',
    });
  }
  if (productsMissingFile > 0) {
    alerts.push({
      level: 'warning',
      message: `Hay ${productsMissingFile} ${productsMissingFile === 1 ? 'producto activo sin archivo' : 'productos activos sin archivo'} asociados.`,
      tab: 'products',
    });
  }

  res.json({
    adminUser: config.adminUser,
    stats: {
      revenue,
      revenue7d,
      avgTicket,
      ordersTotal: orders.length,
      ordersToday,
      ordersPaid: paidOrders.length,
      ordersVerifying: verifyingOrders.length,
      usersTotal: db.users.length,
      buyersTotal,
      productsTotal: products.length,
      productsActive,
      productsPaused,
      productsMissingFile,
      filesTotal: listAvailableFiles().length,
      outboxCount,
    },
    system: {
      env: config.env,
      storeName: config.storeName,
      appUrl: config.appUrl,
      devMode: config.devMode,
      mailerConfigured: config.mailerConfigured,
      requireManualApproval: config.requireManualApproval,
      googleEnabled: Boolean(config.googleClientId),
      adminTokenConfigured: Boolean(config.adminToken),
      adminDefaultCredentialsActive: config.adminDefaultCredentialsActive,
      yape: { name: config.yape.name, phone: config.yape.phone },
    },
    recentOrders: orders.slice(0, 5),
    topProducts,
    alerts,
  });
});

app.get('/api/admin/orders', requireAdmin, async (_req, res) => {
  res.json({ orders: await listAllOrders() });
});

app.get('/api/admin/orders/export', requireAdmin, async (_req, res) => {
  const orders = await listAllOrders();
  const header = ['Codigo', 'Estado', 'Fecha', 'Pagado', 'Cliente', 'Correo', 'Productos', 'Total_PEN', 'Operacion_Yape'];
  const lines = [header.map(csvCell).join(',')];

  for (const order of orders) {
    const items = (order.items || []).map((item) => `${item.name} (S/ ${Number(item.price || 0).toFixed(2)})`).join(' | ');
    lines.push(
      [
        order.code || order.id,
        order.status,
        order.createdAt || '',
        order.paidAt || '',
        order.user?.name || '',
        order.user?.email || '',
        items,
        Number(order.total || 0).toFixed(2),
        order.operationCode || '',
      ]
        .map(csvCell)
        .join(','),
    );
  }

  const today = new Date().toISOString().slice(0, 10);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="pedidos-cusesoft-${today}.csv"`);
  res.send(`\uFEFF${lines.join('\r\n')}`);
});

app.post('/api/admin/orders/:id/approve', requireAdmin, async (req, res) => {
  res.json(await approveOrder(req.params.id, { operationCode: req.body?.operationCode }));
});

app.post('/api/admin/orders/:id/reject', requireAdmin, async (req, res) => {
  res.json(await rejectOrder(req.params.id));
});

app.post('/api/admin/orders/:id/resend-email', requireAdmin, async (req, res) => {
  res.json(await resendOrderEmail(req.params.id));
});

app.get('/api/admin/products', requireAdmin, async (_req, res) => {
  await refreshProducts();
  res.json({
    products: listAdminProducts(),
    categories: getCategories(),
    files: listAvailableFiles(),
    covers: listAvailableCovers(),
  });
});

app.post('/api/admin/products', requireAdmin, async (req, res) => {
  const product = await createProduct(req.body);
  res.status(201).json({ product });
});

app.post('/api/admin/products/:id/duplicate', requireAdmin, async (req, res) => {
  const product = await duplicateProduct(req.params.id);
  res.status(201).json({ product });
});

app.patch('/api/admin/products/:id', requireAdmin, async (req, res) => {
  const product = await updateProduct(req.params.id, req.body);
  res.json({ product });
});

app.delete('/api/admin/products/:id', requireAdmin, async (req, res) => {
  res.json(await deleteProduct(req.params.id));
});

function detectValidCoverImage(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: '.png' };
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: '.jpg' };
  }
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: '.webp' };
  }
  return null;
}

const COVER_MAX_BYTES = 5 * 1024 * 1024;
const COVER_ALLOWED_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const COVER_MIME_EXTS = {
  'image/jpeg': new Set(['.jpg', '.jpeg']),
  'image/png': new Set(['.png']),
  'image/webp': new Set(['.webp']),
};

app.post(
  '/api/admin/upload/cover',
  requireAdmin,
  express.raw({ type: '*/*', limit: '5mb' }),
  async (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new HttpError(400, 'La imagen está vacía.', 'EMPTY_FILE');
    }
    if (req.body.length > COVER_MAX_BYTES) {
      throw new HttpError(413, 'La imagen supera el tamaño máximo de 5 MB.', 'FILE_TOO_LARGE');
    }

    const rawHeaderName = req.get('x-file-name');
    let decodedName = '';
    if (rawHeaderName) {
      try {
        decodedName = decodeURIComponent(String(rawHeaderName).trim());
      } catch {
        decodedName = String(rawHeaderName).trim();
      }
      const ext = path.extname(path.basename(decodedName)).toLowerCase();
      if (!COVER_ALLOWED_EXTS.has(ext)) {
        throw new HttpError(
          400,
          'Formato no permitido. Usa una imagen JPEG, PNG o WebP (máx. 5 MB).',
          'INVALID_FILE_TYPE',
        );
      }
    }

    const detected = detectValidCoverImage(req.body);
    if (!detected) {
      throw new HttpError(
        400,
        'El contenido del archivo no corresponde a una imagen JPEG, PNG o WebP válida.',
        'INVALID_IMAGE_CONTENT',
      );
    }

    if (decodedName) {
      const ext = path.extname(path.basename(decodedName)).toLowerCase();
      if (!COVER_MIME_EXTS[detected.mime]?.has(ext)) {
        throw new HttpError(
          400,
          'La extensión del archivo no coincide con el formato real de la imagen.',
          'IMAGE_EXT_MISMATCH',
        );
      }
    }

    const rawMime = String(req.get('content-type') || '').split(';')[0].trim().toLowerCase();
    const normalizedMime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    if (normalizedMime && normalizedMime !== 'application/octet-stream' && normalizedMime !== detected.mime) {
      throw new HttpError(
        400,
        'El tipo de contenido (Content-Type) no coincide con una imagen JPEG, PNG o WebP válida.',
        'INVALID_MIME_TYPE',
      );
    }

    const uploaded = await uploadCoverToStorage(req.body, detected);
    res.status(201).json({
      url: uploaded.url,
      path: uploaded.path,
      mime: uploaded.mime,
      size: uploaded.size,
    });
  },
);

app.delete('/api/admin/upload/cover', requireAdmin, async (req, res) => {
  const objectPath = String(req.body?.path || '').trim();
  if (!objectPath || isCoverPathInUse(objectPath)) {
    return res.json({ ok: true, deleted: false });
  }
  const deleted = await deleteCoverFromStorage(objectPath);
  return res.json({ ok: true, deleted });
});

app.post(
  '/api/admin/upload/yape-qr',
  requireAdmin,
  express.raw({ type: '*/*', limit: '5mb' }),
  (req, res) => {
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      throw new HttpError(400, 'La imagen del QR está vacía.', 'EMPTY_FILE');
    }
    const allowed = ['.png', '.jpg', '.jpeg', '.webp', '.svg'];
    const parsedName = sanitizeUploadFileName(req.get('x-file-name'), allowed, 'yape-qr');
    const ext = path.extname(parsedName).toLowerCase();
    const safeName = `yape-qr-${Date.now()}${ext}`;
    const assetsDir = path.join(publicDir, 'assets');
    const dest = path.resolve(assetsDir, safeName);
    if (!dest.startsWith(path.resolve(assetsDir) + path.sep)) {
      throw new HttpError(400, 'Nombre de imagen inválido.', 'INVALID_FILE_NAME');
    }
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.writeFileSync(dest, req.body);
    res.status(201).json({
      path: `/assets/${safeName}`,
    });
  },
);

app.get('/api/admin/settings', requireAdmin, async (_req, res) => {
  await refreshSettings();
  res.json({ settings: getSettings() });
});

app.patch('/api/admin/settings', requireAdmin, async (req, res) => {
  const settings = await updateSettings(req.body);
  res.json({ settings });
});

app.get('/api/admin/users', requireAdmin, async (_req, res) => {
  await refreshUsers();
  const db = getDb();
  const ordersByUser = new Map();
  for (const order of db.orders) {
    const current = ordersByUser.get(order.userId) || { count: 0, paidCount: 0, spent: 0 };
    current.count += 1;
    if (order.status === 'paid') {
      current.paidCount += 1;
      current.spent += Number(order.total || 0);
    }
    ordersByUser.set(order.userId, current);
  }

  const users = [...db.users]
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map((user) => {
      const summary = ordersByUser.get(user.id) || { count: 0, paidCount: 0, spent: 0 };
      return {
        ...publicUser(user),
        ordersCount: summary.count,
        paidOrdersCount: summary.paidCount,
        totalSpent: summary.spent,
      };
    });

  res.json({ users });
});

app.patch('/api/admin/users/:id/role', requireAdmin, async (req, res) => {
  const user = await setUserRole(req.params.id, req.body?.role, req.adminUser);
  res.json({ user });
});

app.get('/admin', (_req, res) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.sendFile(path.join(publicDir, 'admin.html'));
});

app.get('/api/download/:token', async (req, res, next) => {
  let file;
  try {
    file = await resolveDownload(req.params.token);
  } catch (error) {
    return next(error);
  }
  res.setHeader('Cache-Control', 'no-store');
  if (file.url) return res.redirect(303, file.url);
  return res.download(file.filePath, file.product.fileName, (error) => {
    if (error && !res.headersSent) next(error);
  });
});

if (config.devMode || process.env.ALLOW_DEV_OUTBOX === 'true') {
  app.get('/api/dev/outbox', (_req, res) => {
    const entries = listOutbox();
    const rows = entries
      .map(
        (entry) => `
        <tr>
          <td style="padding:14px 16px;border-bottom:1px solid #ece7f8;">
            <a href="/api/dev/outbox/${encodeURIComponent(entry.id)}" style="color:#6d28d9;font-weight:700;text-decoration:none;">${escapeHtml(entry.subject)}</a>
            <div style="font-size:12px;color:#8b81a8;margin-top:4px;">Para: ${escapeHtml(entry.to)} · ${escapeHtml(entry.createdAt)}</div>
          </td>
          <td style="padding:14px 16px;border-bottom:1px solid #ece7f8;text-align:right;white-space:nowrap;">
            ${entry.code ? `<span style="background:#ede9fe;color:#5b21b6;padding:6px 10px;border-radius:8px;font-family:monospace;font-weight:700;">OTP ${escapeHtml(entry.code)}</span>` : ''}
          </td>
        </tr>`,
      )
      .join('');
    res.type('html').send(`<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bandeja de desarrollo</title></head>
<body style="margin:0;background:#f6f3fc;font-family:'Segoe UI',system-ui,sans-serif;color:#241442;">
<div style="max-width:760px;margin:40px auto;padding:0 16px;">
  <div style="background:#fff;border-radius:18px;overflow:hidden;box-shadow:0 18px 50px rgba(60,28,120,.12);">
    <div style="background:linear-gradient(135deg,#6d28d9,#c026d3);padding:24px 26px;color:#fff;">
      <div style="font-size:13px;opacity:.8;letter-spacing:.08em;text-transform:uppercase;">${escapeHtml(config.storeName)}</div>
      <h1 style="margin:6px 0 0;font-size:22px;">Bandeja de correos de desarrollo</h1>
    </div>
    <div style="padding:18px 26px 8px;font-size:13px;color:#6b6385;line-height:1.6;">
      No hay Resend configurado, así que los correos se guardan aquí. En producción configura RESEND_API_KEY y MAIL_FROM en <code>.env</code>.
    </div>
    <table style="width:100%;border-collapse:collapse;">${rows || `<tr><td style="padding:34px;text-align:center;color:#8b81a8;">Todavía no se envió ningún correo.</td></tr>`}</table>
    <div style="padding:18px 26px 24px;"><a href="/" style="color:#6d28d9;font-weight:700;text-decoration:none;">← Volver a la tienda</a></div>
  </div>
</div>
</body></html>`);
  });

  app.get('/api/dev/outbox/:id', (req, res) => {
    const html = readOutbox(req.params.id);
    if (!html) return res.status(404).type('html').send('<h1>Correo no encontrado</h1>');
    res.type('html').send(html);
  });
}

function renderHome(_req, res) {
  const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
  res.setHeader('Cache-Control', 'no-cache');
  return res.type('html').send(html.replace('</head>', `${buildHomeSeo(listProducts())}</head>`));
}
app.get(['/', '/index.html'], renderHome);
app.use((req, res, next) => {
  if (req.path === '/admin' || req.path.startsWith('/api/')) res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});

app.get('/producto/:id', renderProductPage);
app.get('/sitemap.xml', getSitemap);
app.get('/robots.txt', getRobots);

app.use(
  express.static(publicDir, {
    etag: true,
    maxAge: config.env === 'production' ? '1h' : 0,
    setHeaders(res, filePath) {
      // HTML and unversioned modules/styles must revalidate after a deployment.
      if (/\.(html|js|css)$/i.test(filePath)) {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }),
);

app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api/') && req.accepts('html')) {
    res.setHeader('X-Robots-Tag', 'noindex');
    return res.status(404).type('html').send('Página no encontrada. <a href="/">Volver a la tienda</a>');
  }
  return next();
});

app.use((req, res) => {
  res.status(404).json({ error: 'Recurso no encontrado.', code: 'NOT_FOUND' });
});

app.use((error, _req, res, _next) => {
  if (res.headersSent) return;
  if (error.type === 'entity.too.large' || error.status === 413) {
    return res.status(413).json({
      error: 'El archivo supera el tamaño máximo permitido.',
      code: 'FILE_TOO_LARGE',
    });
  }
  const status = Number(error.status) || 500;
  if (status >= 500 && !error.status) console.error('[error]', error);
  const details = error.details && typeof error.details === 'object' ? error.details : {};
  res.status(status).json({
    error: status >= 500 && !error.status ? 'Ocurrió un error inesperado. Intenta de nuevo.' : error.message,
    code: details.code || error.code || null,
    ...details,
  });
});

await refreshSettings();
await initializeUsers();
await initializeOrders();
await initializeProducts();

const server = app.listen(config.port, config.host, () => {
  console.log('');
  console.log(`  ${config.storeName} Store`);
  console.log(`  ▸ Tienda:  ${config.appUrl}`);
  console.log(`  ▸ Modo:    ${config.env}`);
  if (config.devMode) {
    console.log(`  ▸ Correos: ${config.appUrl}/api/dev/outbox (sin Resend configurado)`);
    console.log('  ▸ El código OTP también se muestra en pantalla para pruebas.');
  } else {
    console.log(config.mailerConfigured ? '  ▸ Correos: Resend API' : '  ▸ Correos: pendiente configurar RESEND_API_KEY y MAIL_FROM');
  }
  if (!config.googleClientId) {
    console.log('  ▸ Google:  desactivado (define GOOGLE_CLIENT_ID en .env)');
  }
  console.log(`  ▸ Yape:    ${config.yape.name} · ${config.yape.phone}`);
  console.log('');
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`El puerto ${config.port} ya está en uso. Cambia PORT en .env o cierra la otra aplicación.`);
    process.exit(1);
  }
  throw error;
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
