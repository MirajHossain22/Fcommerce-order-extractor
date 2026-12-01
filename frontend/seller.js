import {$, money, node, request, notice, showHistory, matchingVariant} from './shared.js';

let csrf = '';
let orders = [];
let catalog = [];
let selected = null;
let dirty = false;
let shipmentDirty = false;
let busy = false;
const form = $('draft-form');
const transitions = {
  draft: ['confirmed', 'cancelled'],
  confirmed: ['packed', 'cancelled'],
  packed: ['shipped', 'cancelled'],
  shipped: ['delivered', 'returned'],
  delivered: ['returned'],
  cancelled: [],
  returned: []
};

async function api(path, options = {}) {
  try {
    return await request(path, {...options, headers: {'X-CSRF-Token': csrf, ...options.headers}});
  } catch (error) {
    if (error.status === 401) {
      $('workspace').hidden = true;
      $('login-panel').hidden = false;
      notice('login-message', 'Your session ended. Sign in again.', true);
    }
    throw error;
  }
}

async function run(action) {
  if (busy) return;
  busy = true;
  notice('message');
  const buttons = [...document.querySelectorAll('#workspace button')];
  const previous = buttons.map(b => b.disabled);
  buttons.forEach(b => { b.disabled = true; });
  try {
    await action();
  } catch (error) {
    notice('message', error.message, true);
  } finally {
    buttons.forEach((b, i) => { b.disabled = previous[i]; });
    busy = false;
    updateActions();
  }
}

function canLeave() {
  return (!dirty && !shipmentDirty) || confirm('Discard your unsaved changes?');
}

function input(name) {
  return form.elements.namedItem(name);
}

