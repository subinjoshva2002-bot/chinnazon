/* ==========================================================================
   Chinnazon Dynamic E-Commerce Frontend Logic
   Supports Live PowerShell REST API (/api/*) + Offline LocalStorage Fallback
   ========================================================================== */

'use strict';

const state = {
  user: null,
  token: null,
  apiOnline: false,
  products: [],
  cart: [],
  auditLogs: [],
  usersList: [],
  filterScope: 'all', // 'all' | 'Sports' | 'Digital' | 'user-launched' | 'my-listings'
  searchQuery: '',
  searchCategory: 'all',
  sortBy: 'featured',
  adminFilter: 'all',
  adminConsoleOpen: false
};

const STORAGE_KEYS = {
  TOKEN: 'chz_token',
  USER: 'chz_user',
  CART: 'chz_cart',
  OFFLINE_DB: 'chz_offline_db_v1'
};

document.addEventListener('DOMContentLoaded', async () => {
  restoreSessionAndCart();
  await detectBackendAndLoad();
  bindUIEvents();
  renderAll();
});

/* ==========================================================================
   Backend Connectivity & Data Persistence
   ========================================================================== */

function restoreSessionAndCart() {
  try {
    state.token = localStorage.getItem(STORAGE_KEYS.TOKEN);
    const savedUser = localStorage.getItem(STORAGE_KEYS.USER);
    state.user = savedUser ? JSON.parse(savedUser) : null;
    const savedCart = localStorage.getItem(STORAGE_KEYS.CART);
    state.cart = savedCart ? JSON.parse(savedCart) : [];
  } catch {
    state.user = null;
    state.token = null;
    state.cart = [];
  }
}

function saveSession(token, user) {
  state.token = token;
  state.user = user;
  if (token && user) {
    localStorage.setItem(STORAGE_KEYS.TOKEN, token);
    localStorage.setItem(STORAGE_KEYS.USER, JSON.stringify(user));
  } else {
    localStorage.removeItem(STORAGE_KEYS.TOKEN);
    localStorage.removeItem(STORAGE_KEYS.USER);
  }
}

function saveCart() {
  localStorage.setItem(STORAGE_KEYS.CART, JSON.stringify(state.cart));
}

async function apiFetch(url, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (state.token) {
    headers['X-Auth-Token'] = state.token;
  }
  const resp = await fetch(url, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `Request failed (${resp.status})`);
  }
  return data;
}

async function detectBackendAndLoad() {
  const statusText = document.getElementById('apiStatusText');
  try {
    await apiFetch('/api/health');
    state.apiOnline = true;
    if (statusText) statusText.textContent = 'Live API • DB Synced';
    await refreshCatalog();
    if (state.user?.role === 'admin') {
      await refreshAdminData();
    }
  } catch {
    state.apiOnline = false;
    if (statusText) statusText.textContent = 'Offline Local Mode';
    await loadOfflineSeed();
  }
}

async function loadOfflineSeed() {
  let db = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.OFFLINE_DB);
    if (raw) db = JSON.parse(raw);
  } catch {
    db = null;
  }
  if (!db) {
    try {
      const resp = await fetch('data/db.json');
      db = await resp.json();
    } catch {
      db = { users: [], products: [], orders: [], auditLogs: [] };
    }
    localStorage.setItem(STORAGE_KEYS.OFFLINE_DB, JSON.stringify(db));
  }
  state.products = db.products || [];
  state.auditLogs = db.auditLogs || [];
  state.usersList = (db.users || []).map(({ password, ...u }) => u);
}

function toArray(val) {
  if (Array.isArray(val)) return val;
  return val ? [val] : [];
}

async function refreshCatalog() {
  if (state.apiOnline) {
    const data = await apiFetch('/api/products');
    state.products = toArray(data.products);
  } else {
    const db = JSON.parse(localStorage.getItem(STORAGE_KEYS.OFFLINE_DB) || '{}');
    state.products = toArray(db.products).filter((p) => {
      if (state.user?.role === 'admin') return true;
      if (state.user && p.ownerEmail === state.user.email) return true;
      return p.auditStatus !== 'Rejected';
    });
  }
}

async function refreshAdminData() {
  if (state.user?.role !== 'admin') return;
  if (state.apiOnline) {
    const [logsRes, usersRes] = await Promise.all([apiFetch('/api/audit-logs'), apiFetch('/api/users')]);
    state.auditLogs = toArray(logsRes.auditLogs);
    state.usersList = toArray(usersRes.users);
  } else {
    const db = JSON.parse(localStorage.getItem(STORAGE_KEYS.OFFLINE_DB) || '{}');
    state.auditLogs = toArray(db.auditLogs);
    state.usersList = toArray(db.users).map(({ password, ...u }) => u);
  }
}

/* ==========================================================================
   Event Bindings
   ========================================================================== */

