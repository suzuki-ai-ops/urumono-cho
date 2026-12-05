/*
 * 売るもの帳 — 純粋ロジック（DOM・IndexedDBに依存しない計算処理）
 * ブラウザでは window.UruLogic、Node（テスト）では module.exports として使う。
 */
(function (root) {
  'use strict';

  const STATUSES = ['保管中', '出品準備中', '出品中', '売却済み', '保留'];
  const SOLD = '売却済み';
  const PLATFORMS = ['メルカリ', 'ヤフオク', 'ラクマ', 'その他'];
  const DEFAULT_CATEGORIES = ['家電', 'スマホ・タブレット', 'ファッション', 'ゲーム', '本・漫画', 'バイク用品', 'その他'];
  const DEFAULT_LOCATIONS = ['リビング棚', '押し入れ', 'ガレージ'];
  const EXPORT_APP_ID = 'urumono-cho';
  const EXPORT_VERSION = 1;

  const isSold = (item) => item.status === SOLD;
  const hasNumber = (v) => typeof v === 'number' && Number.isFinite(v);

  /** 売却済みで購入価格がある場合のみ利益を返す。それ以外は null。 */
  function profitOf(item) {
    if (!isSold(item) || !hasNumber(item.soldPrice) || !hasNumber(item.purchasePrice)) return null;
    return item.soldPrice - item.purchasePrice;
  }

  /** 一覧・カードに出す価格：売却済みは売却価格、それ以外は想定売値。 */
  function displayPrice(item) {
    return isSold(item) && hasNumber(item.soldPrice) ? item.soldPrice : item.expectedPrice;
  }

  /** ホームの資産サマリー。 */
  function summarize(items) {
    const statusCounts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
    let assetTotal = 0;
    let soldTotal = 0;
    let profitTotal = 0;
    let profitItemCount = 0;
    const assetByCategory = new Map();

    for (const item of items) {
      if (item.status in statusCounts) statusCounts[item.status] += 1;
      if (isSold(item)) {
        soldTotal += hasNumber(item.soldPrice) ? item.soldPrice : 0;
        const p = profitOf(item);
        if (p !== null) {
          profitTotal += p;
          profitItemCount += 1;
        }
      } else {
        const price = hasNumber(item.expectedPrice) ? item.expectedPrice : 0;
        assetTotal += price;
        assetByCategory.set(item.category, (assetByCategory.get(item.category) || 0) + price);
      }
    }

    const categoryShares = [...assetByCategory.entries()]
      .filter(([, amount]) => amount > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([category, amount]) => ({ category, amount, ratio: assetTotal > 0 ? amount / assetTotal : 0 }));

    return { assetTotal, soldTotal, profitTotal, profitItemCount, statusCounts, categoryShares };
  }

  /** 絞り込み（カテゴリ・保管場所・ステータス・キーワード）と並び替えを同時に適用する。 */
  function filterAndSort(items, query) {
    const q = query || {};
    const keyword = (q.keyword || '').trim().toLowerCase();
    const terms = keyword ? keyword.split(/\s+/) : [];

    const filtered = items.filter((item) => {
      if (q.category && item.category !== q.category) return false;
      if (q.location && item.location !== q.location) return false;
      if (q.status && item.status !== q.status) return false;
      if (terms.length) {
        const haystack = [item.name, item.memo, item.category, item.location, item.platform]
          .filter(Boolean).join(' ').toLowerCase();
        if (!terms.every((t) => haystack.includes(t))) return false;
      }
      return true;
    });

    const comparators = {
      newest: (a, b) => b.createdAt - a.createdAt,
      oldest: (a, b) => a.createdAt - b.createdAt,
      priceHigh: (a, b) => displayPrice(b) - displayPrice(a) || b.createdAt - a.createdAt,
      priceLow: (a, b) => displayPrice(a) - displayPrice(b) || b.createdAt - a.createdAt,
    };
    return filtered.sort(comparators[q.sort] || comparators.newest);
  }

  /** 分析：カテゴリ別の件数・金額（資産＝売却済み以外、売上＝売却済み）。 */
  function categoryBreakdown(items, categories) {
    const rows = new Map();
    const rowFor = (name) => {
      if (!rows.has(name)) rows.set(name, { category: name, stockCount: 0, stockAmount: 0, soldCount: 0, soldAmount: 0, profit: 0 });
      return rows.get(name);
    };
    (categories || []).forEach(rowFor);
    for (const item of items) {
      const row = rowFor(item.category);
      if (isSold(item)) {
        row.soldCount += 1;
        row.soldAmount += hasNumber(item.soldPrice) ? item.soldPrice : 0;
        row.profit += profitOf(item) || 0;
      } else {
        row.stockCount += 1;
        row.stockAmount += hasNumber(item.expectedPrice) ? item.expectedPrice : 0;
      }
    }
    return [...rows.values()];
  }

  /** 分析：直近 monthCount か月の月別売却額・利益（売却日基準）。 */
  function monthlySales(items, monthCount, now) {
    const base = now ? new Date(now) : new Date();
    const months = [];
    for (let i = monthCount - 1; i >= 0; i--) {
      const d = new Date(base.getFullYear(), base.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      months.push({ key, label: `${d.getMonth() + 1}月`, year: d.getFullYear(), sales: 0, profit: 0, count: 0 });
    }
    const byKey = new Map(months.map((m) => [m.key, m]));
    for (const item of items) {
      if (!isSold(item) || !item.soldDate) continue;
      const month = byKey.get(item.soldDate.slice(0, 7));
      if (!month) continue;
      month.sales += hasNumber(item.soldPrice) ? item.soldPrice : 0;
      month.profit += profitOf(item) || 0;
      month.count += 1;
    }
    return months;
  }

  /** フォーム入力値を検証し、エラーメッセージの配列を返す（空なら OK）。 */
  function validateItem(item) {
    const errors = [];
    if (!item.photos || item.photos.length === 0) errors.push('写真を1枚以上追加してください');
    if (!item.name || !item.name.trim()) errors.push('商品名を入力してください');
    if (!item.category) errors.push('カテゴリを選んでください');
    if (!hasNumber(item.expectedPrice) || item.expectedPrice < 0) errors.push('想定売値を0以上の数字で入力してください');
    if (item.purchasePrice !== null && (!hasNumber(item.purchasePrice) || item.purchasePrice < 0)) errors.push('購入価格は0以上の数字で入力してください');
    if (!item.location) errors.push('保管場所を選んでください');
    if (!STATUSES.includes(item.status)) errors.push('ステータスを選んでください');
    if (isSold(item)) {
      if (!hasNumber(item.soldPrice) || item.soldPrice < 0) errors.push('売却価格を0以上の数字で入力してください');
      if (!item.soldDate) errors.push('売却日を入力してください');
    }
    return errors;
  }

  /** 金額入力（全角数字・カンマ混じり可）を数値に。空欄は null、不正値は NaN。 */
  function parseYen(text) {
    const normalized = String(text ?? '')
      .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
      .replace(/[,，\s¥￥円]/g, '');
    if (normalized === '') return null;
    if (!/^\d+$/.test(normalized)) return NaN;
    return Number(normalized);
  }

  function formatYen(n) {
    const v = hasNumber(n) ? Math.round(n) : 0;
    return (v < 0 ? '-¥' : '¥') + Math.abs(v).toLocaleString('ja-JP');
  }

  /** エクスポート用のJSONオブジェクトを作る（写真は dataURL 文字列化済みのものを受け取る）。 */
  function buildExport(items, settings, exportedAt) {
    return {
      app: EXPORT_APP_ID,
      version: EXPORT_VERSION,
      exportedAt: exportedAt || new Date().toISOString(),
      settings: { categories: [...settings.categories], locations: [...settings.locations] },
      items,
    };
  }

  /** インポートJSONを検証・正規化する。不正なら Error を投げる。 */
  function parseImport(data) {
    if (!data || typeof data !== 'object') throw new Error('JSONの形式が正しくありません');
    if (data.app !== EXPORT_APP_ID) throw new Error('売るもの帳のバックアップファイルではありません');
    if (!Array.isArray(data.items)) throw new Error('アイテムのデータが見つかりません');
    const strList = (v, fallback) => (Array.isArray(v) && v.every((s) => typeof s === 'string') && v.length ? v : fallback);
    const settings = {
      categories: strList(data.settings && data.settings.categories, DEFAULT_CATEGORIES),
      locations: strList(data.settings && data.settings.locations, DEFAULT_LOCATIONS),
    };
    const numOrNull = (v) => (hasNumber(v) ? v : null);
    const items = data.items.map((raw, i) => {
      if (!raw || typeof raw.id !== 'string' || typeof raw.name !== 'string') {
        throw new Error(`${i + 1}件目のアイテムが壊れています`);
      }
      return {
        id: raw.id,
        name: raw.name,
        category: String(raw.category || ''),
        expectedPrice: hasNumber(raw.expectedPrice) ? raw.expectedPrice : 0,
        purchasePrice: numOrNull(raw.purchasePrice),
        location: String(raw.location || ''),
        status: STATUSES.includes(raw.status) ? raw.status : STATUSES[0],
        platform: PLATFORMS.includes(raw.platform) ? raw.platform : '',
        soldPrice: numOrNull(raw.soldPrice),
        soldDate: typeof raw.soldDate === 'string' ? raw.soldDate : '',
        memo: typeof raw.memo === 'string' ? raw.memo : '',
        photos: Array.isArray(raw.photos) ? raw.photos.filter((p) => typeof p === 'string' && p.startsWith('data:image/')) : [],
        createdAt: hasNumber(raw.createdAt) ? raw.createdAt : Date.now(),
        updatedAt: hasNumber(raw.updatedAt) ? raw.updatedAt : Date.now(),
      };
    });
    return { settings, items };
  }

  /** 長辺 maxSide に収まる縮小後サイズ（拡大はしない）。 */
  function fitSize(width, height, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
  }

  const api = {
    STATUSES, SOLD, PLATFORMS, DEFAULT_CATEGORIES, DEFAULT_LOCATIONS,
    isSold, profitOf, displayPrice, summarize, filterAndSort, categoryBreakdown, monthlySales,
    validateItem, parseYen, formatYen, buildExport, parseImport, fitSize,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.UruLogic = api;
})(typeof self !== 'undefined' ? self : this);