function paisa(value) {
  if (!/^\d+(\.\d{1,2})?$/.test(value)) throw new Error('Enter prices with at most two decimal places.');
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function populatePicker(picker, variantId = '') {
  picker.replaceChildren();
  const manual = node('option', 'Manual item — stock not tracked');
  manual.value = '';
  picker.append(manual);
  for (const variant of catalog.filter(v => v.active || v.variant_id === variantId)) {
    const option = node('option', `${variant.product} / ${variant.size || '—'} / ${variant.color || '—'} · ${variant.stock} available${variant.active ? '' : ' (inactive)'}`);
    option.value = variant.variant_id;
    picker.append(option);
  }
  picker.value = variantId;
}

function addItem(item = {}) {
  const row = node('div', '', 'line-item line-item-card');
  const itemIndex = $('line-items').children.length + 1;

  // Header of line item: Badge + Stock tracking + Remove button
  const head = node('div', '', 'line-item-head');

  const headLeft = node('div', '', 'line-item-meta');
  const indexBadge = node('span', `Item #${itemIndex}`, 'item-num-badge');
  const catalogLabel = node('label', '', 'stock-picker-label');
  catalogLabel.append(node('span', 'Stock tracking', 'field-micro-label'));
  const picker = document.createElement('select');
  picker.dataset.field = 'variant';
  picker.className = 'stock-picker-select';
  populatePicker(picker, item.variant_id || '');
  catalogLabel.append(picker);
  headLeft.append(indexBadge, catalogLabel);

  const removeBtn = node('button', '', 'btn-remove-item');
  removeBtn.type = 'button';
  removeBtn.title = 'Remove line item';
  removeBtn.setAttribute('aria-label', 'Remove item');
  removeBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18m-2 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg><span>Remove</span>';

  head.append(headLeft, removeBtn);
  row.append(head);

  // Body Fields
  const body = node('div', '', 'line-item-body');
  body.innerHTML = `
    <label class="field-full">
      <span class="field-micro-label">Product Name</span>
      <input data-field="product" required maxlength="300" placeholder="e.g. Cotton panjabi" class="item-input">
    </label>
    <div class="field-grid">
      <label>
        <span class="field-micro-label">Size (optional)</span>
        <input data-field="size" placeholder="e.g. M, L, XL" class="item-input">
      </label>
      <label>
        <span class="field-micro-label">Color (optional)</span>
        <input data-field="color" placeholder="e.g. Navy Blue" class="item-input">
      </label>
    </div>
    <div class="field-grid">
      <label>
        <span class="field-micro-label">Quantity</span>
        <input data-field="quantity" type="number" min="1" max="10000" step="1" required class="item-input quantity-input">
      </label>
      <label>
        <span class="field-micro-label">Unit Price (BDT)</span>
        <input data-field="price" type="number" min="0" max="1000000" step="0.01" required placeholder="0.00" class="item-input price-input">
      </label>
    </div>
  `;

  row.append(body);

  for (const name of ['product', 'size', 'color']) row.querySelector(`[data-field="${name}"]`).value = item[name] || '';
  row.querySelector('[data-field="quantity"]').value = item.quantity ?? 1;
  row.querySelector('[data-field="price"]').value = item.unit_price_paisa === undefined ? '' : (item.unit_price_paisa / 100).toFixed(2);
  row.dataset.productId = item.product_id || '';
  row.dataset.variantId = item.variant_id || '';

  for (const name of ['product', 'size', 'color']) row.querySelector(`[data-field="${name}"]`).readOnly = Boolean(item.variant_id);

  picker.addEventListener('change', () => {
    const variant = catalog.find(v => v.variant_id === picker.value);
    row.dataset.productId = variant?.product_id || '';
    row.dataset.variantId = variant?.variant_id || '';
    for (const name of ['product', 'size', 'color']) {
      const field = row.querySelector(`[data-field="${name}"]`);
      field.readOnly = Boolean(variant);
      if (variant) field.value = variant[name] || '';
    }
    if (variant) row.querySelector('[data-field="price"]').value = (variant.unit_price_paisa / 100).toFixed(2);
    changed();
  });

  removeBtn.addEventListener('click', () => {
    row.remove();
    let idx = 1;
    for (const itemRow of $('line-items').children) {
      const badge = itemRow.querySelector('.item-num-badge');
      if (badge) badge.textContent = `Item #${idx++}`;
    }
    changed();
  });

  $('line-items').append(row);
}

function readDraft() {
  const items = [...$('line-items').children].map(row => {
    const value = name => row.querySelector(`[data-field="${name}"]`).value.trim();
    return {
      product: value('product'),
      size: value('size') || null,
      color: value('color') || null,
      product_id: row.dataset.productId || null,
      variant_id: row.dataset.variantId || null,
      quantity: Number(value('quantity')),
      unit_price_paisa: paisa(value('price'))
    };
  });
  if (!items.length) throw new Error('Add at least one item to this draft.');
  return {
    shop_name: input('shop_name').value.trim(),
    customer_name: input('customer_name').value.trim() || null,
    phone: input('phone').value.trim() || null,
    address: input('address').value.trim() || null,
    delivery_charge_paisa: paisa(input('delivery').value),
    items,
    payment_method: 'cash_on_delivery'
  };
}

function changed() {
  dirty = true;
  $('share-box').hidden = true;
  try {
    const d = readDraft();
    $('draft-total').textContent = money(d.delivery_charge_paisa + d.items.reduce((n, i) => n + i.quantity * i.unit_price_paisa, 0));
  } catch {
    $('draft-total').textContent = 'Add prices to see total';
  }
  updateActions();
}

function updateActions() {
  const draft = selected?.status === 'draft';
  $('create-link').disabled = busy || dirty || !draft;
  $('revoke-link').disabled = busy || !draft;
  $('update-status').disabled = busy || dirty || shipmentDirty || !selected || !(transitions[selected.status] || []).length;
}

function selectOrder(value) {
  selected = value;
  dirty = false;
  shipmentDirty = false;
  form.reset();
  $('line-items').replaceChildren();
  $('share-box').hidden = true;
  $('share-url').value = '';
  $('order-reference').textContent = value?.reference ? `#${value.reference}` : 'Draft in progress';
  $('editor-title').textContent = value ? (value.status === 'draft' ? 'Review order draft' : 'Order details') : 'New order draft';
  const status = value?.status || 'draft';
  $('order-status').textContent = status;
  $('order-status').className = 'badge ' + status;
  const editable = !value || value.status === 'draft';
  $('draft-fields').disabled = !editable;
  $('save-draft').hidden = !editable;
  $('chat-section').hidden = Boolean(value);
  $('saved-actions').hidden = !value;
  $('link-actions').hidden = !value || !editable;
  $('restock-return').hidden = value?.status !== 'returned' || value?.restocked || !value?.items.some(i => i.variant_id);
  $('shipment-form').hidden = !value || ['draft', 'cancelled'].includes(value.status);
  $('courier-name').value = value?.shipment?.courier_name || '';
  $('courier-reference').value = value?.shipment?.tracking_reference || '';
  for (const key of ['shop_name', 'customer_name', 'phone', 'address']) {
    input(key).value = value?.[key] || (key === 'shop_name' ? 'Online shop' : '');
  }
  input('delivery').value = ((value?.delivery_charge_paisa || 0) / 100).toFixed(2);
  const extracted = value?.extracted_order;
  let matchedVariant = false;
  if (value?.items.length) {
    value.items.forEach(addItem);
  } else {
    const item = {product: extracted?.product || '', size: extracted?.size || '', color: extracted?.color || '', quantity: extracted ? (extracted.quantity ?? '') : 1};
    const match = extracted && matchingVariant(catalog, item);
    if (match) {
      Object.assign(item, match);
      matchedVariant = true;
    }
    addItem(item);
  }
  $('draft-total').textContent = money(value?.total_paisa || 0);
  $('extraction-hints').hidden = !extracted;
  if (extracted) {
    $('extraction-hints').textContent = [matchedVariant ? 'Catalog variant matched. Review its price and stock, then save this draft.' : 'Extracted draft: check product, quantity, price and missing buyer details.', ...(extracted.warnings || []), extracted.notes || ''].filter(Boolean).join(' ');
  }
  $('next-status').replaceChildren();
  for (const next of transitions[value?.status] || []) {
    const option = node('option', next === 'confirmed' ? 'Record buyer agreement' : next.charAt(0).toUpperCase() + next.slice(1));
    option.value = next;
    $('next-status').append(option);
  }
  showHistory($('history'), value?.history || []);
  if (matchedVariant) changed();
  updateActions();
  renderOrders();
}

function renderOrders() {
  const allCount = orders.length;
  const draftCount = orders.filter(o => o.status === 'draft').length;
  const activeCount = orders.filter(o => ['confirmed', 'packed', 'shipped'].includes(o.status)).length;
  const deliveredCount = orders.filter(o => o.status === 'delivered').length;

  $('stat-total').textContent = allCount;
  $('stat-draft').textContent = draftCount;
  $('stat-active').textContent = activeCount;
  $('stat-delivered').textContent = deliveredCount;

  if ($('count-all')) $('count-all').textContent = allCount;
  if ($('count-draft')) $('count-draft').textContent = draftCount;
  if ($('count-active')) $('count-active').textContent = activeCount;
  if ($('count-delivered')) $('count-delivered').textContent = deliveredCount;

  const search = $('search').value.toLowerCase();
  const filterVal = $('filter').value;
  const filtered = orders.filter(o => {
    if (filterVal === 'in_progress') return ['confirmed', 'packed', 'shipped'].includes(o.status);
    if (filterVal) return o.status === filterVal;
    return true;
  }).filter(o => [o.reference, o.customer_name, ...o.items.map(i => i.product), o.extracted_order?.product].join(' ').toLowerCase().includes(search));
  $('order-list').replaceChildren();
  for (const order of filtered) {
    const card = node('button', '', 'order-card' + (selected?.reference === order.reference ? ' selected' : ''));
    card.type = 'button';
    const name = order.customer_name || 'Buyer pending';
    const initials = name.split(/\s+/).map(n => n[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || 'FC';
    const avatar = node('span', initials, 'order-avatar');
    const content = node('div', '', 'order-card-content');
    content.append(
      node('strong', order.customer_name || 'Buyer details pending'),
      node('span', order.items.map(i => i.product).join(', ') || order.extracted_order?.product || 'Items need review', 'small muted')
    );
    const bottom = node('span', '', 'card-bottom');
    bottom.append(
      node('span', order.status, 'badge ' + order.status),
      node('span', money(order.total_paisa), 'num order-price')
    );
    content.append(bottom);
    const chevron = node('span', '', 'card-chevron');
    chevron.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';
    card.append(avatar, content, chevron);
    card.addEventListener('click', () => { if (!busy && canLeave()) selectOrder(order); });
    $('order-list').append(card);
  }
  if (!filtered.length) {
    const empty = node('div', '', 'empty-card');
    empty.innerHTML = orders.length
      ? '<span class="empty-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg></span><strong>No matching orders</strong><p class="small muted">Try adjusting your search terms or filter.</p>'
      : '<span class="empty-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg></span><strong>No orders yet</strong><p class="small muted">Create a new draft or extract an order from chat to get started.</p>';
    $('order-list').append(empty);
  }
}

async function refresh() {
  [orders, catalog] = await Promise.all([api('/seller/orders'), api('/seller/catalog')]);
  renderOrders();
  renderCatalog();
}

function renderCatalog() {
  for (const row of $('line-items').children) {
    populatePicker(row.querySelector('[data-field=variant]'), row.dataset.variantId || '');
  }
  if ($('catalog-count-badge')) {
    const totalUnits = catalog.reduce((acc, v) => acc + (v.stock || 0), 0);
    $('catalog-count-badge').textContent = `${catalog.length} ${catalog.length === 1 ? 'item' : 'items'} · ${totalUnits} units`;
  }
  $('catalog-list').replaceChildren();
  for (const variant of catalog) {
    const row = node('form', '', 'inventory-row');

    // Left: Product identity and pills
    const info = node('div', '', 'inv-info');
    const titleLine = node('div', '', 'inv-title-line');
    titleLine.append(node('strong', variant.product, 'inv-product-name'));
    if (variant.size) {
      titleLine.append(node('span', variant.size, 'inv-tag inv-tag-size'));
    }
    if (variant.color) {
      titleLine.append(node('span', variant.color, 'inv-tag inv-tag-color'));
    }

    const metaLine = node('div', '', 'inv-meta-line');
    let stockClass = 'badge in-stock';
    let stockLabel = `${variant.stock} in stock`;
    if (!variant.active) {
      stockClass = 'badge inactive-stock';
      stockLabel = 'Inactive';
    } else if (variant.stock === 0) {
      stockClass = 'badge out-of-stock';
      stockLabel = 'Out of stock';
    } else if (variant.stock <= 5) {
      stockClass = 'badge low-stock';
      stockLabel = `${variant.stock} low stock`;
    }
    metaLine.append(
      node('span', stockLabel, stockClass),
      node('span', `SKU: ${variant.variant_id.slice(0, 8)}`, 'inv-sku')
    );
    info.append(titleLine, metaLine);

    // Right: Controls
    const controls = node('div', '', 'inv-controls');

    const stockGroup = node('label', '', 'inv-field');
    stockGroup.append(node('span', 'Stock', 'inv-field-label'));
    const stock = document.createElement('input');
    stock.type = 'number';
    stock.min = 0;
    stock.max = 1000000;
    stock.step = 1;
    stock.required = true;
    stock.value = variant.stock;
    stock.className = 'inv-input stock-input';
    stockGroup.append(stock);

    const priceGroup = node('label', '', 'inv-field');
    priceGroup.append(node('span', 'Price (BDT)', 'inv-field-label'));
    const price = document.createElement('input');
    price.type = 'number';
    price.min = 0;
    price.max = 1000000;
    price.step = '0.01';
    price.required = true;
    price.value = (variant.unit_price_paisa / 100).toFixed(2);
    price.className = 'inv-input price-input';
    priceGroup.append(price);

    const activeGroup = node('label', '', 'inv-field');
    activeGroup.append(node('span', 'Status', 'inv-field-label'));
    const active = document.createElement('select');
    active.className = 'inv-select';
    for (const [val, label] of [['true', 'Active'], ['false', 'Inactive']]) {
      const option = node('option', label);
      option.value = val;
      active.append(option);
    }
    active.value = String(variant.active);
    activeGroup.append(active);

    const save = node('button', '', 'inv-save-btn');
    save.type = 'submit';
    save.title = 'Save stock and price';
    save.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg> <span>Save</span>';

    controls.append(stockGroup, priceGroup, activeGroup, save);
    row.append(info, controls);

    row.addEventListener('submit', event => {
      event.preventDefault();
      run(async () => {
        save.disabled = true;
        save.innerHTML = '<span class="spinner"></span>';
        try {
          await api(`/seller/catalog/${variant.variant_id}`, {
            method: 'PUT',
            body: JSON.stringify({
              expected_version: variant.version,
              stock: Number(stock.value),
              unit_price_paisa: paisa(price.value),
              active: active.value === 'true'
            })
          });
          catalog = await api('/seller/catalog');
          renderCatalog();
          notice('message', 'Catalog variant updated.');
        } finally {
          save.disabled = false;
          save.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg> <span>Save</span>';
        }
      });
    });
    $('catalog-list').append(row);
  }
  if (!catalog.length) {
    const empty = node('div', '', 'empty-card');
    empty.innerHTML = '<span class="empty-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg></span><strong>No product variants yet</strong><p class="small muted">Add your first product above to track stock automatically.</p>';
    $('catalog-list').append(empty);
  }
}

async function openWorkspace(session) {
  csrf = session.csrf_token;
  if ($('seller-name')) $('seller-name').textContent = session.seller_id;
  if ($('shop-label')) $('shop-label').textContent = session.seller_id;
  if ($('merchant-initials')) {
    $('merchant-initials').textContent = (session.seller_id || 'LS').slice(0, 2).toUpperCase();
  }
  $('login-panel').hidden = true;
  $('workspace').hidden = false;
  await refresh();
  selectOrder(null);
}

$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.target.querySelector('button');
  const originalText = button.innerHTML;
  button.disabled = true;
  button.innerHTML = '<span class="spinner"></span> Opening desk…';
  try {
    const session = await request('/session', {
      method: 'POST',
      headers: {'X-Requested-With': 'checkout-app'},
      body: JSON.stringify({key: $('seller-key').value})
    });
    $('seller-key').value = '';
    notice('login-message');
    await openWorkspace(session);
  } catch (error) {
    notice('login-message', error.message, true);
  } finally {
    button.disabled = false;
    button.innerHTML = originalText;
  }
});

const fillDemoBtn = $('fill-demo-key-btn');
if (fillDemoBtn) {
  fillDemoBtn.addEventListener('click', () => {
    $('seller-key').value = 'demo-seller-key';
    const submitBtn = $('login-form').querySelector('button');
    if (submitBtn) submitBtn.disabled = false;
    $('login-form').requestSubmit();
  });
}

const copyDemoBtn = $('copy-demo-key-btn');
if (copyDemoBtn) {
  copyDemoBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText('demo-seller-key');
      const prev = copyDemoBtn.textContent;
      copyDemoBtn.textContent = 'Copied!';
      setTimeout(() => { copyDemoBtn.textContent = prev; }, 1800);
    } catch {
      $('seller-key').value = 'demo-seller-key';
    }
  });
}