function bindUIEvents() {
  // Search bar
  const searchForm = document.getElementById('searchForm');
  const searchInput = document.getElementById('searchInput');
  const searchCat = document.getElementById('searchCategorySelect');

  if (searchForm) {
    searchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      state.searchQuery = searchInput.value.trim();
      state.searchCategory = searchCat.value;
      renderProducts();
    });
  }
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      state.searchQuery = searchInput.value.trim();
      renderProducts();
    });
  }
  if (searchCat) {
    searchCat.addEventListener('change', () => {
      state.searchCategory = searchCat.value;
      renderProducts();
    });
  }

  // Sub-nav quick type buttons
  document.querySelectorAll('[data-quick-type]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-quick-type]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.filterScope = btn.getAttribute('data-quick-type');
      syncFilterPills();
      renderProducts();
    });
  });

  // Catalog filter pills
  document.querySelectorAll('.filter-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      state.filterScope = pill.getAttribute('data-filter-scope');
      syncFilterPills();
      renderProducts();
    });
  });

  // Sort select
  const sortSelect = document.getElementById('sortSelect');
  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      state.sortBy = sortSelect.value;
      renderProducts();
    });
  }

  // Reset filters
  document.getElementById('resetFiltersBtn')?.addEventListener('click', () => {
    state.filterScope = 'all';
    state.searchQuery = '';
    state.searchCategory = 'all';
    if (searchInput) searchInput.value = '';
    if (searchCat) searchCat.value = 'all';
    syncFilterPills();
    renderProducts();
  });

  // Hero buttons
  document.getElementById('heroShopSports')?.addEventListener('click', () => {
    state.filterScope = 'Sports';
    syncFilterPills();
    renderProducts();
    document.getElementById('productGrid')?.scrollIntoView({ behavior: 'smooth' });
  });
  document.getElementById('heroShopDigital')?.addEventListener('click', () => {
    state.filterScope = 'Digital';
    syncFilterPills();
    renderProducts();
    document.getElementById('productGrid')?.scrollIntoView({ behavior: 'smooth' });
  });
  document.getElementById('heroSellBtn')?.addEventListener('click', openLaunchModal);
  document.getElementById('openLaunchBtn')?.addEventListener('click', openLaunchModal);
  document.getElementById('adminNewProductBtn')?.addEventListener('click', openLaunchModal);

  // My Launched Items button
  document.getElementById('myListingsBtn')?.addEventListener('click', () => {
    if (!state.user) {
      showToast('Please sign in first to view your launched products.');
      bootstrap.Modal.getOrCreateInstance(document.getElementById('authModal')).show();
      return;
    }
    state.filterScope = 'my-listings';
    syncFilterPills();
    renderProducts();
    document.getElementById('productGrid')?.scrollIntoView({ behavior: 'smooth' });
  });

  // Demo quick login buttons
  document.getElementById('fillUserDemoBtn')?.addEventListener('click', () => {
    document.getElementById('loginEmail').value = 'user@chinnazon.com';
    document.getElementById('loginPassword').value = 'user123';
  });
  document.getElementById('fillAdminDemoBtn')?.addEventListener('click', () => {
    document.getElementById('loginEmail').value = 'admin@chinnazon.com';
    document.getElementById('loginPassword').value = 'admin123';
  });

  document.getElementById('quickDemoUserBtn')?.addEventListener('click', () => loginWithCredentials('user@chinnazon.com', 'user123'));
  document.getElementById('quickDemoAdminBtn')?.addEventListener('click', () => loginWithCredentials('admin@chinnazon.com', 'admin123'));

  // Auth forms
  document.getElementById('loginForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.getElementById('loginEmail').value.trim();
    const password = document.getElementById('loginPassword').value;
    await loginWithCredentials(email, password, true);
  });

  document.getElementById('registerForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = document.getElementById('registerError');
    errEl.classList.add('d-none');
    const name = document.getElementById('regName').value.trim();
    const email = document.getElementById('regEmail').value.trim();
    const password = document.getElementById('regPassword').value;

    try {
      let res;
      if (state.apiOnline) {
        res = await apiFetch('/api/register', {
          method: 'POST',
          body: JSON.stringify({ name, email, password })
        });
      } else {
        const db = JSON.parse(localStorage.getItem(STORAGE_KEYS.OFFLINE_DB) || '{}');
        if ((db.users || []).some((u) => u.email.toLowerCase() === email.toLowerCase())) {
          throw new Error('An account with this email already exists.');
        }
        const newUser = {
          id: 'u-' + Date.now(),
          name,
          email: email.toLowerCase(),
          password,
          role: 'user',
          joinedAt: new Date().toISOString()
        };
        db.users.push(newUser);
        localStorage.setItem(STORAGE_KEYS.OFFLINE_DB, JSON.stringify(db));
        res = { token: 'offline-' + Date.now(), user: { id: newUser.id, name: newUser.name, email: newUser.email, role: 'user' } };
      }
      saveSession(res.token, res.user);
      bootstrap.Modal.getOrCreateInstance(document.getElementById('authModal')).hide();
      await refreshCatalog();
      renderAll();
      showToast(`Welcome to Chinnazon, ${res.user.name}!`);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove('d-none');
    }
  });

  // Logout
  document.getElementById('logoutBtn')?.addEventListener('click', async () => {
    saveSession(null, null);
    state.adminConsoleOpen = false;
    state.filterScope = 'all';
    await refreshCatalog();
    renderAll();
    showToast('Signed out cleanly.');
  });

  // Admin Console toggle (strictly gated)
  document.getElementById('toggleAdminConsoleBtn')?.addEventListener('click', async () => {
    if (!state.user || state.user.role !== 'admin') {
      showToast('Access Control: Sign in as Admin (admin@chinnazon.com) to audit & edit products.');
      document.getElementById('loginEmail').value = 'admin@chinnazon.com';
      document.getElementById('loginPassword').value = 'admin123';
      bootstrap.Modal.getOrCreateInstance(document.getElementById('authModal')).show();
      return;
    }
    state.adminConsoleOpen = !state.adminConsoleOpen;
    if (state.adminConsoleOpen) {
      await refreshCatalog();
      await refreshAdminData();
    }
    renderAdminConsole();
    if (state.adminConsoleOpen) {
      document.getElementById('adminPanelSection')?.scrollIntoView({ behavior: 'smooth' });
    }
  });

  document.getElementById('closeAdminConsoleBtn')?.addEventListener('click', () => {
    state.adminConsoleOpen = false;
    renderAdminConsole();
  });

  // Admin table filter buttons
  document.querySelectorAll('.admin-filter-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.admin-filter-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.adminFilter = btn.getAttribute('data-admin-filter');
      renderAdminTable();
    });
  });

  // Product Editor type toggle (Stock vs Digital Format)
  document.getElementById('editProdType')?.addEventListener('change', (e) => {
    toggleEditorTypeFields(e.target.value);
  });

  // Save Launch / Edit Product Form
  document.getElementById('productEditorForm')?.addEventListener('submit', handleSaveProduct);

  // Orders Modal
  document.getElementById('ordersNavBtn')?.addEventListener('click', openOrdersModal);

  // Cart Checkout
  document.getElementById('checkoutBtn')?.addEventListener('click', handleCheckout);
}

