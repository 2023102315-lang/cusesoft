import crypto from 'node:crypto';
import fs from 'node:fs';
import QRCode from 'qrcode';
import { config } from './config.js';
import { getDb } from './models/db.js';
import { purchaseEmail } from './emails.js';
import { sendMail } from './mailer.js';
import { getProduct, incrementProductSales, productFilePath, refreshProducts } from './products.js';
import { HttpError, money, orderCode, signPayload, verifyPayload } from './util.js';

import { readOrder, readOrders, storeOrder, signedDownload } from './delivery.js';
import { findRemoteUser } from './supabase.js';

export async function refreshOrderCache() { getDb().orders = await readOrders(); }

function buildQrPayload(total, code) {
  return [
    'PAGO YAPE',
    `Tienda: ${config.storeName}`,
    `Yape: ${config.yape.phone}`,
    `Titular: ${config.yape.name}`,
    `Monto: S/ ${total.toFixed(2)}`,
    `Pedido: ${code}`,
  ].join('\n');
}

async function qrFor(order) {
  if (config.yape.qrImage) {
    return { image: config.yape.qrImage, generated: false };
  }
  const dataUrl = await QRCode.toDataURL(order.qrPayload, {
    errorCorrectionLevel: 'M',
    margin: 2,
    width: 480,
    color: { dark: '#2B1450', light: '#FFFFFF' },
  });
  return { image: dataUrl, generated: true };
}

function publicOrder(order, { withQr = false } = {}) {
  return {
    id: order.id,
    code: order.code,
    status: order.status,
    total: order.total,
    items: order.items,
    createdAt: order.createdAt,
    expiresAt: order.expiresAt,
    paidAt: order.paidAt,
    operationCode: order.operationCode,
    hasReceipt: Boolean(order.receiptPath),
    ...(withQr && order.status === 'pending' ? { qrPayload: order.qrPayload } : {}),
  };
}

function markExpired(order) {
  if (order.status === 'pending' && order.expiresAt < Date.now()) {
    order.status = 'expired';
    return true;
  }
  return false;
}

export function buildLinks(order) {
  const expiresAt = Date.now() + config.downloadTtlMs;
  return order.items
    .map((item) => {
      const product = getProduct(item.productId);
      if (!product) return null;
      const token = signPayload(
        { o: order.id, p: product.id, exp: expiresAt },
        config.sessionSecret,
      );
      return {
        productId: product.id,
        name: product.name,
        fileLabel: `${product.fileType || 'PDF'}`,
        downloadUrl: `${config.appUrl}/api/download/${token}`,
        tutorialUrl: product.tutorialUrl || product.youtubeUrl || '',
        expiresAt: new Date(expiresAt).toISOString(),
      };
    })
    .filter(Boolean);
}

