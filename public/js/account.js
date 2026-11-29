import { tutorialMarkup } from './tutorial.js';
import { api } from './api.js';
import { openAuth } from './auth.js';
import { openCheckoutWithOrder } from './checkout.js';
import { setUser, state, subscribe } from './state.js';
import {
  $,
  closeModal,
  esc,
  formatDate,
  icons,
  initials,
  openModal,
  toast,
} from './ui.js';

const account = {
  orders: [],
  loading: false,
  error: '',
  busy: false,
  requestId: 0,
  passwordChallenge: null,
  passwordBusy: false,
};

function avatarMarkup(user, size = '') {
  const className = `avatar ${size} ${user.avatar ? '' : 'is-initials'}`.trim();
  if (user.avatar) {
    return `<span class="${className}"><img src="${esc(user.avatar)}" alt=""></span>`;
  }
  return `<span class="${className}">${esc(initials(user.name, user.lastName))}</span>`;
}

function statusChip(status) {
  const labels = {
    paid: 'Pagado',
    pending: 'Pendiente',
    verifying: 'En verificación',
    expired: 'Vencido',
    rejected: 'Rechazado',
  };
  return `<span class="status-chip status-${esc(status)}">${esc(labels[status] || status)}</span>`;
}

function orderCard(order) {
  const names = order.items.map((item) => item.name).join(' · ');
  let actions = '';

  if (order.status === 'paid' && order.links?.length) {
    actions = `
      <div class="order-links">
        ${order.links.map(link => `
          <div class="purchase-resource">
            <strong class="purchase-resource-name">${esc(link.name)}</strong>
            <a class="btn btn-primary" href="${esc(link.downloadUrl)}" aria-label="Descargar ${esc(link.name)}">${icons.download} Descargar archivo</a>
            ${tutorialMarkup(link.tutorialUrl, link.name)}
          </div>`).join('')}
      </div>`;
  } else if (order.status === 'pending') {
    actions = `<button class="btn btn-primary btn-sm" type="button" data-resume="${esc(order.id)}">Continuar pago</button>`;
  } else if (order.status === 'verifying') {
    actions = `<span class="small muted">Esperando confirmación del pago</span>`;
  } else if (order.status === 'expired') {
    actions = `<span class="small muted">Genera un pedido nuevo desde el catálogo</span>`;
  }

  return `
    <div class="order-card">
      <div class="order-card-head">
        <span class="order-code">${esc(order.code)} · ${esc(formatDate(order.createdAt))}</span>
        ${statusChip(order.status)}
      </div>
      <p class="order-card-names">${esc(names)}</p>
      <div class="order-card-foot">
        <span class="price"><strong>${`S/ ${Number(order.total).toFixed(2)}`}</strong></span>
        <span class="small muted">${order.items.length} ${order.items.length === 1 ? 'producto' : 'productos'}</span>
      </div>
      <div class="order-card-actions">${actions || '<span class="small muted">Sin acciones disponibles.</span>'}</div>
    </div>`;
}

function profileView() {
  const user = state.user;
  const provider = user.provider === 'google' ? (user.hasPassword ? 'Google y contraseña' : 'Google') : (user.hasPassword ? 'Correo y contraseña' : 'Código por correo');
  return `
    <div class="account-head">
      ${avatarMarkup(user, 'avatar-lg')}
      <div>
        <span class="eyebrow">Mi cuenta</span>
        <h2 id="accountModalTitle">${esc(user.fullName || user.name)}</h2>
        <p>${esc(user.email)}</p>
      </div>
    </div>

    <div class="profile-card">
      <div class="profile-grid">
        <div class="profile-field"><span>Correo</span><strong>${esc(user.email)}</strong></div>
        <div class="profile-field"><span>Año de nacimiento</span><strong>${user.birthYear ? esc(user.birthYear) : 'Sin completar'}</strong></div>
        <div class="profile-field"><span>Acceso</span><strong>${esc(provider)}</strong></div>
        <div class="profile-field"><span>Miembro desde</span><strong>${esc(formatDate(user.createdAt))}</strong></div>
      </div>
      ${
        !user.birthYear
          ? `<form class="profile-form" id="birthYearForm" novalidate>
              <div class="field">
                <label for="profileBirthYear">Completa tu año de nacimiento</label>
                <input class="input" id="profileBirthYear" name="birthYear" type="number" min="1900" max="${new Date().getFullYear() - 13}" placeholder="1995" required>
              </div>
              <button class="btn btn-primary btn-sm" type="submit" id="saveBirthYearBtn">Guardar</button>
            </form>`
          : ''
      }
      <div class="profile-actions">
        <span class="small muted">Gestiona tu perfil y tus compras</span>
        <button class="btn btn-ghost btn-sm" type="button" data-logout>Cerrar sesión</button>
      </div>
    </div>

    ${passwordSettings()}
    <button class="btn btn-primary btn-block" type="button" data-view="purchases">Ver mis compras y pedidos</button>
  `;
}