$('logout').addEventListener('click', () => {
  if (canLeave()) run(async () => {
    await api('/session', {method: 'DELETE'});
    csrf = '';
    orders = [];
    catalog = [];
    renderCatalog();
    $('catalog-form').reset();
    selectOrder(null);
    $('workspace').hidden = true;
    $('login-panel').hidden = false;
  });
});

$('new-order').addEventListener('click', () => { if (canLeave()) selectOrder(null); });
$('add-item').addEventListener('click', () => { addItem(); changed(); });
form.addEventListener('input', changed);

form.addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    const saveBtn = $('save-draft');
    const originalText = saveBtn.textContent;
    saveBtn.innerHTML = '<span class="spinner"></span> Saving draft…';
    try {
      const body = readDraft();
      const value = await api(selected ? `/seller/orders/${selected.reference}` : '/seller/orders', {
        method: selected ? 'PUT' : 'POST',
        body: JSON.stringify(body)
      });
      selectOrder(value);
      await refresh();
      notice('message', 'Draft saved. Review it, then create a checkout link.');
    } finally {
      saveBtn.textContent = originalText;
    }
  });
});

document.querySelectorAll('.sample-chip').forEach(chip => {
  chip.addEventListener('click', () => {
    const textarea = $('chat-message');
    if (textarea && chip.dataset.msg) {
      textarea.value = chip.dataset.msg;
      textarea.focus();
      notice('message', 'Sample message loaded! Click "Extract order with AI" to parse it.');
    }
  });
});