function uniqueOrderCode() {
  const db = getDb();
  const used = new Set(db.orders.map((order) => order.code));
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const code = orderCode();
    if (!used.has(code)) return code;
  }
  return `CS-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
}

export async function createOrder(user, productIds) {
  await refreshOrderCache();
  if (!Array.isArray(productIds) || productIds.length === 0) {
    throw new HttpError(400, 'Tu carrito está vacío.', 'EMPTY_CART');
  }

  await refreshProducts();
  const unique = [...new Set(productIds.map((id) => String(id)))].slice(0, 10);
  const items = unique.map((id) => {
    const product = getProduct(id);
    if (!product || product.active === false) {
      throw new HttpError(400, 'Uno de los productos ya no está disponible.', 'PRODUCT_UNAVAILABLE');
    }
    return { productId: product.id, name: product.name, price: product.price };
  });

  const total = money(items.reduce((sum, item) => sum + item.price, 0));
  const now = Date.now();
  const code = uniqueOrderCode();

  const order = {
    id: crypto.randomUUID(),
    code,
    userId: user.id,
    items,
    total,
    status: 'pending',
    qrPayload: buildQrPayload(total, code),
    createdAt: new Date(now).toISOString(),
    expiresAt: now + config.orderTtlMs,
    paidAt: null,
    operationCode: null,
  };

  const db = getDb();
  await storeOrder(order);
  db.orders.push(order);

  const qr = await qrFor(order);
  return {
    order: publicOrder(order),
    qr: {
      ...qr,
      payload: order.qrPayload,
      merchant: { name: config.yape.name, phone: config.yape.phone },
      expiresAt: order.expiresAt,
    },
  };
}

async function deliverPaidOrder(user, order) {
  const previousStatus = order.status;
  order.status = 'paid';
  order.paidAt = new Date().toISOString();
  await storeOrder(order, previousStatus);
  try {
    await incrementProductSales(order.items.map((item) => item.productId));
  } catch (error) {
    console.error('[orders] Error actualizando contador de ventas:', error.message);
  }

  const links = buildLinks(order);
  let emailSent = false;
  let emailError = null;

  try {
    const content = purchaseEmail({ user, order, links });
    await sendMail({
      to: user.email,
      ...content,
      meta: { kind: 'purchase', orderId: order.id, orderCode: order.code },
    });
    emailSent = true;
  } catch (error) {
    emailError =
      'El pago se registró, pero no pudimos enviar el correo con los enlaces. Puedes descargarlos aquí mismo.';
    console.error('[orders] Error enviando el correo de compra:', error);
  }

  return { order: publicOrder(order), links, emailSent, emailError };
}

export async function confirmOrder(user, orderId, rawOperationCode) {
  await refreshOrderCache();
  const db = getDb();
  const order = db.orders.find((candidate) => candidate.id === orderId && candidate.userId === user.id);
  if (!order) {
    throw new HttpError(404, 'No encontramos este pedido.', 'ORDER_NOT_FOUND');
  }

  if (order.status === 'paid') {
    return {
      order: publicOrder(order),
      links: buildLinks(order),
      alreadyPaid: true,
      emailSent: null,
    };
  }
  if (order.status === 'verifying') {
    return {
      order: publicOrder(order),
      links: [],
      pendingApproval: true,
      emailSent: null,
    };
  }
  if (markExpired(order)) {
    await storeOrder(order, 'pending');
    throw new HttpError(409, 'El tiempo para pagar este pedido expiró. Genera uno nuevo.', 'ORDER_EXPIRED');
  }

  if (!order.receiptPath) throw new HttpError(400, 'Adjunta el comprobante de pago antes de continuar.', 'RECEIPT_REQUIRED');
  const operationCode = String(rawOperationCode || '')
    .trim()
    .replace(/[\s-]/g, '')
    .toUpperCase();

  if (!/^[A-Z0-9]{6,20}$/.test(operationCode)) {
    throw new HttpError(
      400,
      'Ingresa el número de operación de Yape (entre 6 y 20 letras o dígitos).',
      'INVALID_OPERATION_CODE',
    );
  }

  const reused = db.orders.some(
    (candidate) =>
      candidate.id !== order.id &&
      candidate.operationCode === operationCode &&
      ['paid', 'verifying'].includes(candidate.status),
  );
  if (reused) {
    throw new HttpError(
      409,
      'Ese número de operación ya fue registrado en otra compra. Verifica el código.',
      'OPERATION_CODE_REUSED',
    );
  }

  order.operationCode = operationCode;

  if (config.requireManualApproval || order.receiptPath) {
    order.status = 'verifying';
    await storeOrder(order, 'pending');
    return { order: publicOrder(order), links: [], pendingApproval: true, emailSent: null };
  }

  return deliverPaidOrder(user, order);
}

export async function listMyOrders(userId) {
  getDb().orders = await readOrders(userId);
  const db = getDb();
  let changed = false;
  const orders = db.orders
    .filter((order) => order.userId === userId)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map((order) => {
      if (markExpired(order)) changed = true;
      return {
        ...publicOrder(order),
        links: order.status === 'paid' ? buildLinks(order) : [],
      };
    });

  return orders;
}

function orderOwner(db, order) {
  const user = db.users.find((candidate) => candidate.id === order.userId);
  return user
    ? { name: [user.name, user.lastName].filter(Boolean).join(' '), email: user.email }
    : null;
}

export async function listAllOrders() {
  await refreshOrderCache();
  const db = getDb();
  let changed = false;
  const orders = [...db.orders]
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map((order) => {
      if (markExpired(order)) changed = true;
      return {
        ...publicOrder(order),
        user: orderOwner(db, order),
        links: order.status === 'paid' ? buildLinks(order) : [],
      };
    });

  return orders;
}

export async function approveOrder(orderId, { operationCode: rawOperationCode } = {}) {
  await refreshOrderCache();
  const db = getDb();
  const order = db.orders.find((candidate) => candidate.id === orderId);
  if (!order) throw new HttpError(404, 'No encontramos este pedido.', 'ORDER_NOT_FOUND');

  const owner = orderOwner(db, order);
  if (order.status === 'paid') {
    return {
      order: publicOrder(order),
      links: buildLinks(order),
      user: owner,
      alreadyPaid: true,
      emailSent: null,
    };
  }
  if (!['verifying', 'pending'].includes(order.status)) {
    throw new HttpError(
      409,
      'Solo se pueden aprobar pedidos pendientes o en verificación.',
      'ORDER_NOT_APPROVABLE',
    );
  }

  if (order.status === 'pending') {
    const cleanedOp = String(rawOperationCode || '')
      .trim()
      .replace(/[\s-]/g, '')
      .toUpperCase();
    if (cleanedOp) {
      if (!/^[A-Z0-9]{6,20}$/.test(cleanedOp)) {
        throw new HttpError(
          400,
          'Ingresa un número de operación válido (entre 6 y 20 letras o dígitos).',
          'INVALID_OPERATION_CODE',
        );
      }
      const reused = db.orders.some(
        (candidate) =>
          candidate.id !== order.id &&
          candidate.operationCode === cleanedOp &&
          ['paid', 'verifying'].includes(candidate.status),
      );
      if (reused) {
        throw new HttpError(
          409,
          'Ese número de operación ya fue registrado en otra compra. Verifica el código.',
          'OPERATION_CODE_REUSED',
        );
      }
      order.operationCode = cleanedOp;
    } else if (!order.operationCode) {
      order.operationCode = 'MANUAL-' + order.id.slice(0, 12);
    }
  }

  const user = await findRemoteUser('id', order.userId);
  if (!user) throw new HttpError(404, 'No encontramos al comprador de este pedido.', 'ORDER_USER_MISSING');

  const result = await deliverPaidOrder(user, order);
  return { ...result, user: owner };
}

export async function resendOrderEmail(orderId) {
  await refreshOrderCache();
  const db = getDb();
  const order = db.orders.find((candidate) => candidate.id === orderId);
  if (!order) throw new HttpError(404, 'No encontramos este pedido.', 'ORDER_NOT_FOUND');
  if (order.status !== 'paid') {
    throw new HttpError(409, 'Solo se puede reenviar el correo de pedidos pagados.', 'ORDER_NOT_PAID');
  }
  const user = await findRemoteUser('id', order.userId);
  if (!user) throw new HttpError(404, 'No encontramos al comprador de este pedido.', 'ORDER_USER_MISSING');

  const links = buildLinks(order);
  const content = purchaseEmail({ user, order, links });
  await sendMail({
    to: user.email,
    ...content,
    meta: { kind: 'purchase', orderId: order.id, orderCode: order.code, resent: true },
  });
  return { ok: true, emailSent: true, order: publicOrder(order), links };
}

export async function rejectOrder(orderId) {
  await refreshOrderCache();
  const db = getDb();
  const order = db.orders.find((candidate) => candidate.id === orderId);
  if (!order) throw new HttpError(404, 'No encontramos este pedido.', 'ORDER_NOT_FOUND');
  if (order.status === 'paid') {
    throw new HttpError(409, 'No puedes rechazar un pedido ya pagado.', 'ORDER_ALREADY_PAID');
  }
  const previousStatus = order.status;
  order.status = 'expired';
  await storeOrder(order, previousStatus);
  return { order: publicOrder(order), user: orderOwner(db, order) };
}

export async function getOrderForUser(userId, orderId) {
  await refreshOrderCache();
  const db = getDb();
  const order = db.orders.find((candidate) => candidate.id === orderId && candidate.userId === userId);
  if (!order) throw new HttpError(404, 'No encontramos este pedido.', 'ORDER_NOT_FOUND');
  if (markExpired(order)) await storeOrder(order, 'pending');

  const result = {
    order: publicOrder(order),
    links: order.status === 'paid' ? buildLinks(order) : [],
  };
  if (order.status === 'pending') {
    result.qr = {
      ...(await qrFor(order)),
      payload: order.qrPayload,
      merchant: { name: config.yape.name, phone: config.yape.phone },
      expiresAt: order.expiresAt,
    };
  }
  return result;
}

export async function resolveDownload(token) {
  const payload = verifyPayload(token, config.sessionSecret);
  if (!payload || !payload.o || !payload.p) {
    throw new HttpError(403, 'Este enlace de descarga no es válido o venció.', 'DOWNLOAD_INVALID');
  }
  const order = await readOrder(payload.o);
  if (!order || order.status !== 'paid') {
    throw new HttpError(403, 'La compra todavía no está confirmada.', 'DOWNLOAD_NOT_PAID');
  }
  if (!order.items.some(item => item.productId === payload.p)) throw new HttpError(403, 'El producto no pertenece al pedido.');
  await refreshProducts();
  const product = getProduct(payload.p);
  if (!product) {
    throw new HttpError(404, 'El producto ya no está disponible.', 'DOWNLOAD_PRODUCT_MISSING');
  }
  if (product.filePath) return { order, product, url: await signedDownload('product-files', product.filePath, product.fileName) };
  const filePath = productFilePath(product);
  if (!filePath || !fs.existsSync(filePath)) {
    throw new HttpError(404, 'El archivo no está disponible. Contacta a soporte.', 'DOWNLOAD_FILE_MISSING');
  }
  return { order, product, filePath };
}

export { publicOrder };
