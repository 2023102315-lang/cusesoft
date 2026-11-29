import fs from 'node:fs';
import { readOrders, readOrder, storeOrder } from '../delivery.js';
import path from 'node:path';
import { config, dataDir } from '../config.js';
import { HttpError } from '../util.js';
import { createRemoteUser, findRemoteUser, listRemoteUsers, patchRemoteUser } from '../supabase.js';

const dbFile = path.join(dataDir, 'db.json');

function emptyDb() {
  return { users: [], otps: {}, orders: [] };
}

function load() {
  try {
    const raw = fs.readFileSync(dbFile, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      otps: parsed.otps && typeof parsed.otps === 'object' ? parsed.otps : {},
      orders: Array.isArray(parsed.orders) ? parsed.orders : [],
    };
  } catch {
    return emptyDb();
  }
}

const db = load();

export function getDb() {
  return db;
}

export function cacheUser(user) {
  const current = db.users.find((candidate) => candidate.id === user.id || candidate.email === user.email);
  if (current) Object.assign(current, user);
  else db.users.push(user);
  return current || user;
}

export async function initializeUsers() {
  const legacyUserCount = db.users.length;
  // Migrate existing local accounts before removing their disk copies.
  for (const local of db.users) {
    let remote = await findRemoteUser('email', local.email);
    if (!remote) remote = await createRemoteUser(local);
    if (remote.id !== local.id) {
      for (const order of db.orders) {
        if (order.userId === local.id) order.userId = remote.id;
      }
    }
  }
  const remoteUsers = await listRemoteUsers();
  db.users = remoteUsers;
  if (legacyUserCount && process.env.VERCEL !== '1') fs.writeFileSync(dbFile, JSON.stringify({ orders: db.orders }));
}

export async function refreshUsers() {
  db.users = await listRemoteUsers();
}

export async function initializeOrders() {
  const legacy = [...db.orders];
  for (const order of legacy) {
    if (!await readOrder(order.id)) await storeOrder(order);
  }
  db.orders = await readOrders();
  if (legacy.length && process.env.VERCEL !== '1') fs.writeFileSync(dbFile, JSON.stringify({ orders: [] }));
}

export function saveDb() {
  // User/OTP caches are memory-only; order writes go through storeOrder.
}

export function mutate(fn) {
  const result = fn(db);
  saveDb();
  return result;
}

export function isAdminUser(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const adminEmail = String(config.adminUser || '').trim().toLowerCase();
  return Boolean(adminEmail && String(user.email || '').trim().toLowerCase() === adminEmail);
}

export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    lastName: user.lastName || '',
    fullName: [user.name, user.lastName].filter(Boolean).join(' '),
    email: user.email,
    birthYear: user.birthYear ?? null,
    avatar: user.avatar || null,
    provider: user.provider,
    hasPassword: Boolean(user.passwordHash),
    isAdmin: isAdminUser(user),
    createdAt: user.createdAt,
  };
}

export async function setUserRole(userId, role, actorEmail = '') {
  if (role !== 'admin' && role !== 'customer') {
    throw new HttpError(400, 'Rol inválido. Debe ser "admin" o "customer".', 'INVALID_ROLE');
  }
  const user = await findRemoteUser('id', userId);
  if (!user) {
    throw new HttpError(404, 'Usuario no encontrado.', 'USER_NOT_FOUND');
  }

  const adminEmail = String(config.adminUser || '').trim().toLowerCase();
  const targetEmail = String(user.email || '').trim().toLowerCase();
  const actor = String(actorEmail || '').trim().toLowerCase();

  if (role !== 'admin' && adminEmail && targetEmail === adminEmail) {
    throw new HttpError(
      400,
      'No puedes quitar permisos al administrador principal definido en .env.',
      'PRIMARY_ADMIN_PROTECTED',
    );
  }
  if (role !== 'admin' && actor && targetEmail === actor) {
    throw new HttpError(400, 'No puedes quitarte permisos de administrador a ti mismo.', 'SELF_DEMOTE_FORBIDDEN');
  }

  const saved = cacheUser(await patchRemoteUser(userId, { role }));
  return publicUser(saved);
}