/* ==========================================================================
   Authentication Helpers
   ========================================================================== */

async function loginWithCredentials(email, password, fromModal = false) {
  const errEl = document.getElementById('loginError');
  if (errEl) errEl.classList.add('d-none');

  try {
    let res;
    if (state.apiOnline) {
      res = await apiFetch('/api/login', {
        method: 'POST',
        body: JSON.stringify({ email, password })
      });
    } else {
      const db = JSON.parse(localStorage.getItem(STORAGE_KEYS.OFFLINE_DB) || '{}');
      const found = (db.users || []).find(
        (u) => u.email.toLowerCase() === email.toLowerCase() && u.password === password
      );
      if (!found) throw new Error('Invalid email or password.');
      res = {
        token: 'offline-' + Date.now(),
        user: { id: found.id, name: found.name, email: found.email, role: found.role }
      };
    }

    saveSession(res.token, res.user);
    if (fromModal) {
      bootstrap.Modal.getOrCreateInstance(document.getElementById('authModal')).hide();
    }
    state.adminConsoleOpen = res.user.role === 'admin';
    await refreshCatalog();
    if (res.user.role === 'admin') {
      await refreshAdminData();
    }
    renderAll();
    showToast(`Signed in as ${res.user.name} (${res.user.role.toUpperCase()})`);
  } catch (err) {
    if (fromModal && errEl) {
      errEl.textContent = err.message;
      errEl.classList.remove('d-none');
    } else {
      showToast(err.message);
    }
  }
}

/* ==========================================================================
   Rendering: Header, Storefront Grid, Cart & Admin Console
   ========================================================================== */

function renderAll() {
  renderAuthUI();
  renderProducts();
  renderCart();
  renderAdminConsole();
}

function renderAuthUI() {
  const greeting = document.getElementById('authGreeting');
  const roleLabel = document.getElementById('authRoleLabel');
  const logoutBtn = document.getElementById('logoutBtn');
  const sessionBadge = document.getElementById('sessionBadge');
  const sessionHint = document.getElementById('sessionHint');

  if (!state.user) {
    greeting.textContent = 'Hello, Sign in';
    roleLabel.innerHTML = 'Account &amp; Role <i class="fa-solid fa-caret-down small"></i>';
    logoutBtn?.classList.add('d-none');
    sessionBadge.className = 'badge text-bg-dark';
    sessionBadge.textContent = 'Guest Mode';
    sessionHint.innerHTML =
      'Sign in as <strong>User</strong> to launch Sports/Digital products, or <strong>Admin</strong> to audit &amp; edit user-launched listings.';
  } else if (state.user.role === 'admin') {
    greeting.textContent = `Hello, ${state.user.name}`;
    roleLabel.innerHTML = '<span class="badge text-bg-danger">ADMIN</span> Control Active';
    logoutBtn?.classList.remove('d-none');
    sessionBadge.className = 'badge text-bg-danger';
    sessionBadge.textContent = `Admin: ${state.user.name}`;
    sessionHint.innerHTML =
      '<strong>Admin Access Control enabled:</strong> You can audit, rename, edit pricing/details, approve, flag, or delete any user-launched product.';
  } else {
    greeting.textContent = `Hello, ${state.user.name}`;
    roleLabel.innerHTML = '<span class="badge text-bg-primary">USER</span> Seller &amp; Buyer';
    logoutBtn?.classList.remove('d-none');
    sessionBadge.className = 'badge text-bg-primary';
    sessionBadge.textContent = `Seller / Buyer: ${state.user.name}`;
    sessionHint.innerHTML =
      'Click <strong>Sell / Launch Product</strong> to publish Sports or Digital items. Admin will audit &amp; refine your listings.';
  }
}

function syncFilterPills() {
  document.querySelectorAll('.filter-pill').forEach((pill) => {
    pill.classList.toggle('active', pill.getAttribute('data-filter-scope') === state.filterScope);
  });
}

function getFilteredProducts() {
  let list = [...state.products];

  if (state.searchCategory !== 'all') {
    list = list.filter((p) => p.type === state.searchCategory);
  }

  if (state.filterScope === 'Sports' || state.filterScope === 'Digital') {
    list = list.filter((p) => p.type === state.filterScope);
  } else if (state.filterScope === 'user-launched') {
    list = list.filter((p) => p.isUserLaunched);
  } else if (state.filterScope === 'my-listings' && state.user) {
    list = list.filter((p) => p.ownerEmail === state.user.email);
  }

  if (state.searchQuery) {
    const q = state.searchQuery.toLowerCase();
    list = list.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.ownerName.toLowerCase().includes(q)
    );
  }

  if (state.sortBy === 'price-asc') list.sort((a, b) => a.price - b.price);
  else if (state.sortBy === 'price-desc') list.sort((a, b) => b.price - a.price);
  else if (state.sortBy === 'rating') list.sort((a, b) => b.rating - a.rating);

  return list;
}