$('extract').addEventListener('click', () => {
  if (canLeave()) run(async () => {
    const message = $('chat-message').value.trim();
    if (!message) throw new Error('Paste a chat message first.');
    const before = new Set(orders.map(o => o.reference));
    const extractBtn = $('extract');
    const originalText = extractBtn.textContent;
    extractBtn.innerHTML = '<span class="spinner"></span> Extracting from chat…';
    try {
      const extracted = await api('/extract', {method: 'POST', body: JSON.stringify({message})});
      await refresh();
      if (extracted.is_order) {
        selectOrder(orders.find(o => !before.has(o.reference) && o.source === 'chat') || null);
        notice('message', 'Extraction saved as a draft. Review every field, select catalog variant, and add prices.');
      } else {
        notice('message', 'This message was not identified as an order. You can still create a draft manually.');
      }
    } finally {
      extractBtn.textContent = originalText;
    }
  });
});

$('refresh').addEventListener('click', () => {
  if (canLeave()) run(async () => {
    const reference = selected?.reference;
    await refresh();
    selectOrder(orders.find(o => o.reference === reference) || null);
  });
});

$('search').addEventListener('input', renderOrders);
$('filter').addEventListener('change', renderOrders);

document.querySelectorAll('.filter-pill').forEach(pill => {
  pill.addEventListener('click', () => {
    $('filter').value = pill.dataset.filter;
    document.querySelectorAll('.filter-pill').forEach(p => {
      p.classList.toggle('active', p === pill);
      p.setAttribute('aria-selected', p === pill ? 'true' : 'false');
    });
    renderOrders();
  });
});

