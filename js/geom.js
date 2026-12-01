/* 共通ジオメトリ・色ユーティリティ
 * 内部単位はすべて inch。座標系は加工エリア左上原点・Y 下向き（ULS と同じ）。
 */
(function (root) {
  'use strict';

  // ULS UCP の 8 色ペン（カラーテーブルの既定順）
  const PENS = [
    { id: 0, key: 'black',   name: 'Black',   ja: '黒',       rgb: [0, 0, 0] },
    { id: 1, key: 'red',     name: 'Red',     ja: '赤',       rgb: [255, 0, 0] },
    { id: 2, key: 'green',   name: 'Green',   ja: '緑',       rgb: [0, 255, 0] },
    { id: 3, key: 'yellow',  name: 'Yellow',  ja: '黄',       rgb: [255, 255, 0] },
    { id: 4, key: 'blue',    name: 'Blue',    ja: '青',       rgb: [0, 0, 255] },
    { id: 5, key: 'magenta', name: 'Magenta', ja: 'マゼンタ', rgb: [255, 0, 255] },
    { id: 6, key: 'cyan',    name: 'Cyan',    ja: 'シアン',   rgb: [0, 255, 255] },
    { id: 7, key: 'orange',  name: 'Orange',  ja: 'オレンジ', rgb: [255, 102, 0] },
  ];

  function colorDist2(a, b) {
    const dr = a[0] - b[0], dg = a[1] - b[1], db = a[2] - b[2];
    return dr * dr + dg * dg + db * db;
  }

  /** RGB → 最も近い ULS ペン。exact: 完全一致かどうか */
  function nearestPen(rgb) {
    let best = 0, bd = Infinity;
    for (const p of PENS) {
      const d = colorDist2(rgb, p.rgb);
      if (d < bd) { bd = d; best = p.id; }
    }
    return { pen: best, exact: bd === 0, dist: Math.sqrt(bd) };
  }

  function rgbHex(rgb) {
    return '#' + rgb.map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
  }

  // AutoCAD Color Index → RGB（近似。1〜9 と 250〜255 は標準値）
  const ACI_BASE = {
    1: [255, 0, 0], 2: [255, 255, 0], 3: [0, 255, 0], 4: [0, 255, 255], 5: [0, 0, 255],
    6: [255, 0, 255], 7: [0, 0, 0] /* 白/黒 → 黒扱い */, 8: [128, 128, 128], 9: [192, 192, 192],
    250: [51, 51, 51], 251: [80, 80, 80], 252: [105, 105, 105], 253: [130, 130, 130], 254: [190, 190, 190], 255: [255, 255, 255],
  };
  function hsv2rgb(h, s, v) {
    const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) [r, g, b] = [c, x, 0]; else if (h < 120) [r, g, b] = [x, c, 0];
    else if (h < 180) [r, g, b] = [0, c, x]; else if (h < 240) [r, g, b] = [0, x, c];
    else if (h < 300) [r, g, b] = [x, 0, c]; else [r, g, b] = [c, 0, x];
    return [(r + m) * 255, (g + m) * 255, (b + m) * 255].map(Math.round);
  }
  function aciToRgb(i) {
    i = Math.abs(i | 0);
    if (ACI_BASE[i]) return ACI_BASE[i].slice();
    if (i >= 10 && i <= 249) {
      const hue = (Math.floor(i / 10) - 1) * 15;
      const k = i % 10;
      const val = [1, 1, 0.65, 0.65, 0.5, 0.5, 0.3, 0.3, 0.15, 0.15][k];
      const sat = k % 2 === 0 ? 1 : 0.5;
      return hsv2rgb(hue % 360, sat, val);
    }
    return [0, 0, 0];
  }

  /** 3 次ベジェを許容誤差 tol で折れ線化（始点は含めない） */
  function flattenCubic(p0, p1, p2, p3, tol, out, depth) {
    depth = depth || 0;
    // 平坦度: 制御点と弦の距離
    const dx = p3[0] - p0[0], dy = p3[1] - p0[1];
    const d1 = Math.abs((p1[0] - p3[0]) * dy - (p1[1] - p3[1]) * dx);
    const d2 = Math.abs((p2[0] - p3[0]) * dy - (p2[1] - p3[1]) * dx);
    const len2 = dx * dx + dy * dy;
    const flat = len2 > 1e-18
      ? (d1 + d2) * (d1 + d2) < tol * tol * len2 * 4
      : (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p0[0], p2[1] - p0[1])) < tol;
    if (flat || depth > 16) { out.push([p3[0], p3[1]]); return; }
    const m01 = mid(p0, p1), m12 = mid(p1, p2), m23 = mid(p2, p3);
    const m012 = mid(m01, m12), m123 = mid(m12, m23), m = mid(m012, m123);
    flattenCubic(p0, m01, m012, m, tol, out, depth + 1);
    flattenCubic(m, m123, m23, p3, tol, out, depth + 1);
  }
  function mid(a, b) { return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }

  /** 円弧 (中心, 半径, 開始角, 終了角[rad], CCW) を折れ線化（両端含む） */
  function arcPoints(cx, cy, r, a0, a1, tol) {
    let sweep = a1 - a0;
    const n = Math.max(2, Math.ceil(Math.abs(sweep) / segAngle(r, tol)));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const a = a0 + sweep * i / n;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
    return pts;
  }
  function segAngle(r, tol) {
    if (r <= tol) return Math.PI / 2;
    return Math.max(2 * Math.acos(1 - tol / r), Math.PI / 180); // 最小 1°
  }

  function polyLength(pts) {
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return L;
  }

  /** 2D アフィン行列 [a,b,c,d,e,f] : x' = a x + c y + e, y' = b x + d y + f */
  function matMul(m1, m2) { // m1 の後に m2 を適用 = m2 * m1 （PDF の cm と同じ「前置」規約: m1 × m2）
    return [
      m1[0] * m2[0] + m1[1] * m2[2],
      m1[0] * m2[1] + m1[1] * m2[3],
      m1[2] * m2[0] + m1[3] * m2[2],
      m1[2] * m2[1] + m1[3] * m2[3],
      m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
      m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
    ];
  }
  function apply(m, x, y) { return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]; }

  /** doc の境界ボックス */
  function docBBox(items) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const add = (p) => { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; };
    for (const it of items) {
      if (it.pts) it.pts.forEach(add);
      if (it.subpaths) it.subpaths.forEach(sp => sp.forEach(add));
    }
    if (!isFinite(x0)) return null;
    return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
  }

  /** 全アイテムを平行移動 */
  function translateItems(items, dx, dy) {
    const t = (p) => { p[0] += dx; p[1] += dy; };
    for (const it of items) {
      if (it.pts) it.pts.forEach(t);
      if (it.subpaths) it.subpaths.forEach(sp => sp.forEach(t));
    }
  }

  const G = { PENS, nearestPen, rgbHex, aciToRgb, flattenCubic, arcPoints, segAngle, polyLength, matMul, apply, docBBox, translateItems };
  if (typeof module !== 'undefined' && module.exports) module.exports = G; else root.LG = G;
})(typeof self !== 'undefined' ? self : this);