function renderProducts() {
  const grid = document.getElementById('productGrid');
  const emptyState = document.getElementById('emptyCatalogState');
  const countBadge = document.getElementById('resultsCountBadge');
  const heading = document.getElementById('catalogHeading');
  if (!grid) return;

  const headingMap = {
    all: 'All Chinnazon Listings',
    Sports: 'Sports Gear, Wearables & Arena Spots',
    Digital: 'Digital Items, UI Kits & Courses',
    'user-launched': 'Community User-Launched Products',
    'my-listings': 'My Launched Products'
  };
  if (heading) heading.textContent = headingMap[state.filterScope] || 'All Chinnazon Listings';

  const items = getFilteredProducts();
  if (countBadge) countBadge.textContent = `${items.length} item${items.length === 1 ? '' : 's'}`;

  grid.innerHTML = '';
  if (items.length === 0) {
    emptyState?.classList.remove('d-none');
    return;
  }
  emptyState?.classList.add('d-none');

  items.forEach((p) => {
    const discountPct =
      p.originalPrice > p.price ? Math.round(((p.originalPrice - p.price) / p.originalPrice) * 100) : 0;
    const isAdmin = state.user?.role === 'admin';
    const isOwner = state.user && p.ownerEmail === state.user.email;

    const auditColorMap = {
      Verified: 'bg-success text-white',
      'Pending Audit': 'bg-warning text-dark',
      Flagged: 'bg-danger text-white',
      Rejected: 'bg-secondary text-white'
    };
    const auditBadgeCls = auditColorMap[p.auditStatus] || 'bg-secondary text-white';

    const col = document.createElement('div');
    col.className = 'col-sm-6 col-lg-4 col-xl-3';
    col.innerHTML = `
      <article class="chz-product-card">
        <div class="chz-product-img-wrap">
          <img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.name)}" class="chz-product-img" loading="lazy" />
          <span class="chz-type-badge ${p.type === 'Digital' ? 'chz-type-digital' : 'chz-type-sports'}">
            ${p.type === 'Digital' ? '<i class="fa-solid fa-cloud-arrow-down me-1"></i>DIGITAL' : '<i class="fa-solid fa-medal me-1"></i>SPORTS'}
          </span>
          <span class="chz-audit-badge ${auditBadgeCls}">${escapeHtml(p.auditStatus)}</span>
        </div>
        <div class="p-3 d-flex flex-column flex-grow-1">
          <div class="d-flex justify-content-between align-items-center mb-1">
            <small class="text-primary fw-semibold">${escapeHtml(p.category)}</small>
            <small class="text-muted"><i class="fa-solid fa-star text-warning"></i> ${p.rating} (${p.reviewsCount})</small>
          </div>
          <h3 class="h6 fw-bold mb-1">${escapeHtml(p.name)}</h3>
          <p class="small text-muted mb-2 flex-grow-1">${escapeHtml(truncate(p.description, 88))}</p>

          <div class="small text-muted mb-2">
            ${
              p.isUserLaunched
                ? `<i class="fa-solid fa-store me-1 text-primary"></i>Launched by <strong>${escapeHtml(p.ownerName)}</strong>`
                : `<i class="fa-solid fa-certificate me-1 text-warning"></i>${escapeHtml(p.ownerName)}`
            }
          </div>

          <div class="d-flex align-items-baseline gap-2 mb-2">
            <span class="chz-price-now">$${Number(p.price).toFixed(2)}</span>
            ${p.originalPrice > p.price ? `<span class="small text-muted text-decoration-line-through">$${Number(p.originalPrice).toFixed(2)}</span>` : ''}
            ${discountPct > 0 ? `<span class="chz-discount-pill">-${discountPct}%</span>` : ''}
          </div>

          <div class="small text-success fw-medium mb-3">
            <i class="fa-solid ${p.type === 'Digital' ? 'fa-bolt' : 'fa-truck-fast'} me-1"></i>${escapeHtml(p.deliveryInfo)}
          </div>

          <div class="d-flex flex-wrap gap-2 mt-auto">
            <button type="button" class="btn btn-sm chz-btn-amber flex-grow-1 add-cart-btn" data-id="${p.id}">
              <i class="fa-solid fa-cart-plus me-1"></i>Add to Cart
            </button>
            <button type="button" class="btn btn-sm btn-outline-secondary detail-btn" data-id="${p.id}" title="View Details">
              <i class="fa-solid fa-eye"></i>
            </button>
            ${
              isAdmin
                ? `<button type="button" class="btn btn-sm btn-outline-danger admin-card-edit-btn" data-id="${p.id}" title="Admin Edit & Audit">
                     <i class="fa-solid fa-pen-to-square me-1"></i>Admin Edit
                   </button>`
                : isOwner
                  ? `<button type="button" class="btn btn-sm btn-outline-primary owner-card-edit-btn" data-id="${p.id}" title="Edit Your Listing">
                       <i class="fa-solid fa-pen"></i>
                     </button>`
                  : ''
            }
          </div>
        </div>
      </article>
    `;
    grid.appendChild(col);
  });

  grid.querySelectorAll('.add-cart-btn').forEach((btn) =>
    btn.addEventListener('click', () => addToCart(btn.getAttribute('data-id')))
  );
  grid.querySelectorAll('.detail-btn').forEach((btn) =>
    btn.addEventListener('click', () => openDetailModal(btn.getAttribute('data-id')))
  );
  grid.querySelectorAll('.admin-card-edit-btn, .owner-card-edit-btn').forEach((btn) =>
    btn.addEventListener('click', () => openEditModal(btn.getAttribute('data-id')))
  );
}

/* ==========================================================================
   Seller Launch & Admin Edit Modal
   ========================================================================== */

function toggleEditorTypeFields(type) {
  const stockGroup = document.getElementById('stockFieldGroup');
  const digitalGroup = document.getElementById('digitalFormatGroup');
  if (type === 'Digital') {
    stockGroup.classList.add('d-none');
    digitalGroup.classList.remove('d-none');
  } else {
    stockGroup.classList.remove('d-none');
    digitalGroup.classList.add('d-none');
  }
}

function openLaunchModal() {
  if (!state.user) {
    showToast('Sign in as a User (or Admin) to launch a product on Chinnazon.');
    bootstrap.Modal.getOrCreateInstance(document.getElementById('authModal')).show();
    return;
  }

  document.getElementById('productEditorForm').reset();
  document.getElementById('editProdId').value = '';
  document.getElementById('editorError').classList.add('d-none');
  document.getElementById('editorModeBadge').className = 'badge text-bg-primary mb-1';
  document.getElementById('editorModeBadge').textContent =
    state.user.role === 'admin' ? 'Admin Direct Launch' : 'User Seller Launch';
  document.getElementById('productEditorTitle').textContent = 'Launch a New Sports or Digital Product';
  document.getElementById('saveProductBtn').innerHTML = '<i class="fa-solid fa-rocket me-1"></i>Launch Product';

  const isAdmin = state.user.role === 'admin';
  document.getElementById('adminAuditFields').classList.toggle('d-none', !isAdmin);
  if (isAdmin) {
    document.getElementById('editProdAuditStatus').value = 'Verified';
    document.getElementById('editProdAuditNote').value = 'Official Admin Launch';
  }
  toggleEditorTypeFields('Sports');

  bootstrap.Modal.getOrCreateInstance(document.getElementById('productEditorModal')).show();
}