function passwordSettings() {
  if (state.user.hasPassword) return `<section class="profile-password"><h3>Contraseña de CuseSoft</h3><p>Ya puedes ingresar con tu correo y contraseña${state.user.provider === 'google' ? ' o continuar con Google' : ''}. Si la olvidas, usa la recuperación desde el inicio de sesión.</p></section>`;
  const challenge = account.passwordChallenge;
  return `<section class="profile-password"><h3>Agrega una contraseña de CuseSoft</h3><p>Podrás ingresar con tu correo y contraseña. El acceso por Google seguirá disponible.</p>
    ${challenge ? `<form class="form" id="passwordSetupForm"><label class="field" for="setupCode">Código enviado a ${esc(state.user.email)}</label><input class="input" id="setupCode" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required><label class="field" for="setupPassword">Nueva contraseña</label><input class="input" id="setupPassword" type="password" autocomplete="new-password" minlength="6" maxlength="128" required><label class="field" for="setupConfirm">Repite la contraseña</label><input class="input" id="setupConfirm" type="password" autocomplete="new-password" minlength="6" maxlength="128" required><button class="btn btn-primary" type="submit">Verificar y guardar contraseña</button></form><button class="link-btn" type="button" data-password-code>Reenviar código</button>` : `<button class="btn btn-ghost" type="button" data-password-code>Enviar código para crear contraseña</button>`}
    <p class="form-error" id="passwordSetupError" role="alert" hidden></p></section>`;
}

async function passwordAction(form = null) {
  if (account.passwordBusy) return;
  account.passwordBusy = true;
  const button = form ? form.querySelector('button[type="submit"]') : $('#accountModalBody [data-password-code]');
  if (button) button.disabled = true;
  const errorBox = $('#passwordSetupError');
  if (errorBox) errorBox.hidden = true;
  try {
    if (form) {
      const password = $('#setupPassword').value;
      if (password !== $('#setupConfirm').value || password.length < 6) throw new Error('Las contraseñas deben coincidir y tener al menos 6 caracteres.');
      const result = await api.verifyPasswordSetup({ challengeId: account.passwordChallenge.challengeId, code: $('#setupCode').value.trim(), password });
      account.passwordChallenge = null;
      setUser(result.user); render(); toast('Contraseña guardada. También puedes seguir usando Google.', 'success');
    } else {
      account.passwordChallenge = await api.requestPasswordSetup();
      render(); $('#setupCode')?.focus();
      toast('Te enviamos un código a tu correo.', 'success');
    }
  } catch (error) {
    if (errorBox) { errorBox.hidden = false; errorBox.textContent = error.message; }
  } finally {
    account.passwordBusy = false;
    if (button) button.disabled = false;
  }
}

function ordersView() {
  if (account.loading) {
    return `<div class="skeleton skeleton-line" style="margin:14px 0;"></div><div class="skeleton skeleton-line w-60" style="margin:14px 0;"></div>`;
  }
  if (account.error) {
    return `<div class="form-error" role="alert">${esc(account.error)}</div>`;
  }
  if (!account.orders.length) {
    return `<div class="account-empty">Todavía no tienes compras. Explora el catálogo y estrena tu primer recurso.</div>`;
  }
  const sorted = [...account.orders].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  const paid = sorted.filter(order => order.status === 'paid');
  const pending = sorted.filter(order => ['pending', 'verifying'].includes(order.status));
  const history = sorted.filter(order => !['paid', 'pending', 'verifying'].includes(order.status));
  const section = (title, orders) => orders.length ? `<section class="purchase-section"><h4>${title}<span>${orders.length}</span></h4><div class="orders-list">${orders.map(orderCard).join('')}</div></section>` : '';
  return `${section('Compras disponibles', paid)}${section('Pedidos en proceso', pending)}
    ${history.length ? `<details class="purchase-history"><summary>Historial de pedidos <span>${history.length}</span></summary><div class="orders-list">${history.map(orderCard).join('')}</div></details>` : ''}`;
}

