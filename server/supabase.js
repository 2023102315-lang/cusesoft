import crypto from 'node:crypto';
import { config } from './config.js';
import { HttpError } from './util.js';

function supabaseHeaders(extra = {}) {
  const { secretKey } = config.supabase;
  return {
    apikey: secretKey,
    // Legacy service_role keys are JWTs; new secret keys use only apikey.
    ...(secretKey.startsWith('sb_secret_') ? {} : { Authorization: `Bearer ${secretKey}` }),
    ...extra,
  };
}

async function usersRequest(query, body, method = body ? 'POST' : 'GET', merge = false) {
  const { url, secretKey } = config.supabase;
  if (!url || !secretKey) {
    throw new HttpError(503, 'Falta configurar SUPABASE_URL y SUPABASE_SECRET_KEY en el servidor.');
  }

  const headers = supabaseHeaders();
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers.Prefer = merge ? 'resolution=merge-duplicates,return=representation' : 'return=representation';
  }

  try {
    const endpoint = new URL(`${url}/rest/v1/users`);
    endpoint.search = new URLSearchParams(query).toString();
    const response = await fetch(endpoint, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
    if (!response.ok) {
      // Do not log response bodies, which can include private user data.
      if (response.status === 409) throw new HttpError(409, 'Ya existe una cuenta con este correo. Inicia sesión.');
      console.error('[supabase] Error en users, HTTP', response.status);
      throw new Error('Supabase rechazó la solicitud');
    }
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error('Respuesta inválida');
    return rows;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(503, 'No pudimos guardar tu usuario en Supabase. Revisa la conexión, las claves y la tabla public.users e intenta de nuevo.');
  }
}

function mapUser(saved) {
  return {
    id: saved.id,
    email: saved.email,
    name: saved.name,
    lastName: saved.last_name || '',
    birthYear: saved.birth_year ?? null,
    avatar: saved.avatar || null,
    provider: saved.provider,
    googleSub: saved.google_sub || undefined,
    passwordHash: saved.password_hash || undefined,
    role: saved.role || 'customer',
    createdAt: saved.created_at,
  };
}

function userRow(user) {
  return {
    id: user.id, email: user.email, name: user.name,
    last_name: user.lastName || '', birth_year: user.birthYear ?? null,
    avatar: user.avatar || null, provider: user.provider || 'email',
    google_sub: user.googleSub || null, password_hash: user.passwordHash || null,
    role: user.role || 'customer', created_at: user.createdAt,
  };
}

export async function findRemoteUser(field, value) {
  if (!['email', 'id'].includes(field)) throw new Error('Filtro de usuario inválido');
  const [row] = await usersRequest({ select: '*', [field]: `eq.${value}`, limit: '1' });
  return row ? mapUser(row) : null;
}

export async function listRemoteUsers() {
  const users = [];
  for (let offset = 0; ; offset += 100) {
    const rows = await usersRequest({ select: '*', order: 'id.asc', limit: '100', offset: String(offset) });
    users.push(...rows.map(mapUser));
    if (rows.length < 100) return users;
  }
}

export async function createRemoteUser(user) {
  const [saved] = await usersRequest({}, userRow(user));
  if (!saved?.id) throw new HttpError(503, 'Supabase no confirmó el registro del usuario.');
  return mapUser(saved);
}

export async function patchRemoteUser(id, patch) {
  const [saved] = await usersRequest({ id: `eq.${id}` }, patch, 'PATCH');
  if (!saved?.id) throw new HttpError(404, 'Usuario no encontrado en Supabase.');
  return mapUser(saved);
}

