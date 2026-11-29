function $(selector, root = document) {
  return root.querySelector(selector);
}

function $$(selector, root = document) {
  return [...root.querySelectorAll(selector)];
}

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function money(value) {
  return `S/ ${Number(value || 0).toFixed(2)}`;
}

export function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('es-PE', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

export function formatShortDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('es-PE', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function formatBytes(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return '';
  const kb = num / 1024;
  return kb >= 1024 ? `${(kb / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(kb))} KB`;
}

export function initials(name = '', lastName = '') {
  const parts = `${name} ${lastName}`.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'US';
  return `${parts[0][0] || ''}${parts[1]?.[0] || ''}`.toUpperCase();
}

const STATUS_LABELS = {
  pending: 'Pendiente',
  verifying: 'En verificación',
  paid: 'Pagado',
  expired: 'Vencido',
};

export function createAdminController({
  request,
  upload,
  downloadCsv,
  notify,
  onCatalogMutated,
  onSettingsSaved,
  onAuthError,
}) {
  const state = {
    tab: 'overview',
    overview: null,
    settings: null,
    orders: [],
    products: [],
    files: [],
    covers: [],
    users: [],
    orderFilter: 'all',
    ordersQuery: '',
    expandedOrderLinks: new Set(),
    productsQuery: '',
    productsCategory: 'all',
    productsStatus: 'all',
    usersQuery: '',
    usersFilter: 'all',
    loaded: false,
  };

  let bound = false;

  function switchTab(tab) {
    state.tab = tab;
    $$('#adminTabs .admin-tab').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.tab === tab);
    });
    const panes = {
      overview: '#tabOverview',
      orders: '#tabOrders',
      products: '#tabProducts',
      users: '#tabUsers',
      settings: '#tabSettings',
    };
    for (const [key, sel] of Object.entries(panes)) {
      const el = $(sel);
      if (el) el.hidden = key !== tab;
    }
  }

  async function copyText(text, label = 'Copiado al portapapeles.') {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      notify(label, 'success');
    } catch {
      notify('No se pudo copiar automáticamente.', 'error');
    }
  }

  function renderAlerts() {
    const container = $('#adminAlerts');
    if (!container) return;
    const alerts = state.overview?.alerts || [];
    if (!alerts.length) {
      container.innerHTML = '';
      container.hidden = true;
      return;
    }
    container.hidden = false;
    container.innerHTML = alerts
      .map((alert) => {
        const extraAttr =
          alert.tab === 'products' ? 'data-products-status="missing-file"' : '';
        return `
          <div class="admin-alert is-${esc(alert.level || 'info')}">
            <span>${esc(alert.message)}</span>
            ${
              alert.tab
                ? `<button type="button" class="btn btn-ghost btn-sm" data-goto-tab="${esc(alert.tab)}" ${extraAttr}>Revisar →</button>`
                : ''
            }
          </div>`;
      })
      .join('');
  }

  function renderOverview() {
    const data = state.overview;
    if (!data) return;
    const { stats, system, recentOrders = [], topProducts = [] } = data;

    const badge = $('#verifyingBadge');
    if (badge) {
      if (stats.ordersVerifying > 0) {
        badge.textContent = String(stats.ordersVerifying);
        badge.hidden = false;
      } else {
        badge.hidden = true;
      }
    }

    renderAlerts();

    const statsEl = $('#overviewStats');
    if (statsEl) {
      statsEl.innerHTML = `
        <article class="admin-stat">
          <span>Ingresos pagados</span>
          <strong>${esc(money(stats.revenue))}</strong>
          <small>Últimos 7 días: ${esc(money(stats.revenue7d ?? 0))} · Ticket prom.: ${esc(money(stats.avgTicket ?? 0))}</small>
        </article>
        <article class="admin-stat">
          <span>Pedidos</span>
          <strong>${stats.ordersPaid} / ${stats.ordersTotal}</strong>
          <small>${stats.ordersVerifying} por aprobar · ${stats.ordersToday ?? 0} hoy</small>
        </article>
        <article class="admin-stat">
          <span>Catálogo</span>
          <strong>${stats.productsActive ?? stats.productsTotal} / ${stats.productsTotal}</strong>
          <small>${stats.productsPaused ?? 0} pausados · ${stats.productsMissingFile ?? 0} sin archivo</small>
        </article>
        <article class="admin-stat">
          <span>Usuarios</span>
          <strong>${stats.usersTotal}</strong>
          <small>${stats.buyersTotal ?? 0} con al menos 1 compra</small>
        </article>`;
    }

    const envBadge = $('#envBadge');
    if (envBadge) envBadge.textContent = system.env || 'development';

    const systemInfo = $('#systemInfo');
    if (systemInfo) {
      const rows = [
        ['Tienda', system.storeName],
        ['Modo de correo', system.mailerConfigured ? 'Resend configurado' : `Local (Outbox: ${stats.outboxCount})`],
        ['Aprobación manual', system.requireManualApproval ? 'Activada (requiere aprobar)' : 'Automática'],
        ['Yape receptor', `${system.yape.name} · ${system.yape.phone}`],
        ['Google Sign-In', system.googleEnabled ? 'Configurado' : 'Desactivado'],
        ['Archivos heredados locales', `${stats.filesTotal} archivo(s)`],
      ];
      systemInfo.innerHTML = rows
        .map(
          ([label, value]) => `
            <div class="admin-kv-row">
              <dt>${esc(label)}</dt>
              <dd>${esc(value)}</dd>
            </div>`,
        )
        .join('');
    }

    const quickOutbox = $('#quickOutboxBtn');
    if (quickOutbox) quickOutbox.hidden = !system.devMode;

    const recentEl = $('#recentOrdersList');
    if (recentEl) {
      if (!recentOrders.length) {
        recentEl.innerHTML = '<p class="admin-muted-note" style="margin-top:0;">Todavía no hay pedidos registrados.</p>';
      } else {
        recentEl.innerHTML = recentOrders
          .map((order) => {
            const label = STATUS_LABELS[order.status] || order.status;
            return `
              <div class="admin-recent-row">
                <div class="admin-recent-main">
                  <div class="admin-order-head">
                    <strong class="admin-order-code">${esc(order.code || order.id)}</strong>
                    <span class="status-chip status-${esc(order.status)}">${esc(label)}</span>
                  </div>
                  <span class="admin-recent-sub">${esc(order.user?.name || 'Cliente')} · ${esc(formatDate(order.createdAt))}</span>
                </div>
                <div class="admin-recent-right">
                  <strong>${esc(money(order.total))}</strong>
                  ${
                    order.status === 'verifying'
                      ? `<div class="admin-recent-actions">
                          <button class="btn btn-primary btn-sm" type="button" data-approve="${esc(order.id)}">Aprobar</button>
                          <button class="btn btn-danger btn-sm" type="button" data-reject="${esc(order.id)}">Rechazar</button>
                        </div>`
                      : ''
                  }
                </div>
              </div>`;
          })
          .join('');
      }
    }

    const topEl = $('#topProductsList');
    if (topEl) {
      if (!topProducts.length) {
        topEl.innerHTML = '<p class="admin-muted-note" style="margin-top:0;">No hay productos en el catálogo.</p>';
      } else {
        const hasRealRevenue = topProducts.some((p) => Number(p.revenue) > 0 || Number(p.units) > 0);
        const maxVal = Math.max(
          1,
          ...topProducts.map((p) => (hasRealRevenue ? Number(p.revenue || 0) : Number(p.catalogSales || 0))),
        );
        topEl.innerHTML = topProducts
          .map((item) => {
            const metric = hasRealRevenue ? Number(item.revenue || 0) : Number(item.catalogSales || 0);
            const pct = Math.max(8, Math.round((metric / maxVal) * 100));
            const rightLabel = hasRealRevenue
              ? `${item.units} venta(s) · ${money(item.revenue)}`
              : `${item.catalogSales || 0} ventas (catálogo)`;
            return `
              <div class="admin-top-row">
                <div class="admin-top-head">
                  <strong>${esc(item.name)}</strong>
                  <span>${esc(rightLabel)}</span>
                </div>
                <div class="admin-top-bar"><span class="admin-top-fill" style="width:${pct}%"></span></div>
              </div>`;
          })
          .join('');
      }
    }
  }

  function renderOrders() {
    const orders = state.orders;
    const verifying = orders.filter((o) => o.status === 'verifying').length;
    const paid = orders.filter((o) => o.status === 'paid');
    const revenue = paid.reduce((sum, o) => sum + Number(o.total || 0), 0);

    const statsEl = $('#stats');
    if (statsEl) {
      statsEl.innerHTML = `
        <article class="admin-stat"><span>En verificación</span><strong>${verifying}</strong></article>
        <article class="admin-stat"><span>Pagados</span><strong>${paid.length}</strong></article>
        <article class="admin-stat"><span>Total pedidos</span><strong>${orders.length}</strong></article>
        <article class="admin-stat"><span>Ingresos pagados</span><strong>${esc(money(revenue))}</strong></article>`;
    }

    const counts = {
      all: orders.length,
      verifying,
      paid: paid.length,
      pending: orders.filter((o) => o.status === 'pending').length,
      expired: orders.filter((o) => o.status === 'expired').length,
    };
    const labels = {
      all: 'Todos',
      verifying: 'En verificación',
      paid: 'Pagados',
      pending: 'Pendientes',
      expired: 'Vencidos',
    };

    const filtersEl = $('#filters');
    if (filtersEl) {
      filtersEl.innerHTML = Object.entries(labels)
        .map(
          ([key, label]) => `
            <button type="button" class="admin-filter ${state.orderFilter === key ? 'is-active' : ''}" data-filter="${key}">
              ${esc(label)} (${counts[key] || 0})
            </button>`,
        )
        .join('');
    }

    const q = state.ordersQuery.trim().toLowerCase();
    const visible = orders.filter((order) => {
      if (state.orderFilter !== 'all' && order.status !== state.orderFilter) return false;
      if (!q) return true;
      const haystack = [
        order.code,
        order.id,
        order.operationCode,
        order.user?.name,
        order.user?.email,
        ...(order.items || []).map((i) => i.name),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });

    const list = $('#orders');
    const empty = $('#empty');
    if (!list || !empty) return;

    if (!visible.length) {
      list.innerHTML = '';
      empty.textContent = 'No hay usuarios que coincidan con la búsqueda.';
      empty.hidden = false;
      return;
    }

    empty.hidden = true;
    list.innerHTML = visible
      .map((order) => {
        const statusLabel = STATUS_LABELS[order.status] || order.status;
        const itemsText = (order.items || []).map((i) => `${i.name} (${money(i.price)})`).join(' · ');
        const linksOpen = state.expandedOrderLinks.has(order.id);
        let actions = '<span class="admin-order-date">Sin acciones</span>';

        if (order.status === 'verifying') {
          actions = `
            <div class="admin-order-btn-group">
              <button class="btn btn-primary btn-sm" type="button" data-approve="${esc(order.id)}">Aprobar</button>
              <button class="btn btn-danger btn-sm" type="button" data-reject="${esc(order.id)}">Rechazar</button>
            </div>`;
        } else if (order.status === 'pending') {
          actions = `
            <div class="admin-order-btn-group">
              <button class="btn btn-primary btn-sm" type="button" data-approve-pending="${esc(order.id)}">Confirmar pago</button>
              <button class="btn btn-danger btn-sm" type="button" data-reject="${esc(order.id)}">Marcar vencido</button>
            </div>`;
        } else if (order.status === 'paid') {
          actions = `
            <div class="admin-order-btn-group">
              <button class="btn btn-ghost btn-sm" type="button" data-toggle-links="${esc(order.id)}">
                ${linksOpen ? 'Ocultar enlaces' : 'Ver enlaces'}
              </button>
              <button class="btn btn-ghost btn-sm" type="button" data-resend-email="${esc(order.id)}">Reenviar correo</button>
            </div>`;
        }

        const linksPanel =
          order.status === 'paid' && linksOpen
            ? `<div class="admin-order-links">
                ${
                  (order.links || []).length
                    ? order.links
                        .map(
                          (link) => `
                        <div class="admin-order-link-row">
                          <div>
                            <strong>${esc(link.name)}</strong>
                            <span>${esc(link.fileLabel || 'Archivo')}</span>
                          </div>
                          <div class="admin-order-link-actions">
                            <button type="button" class="btn btn-ghost btn-sm" data-copy="${esc(link.downloadUrl)}" data-copy-label="Enlace de descarga copiado.">Copiar link</button>
                            <a class="btn btn-ghost btn-sm" href="${esc(link.downloadUrl)}" target="_blank" rel="noopener">Descargar</a>
                            ${
                              link.tutorialUrl
                                ? `<a class="btn btn-ghost btn-sm" href="${esc(link.tutorialUrl)}" target="_blank" rel="noopener">Video ↗</a>`
                                : ''
                            }
                          </div>
                        </div>`,
                        )
                        .join('')
                    : '<p class="admin-muted-note" style="margin:0;">Sin enlaces generados.</p>'
                }
              </div>`
            : '';

        return `
          <article class="admin-order">
            <div class="admin-order-main">
              <div class="admin-order-head">
                <strong class="admin-order-code" title="ID: ${esc(order.id)}">${esc(order.code || order.id)}</strong>
                <span class="status-chip status-${esc(order.status)}">${esc(statusLabel)}</span>
                <span class="admin-order-date">${esc(formatDate(order.createdAt))}</span>
              </div>
              <div class="admin-order-customer">
                ${esc(order.user?.name || 'Cliente')}
                <span class="admin-order-email">${esc(order.user?.email || '')}</span>
              </div>
              <p class="admin-order-items">${esc(itemsText)}</p>
            </div>
            <div class="admin-order-meta">
              <strong>${esc(money(order.total))}</strong>
              <span>
                ${
                  order.operationCode
                    ? `Operación <span class="operation">${esc(order.operationCode)}</span> <button type="button" class="admin-copy-btn" data-copy="${esc(order.operationCode)}" data-copy-label="Código de operación copiado." title="Copiar código">Copiar</button>`
                    : 'Sin código de operación'
                }
              </span>
              ${order.paidAt ? `<span>Pagado: ${esc(formatDate(order.paidAt))}</span>` : ''}
            </div>
            <div class="admin-order-actions">
                  ${order.hasReceipt ? `<button class="btn btn-ghost btn-sm" type="button" data-receipt-order="${esc(order.id)}">Ver comprobante</button>` : ''}${actions}</div>
            ${linksPanel}
          </article>`;
      })
      .join('');
  }

  function renderProducts() {
    const categories = [...new Set(state.products.map((p) => p.category).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b),
    );

    const catSelect = $('#productsCategoryFilter');
    if (catSelect) {
      const current = state.productsCategory;
      catSelect.innerHTML = [
        '<option value="all">Todas las categorías</option>',
        ...categories.map((cat) => `<option value="${esc(cat)}">${esc(cat)}</option>`),
      ].join('');
      catSelect.value = categories.includes(current) ? current : 'all';
      if (catSelect.value !== state.productsCategory) state.productsCategory = catSelect.value;
    }

    const statusSelect = $('#productsStatusFilter');
    if (statusSelect && statusSelect.value !== state.productsStatus) {
      statusSelect.value = state.productsStatus;
    }

    const filesList = $('#availableFilesList');
    if (filesList) {
      filesList.innerHTML = state.files.map((f) => `<option value="${esc(f.name)}"></option>`).join('');
    }
    const catsList = $('#availableCategoriesList');
    if (catsList) {
      catsList.innerHTML = categories.map((c) => `<option value="${esc(c)}"></option>`).join('');
    }

    const q = state.productsQuery.trim().toLowerCase();
    const visible = state.products.filter((product) => {
      const isActive = product.active !== false;
      if (state.productsCategory !== 'all' && product.category !== state.productsCategory) return false;
      if (state.productsStatus === 'active' && !isActive) return false;
      if (state.productsStatus === 'paused' && isActive) return false;
      if (state.productsStatus === 'missing-file' && product.fileExists) return false;
      if (!q) return true;
      return `${product.name} ${product.category} ${product.id} ${product.fileName || ''}`.toLowerCase().includes(q);
    });

    const list = $('#productsList');
    const empty = $('#productsEmpty');
    if (!list || !empty) return;

    if (!visible.length) {
      list.innerHTML = '';
      empty.hidden = false;
      return;
    }

    empty.hidden = true;
    list.innerHTML = visible
      .map((product) => {
        const isActive = product.active !== false;
        const sizeText = product.fileSize ? ` · ${formatBytes(product.fileSize)}` : '';
        return `
          <article class="admin-product-card ${isActive ? '' : 'is-paused'}">
            <img class="admin-product-cover" src="${esc(product.cover || '/assets/covers/freelance-os.svg')}" alt="">
            <div class="admin-product-body">
              <div class="admin-product-head">
                <div>
                  <h3>${esc(product.name)}</h3>
                  <div class="admin-product-badges">
                    <span class="admin-status-pill ${isActive ? 'is-active' : 'is-paused'}">${isActive ? 'Activo' : 'Pausado'}</span>
                    ${product.badge ? `<span class="admin-pill">${esc(product.badge)}</span>` : ''}
                  </div>
                </div>
                <div class="admin-product-price-wrap">
                  <span class="admin-product-price">${esc(money(product.price))}</span>
                  ${product.compareAt ? `<s class="admin-product-compare">${esc(money(product.compareAt))}</s>` : ''}
                </div>
              </div>
              <div class="admin-product-meta">
                <span>${esc(product.category)}</span>
                <span>·</span>
                <span>${Number(product.sales || 0)} ventas</span>
                <span>·</span>
                <span class="${product.fileExists ? 'admin-file-ok' : 'admin-file-missing'}">
                  ${product.fileExists ? `✓ ${esc(product.fileName)}${esc(sizeText)}` : `⚠ Falta ${esc(product.fileName || 'archivo')}`}
                </span>
              </div>
              <div class="admin-product-actions">
                <button class="btn btn-ghost btn-sm" type="button" data-edit-product="${esc(product.id)}">Editar</button>
                <button class="btn btn-ghost btn-sm" type="button" data-toggle-product="${esc(product.id)}">
                  ${isActive ? 'Pausar' : 'Activar'}
                </button>
                <button class="btn btn-ghost btn-sm" type="button" data-duplicate-product="${esc(product.id)}">Duplicar</button>
                <button class="btn btn-danger btn-sm" type="button" data-delete-product="${esc(product.id)}">Eliminar</button>
              </div>
            </div>
          </article>`;
      })
      .join('');
  }

  function renderUsers() {
    const q = state.usersQuery.trim().toLowerCase();
    const visible = state.users.filter((user) => {
      if (state.usersFilter === 'admins' && !user.isAdmin) return false;
      if (state.usersFilter === 'buyers' && !(user.paidOrdersCount > 0)) return false;
      if (state.usersFilter === 'google' && user.provider !== 'google') return false;
      if (state.usersFilter === 'email' && user.provider === 'google') return false;
      if (!q) return true;
      return `${user.fullName} ${user.email}`.toLowerCase().includes(q);
    });

    const countLabel = $('#usersCountLabel');
    if (countLabel) countLabel.textContent = `${visible.length} de ${state.users.length} usuario(s)`;

    const list = $('#usersList');
    const empty = $('#usersEmpty');
    if (!list || !empty) return;

    if (!visible.length) {
      list.innerHTML = '';
      empty.hidden = false;
      return;
    }

    empty.hidden = true;
    list.innerHTML = visible
      .map(
        (user) => `
        <article class="admin-user-row">
          <div class="admin-user-id">
            <span class="avatar is-initials">${esc(initials(user.name || user.fullName, user.lastName))}</span>
            <div>
              <strong>
                ${esc(user.fullName || 'Usuario')}
                ${user.isAdmin ? '<span class="admin-role-badge">Admin</span>' : ''}
              </strong>
              <span>${esc(user.email)}</span>
              ${user.createdAt ? `<small class="admin-user-date">Registro: ${esc(formatShortDate(user.createdAt))}</small>` : ''}
            </div>
          </div>
          <div class="admin-user-stat">
            <span>Acceso</span>
            <strong>${esc(user.provider === 'google' ? 'Google' : 'Correo')}</strong>
          </div>
          <div class="admin-user-stat">
            <span>Pedidos</span>
            <strong>${user.paidOrdersCount} pagados / ${user.ordersCount}</strong>
          </div>
          <div class="admin-user-stat">
            <span>Total gastado</span>
            <strong>${esc(money(user.totalSpent))}</strong>
          </div>
          <div class="admin-user-actions">
            <button class="btn btn-ghost btn-sm" type="button" data-user-orders="${esc(user.email)}">Ver pedidos</button>
            <button class="btn btn-ghost btn-sm" type="button" data-toggle-role="${esc(user.id)}" data-next-role="${user.isAdmin ? 'customer' : 'admin'}">
              ${user.isAdmin ? 'Quitar admin' : 'Hacer admin'}
            </button>
          </div>
        </article>`,
      )
      .join('');
  }

  function updateYapePreview(path) {
    const img = $('#yapeQrPreviewImg');
    const empty = $('#yapeQrPreviewEmpty');
    const clean = String(path || '').trim();
    if (!img || !empty) return;
    if (clean) {
      img.src = clean;
      img.hidden = false;
      empty.hidden = true;
    } else {
      img.removeAttribute('src');
      img.hidden = true;
      empty.hidden = false;
    }
  }

  function updateFeaturedCount() {
    const label = $('#featuredCountLabel');
    if (!label) return;
    const count = $$('#featuredPicker input[name="featuredIds"]:checked').length;
    $$('#featuredPicker input[name="featuredIds"]').forEach((input) => { input.disabled = count >= 6 && !input.checked; });
    label.textContent = `${count} / 6 seleccionados (todos se muestran en la portada)`;
  }

  function renderSettings() {
    const s = state.settings;
    if (!s) return;
    if ($('#setYapeName')) $('#setYapeName').value = s.yapeName || '';
    if ($('#setYapePhone')) $('#setYapePhone').value = s.yapePhone || '';
    if ($('#setYapeQr')) $('#setYapeQr').value = s.yapeQrImage || '';
    if ($('#setStoreName')) $('#setStoreName').value = s.storeName || '';
    if ($('#setSupportEmail')) $('#setSupportEmail').value = s.supportEmail || '';
    if ($('#setManualApproval')) $('#setManualApproval').checked = Boolean(s.requireManualApproval);

    updateYapePreview(s.yapeQrImage || '');

    const featured = new Set(s.featuredIds || []);
    const picker = $('#featuredPicker');
    if (picker) {
      picker.innerHTML = state.products
        .map(
          (product) => `
          <label class="admin-featured-item">
            <input type="checkbox" name="featuredIds" value="${esc(product.id)}" ${featured.has(product.id) ? 'checked' : ''}>
            <div>
              <strong>${esc(product.name)} ${product.active === false ? '(Pausado)' : ''}</strong>
              <span>${esc(product.category)} · ${esc(money(product.price))}</span>
            </div>
          </label>`,
        )
        .join('');
    }
    updateFeaturedCount();
  }

  const editor = {
    isOpen: false,
    isSaving: false,
    initialSnapshot: '',
    originalCover: '/assets/covers/freelance-os.svg',
    originalCoverPath: '',
    pendingCoverFile: null,
    pendingCoverObjectUrl: '',
    previouslyFocused: null,
  };

  const COVER_ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
  const COVER_ALLOWED_EXT = /\.(jpe?g|png|webp)$/i;
  const COVER_MAX_BYTES = 5 * 1024 * 1024;

  function setFieldError(fieldId, message = '') {
    const input = $(`#${fieldId}`);
    const errEl = $(`#err-${fieldId}`);
    if (input) {
      if (message) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
    if (errEl) {
      errEl.textContent = message;
      errEl.hidden = !message;
    }
  }

  function clearAllFieldErrors() {
    for (const id of ['prodName', 'prodCategory', 'prodPrice', 'prodCompareAt', 'prodYoutubeUrl', 'prodCover']) {
      setFieldError(id, '');
    }
    const dropzone = $('#prodCoverDropzone');
    if (dropzone) dropzone.removeAttribute('aria-invalid');
    const formErr = $('#prodFormError');
    if (formErr) {
      formErr.textContent = '';
      formErr.hidden = true;
    }
  }

  function readEditorSnapshot() {
    return JSON.stringify({
      name: $('#prodName')?.value.trim() || '',
      category: $('#prodCategory')?.value.trim() || '',
      tagline: $('#prodTagline')?.value.trim() || '',
      description: $('#prodDescription')?.value.trim() || '',
      includes: $('#prodIncludes')?.value.trim() || '',
      price: $('#prodPrice')?.value.trim() || '',
      compareAt: $('#prodCompareAt')?.value.trim() || '',
      fileName: $('#prodFileName')?.value.trim() || '',
      fileType: $('#prodFileType')?.value.trim() || '',
      youtubeUrl: $('#prodYoutubeUrl')?.value.trim() || '',
      cover: $('#prodCover')?.value.trim() || '',
      coverPath: $('#prodCoverPath')?.value.trim() || '',
      accent: $('#prodAccent')?.value || '#8b5cf6',
      badge: $('#prodBadge')?.value.trim() || '',
      active: $('#prodActive') ? $('#prodActive').checked : true,
      hasPendingCover: Boolean(editor.pendingCoverFile),
      pendingCoverName: editor.pendingCoverFile?.name || '',
    });
  }

  function isEditorDirty() {
    if (!editor.isOpen) return false;
    return Boolean(editor.pendingCoverFile) || readEditorSnapshot() !== editor.initialSnapshot;
  }

  function syncDirtyIndicator() {
    const hint = $('#prodDirtyHint');
    if (!hint) return;
    const errVisible = !$('#prodFormError')?.hidden;
    hint.hidden = errVisible || !isEditorDirty();
  }

  function revokePendingObjectUrl() {
    if (editor.pendingCoverObjectUrl) {
      URL.revokeObjectURL(editor.pendingCoverObjectUrl);
      editor.pendingCoverObjectUrl = '';
    }
  }

  function coverLabelFromUrl(url) {
    if (!url) return 'Portada predeterminada';
    try {
      const parsed = new URL(url, window.location.origin);
      const parts = parsed.pathname.split('/').filter(Boolean);
      return parts[parts.length - 1] || url;
    } catch {
      return url;
    }
  }

  function renderCoverState() {
    const img = $('#prodCoverPreview');
    const meta = $('#prodCoverMeta');
    const badge = $('#prodCoverBadge');
    const restoreBtn = $('#prodCoverRestoreBtn');
    const currentUrl = $('#prodCover')?.value.trim() || '/assets/covers/freelance-os.svg';

    if (editor.pendingCoverFile && editor.pendingCoverObjectUrl) {
      if (img) img.src = editor.pendingCoverObjectUrl;
      if (meta) {
        meta.textContent = `Nueva imagen: ${editor.pendingCoverFile.name} · ${formatBytes(editor.pendingCoverFile.size)}`;
      }
      if (badge) {
        badge.textContent = 'Lista para subir';
        badge.dataset.state = 'pending';
      }
      if (restoreBtn) restoreBtn.hidden = false;
    } else {
      if (img) img.src = currentUrl;
      if (meta) {
        const isSupabase = currentUrl.includes('/storage/v1/object/public/');
        meta.textContent = isSupabase
          ? `Supabase Storage · ${coverLabelFromUrl(currentUrl)}`
          : `Archivo actual · ${coverLabelFromUrl(currentUrl)}`;
      }
      if (badge) {
        badge.textContent = $('#prodId')?.value ? 'Actual' : 'Predeterminada';
        badge.dataset.state = 'saved';
      }
      if (restoreBtn) restoreBtn.hidden = currentUrl === editor.originalCover;
    }
    syncDirtyIndicator();
  }

  function validateCoverFileClient(file) {
    if (!file) return 'Selecciona una imagen válida.';
    const mimeOk = COVER_ALLOWED_MIME.has(String(file.type || '').toLowerCase());
    const extOk = COVER_ALLOWED_EXT.test(file.name || '');
    if (!mimeOk || !extOk) {
      return 'Formato no permitido. Usa una imagen JPEG, PNG o WebP.';
    }
    if (file.size <= 0) {
      return 'La imagen seleccionada está vacía.';
    }
    if (file.size > COVER_MAX_BYTES) {
      return `La imagen pesa ${formatBytes(file.size)} y supera el máximo permitido de 5 MB.`;
    }
    return '';
  }

  function stageCoverFile(file) {
    if (!file || editor.isSaving) return;
    const problem = validateCoverFileClient(file);
    if (problem) {
      setFieldError('prodCover', problem);
      const dropzone = $('#prodCoverDropzone');
      dropzone?.setAttribute('aria-invalid', 'true');
      dropzone?.focus();
      return;
    }
    setFieldError('prodCover', '');
    $('#prodCoverDropzone')?.removeAttribute('aria-invalid');
    revokePendingObjectUrl();
    editor.pendingCoverFile = file;
    editor.pendingCoverObjectUrl = URL.createObjectURL(file);
    renderCoverState();
  }

  function restoreOriginalCover() {
    revokePendingObjectUrl();
    editor.pendingCoverFile = null;
    if ($('#prodCover')) $('#prodCover').value = editor.originalCover;
    if ($('#prodCoverPath')) $('#prodCoverPath').value = editor.originalCoverPath;
    if ($('#prodCoverUpload')) $('#prodCoverUpload').value = '';
    setFieldError('prodCover', '');
    $('#prodCoverDropzone')?.removeAttribute('aria-invalid');
    renderCoverState();
  }

  function validateProductForm() {
    clearAllFieldErrors();
    let firstInvalid = null;
    const markInvalid = (fieldId, msg, focusTarget = null) => {
      setFieldError(fieldId, msg);
      if (!firstInvalid) firstInvalid = focusTarget || $(`#${fieldId}`);
    };

    const name = $('#prodName')?.value.trim() || '';
    if (!name) markInvalid('prodName', 'El nombre del producto es obligatorio.');

    const category = $('#prodCategory')?.value.trim() || '';
    if (!category) markInvalid('prodCategory', 'La categoría es obligatoria.');

    const rawPrice = $('#prodPrice')?.value.trim() || '';
    const price = Number(rawPrice);
    if (!rawPrice || !Number.isFinite(price) || price <= 0) {
      markInvalid('prodPrice', 'Ingresa un precio válido mayor que 0.');
    }

    const rawCompareAt = $('#prodCompareAt')?.value.trim() || '';
    if (rawCompareAt !== '') {
      const compareAt = Number(rawCompareAt);
      if (!Number.isFinite(compareAt) || compareAt <= 0) {
        markInvalid('prodCompareAt', 'El precio anterior debe ser mayor que 0.');
      } else if (Number.isFinite(price) && price > 0 && compareAt <= price) {
        markInvalid('prodCompareAt', 'Debe ser mayor que el precio actual.');
      }
    }

    const rawYoutube = $('#prodYoutubeUrl')?.value.trim() || '';
    if (rawYoutube) {
      try {
        const parsed = new URL(rawYoutube);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          markInvalid('prodYoutubeUrl', 'La URL debe empezar con https:// o http://.');
        }
      } catch {
        markInvalid('prodYoutubeUrl', 'Ingresa una URL válida (por ejemplo https://www.youtube.com/...).');
      }
    }

    if (editor.pendingCoverFile) {
      const coverProblem = validateCoverFileClient(editor.pendingCoverFile);
      if (coverProblem) {
        const dropzone = $('#prodCoverDropzone');
        dropzone?.setAttribute('aria-invalid', 'true');
        markInvalid('prodCover', coverProblem, dropzone);
      }
    }

    if (firstInvalid) {
      firstInvalid.focus();
      firstInvalid.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      return false;
    }
    return true;
  }

  function trapEditorFocus(event) {
    const modal = $('#productEditorModal');
    if (!modal || !modal.classList.contains('is-open')) return;
    const focusables = $$(
      'button:not([disabled]), input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      modal,
    ).filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function openProductEditor(product = null) {
    const modal = $('#productEditorModal');
    if (!modal) return;
    editor.previouslyFocused = document.activeElement;
    editor.isSaving = false;
    revokePendingObjectUrl();
    editor.pendingCoverFile = null;
    clearAllFieldErrors();

    const cover = product?.cover || '/assets/covers/freelance-os.svg';
    const coverPath = product?.coverPath || '';
    editor.originalCover = cover;
    editor.originalCoverPath = coverPath;

    $('#prodId').value = product ? product.id : '';
    $('#productEditorTitle').textContent = product ? `Editar: ${product.name}` : 'Nuevo producto';
    if ($('#productEditorSubtitle')) {
      $('#productEditorSubtitle').textContent = product
        ? 'Modifica la información, reemplaza la portada o actualiza la entrega del producto.'
        : 'Completa los datos y sube una portada JPEG, PNG o WebP (máx. 5 MB).';
    }
    $('#prodName').value = product?.name || '';
    $('#prodCategory').value = product?.category || '';
    $('#prodTagline').value = product?.tagline || '';
    $('#prodDescription').value = product?.description || '';
    $('#prodPrice').value = product?.price ?? '';
    $('#prodCompareAt').value = product?.compareAt ?? '';
    $('#prodFileName').value = product?.fileName || '';
    $('#prodFilePath').value = product?.filePath || '';
    $('#prodFileSize').value = product?.fileSize || '';
    $('#prodFileType').value = product?.fileType || 'ZIP';
    $('#prodCover').value = cover;
    if ($('#prodCoverPath')) $('#prodCoverPath').value = coverPath;
    $('#prodAccent').value = product?.accent || '#8b5cf6';
    $('#prodBadge').value = product?.badge || '';
    $('#prodYoutubeUrl').value = product?.tutorialUrl || product?.youtubeUrl || '';
    $('#prodIncludes').value = (product?.includes || []).join('\n');
    if ($('#prodActive')) $('#prodActive').checked = product ? product.active !== false : true;

    const status = $('#prodFileUploadStatus');
    if (status) {
      status.textContent = product
        ? product.fileExists
          ? `Archivo listo para descargar (${formatBytes(product.fileSize) || 'disponible'}).`
          : 'Aún no hay un archivo asociado a este producto.'
        : 'Sube tu archivo a Supabase privado (máximo 50 MB).';
    }
    if ($('#prodFileUpload')) $('#prodFileUpload').value = '';
    if ($('#prodCoverUpload')) $('#prodCoverUpload').value = '';

    const saveBtn = $('#saveProductBtn');
    if (saveBtn) {
      saveBtn.disabled = false;
      saveBtn.textContent = 'Guardar producto';
    }

    editor.isOpen = true;
    renderCoverState();
    editor.initialSnapshot = readEditorSnapshot();
    syncDirtyIndicator();

    modal.classList.add('is-open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.classList.add('no-scroll');
    window.requestAnimationFrame(() => $('#prodName')?.focus());
  }

  function closeProductEditor({ force = false } = {}) {
    const modal = $('#productEditorModal');
    if (!modal || !modal.classList.contains('is-open')) return;
    if (editor.isSaving) return;
    if (!force && isEditorDirty()) {
      const ok = window.confirm('Tienes cambios sin guardar en el producto. ¿Quieres cerrar y descartarlos?');
      if (!ok) return;
    }

    editor.isOpen = false;
    revokePendingObjectUrl();
    editor.pendingCoverFile = null;
    modal.classList.remove('is-open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('no-scroll');
    if (editor.previouslyFocused instanceof HTMLElement) {
      editor.previouslyFocused.focus({ preventScroll: true });
    }
    editor.previouslyFocused = null;
  }

  async function loadAll() {
    state.loaded = false;
    try {
      const [overview, ordersData, productsData, usersData, settingsData] = await Promise.all([
        request('/api/admin/overview'),
        request('/api/admin/orders'),
        request('/api/admin/products'),
        request('/api/admin/users'),
        request('/api/admin/settings'),
      ]);

      state.overview = overview;
      state.orders = ordersData.orders || [];
      state.products = productsData.products || [];
      state.files = productsData.files || [];
      state.covers = productsData.covers || [];
      state.users = usersData.users || [];
      state.settings = settingsData.settings || null;

      renderOverview();
      renderOrders();
      renderProducts();
      renderUsers();
      renderSettings();
      state.loaded = true;
    } catch (error) {
      const empty = $('#usersEmpty');
      if (empty) {
        empty.hidden = false;
        empty.textContent = error.status === 401
          ? 'Tu sesión expiró o no pudo validarse. Cierra sesión y vuelve a iniciar con Google.'
          : 'No se pudo cargar el panel. Pulsa Actualizar para volver a intentarlo.';
      }
      if (error.status === 401) onAuthError?.(error);
      throw error;
    }
  }

  async function handleActionClick(event) {
    const receiptButton = event.target.closest('[data-receipt-order]');
    if (receiptButton) {
      const tab = window.open('about:blank', '_blank');
      if (tab) tab.opener = null;
      try {
        const result = await request('/api/admin/orders/' + encodeURIComponent(receiptButton.dataset.receiptOrder) + '/receipt?json=1');
        if (tab) tab.location.href = result.url;
        else notify('Permite las ventanas emergentes para ver el comprobante.', 'error');
      } catch (error) { if (tab) tab.close(); throw error; }
      return true;
    }
    const copyBtn = event.target.closest('[data-copy]');
    if (copyBtn) {
      await copyText(copyBtn.dataset.copy, copyBtn.dataset.copyLabel || 'Copiado.');
      return true;
    }

    const gotoBtn = event.target.closest('[data-goto-tab]');
    if (gotoBtn) {
      if (gotoBtn.dataset.productsStatus) {
        state.productsStatus = gotoBtn.dataset.productsStatus;
        renderProducts();
      }
      switchTab(gotoBtn.dataset.gotoTab);
      return true;
    }

    const filterBtn = event.target.closest('[data-filter]');
    if (filterBtn) {
      state.orderFilter = filterBtn.dataset.filter;
      renderOrders();
      return true;
    }

    const toggleLinksBtn = event.target.closest('[data-toggle-links]');
    if (toggleLinksBtn) {
      const id = toggleLinksBtn.dataset.toggleLinks;
      if (state.expandedOrderLinks.has(id)) state.expandedOrderLinks.delete(id);
      else state.expandedOrderLinks.add(id);
      renderOrders();
      return true;
    }

    const approveBtn = event.target.closest('[data-approve]');
    if (approveBtn) {
      const orderId = approveBtn.dataset.approve;
      approveBtn.disabled = true;
      approveBtn.textContent = 'Aprobando...';
      try {
        const data = await request(`/api/admin/orders/${encodeURIComponent(orderId)}/approve`, { method: 'POST' });
        const label = data.order?.code || orderId;
        notify(data.emailSent ? `Pedido ${label} aprobado y correo enviado.` : `Pedido ${label} aprobado.`, 'success');
        await loadAll();
        onCatalogMutated?.();
      } catch (error) {
        notify(error.message, 'error');
        approveBtn.disabled = false;
        approveBtn.textContent = 'Aprobar';
      }
      return true;
    }

    const approvePendingBtn = event.target.closest('[data-approve-pending]');
    if (approvePendingBtn) {
      const orderId = approvePendingBtn.dataset.approvePending;
      const opCode = window.prompt(
        'Ingresa el código de operación de Yape (o déjalo vacío para registrar como MANUAL):',
        '',
      );
      if (opCode === null) return true;
      approvePendingBtn.disabled = true;
      approvePendingBtn.textContent = 'Confirmando...';
      try {
        const data = await request(`/api/admin/orders/${encodeURIComponent(orderId)}/approve`, {
          method: 'POST',
          body: { operationCode: opCode.trim() },
        });
        const label = data.order?.code || orderId;
        notify(
          data.emailSent ? `Pedido ${label} confirmado y correo enviado.` : `Pedido ${label} confirmado.`,
          'success',
        );
        await loadAll();
        onCatalogMutated?.();
      } catch (error) {
        notify(error.message, 'error');
        approvePendingBtn.disabled = false;
        approvePendingBtn.textContent = 'Confirmar pago';
      }
      return true;
    }

    const resendBtn = event.target.closest('[data-resend-email]');
    if (resendBtn) {
      const orderId = resendBtn.dataset.resendEmail;
      resendBtn.disabled = true;
      resendBtn.textContent = 'Enviando...';
      try {
        const data = await request(`/api/admin/orders/${encodeURIComponent(orderId)}/resend-email`, { method: 'POST' });
        notify(`Correo de descarga reenviado (${data.order?.code || orderId}).`, 'success');
      } catch (error) {
        notify(error.message, 'error');
      } finally {
        resendBtn.disabled = false;
        resendBtn.textContent = 'Reenviar correo';
      }
      return true;
    }

    const rejectBtn = event.target.closest('[data-reject]');
    if (rejectBtn) {
      const orderId = rejectBtn.dataset.reject;
      rejectBtn.disabled = true;
      try {
        await request(`/api/admin/orders/${encodeURIComponent(orderId)}/reject`, { method: 'POST' });
        notify('Pedido marcado como vencido.', 'info');
        await loadAll();
      } catch (error) {
        notify(error.message, 'error');
        rejectBtn.disabled = false;
      }
      return true;
    }

    const editBtn = event.target.closest('[data-edit-product]');
    if (editBtn) {
      const product = state.products.find((p) => p.id === editBtn.dataset.editProduct);
      if (product) openProductEditor(product);
      return true;
    }

    const toggleProdBtn = event.target.closest('[data-toggle-product]');
    if (toggleProdBtn) {
      const id = toggleProdBtn.dataset.toggleProduct;
      const product = state.products.find((p) => p.id === id);
      if (!product) return true;
      const nextActive = product.active === false;
      toggleProdBtn.disabled = true;
      try {
        await request(`/api/admin/products/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          body: { active: nextActive },
        });
        notify(nextActive ? 'Producto activado en la tienda.' : 'Producto pausado.', 'success');
        await loadAll();
        onCatalogMutated?.();
      } catch (error) {
        notify(error.message, 'error');
        toggleProdBtn.disabled = false;
      }
      return true;
    }

    const dupBtn = event.target.closest('[data-duplicate-product]');
    if (dupBtn) {
      const id = dupBtn.dataset.duplicateProduct;
      dupBtn.disabled = true;
      try {
        const data = await request(`/api/admin/products/${encodeURIComponent(id)}/duplicate`, { method: 'POST' });
        notify(`Producto duplicado como "${data.product?.name || 'copia'}" (pausado).`, 'success');
        await loadAll();
        onCatalogMutated?.();
      } catch (error) {
        notify(error.message, 'error');
        dupBtn.disabled = false;
      }
      return true;
    }

    const deleteBtn = event.target.closest('[data-delete-product]');
    if (deleteBtn) {
      const id = deleteBtn.dataset.deleteProduct;
      const product = state.products.find((p) => p.id === id);
      if (!window.confirm(`¿Eliminar el producto "${product?.name || id}" del catálogo?`)) return true;
      deleteBtn.disabled = true;
      try {
        await request(`/api/admin/products/${encodeURIComponent(id)}`, { method: 'DELETE' });
        notify('Producto eliminado del catálogo.', 'success');
        await loadAll();
        onCatalogMutated?.();
      } catch (error) {
        notify(error.message, 'error');
        deleteBtn.disabled = false;
      }
      return true;
    }

    const userOrdersBtn = event.target.closest('[data-user-orders]');
    if (userOrdersBtn) {
      const email = userOrdersBtn.dataset.userOrders || '';
      state.orderFilter = 'all';
      state.ordersQuery = email;
      if ($('#ordersSearch')) $('#ordersSearch').value = email;
      renderOrders();
      switchTab('orders');
      return true;
    }

    const roleBtn = event.target.closest('[data-toggle-role]');
    if (roleBtn) {
      const userId = roleBtn.dataset.toggleRole;
      const nextRole = roleBtn.dataset.nextRole;
      const user = state.users.find((u) => u.id === userId);
      const actionLabel = nextRole === 'admin' ? 'dar permisos de administrador a' : 'quitar permisos de administrador a';
      if (!window.confirm(`¿Seguro que deseas ${actionLabel} ${user?.email || 'este usuario'}?`)) return true;
      roleBtn.disabled = true;
      try {
        await request(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
          method: 'PATCH',
          body: { role: nextRole },
        });
        notify(
          nextRole === 'admin' ? 'Usuario promovido a administrador.' : 'Permisos de administrador removidos.',
          'success',
        );
        await loadAll();
      } catch (error) {
        notify(error.message, 'error');
        roleBtn.disabled = false;
      }
      return true;
    }

    return false;
  }

  function bindEvents(rootEl) {
    if (bound || !rootEl) return;
    $('#prodFileName')?.addEventListener('input', () => { $('#prodFilePath').value = ''; $('#prodFileSize').value = ''; });
    bound = true;

    $$('#adminTabs .admin-tab').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    rootEl.addEventListener('click', async (event) => {
      try {
        await handleActionClick(event);
      } catch (error) {
        if (error.status === 401) onAuthError?.(error);
        else notify(error.message, 'error');
      }
    });

    $('#ordersSearch')?.addEventListener('input', (e) => {
      state.ordersQuery = e.target.value;
      renderOrders();
    });

    $('#exportOrdersBtn')?.addEventListener('click', async () => {
      const btn = $('#exportOrdersBtn');
      if (btn) btn.disabled = true;
      try {
        await downloadCsv();
        notify('CSV de pedidos descargado.', 'success');
      } catch (error) {
        notify(error.message, 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    $('#productsSearch')?.addEventListener('input', (e) => {
      state.productsQuery = e.target.value;
      renderProducts();
    });

    $('#productsCategoryFilter')?.addEventListener('change', (e) => {
      state.productsCategory = e.target.value;
      renderProducts();
    });

    $('#productsStatusFilter')?.addEventListener('change', (e) => {
      state.productsStatus = e.target.value;
      renderProducts();
    });

    $('#usersSearch')?.addEventListener('input', (e) => {
      state.usersQuery = e.target.value;
      renderUsers();
    });

    $('#usersFilter')?.addEventListener('change', (e) => {
      state.usersFilter = e.target.value;
      renderUsers();
    });

    $('#newProductBtn')?.addEventListener('click', () => openProductEditor(null));
    $('#closeProductEditor')?.addEventListener('click', () => closeProductEditor());
    $('#cancelProductEditor')?.addEventListener('click', () => closeProductEditor());

    const modal = $('#productEditorModal');
    modal?.addEventListener('click', (event) => {
      if (event.target === modal) closeProductEditor();
    });
    document.addEventListener('keydown', (event) => {
      if (!modal?.classList.contains('is-open')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeProductEditor();
      } else if (event.key === 'Tab') {
        trapEditorFocus(event);
      }
    });

    $('#prodFileUpload')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const status = $('#prodFileUploadStatus');
      if (status) status.textContent = `Subiendo ${file.name}...`;
      try {
        const res = await upload('/api/admin/upload/file', file);
        $('#prodFileName').value = res.fileName;
        $('#prodFilePath').value = res.filePath || '';
        $('#prodFileSize').value = res.fileSize || '';
        if (res.fileType) $('#prodFileType').value = res.fileType;
        state.files = res.files || state.files;
        const filesList = $('#availableFilesList');
        if (filesList) {
          filesList.innerHTML = state.files.map((f) => `<option value="${esc(f.name)}"></option>`).join('');
        }
        if (status) status.textContent = `✓ Subido: ${res.fileName} (${formatBytes(res.size)})`;
        syncDirtyIndicator();
        notify(`Archivo ${res.fileName} subido.`, 'success');
      } catch (error) {
        if (status) status.textContent = `Error: ${error.message}`;
        notify(error.message, 'error');
      } finally {
        e.target.value = '';
      }
    });

    const coverDropzone = $('#prodCoverDropzone');
    const coverInput = $('#prodCoverUpload');

    $('#prodCoverPickBtn')?.addEventListener('click', () => {
      if (!editor.isSaving) coverInput?.click();
    });

    $('#prodCoverRestoreBtn')?.addEventListener('click', () => {
      if (!editor.isSaving) restoreOriginalCover();
    });

    coverDropzone?.addEventListener('click', () => {
      if (!editor.isSaving) coverInput?.click();
    });

    coverDropzone?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        if (!editor.isSaving) coverInput?.click();
      }
    });

    ['dragenter', 'dragover'].forEach((evtName) => {
      coverDropzone?.addEventListener(evtName, (event) => {
        event.preventDefault();
        if (!editor.isSaving) coverDropzone.classList.add('is-dragging');
      });
    });

    ['dragleave', 'drop'].forEach((evtName) => {
      coverDropzone?.addEventListener(evtName, (event) => {
        event.preventDefault();
        coverDropzone.classList.remove('is-dragging');
      });
    });

    coverDropzone?.addEventListener('drop', (event) => {
      const file = event.dataTransfer?.files?.[0];
      if (file) stageCoverFile(file);
    });

    coverInput?.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) stageCoverFile(file);
      e.target.value = '';
    });

    const editorForm = $('#productEditorForm');
    editorForm?.addEventListener('input', (event) => {
      const targetId = event.target?.id;
      if (targetId && ['prodName', 'prodCategory', 'prodPrice', 'prodCompareAt', 'prodYoutubeUrl'].includes(targetId)) {
        setFieldError(targetId, '');
      }
      syncDirtyIndicator();
    });
    editorForm?.addEventListener('change', () => syncDirtyIndicator());

    editorForm?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (editor.isSaving) return;
      if (!validateProductForm()) return;

      const errorBox = $('#prodFormError');
      errorBox.hidden = true;
      const saveBtn = $('#saveProductBtn');
      const cancelBtn = $('#cancelProductEditor');
      editor.isSaving = true;
      saveBtn.disabled = true;
      if (cancelBtn) cancelBtn.disabled = true;

      const id = $('#prodId').value.trim();
      const tutorialUrl = $('#prodYoutubeUrl').value.trim();
      let uploadedCover = null;

      try {
        let coverUrl = $('#prodCover').value.trim();
        let coverPath = $('#prodCoverPath')?.value.trim() || null;

        if (editor.pendingCoverFile) {
          saveBtn.textContent = 'Subiendo portada...';
          uploadedCover = await upload('/api/admin/upload/cover', editor.pendingCoverFile);
          coverUrl = uploadedCover.url;
          coverPath = uploadedCover.path;
        }

        saveBtn.textContent = 'Guardando producto...';
        const payload = {
          name: $('#prodName').value.trim(),
          category: $('#prodCategory').value.trim(),
          tagline: $('#prodTagline').value.trim(),
          description: $('#prodDescription').value.trim(),
          price: $('#prodPrice').value,
          compareAt: $('#prodCompareAt').value,
          fileName: $('#prodFileName').value.trim(),
          filePath: $('#prodFilePath').value || null,
          fileSize: Number($('#prodFileSize').value) || null,
          fileType: $('#prodFileType').value.trim(),
          cover: coverUrl,
          coverPath,
          accent: $('#prodAccent').value,
          badge: $('#prodBadge').value.trim(),
          tutorialUrl,
          youtubeUrl: tutorialUrl,
          includes: $('#prodIncludes').value,
          active: $('#prodActive') ? $('#prodActive').checked : true,
        };

        if (id) {
          await request(`/api/admin/products/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload });
          notify('Producto actualizado.', 'success');
        } else {
          await request('/api/admin/products', { method: 'POST', body: payload });
          notify('Producto creado en el catálogo.', 'success');
        }

        editor.isSaving = false;
        closeProductEditor({ force: true });
        await loadAll();
        onCatalogMutated?.();
      } catch (error) {
        if (uploadedCover?.path) {
          await request('/api/admin/upload/cover', {
            method: 'DELETE',
            body: { path: uploadedCover.path },
          }).catch(() => {});
        }
        errorBox.textContent = error.message || 'No se pudo guardar el producto.';
        errorBox.hidden = false;
        syncDirtyIndicator();
        notify(error.message || 'No se pudo guardar el producto.', 'error');
      } finally {
        editor.isSaving = false;
        saveBtn.disabled = false;
        saveBtn.textContent = 'Guardar producto';
        if (cancelBtn) cancelBtn.disabled = false;
      }
    });

    $('#setYapeQr')?.addEventListener('input', (e) => {
      updateYapePreview(e.target.value);
    });

    $('#yapeQrUpload')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const res = await upload('/api/admin/upload/yape-qr', file);
        $('#setYapeQr').value = res.path;
        updateYapePreview(res.path);
        notify('Imagen de QR subida. Guarda la configuración para aplicarla.', 'success');
      } catch (error) {
        notify(error.message, 'error');
      } finally {
        e.target.value = '';
      }
    });

    $('#clearYapeQrBtn')?.addEventListener('click', () => {
      if ($('#setYapeQr')) $('#setYapeQr').value = '';
      updateYapePreview('');
    });

    $('#featuredPicker')?.addEventListener('change', () => {
      updateFeaturedCount();
    });

    $('#settingsForm')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const btn = $('#saveSettingsBtn');
      btn.disabled = true;
      const featuredIds = $$('#featuredPicker input[name="featuredIds"]:checked').map((input) => input.value);

      try {
        const res = await request('/api/admin/settings', {
          method: 'PATCH',
          body: {
            yapeName: $('#setYapeName').value.trim(),
            yapePhone: $('#setYapePhone').value.trim(),
            yapeQrImage: $('#setYapeQr').value.trim(),
            storeName: $('#setStoreName').value.trim(),
            supportEmail: $('#setSupportEmail').value.trim(),
            requireManualApproval: $('#setManualApproval').checked,
            featuredIds,
          },
        });
        notify('Configuración de Yape, tienda y destacados guardada.', 'success');
        await loadAll();
        await onSettingsSaved?.(res.settings);
      } catch (error) {
        notify(error.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });
  }

  return {
    state,
    bindEvents,
    loadAll,
    switchTab,
    reset() {
      state.loaded = false;
      state.overview = null;
      state.orders = [];
      state.products = [];
      state.users = [];
      state.expandedOrderLinks.clear();
    },
  };
}
