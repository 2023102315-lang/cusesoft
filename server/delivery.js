import { config } from './config.js';
import { HttpError } from './util.js';

export async function deliveryRequest(path, { method = 'GET', body, query = {}, headers = {} } = {}) {
  const key = config.supabase.secretKey;
  const endpoint = new URL(config.supabase.url + path);
  endpoint.search = new URLSearchParams(query).toString();
  let response;
  try {
    response = await fetch(endpoint, { method, headers: { apikey: key, ...(key.startsWith('sb_secret_') ? {} : { Authorization: 'Bearer ' + key }), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(15000) });
  } catch { throw new HttpError(503, 'No se pudo conectar con Supabase. Intenta de nuevo.'); }
  if (!response.ok) throw new HttpError(response.status === 409 ? 409 : 503, response.status === 409 ? 'El pedido cambió o el número de operación ya está en uso. Actualiza e intenta de nuevo.' : 'Supabase rechazó la operación. Comprueba la migración de archivos privados.');
  if (response.status === 204) return null;
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

export function mapOrder(row) {
  return { id: row.id, code: row.code, userId: row.user_id, total: Number(row.total), status: row.status, qrPayload: row.qr_payload, operationCode: row.operation_code, createdAt: row.created_at, expiresAt: new Date(row.expires_at).getTime(), paidAt: row.paid_at, receiptPath: row.receipt_path || null, items: row.items_snapshot || (row.order_items || []).map(item => ({ productId: item.product_id, name: item.product_name, price: Number(item.price) })) };
}

export async function readOrders(userId) {
  const orders = [];
  for (let offset = 0; ; offset += 100) {
    const rows = await deliveryRequest('/rest/v1/orders', { query: { select: '*,order_items(*)', order: 'created_at.desc,id.asc', limit: '100', offset: String(offset), ...(userId ? { user_id: 'eq.' + userId } : {}) } });
    orders.push(...rows.map(mapOrder));
    if (rows.length < 100) return orders;
  }
}

export async function readOrder(id) {
  const rows = await deliveryRequest('/rest/v1/orders', { query: { id: 'eq.' + id, select: '*,order_items(*)', limit: '1' } });
  return rows[0] ? mapOrder(rows[0]) : null;
}

export async function storeOrder(order, expectedStatus) {
  const row = { id: order.id, code: order.code, user_id: order.userId, total: order.total, status: order.status, qr_payload: order.qrPayload, operation_code: order.operationCode || null, created_at: order.createdAt, expires_at: new Date(order.expiresAt).toISOString(), paid_at: order.paidAt || null, receipt_path: order.receiptPath || null, items_snapshot: order.items };
  const rows = await deliveryRequest('/rest/v1/orders', { method: expectedStatus ? 'PATCH' : 'POST', query: expectedStatus ? { id: 'eq.' + order.id, status: 'eq.' + expectedStatus } : {}, body: row, headers: { Prefer: 'return=representation' } });
  if (!rows?.length) throw new HttpError(409, 'El pedido cambió. Actualiza antes de continuar.');
  return mapOrder(rows[0]);
}

export async function signedUpload(bucket, path) {
  const result = await deliveryRequest('/storage/v1/object/upload/sign/' + bucket + '/' + path, { method: 'POST', body: {}, headers: { 'x-upsert': 'false' } });
  return new URL('/storage/v1' + result.url, config.supabase.url).href;
}

export async function signedDownload(bucket, path, downloadName) {
  if (!path || path.includes('..') || path.startsWith('/')) throw new HttpError(400, 'Ruta de archivo inválida.');
  const result = await deliveryRequest('/storage/v1/object/sign/' + bucket + '/' + path, { method: 'POST', body: { expiresIn: 300 } });
  const url = new URL('/storage/v1' + result.signedURL, config.supabase.url);
  if (downloadName) url.searchParams.set('download', downloadName);
  return url.href;
}

export async function inspectPrivateObject(bucket, path) {
  const metadata = await deliveryRequest('/storage/v1/object/info/' + bucket + '/' + path);
  return { size: Number(metadata.size ?? metadata.metadata?.size), mime: metadata.contentType || metadata.metadata?.mimetype || '' };
}