$('create-link').addEventListener('click', () => run(async () => {
  const linkBtn = $('create-link');
  const originalText = linkBtn.textContent;
  linkBtn.innerHTML = '<span class="spinner"></span> Creating…';
  try {
    const link = await api(`/seller/orders/${selected.reference}/checkout-links`, {method: 'POST', body: '{}'});
    $('share-url').value = new URL(link.buyer_path, location.origin).href;
    $('link-expiry').textContent = 'Link expires: ' + new Date(link.expires_at).toLocaleString();
    $('share-box').hidden = false;
    notice('message', 'Checkout link ready. Copy it into your buyer’s Messenger chat.');
  } finally {
    linkBtn.textContent = originalText;
  }
}));

$('copy-link').addEventListener('click', () => run(async () => {
  const copyBtn = $('copy-link');
  const originalText = copyBtn.textContent;
  try {
    await navigator.clipboard.writeText($('share-url').value);
    copyBtn.innerHTML = '✓ Copied!';
    copyBtn.classList.add('btn-success');
    setTimeout(() => {
      copyBtn.textContent = originalText;
      copyBtn.classList.remove('btn-success');
    }, 2000);
    notice('message', 'Link copied to clipboard.');
  } catch {
    $('share-url').select();
    notice('message', 'Select and copy the link above.');
  }
}));

