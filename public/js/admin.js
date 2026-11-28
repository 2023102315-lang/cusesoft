import { uploadPrivateFile } from './storage-upload.js';
import { createAdminController } from './admin-core.js';
import { initTheme } from './theme.js';

const TOKEN_KEY = 'cusesoft_admin_token_v1';

const authState = {
  token: sessionStorage.getItem(TOKEN_KEY) || '',
  loginMode: 'credentials',
  config: null,
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

let toastTimer = null;

function toast(message, isError = false) {
  const element = $('#toast');
  if (!element) return;
  element.textContent = message;
  element.classList.toggle('is-error', isError);
  element.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    element.hidden = true;
  }, 4200);
}

async function adminRequest(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (authState.token) headers['X-Admin-Token'] = authState.token;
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
  if (path === '/api/admin/upload/file') return uploadPrivateFile(file, path + '/authorize', path + '/complete', adminRequest);
  const headers = {
    'Content-Type': file.type || 'application/octet-stream',
    'X-File-Name': encodeURIComponent(file.name),
  };
  if (authState.token) headers['X-Admin-Token'] = authState.token;
  const response = await fetch(path, {
    method: 'POST',
    credentials: 'same-origin',
    headers,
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
  const headers = {};
  if (authState.token) headers['X-Admin-Token'] = authState.token;
  const response = await fetch('/api/admin/orders/export', {
    method: 'GET',
    credentials: 'same-origin',
    headers,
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

function showGate(errorMessage = '') {
  $('#gate').hidden = false;
  $('#panel').hidden = true;
  const errorBox = $('#gateError');
  if (errorMessage) {
    errorBox.textContent = errorMessage;
    errorBox.hidden = false;
  } else {
    errorBox.hidden = true;
  }
}

function showPanel() {
  $('#gate').hidden = true;
  $('#panel').hidden = false;
}

function setLoginMode(mode) {
  authState.loginMode = mode === 'token' ? 'token' : 'credentials';
  $$('[data-login-mode]').forEach((btn) => {
    const active = btn.dataset.loginMode === authState.loginMode;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $('#credsFields').hidden = authState.loginMode !== 'credentials';
  $('#tokenFields').hidden = authState.loginMode !== 'token';
  $('#gateError').hidden = true;
}

const controller = createAdminController({
  request: adminRequest,
  upload: adminUpload,
  downloadCsv: downloadOrdersCsv,
  notify: (message, type = 'info') => toast(message, type === 'error'),
  onAuthError: () => {
    authState.token = '';
    sessionStorage.removeItem(TOKEN_KEY);
    controller.reset();
    showGate('Tu sesión de administración expiró. Inicia sesión de nuevo.');
  },
});

$$('[data-login-mode]').forEach((btn) => {
  btn.addEventListener('click', () => setLoginMode(btn.dataset.loginMode));
});

$('#fillDevCredsBtn')?.addEventListener('click', () => {
  $('#adminUsername').value = authState.config?.adminDefaultUser || 'admin@gmail.com';
  $('#adminPassword').value = '123456789';
});

$('#loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const submitBtn = $('#loginSubmitBtn');
  submitBtn.disabled = true;
  $('#gateError').hidden = true;

  try {
    let payload;
    if (authState.loginMode === 'token') {
      const token = $('#adminToken').value.trim();
      if (!token) {
        showGate('Ingresa el ADMIN_TOKEN.');
        return;
      }
      payload = { token };
    } else {
      const username = $('#adminUsername').value.trim();
      const password = $('#adminPassword').value;
      if (!username || !password) {
        showGate('Ingresa usuario y contraseña.');
        return;
      }
      payload = { username, password };
    }

    const response = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      showGate(data.error || 'No pudimos iniciar sesión.');
      return;
    }

    authState.token = data.token;
    sessionStorage.setItem(TOKEN_KEY, authState.token);
    await controller.loadAll();
    showPanel();
  } catch (error) {
    showGate(error.message || 'No pudimos iniciar sesión.');
  } finally {
    submitBtn.disabled = false;
  }
});

const EYE_OPEN =
  '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.8" stroke="currentColor" stroke-width="1.7"/></svg>';
const EYE_CLOSED =
  '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m3 3 18 18M10.6 5.7A9.4 9.4 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16.8 16.8 0 0 1-3.3 4.3M6.7 7.1A16.5 16.5 0 0 0 2.5 12s3.5 6.5 9.5 6.5c1.6 0 3-.4 4.2-1" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';

document.addEventListener('click', (event) => {
  const toggleBtn = event.target.closest('[data-toggle-password]');
  if (toggleBtn) {
    const input = document.getElementById(toggleBtn.dataset.togglePassword);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggleBtn.innerHTML = show ? EYE_CLOSED : EYE_OPEN;
    toggleBtn.setAttribute('aria-label', show ? 'Ocultar contraseña' : 'Mostrar contraseña');
    toggleBtn.setAttribute('aria-pressed', String(show));
  }
});

$('#refreshBtn').addEventListener('click', async () => {
  try {
    await controller.loadAll();
    toast('Panel actualizado.');
  } catch (error) {
    toast(error.message, true);
  }
});

$('#logoutBtn').addEventListener('click', () => {
  authState.token = '';
  controller.reset();
  sessionStorage.removeItem(TOKEN_KEY);
  showGate();
});

async function init() {
  initTheme();
  controller.bindEvents($('#panel'));

  try {
    const response = await fetch('/api/config');
    const config = await response.json();
    authState.config = config;
    if (!config.devMode) {
      const link = $('#devOutboxLink');
      if (link) link.hidden = true;
    }
    if (config.adminDefaultCredentialsActive) {
      $('#devUserCode').textContent = config.adminDefaultUser || 'admin@gmail.com';
      $('#devCredsHint').hidden = false;
    }
  } catch {
    // ignore
  }

  try {
    await controller.loadAll();
    showPanel();
  } catch (error) {
    const hadToken = Boolean(authState.token);
    authState.token = '';
    sessionStorage.removeItem(TOKEN_KEY);
    if (!hadToken && error.status === 401) {
      showGate();
      return;
    }
    showGate(
      error.status === 503
        ? 'El panel no está configurado. Define ADMIN_TOKEN o ADMIN_PASSWORD en .env.'
        : 'Tu sesión de administración expiró. Inicia sesión de nuevo.',
    );
  }
}

init();
