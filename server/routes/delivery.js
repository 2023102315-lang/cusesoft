import { Router } from 'express';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { HttpError, signPayload, verifyPayload } from '../util.js';
import { readOrder, storeOrder, signedUpload, signedDownload, inspectPrivateObject } from '../delivery.js';

const DOWNLOAD_EXTS = new Set(['zip','rar','7z','pdf','epub','mp3','wav','mp4','fig','svg','png','jpg','jpeg','webp','txt','csv','xlsx','docx','pptx']);
const RECEIPT_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };
function assertId(id) { if (!/^[a-f0-9-]{36}$/i.test(id)) throw new HttpError(400, 'Identificador inválido.'); }
async function ownedOrder(req, admin = false) {
  assertId(req.params.id);
  const order = await readOrder(req.params.id);
  if (!order || (!admin && order.userId !== req.user.id)) throw new HttpError(404, 'Pedido no encontrado.');
  return order;
}
async function verifyUploaded(ticket) {
  const meta = await inspectPrivateObject(ticket.bucket, ticket.path);
  if (!Number.isFinite(meta.size) || meta.size !== ticket.size) throw new HttpError(400, 'El tamaño del archivo subido no coincide.');
  const url = await signedDownload(ticket.bucket, ticket.path);
  const response = await fetch(url, { headers: { Range: 'bytes=0-15' }, signal: AbortSignal.timeout(15000), redirect: 'error' });
  if (!response.ok) throw new HttpError(400, 'No se pudo verificar el archivo.');
  const reader = response.body.getReader();
  let bytes = Buffer.alloc(0);
  try { while (bytes.length < 16) { const chunk = await reader.read(); if (chunk.done) break; bytes = Buffer.concat([bytes, Buffer.from(chunk.value).subarray(0, 16)]); } } finally { await reader.cancel(); }
  const ext = ticket.ext;
  const valid = ext === 'zip' ? bytes[0] === 0x50 && bytes[1] === 0x4b && [3,5,7].includes(bytes[2]) && [4,6,8].includes(bytes[3])
    : ext === 'pdf' ? bytes.subarray(0,5).toString() === '%PDF-'
    : ['jpg','jpeg'].includes(ext) ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    : ext === 'png' ? bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))
    : ext === 'webp' ? bytes.subarray(0,4).toString() === 'RIFF' && bytes.subarray(8,12).toString() === 'WEBP' : ticket.kind === 'file';
  if (!valid) throw new HttpError(400, 'El formato real no coincide con la extensión del archivo.');
}
function readTicket(req, kind) {
  const ticket = verifyPayload(req.body?.ticket, config.sessionSecret);
  if (!ticket || ticket.kind !== kind || ticket.userId !== req.user.id || (kind === 'receipt' && ticket.orderId !== req.params.id)) throw new HttpError(403, 'La autorización de subida no es válida o expiró.');
  return ticket;
}
export default function createDeliveryRoutes({ requireAdmin, requireAuth }) {
  const router = Router();
  async function authorizeUpload(req, res, kind) {
    const fileName = String(req.body?.fileName || '').replace(/[^a-zA-Z0-9_.-]/g, '-').slice(-120);
    const ext = fileName.split('.').pop().toLowerCase();
    const size = Number(req.body?.size);
    const max = kind === 'receipt' ? 5 * 1024 * 1024 : 50 * 1024 * 1024;
    if (!fileName || !(kind === 'receipt' ? RECEIPT_TYPES[ext] : DOWNLOAD_EXTS.has(ext)) || !Number.isInteger(size) || size <= 0 || size > max) throw new HttpError(400, kind === 'receipt' ? 'Sube un comprobante JPEG, PNG, WebP o PDF de hasta 5 MB.' : 'Archivo no permitido o mayor de 50 MB.');
    if (kind === 'receipt') {
      const order = await ownedOrder(req);
      if (order.status !== 'pending' || order.expiresAt < Date.now()) throw new HttpError(409, 'El pedido ya no admite comprobantes.');
    }
    const bucket = kind === 'receipt' ? 'payment-receipts' : 'product-files';
    const objectPath = (kind === 'receipt' ? req.user.id + '/' + req.params.id : 'downloads') + '/' + crypto.randomUUID() + '/' + fileName;
    const ticket = { kind, userId: req.user.id, orderId: kind === 'receipt' ? req.params.id : null, bucket, path: objectPath, fileName, ext, size, exp: Date.now() + 30 * 60 * 1000 };
    const uploadUrl = await signedUpload(bucket, objectPath);
    res.json({ uploadUrl, ticket: signPayload(ticket, config.sessionSecret), contentType: kind === 'receipt' ? RECEIPT_TYPES[ext] : 'application/octet-stream' });
  }
  router.post('/api/admin/upload/file/authorize', requireAdmin, (req, res) => authorizeUpload(req, res, 'file'));
  router.post('/api/admin/upload/file/complete', requireAdmin, async (req, res) => {
    const ticket = readTicket(req, 'file'); await verifyUploaded(ticket);
    res.json({ fileName: ticket.fileName, fileType: ticket.ext.toUpperCase(), filePath: ticket.path, fileSize: ticket.size, size: ticket.size, files: [] });
  });
  router.post('/api/orders/:id/receipt/authorize', requireAuth, (req, res) => authorizeUpload(req, res, 'receipt'));
  router.post('/api/orders/:id/receipt/complete', requireAuth, async (req, res) => {
    const order = await ownedOrder(req);
    if (order.status !== 'pending' || order.expiresAt < Date.now()) throw new HttpError(409, 'El pedido ya no admite comprobantes.');
    const ticket = readTicket(req, 'receipt'); await verifyUploaded(ticket);
    order.receiptPath = ticket.path; await storeOrder(order, 'pending');
    res.json({ ok: true, hasReceipt: true });
  });
  router.get('/api/admin/orders/:id/receipt', requireAdmin, async (req, res) => {
    const order = await ownedOrder(req, true);
    if (!order.receiptPath) throw new HttpError(404, 'El pedido no tiene comprobante.');
    res.setHeader('Cache-Control', 'no-store');
    const url = await signedDownload('payment-receipts', order.receiptPath);
    if (req.query.json === '1') return res.json({ url });
    res.redirect(303, url);
  });
  return router;
}