export async function syncGoogleUser(user) {
  // Keep the remote ID and protected account fields when the user already exists.
  const [existing] = await usersRequest({ select: '*', email: `eq.${user.email}`, limit: '1' });
  if (existing?.google_sub && existing.google_sub !== user.googleSub) {
    throw new HttpError(409, 'Ese correo ya está vinculado a otra cuenta de Google.');
  }
  const row = {
    id: existing?.id || user.id,
    email: user.email,
    name: existing?.name || user.name,
    last_name: existing?.last_name ?? user.lastName ?? '',
    birth_year: existing?.birth_year ?? user.birthYear ?? null,
    avatar: existing?.avatar || user.avatar || null,
    provider: existing?.provider || user.provider,
    google_sub: user.googleSub,
    password_hash: existing?.password_hash ?? user.passwordHash ?? null,
    role: existing?.role || user.role || 'customer',
    created_at: existing?.created_at || user.createdAt,
  };
  // Only create new accounts; concurrent logins must never replace an existing ID or role.
  let saved;
  if (existing) {
    const updated = await patchRemoteUser(existing.id, { google_sub: user.googleSub, avatar: row.avatar });
    return updated;
  }
  try {
    [saved] = await usersRequest({}, row);
  } catch (error) {
    if (error.status === 409) {
      const found = await findRemoteUser('email', user.email);
      if (found && (!found.googleSub || found.googleSub === user.googleSub)) {
        return patchRemoteUser(found.id, { google_sub: user.googleSub, avatar: found.avatar || user.avatar || null });
      }
    }
    throw error;
  }
  if (!saved?.id || saved.email !== user.email || saved.google_sub !== user.googleSub) {
    throw new HttpError(503, 'Supabase no confirmó el registro del usuario. Intenta de nuevo.');
  }
  return mapUser(saved);
}

/* -------------------------------------------------------------------------- */
/*  Catálogo de productos en Supabase (public.products)                       */
/* -------------------------------------------------------------------------- */

let productsHasCoverPathColumn = true;

export function extractStorageCoverPath(coverUrl) {
  const { url, coversBucket } = config.supabase;
  if (!url || !coversBucket || typeof coverUrl !== 'string') return null;
  const prefix = `${url}/storage/v1/object/public/${coversBucket}/`;
  if (!coverUrl.startsWith(prefix)) return null;
  const rawPath = coverUrl.slice(prefix.length).split('?')[0];
  try {
    return decodeURIComponent(rawPath) || null;
  } catch {
    return rawPath || null;
  }
}

export function publicCoverUrl(objectPath) {
  const { url, coversBucket } = config.supabase;
  if (!url || !coversBucket || !objectPath) return '';
  return `${url}/storage/v1/object/public/${coversBucket}/${objectPath}`;
}

async function productsRequest(query, body, method = body ? 'POST' : 'GET') {
  const { url, secretKey } = config.supabase;
  if (!url || !secretKey) {
    throw new HttpError(503, 'Falta configurar SUPABASE_URL y SUPABASE_SECRET_KEY en el servidor.');
  }

  const headers = supabaseHeaders();
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers.Prefer = 'return=representation';
  }

  let response;
  try {
    const endpoint = new URL(`${url}/rest/v1/products`);
    endpoint.search = new URLSearchParams(query).toString();
    response = await fetch(endpoint, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
  } catch {
    throw new HttpError(503, 'No pudimos conectar con Supabase para gestionar los productos.');
  }

  const text = await response.text();
  if (!response.ok) {
    const err = new HttpError(
      response.status === 409 ? 409 : 503,
      response.status === 409
        ? 'Ya existe un producto con ese identificador.'
        : 'Supabase rechazó la operación sobre productos.',
    );
    err.supabaseStatus = response.status;
    err.supabaseBody = text;
    if (response.status >= 400 && response.status !== 409) {
      console.error('[supabase] Error en products, HTTP', response.status, text.slice(0, 200));
    }
    throw err;
  }

  if (!text) return [];
  const parsed = JSON.parse(text);
  if (!Array.isArray(parsed)) throw new Error('Respuesta inválida de Supabase products');
  return parsed;
}

function mapProduct(row) {
  const cover = row.cover || '/assets/covers/freelance-os.svg';
  const coverPath = row.cover_path || extractStorageCoverPath(cover) || null;
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    tagline: row.tagline || '',
    description: row.description || '',
    price: Number(row.price),
    compareAt: row.compare_at != null ? Number(row.compare_at) : null,
    cover,
    coverPath,
    accent: row.accent || '#8b5cf6',
    includes: Array.isArray(row.includes) ? row.includes : [],
    rating: Number(row.rating ?? 5),
    reviews: Number(row.reviews ?? 0),
    sales: Number(row.sales ?? 0),
    badge: row.badge || null,
    fileType: row.file_type || 'PDF',
    fileName: row.file_name,
    filePath: row.file_path || null,
    fileSize: row.file_size == null ? null : Number(row.file_size),
    tutorialUrl: row.tutorial_url || '',
    active: row.is_active !== false,
  };
}

