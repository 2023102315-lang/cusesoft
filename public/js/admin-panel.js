import { uploadPrivateFile } from './storage-upload.js';
import { createAdminController } from './admin-core.js';
import { api } from './api.js';
import { state, subscribe } from './state.js';
import { $, toast } from './ui.js';

let currentView = 'store';

async function adminFetch(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(path, {
    method,
    credentials: 'same-origin',
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'Error al comunicarse con el servidor.');
    error.status = response.status;
    error.code = data.code;
    throw error;
  }
  return data;
}

async function adminUpload(path, file) {
  if (path === '/api/admin/upload/file') return uploadPrivateFile(file, path + '/authorize', path + '/complete', adminFetch);
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': file.type || 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name),
    },
    body: file,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error || 'No se pudo subir el archivo.');
    error.status = response.status;
    error.code = data.code;
    throw error;
  }
  return data;
}

async function downloadOrdersCsv() {
  const response = await fetch('/api/admin/orders/export', {
    method: 'GET',
    credentials: 'same-origin',
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'No se pudo exportar el CSV.');
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `pedidos-cusesoft-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const controller = createAdminController({
  request: adminFetch,
  upload: adminUpload,
  downloadCsv: downloadOrdersCsv,
  notify: (message, type = 'info') => toast(message, type),
  onCatalogMutated: () => {
    document.dispatchEvent(new CustomEvent('cs:catalog:refresh'));
  },
  onSettingsSaved: async () => {
    state.config = await api.config();
    document.dispatchEvent(new CustomEvent('cs:config:updated'));
    document.dispatchEvent(new CustomEvent('cs:catalog:refresh'));
  },
});

export function setView(view) {
  const isAdmin = Boolean(state.user?.isAdmin);
  const next = view === 'purchases' && state.user ? 'purchases' : view === 'admin' && isAdmin ? 'admin' : 'store';
  currentView = next;

  const storeView = $('#storeView');
  const adminView = $('#adminView');
  const navBtn = $('#navAdminBtn');

  if (storeView) storeView.hidden = next !== 'store';
  if (adminView) adminView.hidden = next !== 'admin';
  if ($('#purchasesView')) $('#purchasesView').hidden = next !== 'purchases';
  $('#purchasesNavBtn')?.classList.toggle('is-active', next === 'purchases');
  if ($('#purchasesNavBtn')) $('#purchasesNavBtn').setAttribute('aria-pressed', String(next === 'purchases'));
  if (navBtn) navBtn.classList.toggle('is-active', next === 'admin');
  document.dispatchEvent(new CustomEvent('cs:view', { detail: { view: next } }));
  requestAnimationFrame(() => window.scrollTo({ top: 0, behavior: 'instant' }));

  if (next === 'admin') {
    if (!controller.state.loaded) {
      controller.loadAll().catch((error) => toast(error.message, 'error'));
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function syncAdminAccess() {
  const isAdmin = Boolean(state.user?.isAdmin);
  document.querySelectorAll('[data-view="purchases"]').forEach((element) => {
    element.hidden = !state.user;
  });
  if (!state.user && currentView === 'purchases') setView('store');
  const navBtn = $('#navAdminBtn');
  if (navBtn) navBtn.hidden = !isAdmin;

  if (!isAdmin) {
    controller.reset();
    if (currentView === 'admin') setView('store');
  }
}

export function initAdminPanel() {
  const section = $('#adminView');
  if (!section) return;

  controller.bindEvents(section);

  document.addEventListener('click', (event) => {
    const viewTrigger = event.target.closest('[data-view]');
    if (viewTrigger) {
      if (viewTrigger.matches('a') && viewTrigger.dataset.view === 'purchases') event.preventDefault();
      setView(viewTrigger.dataset.view);
      return;
    }

    if (currentView !== 'store' && event.target.closest('.brand')) {
      setView('store');
    }
  });

  $('#adminRefreshBtn')?.addEventListener('click', async () => {
    try {
      await controller.loadAll();
      toast('Panel actualizado.', 'success');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  subscribe((event) => {
    if (event === 'user') syncAdminAccess();
  });

  document.addEventListener('cs:auth', (event) => {
    syncAdminAccess();
    if (event.detail?.user?.isAdmin && !event.detail?.intent && currentView !== 'purchases') {
      setView('admin');
    }
  });

  syncAdminAccess();
}