$('copy-chat-msg')?.addEventListener('click', () => run(async () => {
  const url = $('share-url').value;
  if (!url) return;
  const shop = (selected?.shop_name || 'আমাদের শপ').trim();
  const customer = (selected?.customer_name || '').trim();
  const greeting = customer ? `প্রিয় ${customer},` : 'আসসালামু আলাইকুম!';
  const message = `${greeting} ${shop} থেকে আপনার অর্ডার ড্রাফট তৈরি করা হয়েছে।\nনিচের নিরাপদ লিংকে ক্লিক করে আপনার ডেলিভারি ঠিকানা নিশ্চিত করুন:\n\n${url}\n\n✓ ১০০% ক্যাশ অন ডেলিভারি (পণ্য পেয়ে মূল্য পরিশোধ)\n✓ কোনো অগ্রিম ফি নেই`;

  try {
    await navigator.clipboard.writeText(message);
    const textSpan = $('copy-chat-text');
    if (textSpan) textSpan.textContent = '✓ মেসেজ কপি হয়েছে! চ্যাটে পেস্ট করুন (Copied)';
    setTimeout(() => {
      if (textSpan) textSpan.textContent = 'Copy Messenger message · মেসেঞ্জার বার্তা কপি করুন';
    }, 2500);
    notice('message', 'Ready-to-send Messenger message copied to clipboard.');
  } catch {
    notice('message', 'Could not copy automatically. Copy the link above.');
  }
}));

