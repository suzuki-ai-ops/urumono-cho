/*
 * 受け入れ条件のうち、ロジックと静的ファイルで確かめられる部分のテスト。
 * 実行：node --test tests/acceptance.test.js   （Node 18 以上。依存パッケージなし）
 * 先に node tools/make-icons.js でアイコンPNGを生成しておくこと（(f) のテストで確認する）。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const L = require('../logic.js');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

let seq = 0;
function item(overrides) {
  seq += 1;
  return {
    id: `id-${seq}`, name: `商品${seq}`, category: '家電', expectedPrice: 1000, purchasePrice: null,
    location: 'リビング棚', status: '保管中', platform: '', soldPrice: null, soldDate: '', memo: '',
    photos: [], createdAt: 1_700_000_000_000 + seq * 1000, updatedAt: 1_700_000_000_000 + seq * 1000,
    ...overrides,
  };
}

// ---------- (a) 登録がホームの合計・件数に即反映 ----------
test('(a) 登録するとホームの資産合計とステータス別件数が変わる', () => {
  const items = [item({ expectedPrice: 8500 }), item({ expectedPrice: 32000, status: '出品中' })];
  const before = L.summarize(items);
  assert.equal(before.assetTotal, 40500);
  assert.equal(before.statusCounts['保管中'], 1);
  assert.equal(before.statusCounts['出品中'], 1);

  items.push(item({ expectedPrice: 5000, status: '保留' }));
  const after = L.summarize(items);
  assert.equal(after.assetTotal, 45500);
  assert.equal(after.statusCounts['保留'], 1);
  assert.deepEqual(Object.keys(after.statusCounts), ['保管中', '出品準備中', '出品中', '売却済み', '保留']);
});

test('(a) カテゴリ別資産の割合は売却済みを除いて計算される', () => {
  const s = L.summarize([
    item({ category: '家電', expectedPrice: 3000 }),
    item({ category: 'ゲーム', expectedPrice: 1000 }),
    item({ category: 'ゲーム', expectedPrice: 9999, status: '売却済み', soldPrice: 9000, soldDate: '2026-11-01' }),
  ]);
  assert.deepEqual(s.categoryShares.map((c) => [c.category, c.amount, c.ratio]), [['家電', 3000, 0.75], ['ゲーム', 1000, 0.25]]);
});

// ---------- (b) 売却済みで売却価格・日を入力でき、合計と利益に反映 ----------
test('(b) 売却済みにすると資産から外れ、売却済み合計と利益に反映される', () => {
  const a = item({ expectedPrice: 15000, purchasePrice: 10000, photos: ['photo'] });
  const items = [a, item({ expectedPrice: 2000 })];
  assert.equal(L.summarize(items).assetTotal, 17000);

  Object.assign(a, { status: '売却済み', soldPrice: 14000, soldDate: '2026-11-30' });
  assert.deepEqual(L.validateItem(a), []);
  const s = L.summarize(items);
  assert.equal(s.assetTotal, 2000);
  assert.equal(s.soldTotal, 14000);
  assert.equal(s.profitTotal, 4000);
  assert.equal(s.statusCounts['売却済み'], 1);
});

test('(b) 購入価格が空なら利益は計算しない（売却済み合計には入る）', () => {
  const sold = item({ status: '売却済み', soldPrice: 5000, soldDate: '2026-11-01', purchasePrice: null });
  assert.equal(L.profitOf(sold), null);
  const s = L.summarize([sold]);
  assert.equal(s.soldTotal, 5000);
  assert.equal(s.profitTotal, 0);
  assert.equal(s.profitItemCount, 0);
});

test('写真が1枚も無いと保存できない（写真は必須）', () => {
  const errors = L.validateItem(item({ photos: [] }));
  assert.ok(errors.some((e) => e.includes('写真')));
  assert.deepEqual(L.validateItem(item({ photos: ['photo'] })), []);
});

test('(b) 売却済みなのに売却価格・売却日が無いと保存できない', () => {
  const errors = L.validateItem(item({ status: '売却済み', soldPrice: null, soldDate: '' }));
  assert.ok(errors.some((e) => e.includes('売却価格')));
  assert.ok(errors.some((e) => e.includes('売却日')));
});

test('(b) 月別集計は売却日の月に入る', () => {
  const months = L.monthlySales([
    item({ status: '売却済み', soldPrice: 5000, purchasePrice: 3000, soldDate: '2026-11-03' }),
    item({ status: '売却済み', soldPrice: 2000, soldDate: '2026-10-20' }),
    item({ status: '売却済み', soldPrice: 9999, soldDate: '2025-01-01' }), // 範囲外
  ], 6, new Date(2026, 10, 30));
  assert.deepEqual(months.map((m) => m.key), ['2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']);
  assert.deepEqual(months.slice(-2).map((m) => [m.sales, m.profit, m.count]), [[2000, 0, 1], [5000, 2000, 1]]);
});

// ---------- (c) 絞り込み・検索・並び替えの併用 ----------
test('(c) カテゴリ・保管場所・ステータス・キーワード・並び替えを同時に使える', () => {
  const items = [
    item({ name: 'ワイヤレスイヤホン', category: '家電', location: '押し入れ', status: '保管中', expectedPrice: 8500 }),
    item({ name: 'ワイヤレスマウス', category: '家電', location: '押し入れ', status: '保管中', expectedPrice: 1200 }),
    item({ name: 'ワイヤレス充電器', category: '家電', location: 'ガレージ', status: '保管中', expectedPrice: 3000 }),
    item({ name: 'ワイヤレスキーボード', category: '家電', location: '押し入れ', status: '出品中', expectedPrice: 4000 }),
    item({ name: 'ワイヤレスコントローラー', category: 'ゲーム', location: '押し入れ', status: '保管中', expectedPrice: 5000 }),
  ];
  const q = { keyword: 'ワイヤレス', category: '家電', location: '押し入れ', status: '保管中', sort: 'priceLow' };
  assert.deepEqual(L.filterAndSort(items, q).map((i) => i.name), ['ワイヤレスマウス', 'ワイヤレスイヤホン']);
  assert.deepEqual(L.filterAndSort(items, { ...q, sort: 'priceHigh' }).map((i) => i.name), ['ワイヤレスイヤホン', 'ワイヤレスマウス']);
});

test('(c) 並び替え：登録日の新旧・価格の高低（売却済みは売却価格で比較）', () => {
  const old = item({ name: 'old', expectedPrice: 100 });
  const mid = item({ name: 'mid', expectedPrice: 99999, status: '売却済み', soldPrice: 50, soldDate: '2026-11-01' });
  const neu = item({ name: 'new', expectedPrice: 300 });
  const names = (sort) => L.filterAndSort([mid, neu, old], { sort }).map((i) => i.name);
  assert.deepEqual(names('newest'), ['new', 'mid', 'old']);
  assert.deepEqual(names('oldest'), ['old', 'mid', 'new']);
  assert.deepEqual(names('priceHigh'), ['new', 'old', 'mid']);
  assert.deepEqual(names('priceLow'), ['mid', 'old', 'new']);
});

test('(c) キーワードはメモも対象・スペース区切りはAND・大文字小文字を区別しない', () => {
  const items = [item({ name: 'iPhone 12', memo: '箱あり 美品' }), item({ name: 'iPhone 8', memo: '傷あり' })];
  assert.deepEqual(L.filterAndSort(items, { keyword: 'iphone 美品' }).map((i) => i.name), ['iPhone 12']);
});

// ---------- (e) JSON輸出入で復元 ----------
test('(e) エクスポート → インポートで同じ内容に戻る', () => {
  const items = [
    item({ name: '写真つき', photos: ['data:image/jpeg;base64,AAAA'], memo: 'メモ', purchasePrice: 500 }),
    item({ name: '売れた', status: '売却済み', soldPrice: 1500, soldDate: '2026-11-02', platform: 'メルカリ' }),
  ];
  const settings = { categories: ['家電', '自作カテゴリ'], locations: ['倉庫'] };
  const json = JSON.stringify(L.buildExport(items, settings, '2026-11-30T00:00:00.000Z'));
  const restored = L.parseImport(JSON.parse(json));
  assert.deepEqual(restored.items, items);
  assert.deepEqual(restored.settings, settings);
});

test('(e) 他アプリのJSONや壊れたデータは拒否する', () => {
  assert.throws(() => L.parseImport({ app: 'other', items: [] }), /売るもの帳/);
  assert.throws(() => L.parseImport({ app: 'urumono-cho', items: [{ name: 'idなし' }] }), /壊れています/);
});

// ---------- 入力値の解釈 ----------
test('金額入力：全角・カンマ・円記号を許容し、空欄は null', () => {
  assert.equal(L.parseYen('１５,０００円'), 15000);
  assert.equal(L.parseYen('¥8,500'), 8500);
  assert.equal(L.parseYen(''), null);
  assert.ok(Number.isNaN(L.parseYen('12a')));
  assert.equal(L.formatYen(-1200), '-¥1,200');
});

test('写真の縮小サイズ：長辺1024px、小さい画像は拡大しない', () => {
  assert.deepEqual(L.fitSize(4032, 3024, 1024), { width: 1024, height: 768 });
  assert.deepEqual(L.fitSize(3024, 4032, 1024), { width: 768, height: 1024 });
  assert.deepEqual(L.fitSize(800, 600, 1024), { width: 800, height: 600 });
});

// ---------- (d) オフライン動作 / (f) ホーム画面追加：静的チェック ----------
test('(d) Service Worker が登録され、起動に必要なファイルを全部キャッシュする', () => {
  assert.match(read('app.js'), /serviceWorker\.register\('\.\/sw\.js'\)/);
  const sw = read('sw.js');
  const shell = sw.match(/const APP_SHELL = \[([\s\S]*?)\]/)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  for (const f of ['./', './index.html', './style.css', './logic.js', './app.js', './manifest.json']) assert.ok(shell.includes(f), f);
  for (const f of shell.filter((f) => f !== './')) assert.ok(fs.existsSync(path.join(ROOT, f)), `${f} が存在する`);
  // index.html が参照するローカルファイルは全部キャッシュ対象
  const refs = [...read('index.html').matchAll(/(?:src|href)="([^"#:]+)"/g)].map((m) => `./${m[1]}`);
  const optional = sw.match(/const OPTIONAL_ASSETS = \[([\s\S]*?)\]/)[1];
  for (const r of refs) assert.ok(shell.includes(r) || optional.includes(r), `${r} がキャッシュ対象`);
  // 外部CDNに依存していない
  assert.doesNotMatch(read('index.html'), /(src|href)="https?:/);
});

test('(f) manifest とアイコン（PNG のサイズまで）がそろっている', () => {
  const m = JSON.parse(read('manifest.json'));
  assert.equal(m.name, '売るもの帳');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url.startsWith('./'), true, 'GitHub Pages のサブパスで動くよう相対パス');
  const html = read('index.html');
  assert.match(html, /rel="manifest" href="manifest.json"/);
  assert.match(html, /rel="apple-touch-icon" href="apple-touch-icon.png"/);
  for (const [file, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
    const buf = fs.readFileSync(path.join(ROOT, file));
    assert.equal(buf.toString('ascii', 1, 4), 'PNG', `${file} は PNG`);
    assert.equal(buf.readUInt32BE(16), size, `${file} 幅`);
    assert.equal(buf.readUInt32BE(20), size, `${file} 高さ`);
  }
  assert.ok(m.icons.some((i) => i.sizes === '192x192') && m.icons.some((i) => i.sizes === '512x512'));
});