function render() {
  const body = $('#accountModalBody');
  if (!body) return;
  body.innerHTML = state.user ? profileView() : '';
  renderPurchases();
}

function renderPurchases() {
  const body = $('#purchasesBody');
  if (!body) return;
  if (!state.user) {
    body.innerHTML = `<div class="account-empty"><h2>Ingresa para ver tus compras</h2><p>Usa la cuenta con la que realizaste tus pedidos.</p><button class="btn btn-primary" type="button" data-open-auth>Ingresar a mi cuenta</button></div>`;
    return;
  }
  body.innerHTML = `<div class="orders-head"><p class="small muted">${esc(state.user.email)}</p><button class="btn btn-ghost btn-sm" type="button" data-refresh>Actualizar pedidos</button></div>${ordersView()}`;
}

async function loadOrders({ showSkeleton = true } = {}) {
  const requestId = ++account.requestId;
  account.loading = showSkeleton;
  account.error = '';
  if (showSkeleton) render();
  try {
    const data = await api.getOrders();
    if (requestId !== account.requestId) return;
    account.orders = data.orders || [];
  } catch (error) {
    if (requestId !== account.requestId) return;
    if (error.status === 401) {
      setUser(null);
      closeModal('accountModal');
      openAuth();
      return;
    }
    account.error = error.message;
  } finally {
    if (requestId === account.requestId) {
      account.loading = false;
      if ($('#accountModal')?.classList.contains('is-open')) render();
      renderPurchases();
    }
  }
}

export async function openAccount() {
  if (!state.user) {
    openAuth();
    return;
  }
  account.orders = [];
  account.error = '';
  openModal('accountModal');
  render();
  await loadOrders();
}

async function logout() {
  if (account.busy) return;
  account.busy = true;
  try {
    await api.logout();
    setUser(null);
    closeModal('accountModal');
    toast('Cerraste sesión. Tu carrito sigue guardado.', 'info');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    account.busy = false;
  }
}

async function saveBirthYear(form) {
  const value = form.birthYear.value.trim();
  const year = Number(value);
  if (!Number.isInteger(year) || year < 1900 || year > new Date().getFullYear() - 13) {
    toast('Ingresa un año de nacimiento válido (mínimo 13 años).', 'error');
    return;
  }

  const button = $('#saveBirthYearBtn');
  if (button) {
    button.disabled = true;
    button.textContent = 'Guardando...';
  }
  try {
    const data = await api.updateBirthYear(year);
    setUser(data.user);
    toast('Año de nacimiento guardado.', 'success');
    render();
  } catch (error) {
    toast(error.message, 'error');
    if (button) {
      button.disabled = false;
      button.textContent = 'Guardar';
    }
  }
}

export function initAccount() {
  document.addEventListener('cs:open-account', () => openAccount());

  const body = $('#accountModalBody');
  if (!body) return;

  document.addEventListener('cs:view', (event) => {
    if (event.detail?.view !== 'purchases') return;
    closeModal('accountModal');
    renderPurchases();
    $('#purchasesTitle')?.focus({ preventScroll: true });
    window.scrollTo({ top: 0 });
    if (state.user) loadOrders();
  });
  subscribe((event) => {
    if (event !== 'user') return;
    account.passwordChallenge = null;
    account.requestId++;
    account.loading = false;
    account.error = '';
    account.orders = [];
    renderPurchases();
    if (!$('#purchasesView')?.hidden && state.user) loadOrders();
  });

  document.addEventListener('click', (event) => {
    if (!event.target.closest('#accountModalBody, #purchasesBody')) return;
    if (event.target.closest('[data-password-code]')) { passwordAction(); return; }
    if (event.target.closest('[data-logout]')) {
      logout();
      return;
    }
    if (event.target.closest('[data-refresh]')) {
      loadOrders();
      return;
    }
    const resume = event.target.closest('[data-resume]');
    if (resume) {
      closeModal('accountModal');
      openCheckoutWithOrder(resume.dataset.resume);
    }
  });

  body.addEventListener('submit', (event) => {
    if (event.target.id === 'passwordSetupForm') { event.preventDefault(); passwordAction(event.target); return; }
    if (event.target.id === 'birthYearForm') {
      event.preventDefault();
      saveBirthYear(event.target);
    }
  });
}
