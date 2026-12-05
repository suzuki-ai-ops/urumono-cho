#!/usr/bin/env node
/*
 * アイコン生成スクリプト（依存なし・Node標準の zlib だけで PNG を書き出す）
 *   node tools/make-icons.js
 * 出力：icon-192.png / icon-512.png / apple-touch-icon.png（180px）
 * 絵柄：青地に白い家のライン＋白い値札。maskable の安全領域（中央80%）に収まるよう配置。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT_DIR = path.join(__dirname, '..');
const TARGETS = [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]];
const SUPERSAMPLE = 4;

const BG_TOP = [0x2a, 0x58, 0xe6];
const BG_BOTTOM = [0x12, 0x34, 0xb8];
const WHITE = [255, 255, 255];

// ---- 幾何ヘルパー（座標は 0〜1 の正規化座標） ----
function distToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function distToPolyline(px, py, pts) {
  let d = Infinity;
  for (let i = 0; i < pts.length - 1; i++) d = Math.min(d, distToSegment(px, py, pts[i], pts[i + 1]));
  return d;
}
function insidePolygon(px, py, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const rotate = ([x, y], deg, [cx, cy]) => {
  const r = (deg * Math.PI) / 180;
  return [cx + x * Math.cos(r) - y * Math.sin(r), cy + x * Math.sin(r) + y * Math.cos(r)];
};

// ---- 絵柄の定義 ----
const STROKE = 0.06;
const ROOF = [[0.17, 0.52], [0.5, 0.22], [0.83, 0.52]];
const WALLS = [[0.27, 0.47], [0.27, 0.79], [0.73, 0.79], [0.73, 0.47]];

const TAG_CENTER = [0.5, 0.625];
const TAG_ANGLE = -30;
const TAG_CORNER = 0.018; // 角丸の半径
// 値札（左が尖った五角形）。角丸ぶん内側に縮めた形を定義し、距離で太らせる。
const TAG_CORE = [[-0.135, 0], [-0.062, -0.058], [0.118, -0.058], [0.118, 0.058], [-0.062, 0.058]]
  .map((p) => rotate(p, TAG_ANGLE, TAG_CENTER));
const TAG_HOLE = { c: rotate([-0.058, 0], TAG_ANGLE, TAG_CENTER), r: 0.021 };

function colorAt(x, y) {
  const inRoof = distToPolyline(x, y, ROOF) <= STROKE / 2;
  const inWalls = distToPolyline(x, y, WALLS) <= STROKE / 2;
  const closedTag = [...TAG_CORE, TAG_CORE[0]];
  const inTag = insidePolygon(x, y, TAG_CORE) || distToPolyline(x, y, closedTag) <= TAG_CORNER;
  const inHole = Math.hypot(x - TAG_HOLE.c[0], y - TAG_HOLE.c[1]) <= TAG_HOLE.r;
  if (inRoof || inWalls || (inTag && !inHole)) return WHITE;
  return BG_TOP.map((c, i) => c + (BG_BOTTOM[i] - c) * y);
}

// ---- ラスタライズ＆PNG書き出し ----
function render(size) {
  const rowLen = size * 3 + 1;
  const raw = Buffer.alloc(rowLen * size);
  for (let py = 0; py < size; py++) {
    raw[py * rowLen] = 0; // filter: none
    for (let px = 0; px < size; px++) {
      const acc = [0, 0, 0];
      for (let sy = 0; sy < SUPERSAMPLE; sy++) {
        for (let sx = 0; sx < SUPERSAMPLE; sx++) {
          const c = colorAt((px + (sx + 0.5) / SUPERSAMPLE) / size, (py + (sy + 0.5) / SUPERSAMPLE) / size);
          acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2];
        }
      }
      const n = SUPERSAMPLE * SUPERSAMPLE;
      const o = py * rowLen + 1 + px * 3;
      raw[o] = Math.round(acc[0] / n); raw[o + 1] = Math.round(acc[1] / n); raw[o + 2] = Math.round(acc[2] / n);
    }
  }
  return encodePng(size, size, raw);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function encodePng(w, h, raw) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const [name, size] of TARGETS) {
  fs.writeFileSync(path.join(OUT_DIR, name), render(size));
  console.log(`wrote ${name} (${size}x${size})`);
}
