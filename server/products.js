import fs from 'node:fs';
import path from 'node:path';
import { dataDir, filesDir, publicDir } from './config.js';
import {
  createRemoteProduct,
  deleteCoverFromStorage,
  deleteRemoteProduct,
  ensureCoversBucket,
  extractStorageCoverPath,
  listRemoteProducts,
  patchRemoteProduct,
} from './supabase.js';
import { HttpError } from './util.js';

const catalogFile = path.join(dataDir, 'products.json');
const coversDir = path.join(publicDir, 'assets', 'covers');

function readCatalog() {
  try {
    const raw = fs.readFileSync(catalogFile, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const products = readCatalog();
const byId = new Map(products.map((product) => [product.id, product]));

function replaceCatalogInMemory(list) {
  products.splice(0, products.length, ...list);
  byId.clear();
  for (const product of products) {
    byId.set(product.id, product);
  }
}

export async function initializeProducts() {
  try {
    await ensureCoversBucket();
  } catch (error) {
    console.warn('[products] Aviso al verificar bucket de portadas:', error.message);
  }

  const remote = await listRemoteProducts();
  if (remote.length === 0 && products.length > 0) {
    for (const local of products) {
      await createRemoteProduct({
        ...local,
        active: local.active !== false,
        tutorialUrl: local.tutorialUrl || local.youtubeUrl || '',
        coverPath: extractStorageCoverPath(local.cover) || null,
      });
    }
    replaceCatalogInMemory(await listRemoteProducts());
    return;
  }
  replaceCatalogInMemory(remote);
}

export async function refreshProducts() {
  const remote = await listRemoteProducts();
  replaceCatalogInMemory(remote);
  return products;
}

function isCoverPathShared(coverPath, excludeProductId = null) {
  if (!coverPath) return false;
  return products.some(
    (product) =>
      product.id !== excludeProductId &&
      (product.coverPath || extractStorageCoverPath(product.cover)) === coverPath,
  );
}

export function isCoverPathInUse(coverPath) {
  return isCoverPathShared(coverPath, null);
}

function slugify(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

export function productCover(product) {
  const cover = String(product.cover || '');
  if (!cover) return '/assets/product-placeholder.svg';
  if (cover.startsWith('/assets/covers/')) {
    const target = path.resolve(publicDir, '.' + cover);
    if (!target.startsWith(coversDir + path.sep) || !fs.existsSync(target)) return '/assets/product-placeholder.svg';
  }
  return cover;
}

function fileInfo(product) {
  if (product.filePath) return { label: product.fileType || 'ZIP', exists: true, size: product.fileSize ?? null };
  const filePath = productFilePath(product);
  if (!filePath) return { label: product.fileType || 'PDF', exists: false, size: null };
  try {
    const { size } = fs.statSync(filePath);
    const kb = size / 1024;
    return {
      label: `${product.fileType || 'PDF'} · ${kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`}`,
      exists: true,
      size,
    };
  } catch {
    return { label: product.fileType || 'PDF', exists: false, size: null };
  }
}

export function listAvailableFiles() {
  try {
    return fs
      .readdirSync(filesDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
      .map((entry) => {
        const stat = fs.statSync(path.join(filesDir, entry.name));
        return { name: entry.name, size: stat.size };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

export function listAvailableCovers() {
  try {
    fs.mkdirSync(coversDir, { recursive: true });
    return fs
      .readdirSync(coversDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(svg|png|jpe?g|webp|gif)$/i.test(entry.name))
      .map((entry) => `/assets/covers/${entry.name}`)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

export function listProducts() {
  return products
    .filter((product) => product.active !== false)
    .map((product) => {
      const info = fileInfo(product);
      return {
        id: product.id,
        name: product.name,
        category: product.category,
        tagline: product.tagline,
        description: product.description,
        price: product.price,
        compareAt: product.compareAt || null,
        cover: productCover(product),
        accent: product.accent || '#8b5cf6',
        includes: product.includes || [],
        rating: product.rating || 5,
        reviews: product.reviews || 0,
        sales: product.sales || 0,
        badge: product.badge || null,
        fileLabel: info.label,
      };
    });
}

export function listAdminProducts() {
  return products.map((product) => {
    const info = fileInfo(product);
    const tutorialUrl = product.tutorialUrl || product.youtubeUrl || '';
    const coverPath = product.coverPath || extractStorageCoverPath(product.cover) || null;
    return {
      ...product,
      cover: productCover(product),
      coverPath,
      active: product.active !== false,
      tutorialUrl,
      youtubeUrl: tutorialUrl,
      compareAt: product.compareAt || null,
      badge: product.badge || null,
      accent: product.accent || '#8b5cf6',
      includes: product.includes || [],
      fileLabel: info.label,
      fileExists: info.exists,
      fileSize: info.size,
    };
  });
}

export function getProduct(id) {
  return byId.get(id) || null;
}

export function getCategories() {
  return [...new Set(products.filter((product) => product.active !== false).map((product) => product.category))];
}

export function productFilePath(product) {
  if (!product?.fileName) return null;
  const resolved = path.resolve(filesDir, String(product.fileName));
  if (!resolved.startsWith(path.resolve(filesDir) + path.sep)) return null;
  return resolved;
}

function normalizeIncludes(value) {
  if (Array.isArray(value)) {
    return value.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 12);
  }
  return String(value || '')
    .split(/\r?\n|,/)
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 12);
}

function validateProductPayload(data, { isNew = false, existingPrice = null } = {}) {
  const name = String(data?.name || '').trim();
  const category = String(data?.category || '').trim();
  const price = Number(data?.price);

  if (isNew && !name) throw new HttpError(400, 'El nombre del producto es obligatorio.', 'INVALID_PRODUCT');
  if (isNew && !category) throw new HttpError(400, 'La categoría es obligatoria.', 'INVALID_PRODUCT');
  if (data?.name !== undefined && !name) throw new HttpError(400, 'El nombre del producto es obligatorio.', 'INVALID_PRODUCT');
  if (data?.category !== undefined && !category) throw new HttpError(400, 'La categoría es obligatoria.', 'INVALID_PRODUCT');
  if ((isNew || data?.price !== undefined) && (!Number.isFinite(price) || price <= 0)) {
    throw new HttpError(400, 'El precio debe ser mayor a 0.', 'INVALID_PRODUCT');
  }

  const compareAtRaw = data?.compareAt;
  const compareAt =
    compareAtRaw === '' || compareAtRaw === null || compareAtRaw === undefined ? null : Number(compareAtRaw);
  if (compareAt !== null && (!Number.isFinite(compareAt) || compareAt <= 0)) {
    throw new HttpError(400, 'El precio anterior debe ser mayor a 0 o quedar vacío.', 'INVALID_PRODUCT');
  }
  const effectivePrice = Number.isFinite(price) ? Math.round(price * 100) / 100 : Number(existingPrice);
  if (compareAt !== null && Number.isFinite(effectivePrice) && Math.round(compareAt * 100) / 100 <= effectivePrice) {
    throw new HttpError(400, 'El precio anterior debe ser mayor que el precio actual.', 'INVALID_COMPARE_AT');
  }

  const rawTutorial = data?.tutorialUrl !== undefined ? data.tutorialUrl : data?.youtubeUrl;
  const tutorialUrl = rawTutorial !== undefined ? String(rawTutorial).trim() : undefined;
  if (tutorialUrl) {
    let parsed;
    try {
      parsed = new URL(tutorialUrl);
    } catch {
      parsed = null;
    }
    if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
      throw new HttpError(400, 'Ingresa una URL válida para el video (http:// o https://).', 'INVALID_TUTORIAL_URL');
    }
  }

  if (data?.filePath && !/^downloads\/[a-f0-9-]+\/[a-zA-Z0-9_.-]+$/.test(String(data.filePath))) throw new HttpError(400, 'Ruta del archivo privado inválida.');
  const cover = data?.cover !== undefined ? String(data.cover).trim() : undefined;
  if (cover) {
    const isRelativeAsset = cover.startsWith('/assets/');
    let isHttpUrl = false;
    if (!isRelativeAsset) {
      try {
        const parsed = new URL(cover);
        isHttpUrl = ['http:', 'https:'].includes(parsed.protocol);
      } catch {
        isHttpUrl = false;
      }
    }
    if (!isRelativeAsset && !isHttpUrl) {
      throw new HttpError(400, 'La URL de la portada no es válida.', 'INVALID_COVER_URL');
    }
  }

  return {
    name,
    category,
    tagline: data?.tagline !== undefined ? String(data.tagline).trim() : undefined,
    description: data?.description !== undefined ? String(data.description).trim() : undefined,
    price: Number.isFinite(price) ? Math.round(price * 100) / 100 : undefined,
    compareAt: compareAtRaw !== undefined ? (compareAt ? Math.round(compareAt * 100) / 100 : null) : undefined,
    cover,
    coverPath: data?.coverPath !== undefined ? (String(data.coverPath || '').trim() || null) : undefined,
    accent: data?.accent !== undefined ? String(data.accent).trim() : undefined,
    badge: data?.badge !== undefined ? (String(data.badge).trim() || null) : undefined,
    filePath: data?.filePath !== undefined ? String(data.filePath || '').trim() || null : undefined,
    fileSize: data?.fileSize !== undefined ? Number(data.fileSize) || null : undefined,
    fileName: data?.fileName !== undefined ? path.basename(String(data.fileName).trim()) : undefined,
    fileType: data?.fileType !== undefined ? String(data.fileType).trim().toUpperCase() || 'PDF' : undefined,
    tutorialUrl,
    active: data?.active !== undefined ? Boolean(data.active) : undefined,
    includes: data?.includes !== undefined ? normalizeIncludes(data.includes) : undefined,
  };
}

export async function createProduct(data) {
  const clean = validateProductPayload(data, { isNew: true });
  const baseId = slugify(data?.id || clean.name) || `producto-${Date.now()}`;
  let id = baseId;
  let counter = 2;
  while (byId.has(id)) {
    id = `${baseId}-${counter++}`;
  }

  const cover = clean.cover || '/assets/covers/freelance-os.svg';
  const coverPath = clean.coverPath !== undefined ? clean.coverPath : extractStorageCoverPath(cover);

  const product = {
    id,
    name: clean.name,
    category: clean.category,
    tagline: clean.tagline || 'Recurso digital listo para usar',
    description: clean.description || clean.tagline || clean.name,
    price: clean.price,
    compareAt: clean.compareAt ?? null,
    cover,
    coverPath: coverPath || null,
    accent: /^#[0-9a-fA-F]{6}$/.test(clean.accent || '') ? clean.accent : '#8b5cf6',
    badge: clean.badge ?? null,
    fileName: clean.fileName || `${id}.zip`,
    fileType: clean.fileType || 'ZIP',
    filePath: clean.filePath || null,
    fileSize: clean.fileSize || null,
    tutorialUrl: clean.tutorialUrl || '',
    active: clean.active !== undefined ? clean.active : true,
    includes: clean.includes || [],
    rating: 5,
    reviews: 0,
    sales: 0,
  };

  const saved = await createRemoteProduct(product);
  products.push(saved);
  byId.set(saved.id, saved);
  return listAdminProducts().find((item) => item.id === saved.id);
}

export async function updateProduct(id, patch) {
  const product = byId.get(id);
  if (!product) {
    throw new HttpError(404, 'Producto no encontrado.', 'PRODUCT_NOT_FOUND');
  }
  const clean = validateProductPayload(patch, { isNew: false, existingPrice: product.price });
  const previousCoverPath = product.coverPath || extractStorageCoverPath(product.cover);

  const remotePatch = {};
  if (clean.name) remotePatch.name = clean.name;
  if (clean.category) remotePatch.category = clean.category;
  if (clean.tagline !== undefined) remotePatch.tagline = clean.tagline;
  if (clean.description !== undefined) remotePatch.description = clean.description;
  if (clean.price !== undefined) remotePatch.price = clean.price;
  if (clean.compareAt !== undefined) remotePatch.compare_at = clean.compareAt;
  if (clean.cover !== undefined && clean.cover !== '') {
    remotePatch.cover = clean.cover;
    remotePatch.cover_path =
      clean.coverPath !== undefined ? clean.coverPath : extractStorageCoverPath(clean.cover);
  } else if (clean.coverPath !== undefined) {
    remotePatch.cover_path = clean.coverPath;
  }
  if (clean.accent && /^#[0-9a-fA-F]{6}$/.test(clean.accent)) remotePatch.accent = clean.accent;
  if (clean.badge !== undefined) remotePatch.badge = clean.badge;
  if (clean.fileName) remotePatch.file_name = clean.fileName;
  if (clean.filePath !== undefined) remotePatch.file_path = clean.filePath;
  if (clean.fileSize !== undefined) remotePatch.file_size = clean.fileSize;
  if (clean.fileType !== undefined) remotePatch.file_type = clean.fileType;
  if (clean.tutorialUrl !== undefined) remotePatch.tutorial_url = clean.tutorialUrl;
  if (clean.active !== undefined) remotePatch.is_active = clean.active;
  if (clean.includes !== undefined) remotePatch.includes = clean.includes;

  const saved = Object.keys(remotePatch).length
    ? await patchRemoteProduct(id, remotePatch)
    : product;

  Object.assign(product, saved);
  delete product.youtubeUrl;

  const nextCoverPath = saved.coverPath || extractStorageCoverPath(saved.cover);
  if (previousCoverPath && previousCoverPath !== nextCoverPath && !isCoverPathShared(previousCoverPath, saved.id)) {
    try {
      await deleteCoverFromStorage(previousCoverPath);
    } catch (err) {
      console.warn('[products] No se pudo limpiar portada anterior:', err.message);
    }
  }

  return listAdminProducts().find((item) => item.id === saved.id);
}

export async function duplicateProduct(id) {
  const source = byId.get(id);
  if (!source) {
    throw new HttpError(404, 'Producto no encontrado.', 'PRODUCT_NOT_FOUND');
  }
  const baseId = slugify(`${source.id}-copia`) || `producto-copia-${Date.now()}`;
  let newId = baseId;
  let counter = 2;
  while (byId.has(newId)) {
    newId = `${baseId}-${counter++}`;
  }

  const clone = {
    ...source,
    id: newId,
    name: `${source.name} (copia)`,
    active: false,
    sales: 0,
    reviews: 0,
    includes: [...(source.includes || [])],
    tutorialUrl: source.tutorialUrl || source.youtubeUrl || '',
    coverPath: source.coverPath || extractStorageCoverPath(source.cover) || null,
  };
  delete clone.youtubeUrl;

  const saved = await createRemoteProduct(clone);
  products.push(saved);
  byId.set(saved.id, saved);
  return listAdminProducts().find((item) => item.id === saved.id);
}

export async function incrementProductSales(productIds) {
  if (!Array.isArray(productIds) || !productIds.length) return;
  for (const id of productIds) {
    const product = byId.get(id);
    if (!product) continue;
    const nextSales = (Number(product.sales) || 0) + 1;
    try {
      const saved = await patchRemoteProduct(id, { sales: nextSales });
      Object.assign(product, saved);
    } catch (error) {
      console.warn('[products] No se pudo incrementar ventas en Supabase:', error.message);
    }
  }
}

export async function deleteProduct(id) {
  const index = products.findIndex((item) => item.id === id);
  if (index === -1) {
    throw new HttpError(404, 'Producto no encontrado.', 'PRODUCT_NOT_FOUND');
  }
  const target = products[index];
  const oldCoverPath = target.coverPath || extractStorageCoverPath(target.cover);

  await deleteRemoteProduct(target.id);
  products.splice(index, 1);
  byId.delete(target.id);

  if (oldCoverPath && !isCoverPathShared(oldCoverPath, target.id)) {
    try {
      await deleteCoverFromStorage(oldCoverPath);
    } catch (err) {
      console.warn('[products] No se pudo eliminar portada de Storage:', err.message);
    }
  }
  return { ok: true, id: target.id };
}
