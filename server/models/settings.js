import { config } from '../config.js';
import { HttpError } from '../util.js';
import { readStoreSettings, writeStoreSettings } from '../supabase.js';
function defaultSettings() {
  return {
    storeName: config.storeName,
    supportEmail: config.supportEmail,
    requireManualApproval: Boolean(config.requireManualApproval),
    yapeName: config.yape.name,
    yapePhone: config.yape.phone,
    yapeQrImage: config.yape.qrImage || '',
    featuredIds: ['freelance-os', 'react-desde-cero'],
  };
}

let settings = defaultSettings();

export async function refreshSettings() {
  const stored = await readStoreSettings();
  settings = { ...defaultSettings(), ...(stored || {}) };
  applyToConfig(settings);
  return getSettings();
}

function applyToConfig(current) {
  config.storeName = current.storeName;
  config.supportEmail = current.supportEmail;
  config.requireManualApproval = Boolean(current.requireManualApproval);
  config.yape.name = current.yapeName;
  config.yape.phone = current.yapePhone;
  config.yape.qrImage = current.yapeQrImage || '';
}

applyToConfig(settings);

export function getSettings() {
  return { ...settings, featuredIds: [...(settings.featuredIds || [])] };
}

export async function updateSettings(patch) {
  await refreshSettings();
  const next = { ...settings };

  if (patch?.storeName !== undefined) {
    const val = String(patch.storeName).trim();
    if (val) next.storeName = val.slice(0, 60);
  }
  if (patch?.supportEmail !== undefined) {
    const val = String(patch.supportEmail).trim();
    if (val) next.supportEmail = val.slice(0, 120);
  }
  if (patch?.requireManualApproval !== undefined) {
    next.requireManualApproval = Boolean(patch.requireManualApproval);
  }
  if (patch?.yapeName !== undefined) {
    const val = String(patch.yapeName).trim();
    if (val) next.yapeName = val.slice(0, 80);
  }
  if (patch?.yapePhone !== undefined) {
    const val = String(patch.yapePhone).trim();
    if (val) next.yapePhone = val.slice(0, 30);
  }
  if (patch?.yapeQrImage !== undefined) {
    next.yapeQrImage = String(patch.yapeQrImage).trim().slice(0, 240);
  }
  if (Array.isArray(patch?.featuredIds)) {
    next.featuredIds = [...new Set(patch.featuredIds.map((id) => String(id).trim()).filter(Boolean))];
    if (next.featuredIds.length > 6) throw new HttpError(400, 'Selecciona como máximo 6 productos destacados.');
  }

  await writeStoreSettings(next);
  settings = next;
  applyToConfig(settings);

  return getSettings();
}