function productRow(product, includeCoverPath = productsHasCoverPathColumn) {
  const row = {
    id: product.id,
    name: product.name,
    category: product.category,
    tagline: product.tagline || '',
    description: product.description || '',
    price: Number(product.price),
    compare_at: product.compareAt != null ? Number(product.compareAt) : null,
    cover: product.cover || '/assets/covers/freelance-os.svg',
    accent: product.accent || '#8b5cf6',
    includes: Array.isArray(product.includes) ? product.includes : [],
    rating: Number(product.rating ?? 5),
    reviews: Number(product.reviews ?? 0),
    sales: Number(product.sales ?? 0),
    badge: product.badge || null,
    file_type: product.fileType || 'PDF',
    file_name: product.fileName,
    file_path: product.filePath || null,
    file_size: product.fileSize ?? null,
    tutorial_url: product.tutorialUrl || '',
    is_active: product.active !== false,
  };
  if (includeCoverPath) {
    row.cover_path = product.coverPath || null;
  }
  return row;
}

export async function listRemoteProducts() {
  const items = [];
  for (let offset = 0; ; offset += 100) {
    const rows = await productsRequest({
      select: '*',
      order: 'created_at.asc,id.asc',
      limit: '100',
      offset: String(offset),
    });
    if (offset === 0 && rows.length > 0) {
      productsHasCoverPathColumn = Object.prototype.hasOwnProperty.call(rows[0], 'cover_path');
    }
    items.push(...rows.map(mapProduct));
    if (rows.length < 100) return items;
  }
}

export async function createRemoteProduct(product) {
  let rows;
  try {
    rows = await productsRequest({}, productRow(product, productsHasCoverPathColumn), 'POST');
  } catch (error) {
    if (
      productsHasCoverPathColumn &&
      error.supabaseStatus === 400 &&
      String(error.supabaseBody || '').includes('cover_path')
    ) {
      productsHasCoverPathColumn = false;
      rows = await productsRequest({}, productRow(product, false), 'POST');
    } else {
      throw error;
    }
  }
  const [saved] = rows;
  if (!saved?.id) throw new HttpError(503, 'Supabase no confirmó la creación del producto.');
  return mapProduct(saved);
}

export async function patchRemoteProduct(id, patch) {
  const sendPatch = async (includeCoverPath) => {
    const body = { ...patch };
    if (!includeCoverPath) delete body.cover_path;
    return productsRequest({ id: `eq.${id}` }, body, 'PATCH');
  };

  let rows;
  try {
    rows = await sendPatch(productsHasCoverPathColumn);
  } catch (error) {
    if (
      productsHasCoverPathColumn &&
      error.supabaseStatus === 400 &&
      String(error.supabaseBody || '').includes('cover_path')
    ) {
      productsHasCoverPathColumn = false;
      rows = await sendPatch(false);
    } else {
      throw error;
    }
  }
  const [saved] = rows;
  if (!saved?.id) throw new HttpError(404, 'Producto no encontrado en Supabase.', 'PRODUCT_NOT_FOUND');
  return mapProduct(saved);
}

export async function deleteRemoteProduct(id) {
  await productsRequest({ id: `eq.${id}` }, null, 'DELETE');
}

/* -------------------------------------------------------------------------- */
/*  Portadas en Supabase Storage (bucket product-covers)                      */
/* -------------------------------------------------------------------------- */

const STORAGE_COVER_PATH_RE = /^covers\/\d{4}\/\d{2}\/[a-f0-9-]+\.(jpg|png|webp)$/i;

export async function ensureCoversBucket() {
  const { url, secretKey, coversBucket } = config.supabase;
  if (!url || !secretKey || !coversBucket) {
    throw new HttpError(503, 'Falta configurar SUPABASE_URL y SUPABASE_SECRET_KEY en el servidor.');
  }

  let check;
  try {
    check = await fetch(`${url}/storage/v1/bucket/${encodeURIComponent(coversBucket)}`, {
      method: 'GET',
      headers: supabaseHeaders(),
      signal: AbortSignal.timeout(10000),
      redirect: 'error',
    });
  } catch {
    throw new HttpError(503, 'No pudimos conectar con Supabase Storage.');
  }

  if (check.ok) return true;

  const createRes = await fetch(`${url}/storage/v1/bucket`, {
    method: 'POST',
    headers: supabaseHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      id: coversBucket,
      name: coversBucket,
      public: true,
      file_size_limit: 5 * 1024 * 1024,
      allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'],
    }),
    signal: AbortSignal.timeout(10000),
    redirect: 'error',
  });

  if (!createRes.ok && createRes.status !== 409) {
    const body = await createRes.text().catch(() => '');
    console.error('[supabase-storage] No se pudo crear el bucket:', createRes.status, body.slice(0, 200));
    throw new HttpError(503, 'No pudimos preparar el almacenamiento de portadas en Supabase.');
  }
  return true;
}