function openEditModal(productId) {
  if (!state.user) return;
  const prod = state.products.find((p) => p.id === productId);
  if (!prod) return;

  const isAdmin = state.user.role === 'admin';
  if (!isAdmin && prod.ownerEmail !== state.user.email) {
    showToast('Access Denied: Only Admins or the product owner can edit this item.');
    return;
  }

  document.getElementById('editorError').classList.add('d-none');
  document.getElementById('editProdId').value = prod.id;
  document.getElementById('editProdName').value = prod.name;
  document.getElementById('editProdType').value = prod.type;
  document.getElementById('editProdCategory').value = prod.category;
  document.getElementById('editProdPrice').value = prod.price;
  document.getElementById('editProdOriginalPrice').value = prod.originalPrice || '';
  document.getElementById('editProdStock').value = prod.stock ?? 15;
  document.getElementById('editProdDigitalFormat').value = prod.digitalFormat || '';
  document.getElementById('editProdImagePreset').value = prod.image;
  document.getElementById('editProdDesc').value = prod.description;

  toggleEditorTypeFields(prod.type);

  const badge = document.getElementById('editorModeBadge');
  const title = document.getElementById('productEditorTitle');
  const saveBtn = document.getElementById('saveProductBtn');
  const adminFields = document.getElementById('adminAuditFields');

  if (isAdmin) {
    badge.className = 'badge text-bg-danger mb-1';
    badge.textContent = `ADMIN AUDIT & EDIT • Seller: ${prod.ownerName}`;
    title.textContent = `Edit & Audit: ${prod.name}`;
    saveBtn.innerHTML = '<i class="fa-solid fa-shield-check me-1"></i>Save Admin Changes';
    adminFields.classList.remove('d-none');
    document.getElementById('editProdAuditStatus').value = prod.auditStatus || 'Verified';
    document.getElementById('editProdAuditNote').value = prod.auditNote || '';
  } else {
    badge.className = 'badge text-bg-primary mb-1';
    badge.textContent = 'Edit Your Launched Product';
    title.textContent = `Edit Listing: ${prod.name}`;
    saveBtn.innerHTML = '<i class="fa-solid fa-check me-1"></i>Update Listing';
    adminFields.classList.add('d-none');
  }

  bootstrap.Modal.getOrCreateInstance(document.getElementById('productEditorModal')).show();
}

