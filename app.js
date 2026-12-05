/*
 * 売るもの帳 — 画面とデータ保存（IndexedDB）
 * 計算処理は logic.js（UruLogic）に分離している。
 */
(() => {
  'use strict';

  const L = window.UruLogic;
  const APP_VERSION = '1.0.0';
  const PHOTO_MAX_SIDE = 1024;
  const PHOTO_QUALITY = 0.8;
  const PHOTO_MAX_COUNT = 5;
  const RECENT_COUNT = 10;
  const MONTHS_IN_CHART = 6;
  /** カテゴリ色（設定順に固定割当。8件目以降は「その他」グレーにまとめる） */
  const CATEGORY_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2'];
  const OVERFLOW_COLOR = '#a8adb9';

  // ============================================================
  // IndexedDB
  // ============================================================
  const db = (() => {
    const NAME = 'urumono-cho';
    const VERSION = 1;
    let dbPromise = null;

    function open() {
      if (!dbPromise) {
        dbPromise = new Promise((resolve, reject) => {
          const req = indexedDB.open(NAME, VERSION);
          req.onupgradeneeded = () => {
            const d = req.result;
            if (!d.objectStoreNames.contains('items')) d.createObjectStore('items', { keyPath: 'id' });
            if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings');
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      }
      return dbPromise;
    }

    async function run(storeNames, mode, work) {
      const d = await open();
      return new Promise((resolve, reject) => {
        const tx = d.transaction(storeNames, mode);
        const result = work(tx);
        tx.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('保存が中断されました'));
      });
    }

    return {
      allItems: () => run('items', 'readonly', (tx) => tx.objectStore('items').getAll()),
      putItem: (item) => run('items', 'readwrite', (tx) => { tx.objectStore('items').put(item); }),
      deleteItem: (id) => run('items', 'readwrite', (tx) => { tx.objectStore('items').delete(id); }),
      putItems: (items) => run('items', 'readwrite', (tx) => { const s = tx.objectStore('items'); items.forEach((i) => s.put(i)); }),
      getSetting: (key) => run('settings', 'readonly', (tx) => tx.objectStore('settings').get(key)),
      putSetting: (key, value) => run('settings', 'readwrite', (tx) => { tx.objectStore('settings').put(value, key); }),
      /** 全データを置き換える（インポート用・1トランザクションで原子的に） */
      replaceAll: (items, settings) => run(['items', 'settings'], 'readwrite', (tx) => {
        const s = tx.objectStore('items');
        s.clear();
        items.forEach((i) => s.put(i));
        const st = tx.objectStore('settings');
        st.put(settings.categories, 'categories');
        st.put(settings.locations, 'locations');
      }),
    };
  })();

  // ============================================================
  // 状態
  // ============================================================
  const state = {
    items: [],
    categories: [...L.DEFAULT_CATEGORIES],
    locations: [...L.DEFAULT_LOCATIONS],
    viewMode: 'grid',
    query: { keyword: '', category: '', location: '', status: '', sort: 'newest' },
    draft: null, // 追加・編集フォームの入力中データ
  };

  const findItem = (id) => state.items.find((i) => i.id === id);

  async function loadAll() {
    const [items, categories, locations, viewMode] = await Promise.all([
      db.allItems(), db.getSetting('categories'), db.getSetting('locations'), db.getSetting('viewMode'),
    ]);
    state.items = items || [];
    if (Array.isArray(categories) && categories.length) state.categories = categories;
    if (Array.isArray(locations) && locations.length) state.locations = locations;
    if (viewMode === 'list' || viewMode === 'grid') state.viewMode = viewMode;
  }

  // ============================================================
  // 小物ユーティリティ
  // ============================================================
  const $view = document.getElementById('view');
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
  const yen = L.formatYen;
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const formatDate = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  };
  /** 'YYYY-MM-DD' → 'YYYY/M/D' */
  const formatDateStr = (s) => (s ? s.replace(/-0?/g, '/') : '');
  const options = (list, selected, emptyLabel) =>
    (emptyLabel !== undefined ? `<option value="">${esc(emptyLabel)}</option>` : '') +
    list.map((v) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(v)}</option>`).join('');

  let toastTimer = null;
  function toast(message) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
  }

  /** 確認ダイアログ（<dialog>非対応環境では window.confirm にフォールバック） */
  function confirmDialog(message, okLabel = 'OK') {
    const dialog = document.getElementById('confirm-dialog');
    if (typeof dialog.showModal !== 'function') return Promise.resolve(window.confirm(message));
    document.getElementById('confirm-message').textContent = message;
    document.getElementById('confirm-ok').textContent = okLabel;
    return new Promise((resolve) => {
      const finish = (ok) => {
        dialog.removeEventListener('click', onClick);
        dialog.removeEventListener('cancel', onCancel);
        if (dialog.open) dialog.close();
        resolve(ok);
      };
      const onClick = (e) => {
        const answer = e.target.closest('[data-answer]');
        if (answer) finish(answer.dataset.answer === 'ok');
      };
      const onCancel = () => finish(false); // Escキー等で閉じた場合
      dialog.addEventListener('click', onClick);
      dialog.addEventListener('cancel', onCancel);
      dialog.showModal();
    });
  }

  // ============================================================
  // 写真（圧縮・表示用URL）
  // ============================================================
  const photoUrls = new WeakMap();
  function photoUrl(blob) {
    if (!photoUrls.has(blob)) photoUrls.set(blob, URL.createObjectURL(blob));
    return photoUrls.get(blob);
  }
  function releasePhotos(blobs) {
    (blobs || []).forEach((b) => {
      const url = photoUrls.get(b);
      if (url) { URL.revokeObjectURL(url); photoUrls.delete(b); }
    });
  }

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('画像を読み込めませんでした')); };
      img.src = url;
    });
  }

  /** 長辺1024pxに縮小してJPEG化（向きはブラウザがEXIFに従って補正） */
  async function compressPhoto(file) {
    const img = await loadImage(file);
    const { width, height } = L.fitSize(img.naturalWidth, img.naturalHeight, PHOTO_MAX_SIDE);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; // 透過PNGの背景を白に
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('画像の変換に失敗しました'))), 'image/jpeg', PHOTO_QUALITY);
    });
  }

  const blobToDataUrl = (blob) => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
  const dataUrlToBlob = async (dataUrl) => (await fetch(dataUrl)).blob();

  const PLACEHOLDER_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h3l2-2h6l2 2h3a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm8 3.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zm0 2a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z"/></svg>';
  function thumbHtml(item, cls = 'thumb') {
    const first = item.photos && item.photos[0];
    return first
      ? `<img class="${cls}" src="${photoUrl(first)}" alt="" loading="lazy">`
      : `<div class="${cls} placeholder">${PLACEHOLDER_SVG}</div>`;
  }
  const badgeHtml = (status) => `<span class="badge st-${esc(status)}">${esc(status)}</span>`;

  // ============================================================
  // ルーティング（#home / #list / #add / #item/<id> / #edit/<id> / #analysis / #settings）
  // ============================================================
  const routes = {
    home: renderHome,
    list: renderList,
    add: () => renderForm(null),
    edit: (id) => renderForm(id),
    item: (id) => renderDetail(id),
    analysis: renderAnalysis,
    settings: renderSettings,
  };
  const TAB_OF_ROUTE = { item: 'list', edit: 'list' };

  function currentRoute() {
    const [name, param] = location.hash.replace(/^#/, '').split('/');
    return Object.prototype.hasOwnProperty.call(routes, name) ? { name, param: param ? decodeURIComponent(param) : undefined } : { name: 'home' };
  }

  function render() {
    const { name, param } = currentRoute();
    if (name !== 'add' && name !== 'edit') state.draft = null;
    const tab = TAB_OF_ROUTE[name] || name;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === tab));
    routes[name](param);
  }

  const go = (hash) => {
    if (location.hash === hash) render();
    else location.hash = hash;
  };

  // ============================================================
  // ホーム
  // ============================================================
  const STATUS_ICONS = {
    '保管中': '<path d="M3 7.5 12 3l9 4.5v9L12 21l-9-4.5z"/><path d="M3 7.5 12 12l9-4.5M12 12v9"/>',
    '出品準備中': '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h4"/>',
    '出品中': '<path d="M4 9.5 5.5 4h13L20 9.5M4 9.5h16M4 9.5V20h16V9.5"/><path d="M9.5 20v-5h5v5"/>',
    '売却済み': '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    '保留': '<circle cx="12" cy="12" r="8.5"/><path d="M10 8.5v7M14 8.5v7"/>',
  };

  function categoryColor(category) {
    const idx = state.categories.indexOf(category);
    return idx >= 0 && idx < CATEGORY_COLORS.length ? CATEGORY_COLORS[idx] : OVERFLOW_COLOR;
  }

  /** カテゴリ別資産のドーナツ（SVG自作）。色はカテゴリの設定順で固定。 */
  function donutHtml(shares, total) {
    if (!shares.length) return '<p class="empty">資産があるアイテムを登録するとグラフが出ます</p>';
    // 8番目以降のカテゴリ（固定色なし）は「その他のカテゴリ」にまとめる
    const colored = shares.filter((s) => categoryColor(s.category) !== OVERFLOW_COLOR);
    const rest = shares.filter((s) => categoryColor(s.category) === OVERFLOW_COLOR);
    const segments = colored.map((s) => ({ ...s, color: categoryColor(s.category) }));
    if (rest.length) {
      const amount = rest.reduce((a, s) => a + s.amount, 0);
      segments.push({ category: rest.length === 1 ? rest[0].category : 'その他のカテゴリ', amount, ratio: amount / total, color: OVERFLOW_COLOR });
    }

    const r = 70;
    const C = 2 * Math.PI * r;
    const gap = segments.length > 1 ? 2 : 0; // 区切りの白い隙間（px）
    let offset = 0;
    const arcs = segments.map((s) => {
      const len = s.ratio * C;
      const dash = Math.max(len - gap, 0.5);
      const arc = `<circle cx="100" cy="100" r="${r}" fill="none" stroke="${s.color}" stroke-width="34"
        stroke-dasharray="${dash} ${C - dash}" stroke-dashoffset="${-offset}" transform="rotate(-90 100 100)">
        <title>${esc(s.category)} ${yen(s.amount)}（${Math.round(s.ratio * 100)}%）</title></circle>`;
      offset += len;
      return arc;
    }).join('');

    const legend = segments.map((s) => `<li><span class="swatch" style="background:${s.color}"></span>
      <span class="lname">${esc(s.category)}</span><span class="lpct">${Math.round(s.ratio * 100)}%</span></li>`).join('');

    return `<div class="donut-wrap">
      <svg class="donut" viewBox="0 0 200 200" role="img" aria-label="カテゴリ別資産の円グラフ">
        ${arcs}
        <text x="100" y="98" text-anchor="middle" class="donut-center-amount">${yen(total)}</text>
        <text x="100" y="118" text-anchor="middle" class="donut-center-label">合計</text>
      </svg>
      <ul class="legend">${legend}</ul>
    </div>`;
  }

  function renderHome() {
    const s = L.summarize(state.items);
    const profitCls = s.profitTotal < 0 ? 'loss' : 'profit';
    const profitMark = s.profitTotal < 0 ? '▼' : '▲';
    const recent = [...state.items].sort((a, b) => b.createdAt - a.createdAt).slice(0, RECENT_COUNT);

    $view.innerHTML = `
      <header class="app-header">
        <h1 class="app-title"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 2l1.9 6.1L18 10l-6.1 1.9L10 18l-1.9-6.1L2 10l6.1-1.9zM19 1l.9 2.6 2.6.9-2.6.9L19 8l-.9-2.6-2.6-.9 2.6-.9z"/></svg>売るもの帳</h1>
        <button class="icon-btn" type="button" data-action="search" aria-label="検索"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5" stroke-linecap="round"/></svg></button>
      </header>

      <h2 class="section-title" style="margin-top:8px">資産サマリー</h2>
      <section class="summary-card">
        <p class="summary-label">現在資産</p>
        <p class="summary-amount" data-testid="asset-total">${yen(s.assetTotal)}</p>
        <dl class="summary-sub">
          <div><dt>売却済み合計</dt><dd data-testid="sold-total">${yen(s.soldTotal)}</dd></div>
          <div><dt>利益</dt><dd class="${profitCls}" data-testid="profit-total">${s.profitItemCount ? profitMark + ' ' : ''}${yen(s.profitTotal)}</dd></div>
        </dl>
        <p class="summary-note">利益は購入価格を入れた売却済みアイテム（${s.profitItemCount}件）のみで計算</p>
      </section>

      <h2 class="section-title">ステータス別</h2>
      <section class="status-grid">
        ${L.STATUSES.map((st) => `<button type="button" class="status-tile st-${esc(st)}" data-status="${esc(st)}">
          <span class="dot"><svg viewBox="0 0 24 24">${STATUS_ICONS[st]}</svg></span>
          <span><span class="name">${esc(st)}</span><br><span class="count" data-testid="count-${esc(st)}">${s.statusCounts[st]}<small>件</small></span></span>
        </button>`).join('')}
      </section>

      <h2 class="section-title">カテゴリ別資産</h2>
      ${donutHtml(s.categoryShares, s.assetTotal)}

      <h2 class="section-title">最近のアイテム</h2>
      ${recent.length ? `<div class="recent-row">${recent.map((item) => `
        <button type="button" class="recent-card" data-open="${esc(item.id)}">
          ${thumbHtml(item)}
          <div class="rname">${esc(item.name)}</div>
          <div class="rmeta">${esc(item.status)}・${yen(L.displayPrice(item))}</div>
        </button>`).join('')}</div>`
        : `<div class="empty">まだアイテムがありません。<br>中央の＋から最初の1つを登録しましょう。<br><a class="btn btn-secondary" href="#add">アイテムを追加</a></div>`}
    `;

    $view.querySelector('[data-action="search"]').addEventListener('click', () => {
      go('#list');
      // hashchange による一覧描画を待ってからフォーカス
      setTimeout(() => { const el = document.getElementById('search'); if (el) el.focus(); }, 60);
    });
    $view.querySelectorAll('[data-status]').forEach((el) => el.addEventListener('click', () => {
      state.query = { ...state.query, status: el.dataset.status, category: '', location: '', keyword: '' };
      go('#list');
    }));
    bindOpenLinks();
  }

  function bindOpenLinks() {
    $view.querySelectorAll('[data-open]').forEach((el) =>
      el.addEventListener('click', () => go(`#item/${encodeURIComponent(el.dataset.open)}`)));
  }

  // ============================================================
  // 一覧
  // ============================================================
  const SORTS = [['newest', '登録日（新しい順）'], ['oldest', '登録日（古い順）'], ['priceHigh', '価格（高い順）'], ['priceLow', '価格（安い順）']];

  function renderList() {
    const q = state.query;
    $view.innerHTML = `
      <h1 class="page-title">一覧</h1>
      <label class="search-box">
        <svg viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5" stroke-linecap="round"/></svg>
        <input id="search" type="search" placeholder="商品を検索" value="${esc(q.keyword)}" enterkeyhint="search" autocomplete="off">
      </label>
      <div class="filter-row">
        <span class="pill-select" data-filter="category"><select aria-label="カテゴリで絞り込み">${options(state.categories, q.category, 'カテゴリ')}</select></span>
        <span class="pill-select" data-filter="location"><select aria-label="保管場所で絞り込み">${options(state.locations, q.location, '保管場所')}</select></span>
        <span class="pill-select" data-filter="status"><select aria-label="ステータスで絞り込み">${options(L.STATUSES, q.status, 'ステータス')}</select></span>
      </div>
      <div class="list-toolbar">
        <span class="result-count" id="result-count"></span>
        <div class="toolbar-right">
          <select id="sort" aria-label="並び替え">${SORTS.map(([v, label]) => `<option value="${v}"${v === q.sort ? ' selected' : ''}>${label}</option>`).join('')}</select>
          <span class="view-toggle" role="group" aria-label="表示切替">
            <button type="button" data-mode="grid" aria-label="グリッド表示" aria-pressed="${state.viewMode === 'grid'}"><svg viewBox="0 0 24 24"><rect x="3" y="3" width="8" height="8" rx="2"/><rect x="13" y="3" width="8" height="8" rx="2"/><rect x="3" y="13" width="8" height="8" rx="2"/><rect x="13" y="13" width="8" height="8" rx="2"/></svg></button>
            <button type="button" data-mode="list" aria-label="リスト表示" aria-pressed="${state.viewMode === 'list'}"><svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="4" rx="1.5"/><rect x="3" y="10" width="18" height="4" rx="1.5"/><rect x="3" y="16" width="18" height="4" rx="1.5"/></svg></button>
          </span>
        </div>
      </div>
      <div id="items"></div>
    `;

    const search = document.getElementById('search');
    search.addEventListener('input', () => { state.query.keyword = search.value; renderItems(); });
    $view.querySelectorAll('[data-filter]').forEach((wrap) => {
      wrap.querySelector('select').addEventListener('change', (e) => {
        state.query[wrap.dataset.filter] = e.target.value;
        renderItems();
      });
    });
    document.getElementById('sort').addEventListener('change', (e) => { state.query.sort = e.target.value; renderItems(); });
    $view.querySelectorAll('[data-mode]').forEach((btn) => btn.addEventListener('click', () => {
      state.viewMode = btn.dataset.mode;
      db.putSetting('viewMode', state.viewMode).catch(() => {});
      $view.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b === btn)));
      renderItems();
    }));
    renderItems();
  }

  /** 一覧の結果部分だけを描き直す（検索入力中にフォーカスを失わないように） */
  function renderItems() {
    const q = state.query;
    $view.querySelectorAll('[data-filter]').forEach((wrap) => wrap.classList.toggle('active', !!q[wrap.dataset.filter]));
    const results = L.filterAndSort(state.items, q);
    const filtering = q.keyword.trim() || q.category || q.location || q.status;
    document.getElementById('result-count').innerHTML = `${results.length}件${filtering ? ` / 全${state.items.length}件 <button type="button" class="clear-filters" id="clear-filters">条件をクリア</button>` : ''}`;

    const container = document.getElementById('items');
    container.className = `items ${state.viewMode}`;
    if (!results.length) {
      container.innerHTML = state.items.length
        ? '<p class="empty">条件に合うアイテムがありません</p>'
        : '<div class="empty">まだアイテムがありません。<br><a class="btn btn-secondary" href="#add">アイテムを追加</a></div>';
    } else {
      container.innerHTML = results.map((item) => `
        <button type="button" class="item-card" data-open="${esc(item.id)}">
          ${thumbHtml(item)}
          <div class="item-body">
            <div class="iname">${esc(item.name)}</div>
            <div class="iprice-row"><span class="iprice">${yen(L.displayPrice(item))}</span>${badgeHtml(item.status)}</div>
            <div class="imeta"><span>📍${esc(item.location)}</span><span>${formatDate(item.createdAt)}</span></div>
          </div>
        </button>`).join('');
    }
    bindOpenLinks();
    const clear = document.getElementById('clear-filters');
    if (clear) clear.addEventListener('click', () => {
      state.query = { keyword: '', category: '', location: '', status: '', sort: q.sort };
      renderList();
    });
  }

  // ============================================================
  // 詳細
  // ============================================================
  const BACK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 4 7 12l8 8"/></svg>';

  function renderDetail(id) {
    const item = findItem(id);
    if (!item) { $view.innerHTML = '<p class="empty">アイテムが見つかりません</p>'; return; }
    const profit = L.profitOf(item);
    const sold = L.isSold(item);
    const rows = [
      ['カテゴリ', esc(item.category)],
      ['ステータス', badgeHtml(item.status)],
      ['想定売値', yen(item.expectedPrice)],
      ['購入価格', item.purchasePrice === null ? '—' : yen(item.purchasePrice)],
      ...(sold ? [
        ['売却価格', item.soldPrice === null ? '—' : yen(item.soldPrice)],
        ['売却日', esc(formatDateStr(item.soldDate)) || '—'],
        ['利益', profit === null ? '<span style="color:var(--muted)">購入価格が未入力のため計算なし</span>' : yen(profit), profit === null ? '' : profit < 0 ? 'loss' : 'profit'],
      ] : []),
      ['保管場所', esc(item.location)],
      ['出品先', esc(item.platform) || '—'],
      ['メモ', esc(item.memo) || '—'],
      ['登録日', formatDate(item.createdAt)],
      ['更新日', formatDate(item.updatedAt)],
    ];

    $view.innerHTML = `
      <div class="subpage-header">
        <button type="button" class="back-btn" data-action="back" aria-label="戻る">${BACK_ICON}</button>
        <h1>アイテム詳細</h1><span></span>
      </div>
      <div class="gallery">${item.photos.length ? item.photos.map((p) => `<img src="${photoUrl(p)}" alt="">`).join('') : `<div class="thumb placeholder">${PLACEHOLDER_SVG}</div>`}</div>
      ${item.photos.length > 1 ? `<p class="gallery-count">← スワイプで${item.photos.length}枚を表示 →</p>` : ''}
      <h2 class="detail-name">${esc(item.name)}</h2>
      <div class="detail-price">${yen(L.displayPrice(item))}<small>${sold ? '売却価格' : '想定売値'}</small></div>
      <dl class="detail-list">${rows.map(([k, v, cls]) => `<div><dt>${k}</dt><dd${cls ? ` class="${cls}"` : ''}>${v}</dd></div>`).join('')}</dl>
      <a class="btn btn-primary" href="#edit/${encodeURIComponent(item.id)}">編集する</a>
    `;
    $view.querySelector('[data-action="back"]').addEventListener('click', goBack);
  }

  function goBack() {
    if (history.length > 1) history.back();
    else go('#list');
  }

  // ============================================================
  // 追加・編集フォーム
  // ============================================================
  function newDraft() {
    return {
      id: null, photos: [], name: '', category: state.categories[0] || '', expectedPrice: '', purchasePrice: '',
      location: state.locations[0] || '', status: L.STATUSES[0], platform: '', soldPrice: '', soldDate: '', memo: '',
    };
  }

  function draftFromItem(item) {
    const str = (n) => (n === null || n === undefined ? '' : String(n));
    return {
      ...item, photos: [...item.photos],
      expectedPrice: str(item.expectedPrice), purchasePrice: str(item.purchasePrice), soldPrice: str(item.soldPrice),
    };
  }

  function renderForm(id) {
    const editing = id ? findItem(id) : null;
    if (id && !editing) { $view.innerHTML = '<p class="empty">アイテムが見つかりません</p>'; return; }
    const draftKey = id || 'new';
    if (!state.draft || state.draft.key !== draftKey) {
      state.draft = { key: draftKey, data: editing ? draftFromItem(editing) : newDraft() };
    }
    const d = state.draft.data;
    // 削除済みのカテゴリ等を持つ既存アイテムでも値を失わないよう、選択肢に含める
    const withCurrent = (list, v) => (v && !list.includes(v) ? [...list, v] : list);

    $view.innerHTML = `
      <div class="subpage-header">
        <button type="button" class="back-btn" data-action="back" aria-label="戻る">${BACK_ICON}</button>
        <h1>${editing ? 'アイテムを編集' : 'アイテムを追加'}</h1><span></span>
      </div>

      <input type="file" id="photo-input" accept="image/*" multiple hidden>
      <div id="photos"></div>

      <div class="form" id="item-form">
        <div class="field stack">
          <label for="f-name">商品名<span class="req">*</span></label>
          <input id="f-name" class="input" data-field="name" value="${esc(d.name)}" placeholder="商品名を入力" autocomplete="off">
        </div>
        <div class="field">
          <label for="f-category">カテゴリ<span class="req">*</span></label>
          <select id="f-category" class="select" data-field="category">${options(withCurrent(state.categories, d.category), d.category)}</select>
        </div>
        <div class="field">
          <label for="f-expected">想定売値 ¥<span class="req">*</span></label>
          <input id="f-expected" class="input money" data-field="expectedPrice" value="${esc(d.expectedPrice)}" inputmode="numeric" placeholder="15000">
        </div>
        <div class="field">
          <label for="f-purchase">購入価格<span class="opt">(任意)</span></label>
          <input id="f-purchase" class="input money" data-field="purchasePrice" value="${esc(d.purchasePrice)}" inputmode="numeric" placeholder="例）10000">
        </div>
        <div class="field">
          <label for="f-location">保管場所<span class="req">*</span></label>
          <select id="f-location" class="select" data-field="location">${options(withCurrent(state.locations, d.location), d.location)}</select>
        </div>
        <div class="field stack">
          <span class="label">ステータス<span class="req">*</span></span>
          <div class="chips" role="group" aria-label="ステータス">
            ${L.STATUSES.map((st) => `<button type="button" class="chip st-${esc(st)}" data-status="${esc(st)}" aria-pressed="${d.status === st}">${esc(st)}</button>`).join('')}
          </div>
        </div>
        <div class="sold-box" id="sold-box"${d.status === L.SOLD ? '' : ' hidden'}>
          <p class="hint">売却済みにしたら、売れた金額と日付を入れてください</p>
          <div class="field">
            <label for="f-sold-price">売却価格 ¥<span class="req">*</span></label>
            <input id="f-sold-price" class="input money" data-field="soldPrice" value="${esc(d.soldPrice)}" inputmode="numeric" placeholder="例）12000">
          </div>
          <div class="field">
            <label for="f-sold-date">売却日<span class="req">*</span></label>
            <input id="f-sold-date" class="input" type="date" data-field="soldDate" value="${esc(d.soldDate)}">
          </div>
        </div>
        <div class="field">
          <label for="f-platform">出品先<span class="opt">(任意)</span></label>
          <select id="f-platform" class="select" data-field="platform">${options(L.PLATFORMS, d.platform, '未設定')}</select>
        </div>
        <div class="field stack">
          <label for="f-memo">メモ<span class="opt" style="display:inline">（任意）</span></label>
          <textarea id="f-memo" class="textarea" data-field="memo" placeholder="商品の詳細、状態、注意点などを記入...">${esc(d.memo)}</textarea>
        </div>
        <div id="form-errors"></div>
        <button type="button" class="btn btn-primary" id="save-btn">保存する</button>
        ${editing ? '<button type="button" class="btn btn-danger-outline" id="delete-btn">このアイテムを削除</button>' : ''}
      </div>
    `;

    renderPhotoStrip();
    $view.querySelector('[data-action="back"]').addEventListener('click', goBack);
    $view.querySelectorAll('[data-field]').forEach((el) => {
      el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', () => { d[el.dataset.field] = el.value; });
    });
    $view.querySelectorAll('.chip[data-status]').forEach((chip) => chip.addEventListener('click', () => {
      d.status = chip.dataset.status;
      $view.querySelectorAll('.chip[data-status]').forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
      const soldBox = document.getElementById('sold-box');
      soldBox.hidden = d.status !== L.SOLD;
      if (d.status === L.SOLD) {
        if (!d.soldDate) { d.soldDate = todayStr(); document.getElementById('f-sold-date').value = d.soldDate; }
        if (!d.soldPrice && d.expectedPrice) { d.soldPrice = d.expectedPrice; document.getElementById('f-sold-price').value = d.soldPrice; }
      }
    }));
    document.getElementById('photo-input').addEventListener('change', onPhotosChosen);
    document.getElementById('save-btn').addEventListener('click', saveDraft);
    if (editing) document.getElementById('delete-btn').addEventListener('click', () => deleteItem(editing));
  }

  function renderPhotoStrip(busyText) {
    const d = state.draft.data;
    const wrap = document.getElementById('photos');
    if (!d.photos.length) {
      wrap.innerHTML = `<button type="button" class="photo-drop" data-action="pick">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h3l2-2h6l2 2h3a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2zm8 3.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zm0 2a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5z"/></svg>
        <strong>写真を追加</strong><span>タップして写真を撮影・選択（最大${PHOTO_MAX_COUNT}枚・必須）</span></button>`;
    } else {
      wrap.innerHTML = `<div class="photo-strip">
        ${d.photos.map((p, i) => `<div class="photo-item">
          <img src="${photoUrl(p)}" alt="写真${i + 1}">
          ${i === 0 ? '<span class="first-label">サムネイル</span>' : ''}
          <span class="photo-actions">
            ${i > 0 ? `<button type="button" data-first="${i}" aria-label="この写真をサムネイルにする">★</button>` : ''}
            <button type="button" data-remove="${i}" aria-label="写真を削除">×</button>
          </span></div>`).join('')}
        ${d.photos.length < PHOTO_MAX_COUNT ? '<button type="button" class="photo-add-small" data-action="pick">＋写真</button>' : ''}
      </div>`;
    }
    if (busyText) wrap.insertAdjacentHTML('beforeend', `<p class="photo-busy">${esc(busyText)}</p>`);

    wrap.querySelectorAll('[data-action="pick"]').forEach((b) => b.addEventListener('click', () => document.getElementById('photo-input').click()));
    wrap.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', () => {
      d.photos.splice(Number(b.dataset.remove), 1);
      renderPhotoStrip();
    }));
    wrap.querySelectorAll('[data-first]').forEach((b) => b.addEventListener('click', () => {
      const [p] = d.photos.splice(Number(b.dataset.first), 1);
      d.photos.unshift(p);
      renderPhotoStrip();
    }));
  }

  async function onPhotosChosen(e) {
    const d = state.draft.data;
    const files = [...e.target.files].slice(0, PHOTO_MAX_COUNT - d.photos.length);
    e.target.value = '';
    if (!files.length) { toast(`写真は最大${PHOTO_MAX_COUNT}枚までです`); return; }
    renderPhotoStrip('写真を圧縮しています…');
    let failed = 0;
    for (const file of files) {
      try { d.photos.push(await compressPhoto(file)); } catch { failed += 1; }
    }
    if (state.draft && state.draft.data === d) renderPhotoStrip();
    if (failed) toast(`${failed}枚の写真を読み込めませんでした`);
  }

  async function saveDraft() {
    const d = state.draft.data;
    const isNew = !d.id;
    const now = Date.now();
    const sold = d.status === L.SOLD;
    const item = {
      id: d.id || newId(),
      name: d.name.trim(),
      category: d.category,
      expectedPrice: L.parseYen(d.expectedPrice),
      purchasePrice: L.parseYen(d.purchasePrice),
      location: d.location,
      status: d.status,
      platform: d.platform,
      soldPrice: sold ? L.parseYen(d.soldPrice) : null,
      soldDate: sold ? d.soldDate : '',
      memo: d.memo.trim(),
      photos: [...d.photos],
      createdAt: d.createdAt || now,
      updatedAt: now,
    };

    const errors = L.validateItem(item);
    const errBox = document.getElementById('form-errors');
    if (errors.length) {
      errBox.innerHTML = `<div class="form-errors"><ul>${errors.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>`;
      errBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    errBox.innerHTML = '';

    const btn = document.getElementById('save-btn');
    btn.disabled = true;
    try {
      await db.putItem(item);
    } catch (err) {
      btn.disabled = false;
      toast(`保存できませんでした：${err.message || err}`);
      return;
    }
    const prev = findItem(item.id);
    if (prev) {
      releasePhotos(prev.photos.filter((p) => !item.photos.includes(p)));
      state.items = state.items.map((i) => (i.id === item.id ? item : i));
    } else {
      state.items.push(item);
    }
    state.draft = null;
    toast(isNew ? '登録しました' : '保存しました');
    if (isNew) go('#home');
    else location.replace(`#item/${encodeURIComponent(item.id)}`);
  }

  async function deleteItem(item) {
    const ok = await confirmDialog(`「${item.name}」を削除しますか？\nこの操作は取り消せません。`, '削除する');
    if (!ok) return;
    try {
      await db.deleteItem(item.id);
    } catch (err) {
      toast(`削除できませんでした：${err.message || err}`);
      return;
    }
    state.items = state.items.filter((i) => i.id !== item.id);
    releasePhotos(item.photos);
    state.draft = null;
    toast('削除しました');
    location.replace('#list');
  }

  // ============================================================
  // 分析
  // ============================================================
  function renderAnalysis() {
    const rows = L.categoryBreakdown(state.items, state.categories).filter((r) => r.stockCount || r.soldCount);
    const totals = rows.reduce((t, r) => ({
      stockCount: t.stockCount + r.stockCount, stockAmount: t.stockAmount + r.stockAmount,
      soldCount: t.soldCount + r.soldCount, soldAmount: t.soldAmount + r.soldAmount, profit: t.profit + r.profit,
    }), { stockCount: 0, stockAmount: 0, soldCount: 0, soldAmount: 0, profit: 0 });
    const months = L.monthlySales(state.items, MONTHS_IN_CHART);
    const maxValue = Math.max(1, ...months.map((m) => Math.max(m.sales, Math.abs(m.profit))));
    const pct = (v) => `${(Math.abs(v) / maxValue) * 100}%`;

    $view.innerHTML = `
      <h1 class="page-title">分析</h1>

      <h2 class="section-title">カテゴリ別の集計</h2>
      ${rows.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>カテゴリ</th><th>資産<br>件数</th><th>資産額</th><th>売却<br>件数</th><th>売上</th><th>利益</th></tr></thead>
        <tbody>${rows.map((r) => `<tr><td>${esc(r.category)}</td><td>${r.stockCount}</td><td>${yen(r.stockAmount)}</td><td>${r.soldCount}</td><td>${yen(r.soldAmount)}</td><td>${yen(r.profit)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td>合計</td><td>${totals.stockCount}</td><td>${yen(totals.stockAmount)}</td><td>${totals.soldCount}</td><td>${yen(totals.soldAmount)}</td><td>${yen(totals.profit)}</td></tr></tfoot>
      </table></div>
      <p class="settings-note">資産＝売却済み以外の想定売値。利益は購入価格を入れた売却済みアイテムのみ。</p>`
      : '<p class="empty">アイテムを登録すると集計が出ます</p>'}

      <h2 class="section-title">月別の売却額・利益（直近${MONTHS_IN_CHART}か月）</h2>
      <div class="bar-legend"><span style="--c:var(--blue)">売却額</span><span style="--c:var(--green)">利益</span><span style="--c:var(--red)">赤字</span></div>
      <div class="bars" style="--n:${months.length}" role="img" aria-label="月別の売却額と利益の棒グラフ">
        ${months.map((m) => `<div class="bar-col" title="${m.year}年${m.label}：売却額 ${yen(m.sales)} / 利益 ${yen(m.profit)}（${m.count}件）">
          <div class="bar sales" style="height:${pct(m.sales)}"></div>
          <div class="bar profit${m.profit < 0 ? ' neg' : ''}" style="height:${pct(m.profit)}"></div>
        </div>`).join('')}
      </div>
      <div class="bar-labels" style="--n:${months.length}">${months.map((m) => `<span>${m.label}</span>`).join('')}</div>
      <div class="table-wrap month-list"><table class="table">
        <thead><tr><th>月</th><th>件数</th><th>売却額</th><th>利益</th></tr></thead>
        <tbody>${[...months].reverse().map((m) => `<tr><td>${m.year}年${m.label}</td><td>${m.count}</td><td>${yen(m.sales)}</td><td>${yen(m.profit)}</td></tr>`).join('')}</tbody>
      </table></div>
    `;
  }

  // ============================================================
  // 設定
  // ============================================================
  const MANAGED_LISTS = {
    categories: { label: 'カテゴリ', field: 'category' },
    locations: { label: '保管場所', field: 'location' },
  };

  function manageCardHtml(key) {
    const { label, field } = MANAGED_LISTS[key];
    const usage = (name) => state.items.filter((i) => i[field] === name).length;
    return `<section class="card" data-list="${key}">
      <ul class="manage-list">${state[key].map((name, i) => `<li>
        <span class="mname">${esc(name)} <span class="mcount">${usage(name)}件</span></span>
        <button type="button" data-rename="${i}">名前変更</button>
        <button type="button" class="del" data-delete="${i}">削除</button>
      </li>`).join('')}</ul>
      <div class="add-row">
        <input class="input" placeholder="新しい${label}" data-new maxlength="30">
        <button type="button" class="btn btn-secondary" data-add>追加</button>
      </div>
    </section>`;
  }

  function renderSettings() {
    $view.innerHTML = `
      <h1 class="page-title">設定</h1>
      <h2 class="section-title">カテゴリ</h2>
      ${manageCardHtml('categories')}
      <h2 class="section-title">保管場所</h2>
      ${manageCardHtml('locations')}

      <h2 class="section-title">バックアップ</h2>
      <section class="card stack-gap">
        <p class="settings-note" style="margin:0">データはこの端末の中だけに保存されています。機種変更やブラウザのデータ削除に備えて、ときどきエクスポートしてください（写真も含まれます）。</p>
        <button type="button" class="btn btn-secondary" id="export-btn">JSONでエクスポート</button>
        <button type="button" class="btn btn-ghost" id="import-btn">JSONからインポート（復元）</button>
        <input type="file" id="import-input" accept="application/json,.json" hidden>
      </section>
      <p class="app-version">売るもの帳 v${APP_VERSION}・アイテム ${state.items.length}件</p>
    `;

    $view.querySelectorAll('[data-list]').forEach(bindManageCard);
    document.getElementById('export-btn').addEventListener('click', exportJson);
    document.getElementById('import-btn').addEventListener('click', () => document.getElementById('import-input').click());
    document.getElementById('import-input').addEventListener('change', importJson);
  }

  function bindManageCard(card) {
    const key = card.dataset.list;
    const { label, field } = MANAGED_LISTS[key];
    const save = async (list) => {
      state[key] = list;
      await db.putSetting(key, list);
    };

    const input = card.querySelector('[data-new]');
    const add = async () => {
      const name = input.value.trim();
      if (!name) return;
      if (state[key].includes(name)) { toast(`「${name}」はすでにあります`); return; }
      await save([...state[key], name]);
      toast(`${label}「${name}」を追加しました`);
      renderSettings();
    };
    card.querySelector('[data-add]').addEventListener('click', add);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) add(); });

    card.querySelectorAll('[data-rename]').forEach((b) => b.addEventListener('click', async () => {
      const oldName = state[key][Number(b.dataset.rename)];
      const answer = window.prompt(`${label}の新しい名前`, oldName);
      const newName = answer === null ? '' : answer.trim();
      if (!newName || newName === oldName) return;
      if (state[key].includes(newName)) { toast(`「${newName}」はすでにあります`); return; }
      // 使用中のアイテムも新しい名前に付け替える
      const affected = state.items.filter((i) => i[field] === oldName).map((i) => ({ ...i, [field]: newName, updatedAt: Date.now() }));
      await db.putItems(affected);
      const byId = new Map(affected.map((i) => [i.id, i]));
      state.items = state.items.map((i) => byId.get(i.id) || i);
      await save(state[key].map((n) => (n === oldName ? newName : n)));
      toast(`「${newName}」に変更しました（${affected.length}件に反映）`);
      renderSettings();
    }));

    card.querySelectorAll('[data-delete]').forEach((b) => b.addEventListener('click', async () => {
      const name = state[key][Number(b.dataset.delete)];
      const used = state.items.filter((i) => i[field] === name).length;
      if (used) { toast(`「${name}」は${used}件で使用中のため削除できません。先に付け替えてください`); return; }
      if (state[key].length <= 1) { toast(`${label}は最低1つ必要です`); return; }
      if (!(await confirmDialog(`${label}「${name}」を削除しますか？`, '削除する'))) return;
      await save(state[key].filter((n) => n !== name));
      toast(`「${name}」を削除しました`);
      renderSettings();
    }));
  }

  async function exportJson() {
    const btn = document.getElementById('export-btn');
    btn.disabled = true;
    try {
      const items = await Promise.all(state.items.map(async (item) => ({
        ...item, photos: await Promise.all(item.photos.map(blobToDataUrl)),
      })));
      const data = L.buildExport(items, { categories: state.categories, locations: state.locations });
      const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
      const d = new Date();
      const filename = `urumono-cho-backup-${todayStr()}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}.json`;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      toast(`${state.items.length}件をエクスポートしました`);
    } catch (err) {
      toast(`エクスポートに失敗しました：${err.message || err}`);
    } finally {
      btn.disabled = false;
    }
  }

  async function importJson(e) {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let parsed;
    try {
      parsed = L.parseImport(JSON.parse(await file.text()));
    } catch (err) {
      toast(`読み込めませんでした：${err.message || err}`);
      return;
    }
    const ok = await confirmDialog(
      `バックアップから${parsed.items.length}件を復元します。\n今この端末にある${state.items.length}件のデータは置き換えられます。よろしいですか？`, '復元する');
    if (!ok) return;
    try {
      const items = await Promise.all(parsed.items.map(async (item) => ({
        ...item, photos: await Promise.all(item.photos.map(dataUrlToBlob)),
      })));
      await db.replaceAll(items, parsed.settings);
      state.items.forEach((i) => releasePhotos(i.photos));
      state.items = items;
      state.categories = parsed.settings.categories;
      state.locations = parsed.settings.locations;
      toast(`${items.length}件を復元しました`);
      renderSettings();
    } catch (err) {
      toast(`復元に失敗しました：${err.message || err}`);
    }
  }

  // ============================================================
  // 起動
  // ============================================================
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service Worker の登録に失敗:', err));
    });
  }

  async function start() {
    registerServiceWorker();
    try {
      await loadAll();
      // 永続化をお願いしておく（ブラウザによる自動削除を避けるため。非対応なら無視）
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
    } catch (err) {
      $view.innerHTML = `<p class="empty">データを読み込めませんでした。<br>${esc(err.message || err)}<br>プライベートブラウズでは保存できない場合があります。</p>`;
      return;
    }
    window.addEventListener('hashchange', render);
    render();
  }

  start();
})();