export async function uploadCoverToStorage(buffer, { mime, ext }) {
  const { url, secretKey, coversBucket } = config.supabase;
  if (!url || !secretKey || !coversBucket) {
    throw new HttpError(503, 'Falta configurar SUPABASE_URL y SUPABASE_SECRET_KEY en el servidor.');
  }

  const now = new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0');
  const objectPath = `covers/${yyyy}/${mm}/${crypto.randomUUID()}${ext}`;

  const doUpload = () =>
    fetch(`${url}/storage/v1/object/${encodeURIComponent(coversBucket)}/${objectPath}`, {
      method: 'POST',
      headers: supabaseHeaders({
        'Content-Type': mime,
        'x-upsert': 'false',
        'cache-control': '31536000',
      }),
      body: buffer,
      signal: AbortSignal.timeout(15000),
      redirect: 'error',
    });

  let response;
  try {
    response = await doUpload();
  } catch {
    throw new HttpError(503, 'No pudimos subir la portada a Supabase Storage. Intenta de nuevo.');
  }

  if (!response.ok && (response.status === 400 || response.status === 404)) {
    const errText = await response.text().catch(() => '');
    if (/bucket/i.test(errText)) {
      await ensureCoversBucket();
      response = await doUpload();
    } else {
      console.error('[supabase-storage] Error subiendo portada:', response.status, errText.slice(0, 200));
      throw new HttpError(502, 'Supabase Storage rechazó la portada.');
    }
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    console.error('[supabase-storage] Error subiendo portada:', response.status, errText.slice(0, 200));
    throw new HttpError(502, 'No se pudo guardar la portada en Supabase Storage.');
  }

  return {
    path: objectPath,
    url: publicCoverUrl(objectPath),
    mime,
    size: buffer.length,
  };
}

export async function deleteCoverFromStorage(objectPath) {
  if (!objectPath || typeof objectPath !== 'string') return false;
  if (!STORAGE_COVER_PATH_RE.test(objectPath)) return false;

  const { url, secretKey, coversBucket } = config.supabase;
  if (!url || !secretKey || !coversBucket) return false;

  try {
    const response = await fetch(
      `${url}/storage/v1/object/${encodeURIComponent(coversBucket)}/${objectPath}`,
      {
        method: 'DELETE',
        headers: supabaseHeaders(),
        signal: AbortSignal.timeout(10000),
        redirect: 'error',
      },
    );
    if (!response.ok && response.status !== 404) {
      const txt = await response.text().catch(() => '');
      console.error('[supabase-storage] No se pudo eliminar portada anterior:', response.status, txt.slice(0, 160));
      return false;
    }
    return true;
  } catch (error) {
    console.error('[supabase-storage] Error eliminando portada:', error.message);
    return false;
  }
}

async function settingsRequest(method = 'GET', body) {
  try {
    const url = new URL(config.supabase.url + '/rest/v1/store_settings');
    url.search = new URLSearchParams(method === 'GET' ? { select: '*', id: 'eq.1' } : { on_conflict: 'id' }).toString();
    const response = await fetch(url, { method, headers: supabaseHeaders(body ? { 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=representation' } : {}), body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('Settings HTTP ' + response.status);
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error('Invalid settings response');
    return rows[0] || null;
  } catch { throw new HttpError(503, 'No se pudo leer o guardar la configuración en Supabase. Intenta de nuevo.'); }
}

export async function readStoreSettings() {
  const row = await settingsRequest();
  if (!row) return null;
  return { storeName: row.store_name, supportEmail: row.support_email, requireManualApproval: row.require_manual_approval, yapeName: row.yape_name, yapePhone: row.yape_phone, yapeQrImage: row.yape_qr_image || '', featuredIds: Array.isArray(row.featured_ids) ? row.featured_ids : [] };
}

export async function writeStoreSettings(settings) {
  const saved = await settingsRequest('POST', { id: 1, store_name: settings.storeName, support_email: settings.supportEmail, require_manual_approval: settings.requireManualApproval, yape_name: settings.yapeName, yape_phone: settings.yapePhone, yape_qr_image: settings.yapeQrImage, featured_ids: settings.featuredIds });
  if (!saved || saved.id !== 1) throw new HttpError(503, 'Supabase no confirmó la configuración.');
}