async function handleSaveProduct(e) {
  e.preventDefault();
  const errEl = document.getElementById('editorError');
  errEl.classList.add('d-none');

  const id = document.getElementById('editProdId').value.trim();
  const payload = {
    name: document.getElementById('editProdName').value.trim(),
    type: document.getElementById('editProdType').value,
    category: document.getElementById('editProdCategory').value.trim(),
    price: parseFloat(document.getElementById('editProdPrice').value),
    originalPrice: parseFloat(document.getElementById('editProdOriginalPrice').value) || null,
    stock: parseInt(document.getElementById('editProdStock').value, 10) || 15,
    digitalFormat: document.getElementById('editProdDigitalFormat').value.trim(),
    image: document.getElementById('editProdImagePreset').value,
    description: document.getElementById('editProdDesc').value.trim()
  };

  if (state.user?.role === 'admin') {
    payload.auditStatus = document.getElementById('editProdAuditStatus').value;
    payload.auditNote = document.getElementById('editProdAuditNote').value.trim();
  }

  try {
    if (state.apiOnline) {
      if (id) {
        await apiFetch(`/api/products/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      } else {
        await apiFetch('/api/products', { method: 'POST', body: JSON.stringify(payload) });
      }
    } else {
      saveProductOffline(id, payload);
    }

    bootstrap.Modal.getOrCreateInstance(document.getElementById('productEditorModal')).hide();
    await refreshCatalog();
    if (state.user?.role === 'admin') await refreshAdminData();
    renderAll();
    showToast(id ? `Updated "${payload.name}" cleanly.` : `Launched "${payload.name}" on Chinnazon!`);
  } catch (err) {
    errEl.textContent = err.message;
    errEl.classList.remove('d-none');
  }
}

function saveProductOffline(id, payload) {
  const db = JSON.parse(localStorage.getItem(STORAGE_KEYS.OFFLINE_DB) || '{}');
  db.products = db.products || [];
  db.auditLogs = db.auditLogs || [];
  const isAdmin = state.user?.role === 'admin';

  if (id) {
    const idx = db.products.findIndex((p) => p.id === id);
    if (idx < 0) throw new Error('Product not found.');
    const prev = db.products[idx];
    if (!isAdmin && prev.ownerEmail !== state.user.email) throw new Error('Access denied.');
    db.products[idx] = {
      ...prev,
      ...payload,
      originalPrice: payload.originalPrice || prev.originalPrice,
      auditStatus: isAdmin ? payload.auditStatus : 'Pending Audit',
      lastEditedBy: state.user.email,
      updatedAt: new Date().toISOString()
    };
    db.auditLogs.unshift({
      id: 'log-' + Date.now(),
      timestamp: new Date().toISOString(),
      actor: state.user.email,
      action: isAdmin ? 'ADMIN_EDITED_PRODUCT' : 'USER_EDITED_PRODUCT',
      targetId: id,
      targetName: payload.name,
      details: `Updated price $${payload.price}, status: ${db.products[idx].auditStatus}.`
    });
  } else {
    const newProd = {
      id: 'prod-' + Date.now().toString().slice(-5),
      ...payload,
      originalPrice: payload.originalPrice || Math.round(payload.price * 1.25 * 100) / 100,
      rating: 4.8,
      reviewsCount: 1,
      deliveryInfo: payload.type === 'Digital' ? 'Instant Digital Download' : 'Free Chinnazon Standard Delivery',
      ownerEmail: state.user.email,
      ownerName: state.user.name,
      isUserLaunched: !isAdmin,
      auditStatus: isAdmin ? 'Verified' : 'Pending Audit',
      auditNote: isAdmin ? 'Launched by Admin' : 'Awaiting Admin audit.',
      lastEditedBy: state.user.email,
      updatedAt: new Date().toISOString()
    };
    db.products.unshift(newProd);
    db.auditLogs.unshift({
      id: 'log-' + Date.now(),
      timestamp: new Date().toISOString(),
      actor: state.user.email,
      action: 'LAUNCHED_PRODUCT',
      targetId: newProd.id,
      targetName: newProd.name,
      details: `Launched ${newProd.type} item ($${newProd.price}).`
    });
  }
  localStorage.setItem(STORAGE_KEYS.OFFLINE_DB, JSON.stringify(db));
}

/* ==========================================================================
   Admin Audit Console Rendering & Quick Actions
   ========================================================================== */

function renderAdminConsole() {
  const panel = document.getElementById('adminPanelSection');
  if (!panel) return;

  const isAdmin = state.user?.role === 'admin';
  if (!isAdmin || !state.adminConsoleOpen) {
    panel.classList.add('d-none');
    return;
  }

  panel.classList.remove('d-none');
  document.getElementById('kpiTotalProducts').textContent = state.products.length;
  document.getElementById('kpiUserLaunched').textContent = state.products.filter((p) => p.isUserLaunched).length;
  document.getElementById('kpiPendingAudit').textContent = state.products.filter((p) => p.auditStatus === 'Pending Audit').length;
  document.getElementById('kpiAuditCount').textContent = state.auditLogs.length;

  renderAdminTable();
  renderAdminLogs();
  renderAdminUsers();
}

function renderAdminTable() {
  const tbody = document.getElementById('adminProductsTbody');
  if (!tbody) return;

  let list = [...state.products];
  if (state.adminFilter === 'user-launched') {
    list = list.filter((p) => p.isUserLaunched);
  } else if (state.adminFilter !== 'all') {
    list = list.filter((p) => p.auditStatus === state.adminFilter);
  }

  tbody.innerHTML = '';
  list.forEach((p) => {
    const tr = document.createElement('tr');
    const statusBadge =
      p.auditStatus === 'Verified'
        ? 'text-bg-success'
        : p.auditStatus === 'Pending Audit'
          ? 'text-bg-warning'
          : p.auditStatus === 'Flagged'
            ? 'text-bg-danger'
            : 'text-bg-secondary';

    tr.innerHTML = `
      <td>
        <div class="d-flex align-items-center gap-2">
          <img src="${escapeHtml(p.image)}" alt="" class="chz-admin-thumb" />
          <div>
            <div class="fw-bold small">${escapeHtml(p.name)}</div>
            <small class="text-muted">${escapeHtml(p.category)}</small>
          </div>
        </div>
      </td>
      <td><span class="badge ${p.type === 'Digital' ? 'text-bg-info' : 'text-bg-warning'}">${escapeHtml(p.type)}</span></td>
      <td class="fw-semibold">$${Number(p.price).toFixed(2)}</td>
      <td class="small">
        <div>${escapeHtml(p.ownerName)}</div>
        <small class="text-muted">${escapeHtml(p.ownerEmail)}</small>
      </td>
      <td><span class="badge ${statusBadge}">${escapeHtml(p.auditStatus)}</span></td>
      <td class="small text-muted">${escapeHtml(p.lastEditedBy || p.ownerEmail)}</td>
      <td class="text-end text-nowrap">
        <button type="button" class="btn btn-sm btn-primary me-1 admin-row-edit" data-id="${p.id}">
          <i class="fa-solid fa-pen-to-square me-1"></i>Edit
        </button>
        <button type="button" class="btn btn-sm btn-outline-success me-1 admin-row-verify" data-id="${p.id}" title="Approve & Verify">
          <i class="fa-solid fa-check"></i>
        </button>
        <button type="button" class="btn btn-sm btn-outline-danger admin-row-delete" data-id="${p.id}" title="Delete Listing">
          <i class="fa-solid fa-trash"></i>
        </button>
      </td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll('.admin-row-edit').forEach((btn) =>
    btn.addEventListener('click', () => openEditModal(btn.getAttribute('data-id')))
  );
  tbody.querySelectorAll('.admin-row-verify').forEach((btn) =>
    btn.addEventListener('click', () => quickAdminVerify(btn.getAttribute('data-id')))
  );
  tbody.querySelectorAll('.admin-row-delete').forEach((btn) =>
    btn.addEventListener('click', () => deleteProduct(btn.getAttribute('data-id')))
  );
}

async function quickAdminVerify(productId) {
  if (state.user?.role !== 'admin') return;
  try {
    if (state.apiOnline) {
      await apiFetch(`/api/products/${productId}`, {
        method: 'PUT',
        body: JSON.stringify({ auditStatus: 'Verified', auditNote: 'Quick-verified by Admin' })
      });
    } else {
      const prod = state.products.find((p) => p.id === productId);
      if (prod) {
        saveProductOffline(productId, { ...prod, auditStatus: 'Verified', auditNote: 'Quick-verified by Admin' });
      }
    }
    await refreshCatalog();
    await refreshAdminData();
    renderAll();
    showToast('Product marked as Verified.');
  } catch (err) {
    showToast(err.message);
  }
}

async function deleteProduct(productId) {
  if (state.user?.role !== 'admin') return;
  try {
    if (state.apiOnline) {
      await apiFetch(`/api/products/${productId}`, { method: 'DELETE' });
    } else {
      const db = JSON.parse(localStorage.getItem(STORAGE_KEYS.OFFLINE_DB) || '{}');
      const target = (db.products || []).find((p) => p.id === productId);
      db.products = (db.products || []).filter((p) => p.id !== productId);
      db.auditLogs = db.auditLogs || [];
      if (target) {
        db.auditLogs.unshift({
          id: 'log-' + Date.now(),
          timestamp: new Date().toISOString(),
          actor: state.user.email,
          action: 'DELETED_PRODUCT',
          targetId: productId,
          targetName: target.name,
          details: 'Removed by Admin.'
        });
      }
      localStorage.setItem(STORAGE_KEYS.OFFLINE_DB, JSON.stringify(db));
    }
    await refreshCatalog();
    await refreshAdminData();
    renderAll();
    showToast('Product removed from Chinnazon.');
  } catch (err) {
    showToast(err.message);
  }
}

function renderAdminLogs() {
  const tbody = document.getElementById('adminAuditLogsTbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  state.auditLogs.forEach((log) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="small text-muted text-nowrap">${escapeHtml((log.timestamp || '').replace('T', ' ').replace('Z', ''))}</td>
      <td class="small">${escapeHtml(log.actor)}</td>
      <td><span class="badge text-bg-dark">${escapeHtml(log.action)}</span></td>
      <td class="small fw-semibold">${escapeHtml(log.targetName)}</td>
      <td class="small text-muted">${escapeHtml(log.details)}</td>
    `;
    tbody.appendChild(tr);
  });
}

function renderAdminUsers() {
  const tbody = document.getElementById('adminUsersTbody');
  if (!tbody) return;
  tbody.innerHTML = '';
  state.usersList.forEach((u) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td class="fw-semibold">${escapeHtml(u.name)}</td>
      <td class="small">${escapeHtml(u.email)}</td>
      <td><span class="badge ${u.role === 'admin' ? 'text-bg-danger' : 'text-bg-primary'}">${escapeHtml(u.role.toUpperCase())}</span></td>
      <td class="small text-muted">${escapeHtml((u.joinedAt || '').slice(0, 10))}</td>
    `;
    tbody.appendChild(tr);
  });
}

/* ==========================================================================
   Product Detail, Cart, Checkout & Digital Downloads
   ========================================================================== */

function openDetailModal(productId) {
  const p = state.products.find((item) => item.id === productId);
  if (!p) return;

  document.getElementById('detailTitle').textContent = p.name;
  document.getElementById('detailImg').src = p.image;
  document.getElementById('detailImg').alt = p.name;
  document.getElementById('detailBadges').innerHTML = `
    <span class="badge ${p.type === 'Digital' ? 'text-bg-info' : 'text-bg-warning'}">${escapeHtml(p.type)}</span>
    <span class="badge text-bg-secondary">${escapeHtml(p.category)}</span>
    <span class="badge ${p.auditStatus === 'Verified' ? 'text-bg-success' : 'text-bg-warning'}">${escapeHtml(p.auditStatus)}</span>
  `;
  document.getElementById('detailSeller').innerHTML = `Seller: <strong>${escapeHtml(p.ownerName)}</strong> (${escapeHtml(p.ownerEmail)})`;
  document.getElementById('detailPrice').textContent = `$${Number(p.price).toFixed(2)}`;
  document.getElementById('detailOrigPrice').textContent = p.originalPrice > p.price ? `$${Number(p.originalPrice).toFixed(2)}` : '';
  document.getElementById('detailDesc').textContent = p.description;
  document.getElementById('detailDelivery').textContent = p.digitalFormat
    ? `${p.deliveryInfo} • ${p.digitalFormat}`
    : `${p.deliveryInfo} • Stock: ${p.stock}`;
  document.getElementById('detailAuditNote').textContent = p.auditNote ? `Audit Note: ${p.auditNote}` : '';

  const addBtn = document.getElementById('detailAddCartBtn');
  addBtn.onclick = () => {
    addToCart(p.id);
    bootstrap.Modal.getOrCreateInstance(document.getElementById('productDetailModal')).hide();
  };

  bootstrap.Modal.getOrCreateInstance(document.getElementById('productDetailModal')).show();
}

function addToCart(productId) {
  const prod = state.products.find((p) => p.id === productId);
  if (!prod) return;
  const existing = state.cart.find((c) => c.id === productId);
  if (existing) {
    existing.qty += 1;
  } else {
    state.cart.push({ id: prod.id, name: prod.name, price: prod.price, type: prod.type, image: prod.image, qty: 1 });
  }
  saveCart();
  renderCart();
  showToast(`Added "${prod.name}" to cart.`);
}

function renderCart() {
  const badge = document.getElementById('cartCountBadge');
  const listEl = document.getElementById('cartItemsList');
  const subtotalEl = document.getElementById('cartSubtotal');
  const totalQty = state.cart.reduce((sum, item) => sum + item.qty, 0);
  if (badge) badge.textContent = String(totalQty);

  if (!listEl || !subtotalEl) return;
  if (state.cart.length === 0) {
    listEl.innerHTML = '<div class="text-center text-muted py-5"><i class="fa-solid fa-cart-arrow-down fs-2 mb-2"></i><p class="mb-0">Your Chinnazon cart is empty.</p></div>';
    subtotalEl.textContent = '$0.00';
    return;
  }

  let subtotal = 0;
  listEl.innerHTML = '';
  state.cart.forEach((item) => {
    subtotal += item.price * item.qty;
    const row = document.createElement('div');
    row.className = 'd-flex align-items-center gap-3 py-2 border-bottom';
    row.innerHTML = `
      <img src="${escapeHtml(item.image)}" alt="" class="chz-admin-thumb flex-shrink-0" />
      <div class="flex-grow-1 overflow-hidden">
        <div class="fw-semibold small text-truncate">${escapeHtml(item.name)}</div>
        <div class="small text-muted">${escapeHtml(item.type)} &bull; $${Number(item.price).toFixed(2)}</div>
      </div>
      <div class="d-flex align-items-center gap-1">
        <button type="button" class="btn btn-sm btn-outline-secondary cart-dec" data-id="${item.id}">-</button>
        <span class="px-1 small fw-bold">${item.qty}</span>
        <button type="button" class="btn btn-sm btn-outline-secondary cart-inc" data-id="${item.id}">+</button>
      </div>
    `;
    listEl.appendChild(row);
  });

  subtotalEl.textContent = `$${subtotal.toFixed(2)}`;
  listEl.querySelectorAll('.cart-inc').forEach((b) =>
    b.addEventListener('click', () => updateCartQty(b.getAttribute('data-id'), 1))
  );
  listEl.querySelectorAll('.cart-dec').forEach((b) =>
    b.addEventListener('click', () => updateCartQty(b.getAttribute('data-id'), -1))
  );
}

function updateCartQty(id, delta) {
  const item = state.cart.find((c) => c.id === id);
  if (!item) return;
  item.qty += delta;
  if (item.qty <= 0) {
    state.cart = state.cart.filter((c) => c.id !== id);
  }
  saveCart();
  renderCart();
}

async function handleCheckout() {
  if (state.cart.length === 0) {
    showToast('Add Sports or Digital items to your cart first.');
    return;
  }
  if (!state.user) {
    showToast('Please sign in to place your order and unlock digital downloads.');
    bootstrap.Modal.getOrCreateInstance(document.getElementById('authModal')).show();
    return;
  }

  try {
    let orderRes;
    if (state.apiOnline) {
      orderRes = await apiFetch('/api/orders', {
        method: 'POST',
        body: JSON.stringify({ items: state.cart.map((c) => ({ id: c.id, qty: c.qty })) })
      });
    } else {
      const db = JSON.parse(localStorage.getItem(STORAGE_KEYS.OFFLINE_DB) || '{}');
      const items = state.cart.map((c) => ({
        id: c.id,
        name: c.name,
        type: c.type,
        price: c.price,
        qty: c.qty,
        licenseKey: c.type === 'Digital' ? 'CHZ-' + Math.random().toString(36).slice(2, 10).toUpperCase() : ''
      }));
      const total = items.reduce((s, i) => s + i.price * i.qty, 0);
      const newOrder = {
        id: 'ORD-' + Math.floor(10000 + Math.random() * 89999),
        buyerEmail: state.user.email,
        buyerName: state.user.name,
        items,
        total: Math.round(total * 100) / 100,
        createdAt: new Date().toISOString()
      };
      db.orders = db.orders || [];
      db.orders.unshift(newOrder);
      localStorage.setItem(STORAGE_KEYS.OFFLINE_DB, JSON.stringify(db));
      orderRes = { order: newOrder };
    }

    state.cart = [];
    saveCart();
    renderCart();
    bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('cartOffcanvas')).hide();
    showToast(`Order ${orderRes.order.id} confirmed! Opening downloads & orders...`);
    await openOrdersModal();
  } catch (err) {
    showToast(err.message);
  }
}

async function openOrdersModal() {
  if (!state.user) {
    showToast('Sign in to view your orders and digital downloads.');
    bootstrap.Modal.getOrCreateInstance(document.getElementById('authModal')).show();
    return;
  }

  const body = document.getElementById('ordersBody');
  let orders = [];
  if (state.apiOnline) {
    const res = await apiFetch('/api/orders');
    orders = toArray(res.orders);
  } else {
    const db = JSON.parse(localStorage.getItem(STORAGE_KEYS.OFFLINE_DB) || '{}');
    orders = toArray(db.orders).filter((o) => state.user.role === 'admin' || o.buyerEmail === state.user.email);
  }

  if (orders.length === 0) {
    body.innerHTML = '<p class="text-muted mb-0">No orders placed yet. Add items to your cart to checkout.</p>';
  } else {
    body.innerHTML = orders
      .map(
        (ord) => `
      <div class="border rounded-3 p-3 mb-3">
        <div class="d-flex justify-content-between align-items-center mb-2">
          <strong>${escapeHtml(ord.id)}</strong>
          <span class="badge text-bg-success">Total: $${Number(ord.total).toFixed(2)}</span>
        </div>
        ${toArray(ord.items)
          .map(
            (it) => `
          <div class="d-flex flex-wrap justify-content-between align-items-center py-1 border-top small">
            <div>
              <strong>${escapeHtml(it.name)}</strong> &times; ${it.qty}
              ${it.licenseKey ? `<span class="badge text-bg-info ms-2">Key: ${escapeHtml(it.licenseKey)}</span>` : ''}
            </div>
            ${
              it.type === 'Digital'
                ? `<button type="button" class="btn btn-sm btn-outline-primary download-digital-btn" data-name="${escapeHtml(it.name)}" data-key="${escapeHtml(it.licenseKey || 'CHZ-DIGITAL')}">
                     <i class="fa-solid fa-download me-1"></i>Download Asset
                   </button>`
                : '<span class="text-success">Express Shipping Scheduled</span>'
            }
          </div>
        `
          )
          .join('')}
      </div>
    `
      )
      .join('');

    body.querySelectorAll('.download-digital-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const name = btn.getAttribute('data-name');
        const key = btn.getAttribute('data-key');
        const blob = new Blob(
          [`CHINNAZON DIGITAL DELIVERY RECEIPT\nProduct: ${name}\nLicense Key: ${key}\nBuyer: ${state.user.email}\nIssued: ${new Date().toISOString()}\n`],
          { type: 'text/plain;charset=utf-8' }
        );
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${name.replace(/[^a-z0-9]+/gi, '_')}_License.txt`;
        a.click();
        URL.revokeObjectURL(url);
        showToast(`Downloaded digital license for "${name}"`);
      });
    });
  }

  bootstrap.Modal.getOrCreateInstance(document.getElementById('ordersModal')).show();
}

/* ==========================================================================
   Utilities
   ========================================================================== */

function showToast(msg) {
  const el = document.getElementById('chzToast');
  const msgEl = document.getElementById('chzToastMsg');
  if (!el || !msgEl || !window.bootstrap) return;
  msgEl.textContent = msg;
  window.bootstrap.Toast.getOrCreateInstance(el, { delay: 3200 }).show();
}

function truncate(str, max) {
  if (!str) return '';
  return str.length > max ? str.slice(0, max - 1) + '…' : str;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