$('revoke-link').addEventListener('click', () => run(async () => {
  await api(`/seller/orders/${selected.reference}/checkout-links`, {method: 'DELETE'});
  $('share-box').hidden = true;
  notice('message', 'Checkout links revoked.');
}));

$('update-status').addEventListener('click', () => {
  const status = $('next-status').value;
  run(async () => {
    const statusBtn = $('update-status');
    const originalText = statusBtn.textContent;
    statusBtn.innerHTML = '<span class="spinner"></span> Updating…';
    try {
      const reference = selected.reference;
      await refresh();
      const latest = orders.find(order => order.reference === reference);
      if (!latest) throw new Error('Order no longer available. Refresh the order list.');
      if (latest.status !== selected.status) {
        selectOrder(latest);
        throw new Error(`This order is now ${latest.status}. Choose its next status and try again.`);
      }
      if (status === 'confirmed' && !confirm('Has the buyer agreed to these items, delivery details and total?')) return;
      const value = await api(`/seller/orders/${selected.reference}/status`, {method: 'POST', body: JSON.stringify({status})});
      selectOrder(value);
      await refresh();
      notice('message', `Order status updated to ${status}.`);
    } finally {
      statusBtn.textContent = originalText;
    }
  });
});

window.addEventListener('beforeunload', event => {
  if (dirty || shipmentDirty) {
    event.preventDefault();
    event.returnValue = '';
  }
});

$('shipment-form').addEventListener('input', () => {
  shipmentDirty = true;
  updateActions();
});

$('shipment-form').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    const shipBtn = $('save-shipment');
    const originalText = shipBtn.textContent;
    shipBtn.innerHTML = '<span class="spinner"></span> Saving…';
    try {
      const value = await api(`/seller/orders/${selected.reference}/shipment`, {
        method: 'PUT',
        body: JSON.stringify({
          courier_name: $('courier-name').value.trim(),
          tracking_reference: $('courier-reference').value.trim()
        })
      });
      selectOrder(value);
      await refresh();
      notice('message', 'Courier details saved and visible on buyer tracking link.');
    } finally {
      shipBtn.textContent = originalText;
    }
  });
});

$('catalog-form').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    await api('/seller/catalog', {
      method: 'POST',
      body: JSON.stringify({
        product: $('catalog-product').value.trim(),
        size: $('catalog-size').value.trim() || null,
        color: $('catalog-color').value.trim() || null,
        unit_price_paisa: paisa($('catalog-price').value),
        stock: Number($('catalog-stock').value)
      })
    });
    $('catalog-form').reset();
    catalog = await api('/seller/catalog');
    renderCatalog();
    notice('message', 'Variant added. Select it using the item’s Stock tracking field.');
  });
});

$('refresh-catalog').addEventListener('click', () => run(async () => {
  catalog = await api('/seller/catalog');
  renderCatalog();
  notice('message', 'Stock refreshed.');
}));

$('restock-return').addEventListener('click', () => {
  if (!confirm('Have you inspected all returned catalog items and confirmed they can be sold again?')) return;
  run(async () => {
    const value = await api(`/seller/orders/${selected.reference}/restock`, {method: 'POST'});
    selectOrder(value);
    await refresh();
    notice('message', 'Returned stock restored once.');
  });
});

$('login-form').querySelector('button').disabled = false;
request('/session').then(openWorkspace).catch(error => {
  if (error.status !== 401) notice('login-message', error.message, true);
});
