/* DXF パーサ（2D）
 * 対応: LINE, LWPOLYLINE(バルジ), POLYLINE/VERTEX, CIRCLE, ARC, ELLIPSE, SPLINE, INSERT(ブロック), SOLID, HATCH(境界のみ)
 * 出力: { items, warnings, unitsName, scaleToInch }
 */
(function (root) {
  'use strict';
  const G = (typeof module !== 'undefined' && module.exports) ? require('./geom.js') : root.LG;
  const T = (k, v) => (root.LI18N ? root.LI18N.t(k, v) : k);

  const UNITS = { 0: null, 1: ['inch', 1], 2: ['feet', 12], 4: ['mm', 1 / 25.4], 5: ['cm', 1 / 2.54], 6: ['m', 1000 / 25.4] };

  function tokenize(text) {
    const lines = text.split(/\r\n|\r|\n/);
    const pairs = [];
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = parseInt(lines[i].trim(), 10);
      if (isNaN(code)) { i--; continue; }
      pairs.push([code, lines[i + 1]]);
    }
    return pairs;
  }

  /** pairs を 0 コードで区切ったエンティティ列に */
  function groupEntities(pairs, from, to) {
    const ents = [];
    let cur = null;
    for (let i = from; i < to; i++) {
      const [c, v] = pairs[i];
      if (c === 0) { cur = { type: v.trim(), codes: [] }; ents.push(cur); }
      else if (cur) cur.codes.push([c, v]);
    }
    return ents;
  }
  const num = (v) => parseFloat(v);
  function first(e, code, def) { for (const [c, v] of e.codes) if (c === code) return v; return def; }
  function firstNum(e, code, def) { const v = first(e, code); return v === undefined ? def : num(v); }

  function parse(text, opts) {
    opts = opts || {};
    const warnings = [];
    const pairs = tokenize(text);
    // セクション分割
    const sections = {};
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === 0 && pairs[i][1].trim() === 'SECTION' && pairs[i + 1] && pairs[i + 1][0] === 2) {
        const name = pairs[i + 1][1].trim();
        let j = i + 2;
        while (j < pairs.length && !(pairs[j][0] === 0 && pairs[j][1].trim() === 'ENDSEC')) j++;
        sections[name] = [i + 2, j];
        i = j;
      }
    }
    // ヘッダ: 単位
    let insunits = 0;
    if (sections.HEADER) {
      const [a, b] = sections.HEADER;
      for (let i = a; i < b; i++) {
        if (pairs[i][0] === 9 && pairs[i][1].trim() === '$INSUNITS' && pairs[i + 1]) insunits = parseInt(pairs[i + 1][1], 10) || 0;
      }
    }
    let unitsName, scale;
    if (opts.units && opts.units !== 'auto') {
      const u = { mm: ['mm', 1 / 25.4], inch: ['inch', 1], cm: ['cm', 1 / 2.54], m: ['m', 1000 / 25.4] }[opts.units];
      unitsName = u[0]; scale = u[1];
    } else if (UNITS[insunits]) { unitsName = UNITS[insunits][0]; scale = UNITS[insunits][1]; }
    else { unitsName = T('units.mmAssumed'); scale = 1 / 25.4; }

    // レイヤー
    const layers = {};
    if (sections.TABLES) {
      const ents = groupEntities(pairs, sections.TABLES[0], sections.TABLES[1]);
      for (const e of ents) {
        if (e.type !== 'LAYER') continue;
        const name = first(e, 2, '').trim();
        const col = parseInt(first(e, 62, '7'), 10);
        const tc = first(e, 420);
        const flags = parseInt(first(e, 70, '0'), 10);
        layers[name] = { aci: Math.abs(col), off: col < 0 || (flags & 1) === 1, rgb: tc !== undefined ? intToRgb(parseInt(tc, 10)) : null };
      }
    }
    // ブロック
    const blocks = {};
    if (sections.BLOCKS) {
      const ents = groupEntities(pairs, sections.BLOCKS[0], sections.BLOCKS[1]);
      let cur = null;
      for (const e of ents) {
        if (e.type === 'BLOCK') { cur = { name: first(e, 2, '').trim(), bx: firstNum(e, 10, 0), by: firstNum(e, 20, 0), ents: [] }; blocks[cur.name] = cur; }
        else if (e.type === 'ENDBLK') cur = null;
        else if (cur) cur.ents.push(e);
      }
    }
    const entities = sections.ENTITIES ? groupEntities(pairs, sections.ENTITIES[0], sections.ENTITIES[1]) : [];
    if (!sections.ENTITIES) warnings.push(T('dxf.noEntities'));

    const items = [];
    const skipped = {};
    const tol = 0.0006 / scale; // 円弧の弦誤差 0.0006 inch（ULS ドライバの分割に合わせた値）を図面単位で
    const ID = [1, 0, 0, 1, 0, 0];

    function colorOf(e, inherited) {
      const layerName = (first(e, 8, '0') || '0').trim();
      const layer = layers[layerName];
      const tc = first(e, 420);
      if (tc !== undefined) return intToRgb(parseInt(tc, 10));
      const ci = parseInt(first(e, 62, '256'), 10);
      if (ci === 0) return inherited || [0, 0, 0];          // BYBLOCK
      if (ci === 256 || isNaN(ci)) {                         // BYLAYER
        if (layerName === '0' && inherited) return inherited;
        if (layer) return layer.rgb || G.aciToRgb(layer.aci);
        return [0, 0, 0];
      }
      return G.aciToRgb(ci);
    }
    // エンティティのレイヤー名（ブロック内の "0" レイヤーは挿入側のレイヤーを継承）
    function entLayer(e, inherited) {
      const n = (first(e, 8, '0') || '0').trim();
      return (n === '0' && inherited) ? inherited : n;
    }
    let curLayer = '0';

    function emitVector(pts, closed, rgb, m) {
      if (pts.length < 2) return;
      const tp = pts.map(p => G.apply(m, p[0], p[1]));
      if (closed) {
        const a = tp[0], b = tp[tp.length - 1];
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9) tp.push([a[0], a[1]]);
      }
      items.push({ type: 'vector', rgb, pts: tp, closed: !!closed, layer: curLayer });
    }
    function emitFill(loops, rgb, m) {
      const sp = loops.filter(l => l.length >= 3).map(l => l.map(p => G.apply(m, p[0], p[1])));
      if (sp.length) items.push({ type: 'raster', rgb, subpaths: sp, paint: 'fill', evenOdd: true, layer: curLayer });
    }

    // OCS（押し出し方向 Z<0 のときは X 反転）
    function ocsMat(e) {
      const ez = firstNum(e, 230, 1);
      return ez < 0 ? [-1, 0, 0, 1, 0, 0] : ID;
    }

    function processEntity(e, m, inheritedRgb, depth, inhLayer) {
      const lname = entLayer(e, inhLayer);
      curLayer = lname;
      const rgb = colorOf(e, inheritedRgb);
      const t = e.type;
      switch (t) {
        case 'LINE': {
          emitVector([[firstNum(e, 10, 0), firstNum(e, 20, 0)], [firstNum(e, 11, 0), firstNum(e, 21, 0)]], false, rgb, m);
          break;
        }
        case 'LWPOLYLINE': {
          const flags = parseInt(first(e, 70, '0'), 10);
          const verts = [];
          let cur = null;
          for (const [c, v] of e.codes) {
            if (c === 10) { cur = { x: num(v), y: 0, b: 0 }; verts.push(cur); }
            else if (c === 20 && cur) cur.y = num(v);
            else if (c === 42 && cur) cur.b = num(v);
          }
          const pts = bulgePolyline(verts, (flags & 1) === 1, tol);
          emitVector(pts, (flags & 1) === 1, rgb, G.matMul(ocsMat(e), m));
          break;
        }
        case 'CIRCLE': {
          const cx = firstNum(e, 10, 0), cy = firstNum(e, 20, 0), r = firstNum(e, 40, 0);
          const pts = G.arcPoints(cx, cy, r, 0, Math.PI * 2, tol);
          pts[pts.length - 1] = pts[0].slice();
          emitVector(pts, true, rgb, G.matMul(ocsMat(e), m));
          break;
        }
        case 'ARC': {
          const cx = firstNum(e, 10, 0), cy = firstNum(e, 20, 0), r = firstNum(e, 40, 0);
          let a0 = firstNum(e, 50, 0) * Math.PI / 180, a1 = firstNum(e, 51, 360) * Math.PI / 180;
          while (a1 <= a0) a1 += Math.PI * 2;
          emitVector(G.arcPoints(cx, cy, r, a0, a1, tol), false, rgb, G.matMul(ocsMat(e), m));
          break;
        }
        case 'ELLIPSE': {
          const cx = firstNum(e, 10, 0), cy = firstNum(e, 20, 0);
          const mx = firstNum(e, 11, 1), my = firstNum(e, 21, 0);
          const ratio = firstNum(e, 40, 1);
          let t0 = firstNum(e, 41, 0), t1 = firstNum(e, 42, Math.PI * 2);
          while (t1 <= t0) t1 += Math.PI * 2;
          const a = Math.hypot(mx, my), ang = Math.atan2(my, mx);
          const n = Math.max(8, Math.ceil((t1 - t0) / G.segAngle(a * Math.max(ratio, 0.05), tol)));
          const pts = [];
          for (let i = 0; i <= n; i++) {
            const tt = t0 + (t1 - t0) * i / n;
            const x = a * Math.cos(tt), y = a * ratio * Math.sin(tt);
            pts.push([cx + x * Math.cos(ang) - y * Math.sin(ang), cy + x * Math.sin(ang) + y * Math.cos(ang)]);
          }
          const full = Math.abs(t1 - t0 - Math.PI * 2) < 1e-6;
          emitVector(pts, full, rgb, G.matMul(ocsMat(e), m));
          break;
        }
        case 'SPLINE': {
          const pts = splinePoints(e, tol);
          const flags = parseInt(first(e, 70, '0'), 10);
          if (pts.length >= 2) emitVector(pts, (flags & 1) === 1, rgb, m);
          break;
        }
        case 'POLYLINE': {
          // VERTEX は後続エンティティ（processList 側で収集）
          break;
        }
        case 'SOLID': case 'TRACE': {
          const p = [[firstNum(e, 10, 0), firstNum(e, 20, 0)], [firstNum(e, 11, 0), firstNum(e, 21, 0)],
                     [firstNum(e, 13, 0), firstNum(e, 23, 0)], [firstNum(e, 12, 0), firstNum(e, 22, 0)]];
          emitFill([p], rgb, G.matMul(ocsMat(e), m));
          break;
        }
        case 'HATCH': {
          const loops = hatchLoops(e, tol);
          if (loops.length) emitFill(loops, rgb, G.matMul(ocsMat(e), m));
          break;
        }
        case 'INSERT': {
          const name = first(e, 2, '').trim();
          const b = blocks[name];
          if (!b) { warn(T('dxf.noBlock', { name })); break; }
          if (depth > 16) { warn(T('dxf.deepBlock')); break; }
          const ix = firstNum(e, 10, 0), iy = firstNum(e, 20, 0);
          const sx = firstNum(e, 41, 1), sy = firstNum(e, 42, 1);
          const rot = firstNum(e, 50, 0) * Math.PI / 180;
          const cols = parseInt(first(e, 70, '1'), 10) || 1, rows = parseInt(first(e, 71, '1'), 10) || 1;
          const cs = firstNum(e, 44, 0), rs = firstNum(e, 45, 0);
          const cos = Math.cos(rot), sin = Math.sin(rot);
          for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
            const ox = c * cs, oy = r * rs;
            // ブロック座標 → (−基点) → 拡大 → 配列オフセット → 回転 → 挿入点
            const local = [sx, 0, 0, sy, -b.bx * sx + ox, -b.by * sy + oy];
            const rotm = [cos, sin, -sin, cos, ix, iy];
            const mm = G.matMul(G.matMul(local, rotm), G.matMul(ocsMat(e), m));
            processList(b.ents, mm, rgb, depth + 1, lname);
          }
          break;
        }
        case 'TEXT': case 'MTEXT': case 'ATTRIB': case 'ATTDEF':
          skip(T('dxf.text', { t })); break;
        case 'DIMENSION': case 'LEADER': case 'MLEADER':
          skip(T('dxf.dim', { t })); break;
        case 'POINT': case 'VIEWPORT': case 'SEQEND': case 'VERTEX': break;
        case 'IMAGE': skip(T('dxf.image')); break;
        default: skip(t);
      }
    }

    function processList(ents, m, inheritedRgb, depth, inhLayer) {
      for (let i = 0; i < ents.length; i++) {
        const e = ents[i];
        if (e.type === 'POLYLINE') {
          const flags = parseInt(first(e, 70, '0'), 10);
          const verts = [];
          let j = i + 1;
          for (; j < ents.length && ents[j].type === 'VERTEX'; j++) {
            const vf = parseInt(first(ents[j], 70, '0'), 10);
            if (vf & 16) continue; // スプラインのフレーム制御点
            verts.push({ x: firstNum(ents[j], 10, 0), y: firstNum(ents[j], 20, 0), b: firstNum(ents[j], 42, 0) });
          }
          if (j < ents.length && ents[j].type === 'SEQEND') j++;
          i = j - 1;
          if (flags & (16 | 64)) { skip(T('dxf.mesh')); continue; }
          curLayer = entLayer(e, inhLayer);
          const rgb = colorOf(e, inheritedRgb);
          emitVector(bulgePolyline(verts, (flags & 1) === 1, tol), (flags & 1) === 1, rgb, G.matMul(ocsMat(e), m));
          continue;
        }
        processEntity(e, m, inheritedRgb, depth, inhLayer);
      }
    }
    function warn(s) { if (!warnings.includes(s)) warnings.push(s); }
    function skip(s) { skipped[s] = (skipped[s] || 0) + 1; }

    // 図面単位 → inch、Y 反転は後でまとめて
    const toInch = [scale, 0, 0, -scale, 0, 0];
    processList(entities, toInch, null, 0, null);

    for (const k in skipped) warnings.push(T('dxf.skipped', { what: k, n: skipped[k] }));

    // レイヤー一覧（図形のあるものだけ。TABLES の順）。OFF / フリーズのレイヤーは初期状態 OFF
    const used = new Set(items.map(it => it.layer));
    const order = Object.keys(layers).filter(n => used.has(n));
    used.forEach(n => { if (!order.includes(n)) order.push(n); });
    const layerList = order.map(n => ({ name: n, visible: !(layers[n] && layers[n].off) }));

    return { items, warnings, unitsName, scaleToInch: scale, layers: layerList };
  }

  function intToRgb(v) { return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; }

  /** バルジ付き頂点列 → 折れ線 */
  function bulgePolyline(verts, closed, tol) {
    const pts = [];
    const n = verts.length;
    if (!n) return pts;
    const segs = closed ? n : n - 1;
    pts.push([verts[0].x, verts[0].y]);
    for (let i = 0; i < segs; i++) {
      const a = verts[i], b = verts[(i + 1) % n];
      if (Math.abs(a.b) < 1e-9) { pts.push([b.x, b.y]); continue; }
      const theta = 4 * Math.atan(a.b); // 中心角（符号付き）
      const dx = b.x - a.x, dy = b.y - a.y;
      const c = Math.hypot(dx, dy);
      if (c < 1e-12) continue;
      const r = c / (2 * Math.sin(Math.abs(theta) / 2));
      // 中心（弦の中点から左法線方向へ）
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const f = (1 - a.b * a.b) / (4 * a.b);
      const cx = mx - dy * f, cy = my + dx * f;
      const a0 = Math.atan2(a.y - cy, a.x - cx);
      const arc = G.arcPoints(cx, cy, r, a0, a0 + theta, tol);
      for (let k = 1; k < arc.length; k++) pts.push(arc[k]);
      pts[pts.length - 1] = [b.x, b.y];
    }
    return pts;
  }

  /** SPLINE（NURBS）を評価 */
  function splinePoints(e, tol) {
    const deg = parseInt(first(e, 71, '3'), 10);
    const knots = [], ctrl = [], weights = [], fit = [];
    let cur = null, fcur = null;
    for (const [c, v] of e.codes) {
      if (c === 40) knots.push(num(v));
      else if (c === 41) weights.push(num(v));
      else if (c === 10) { cur = [num(v), 0]; ctrl.push(cur); }
      else if (c === 20 && cur) cur[1] = num(v);
      else if (c === 11) { fcur = [num(v), 0]; fit.push(fcur); }
      else if (c === 21 && fcur) fcur[1] = num(v);
    }
    if (ctrl.length < 2 || knots.length !== ctrl.length + deg + 1) return fit.length >= 2 ? fit : ctrl;
    const w = weights.length === ctrl.length ? weights : ctrl.map(() => 1);
    const t0 = knots[deg], t1 = knots[knots.length - deg - 1];
    // 制御ポリゴン長から分割数を決める
    const L = G.polyLength(ctrl);
    const n = Math.min(5000, Math.max(16, Math.ceil(L / (tol * 20)), ctrl.length * 8));
    const pts = [];
    for (let i = 0; i <= n; i++) {
      const t = t0 + (t1 - t0) * i / n;
      pts.push(deBoor(deg, knots, ctrl, w, Math.min(t, t1 - 1e-12 * Math.abs(t1 || 1)), i === n ? t1 : null));
    }
    pts[pts.length - 1] = deBoor(deg, knots, ctrl, w, t1 - 1e-9 * Math.max(1, Math.abs(t1 - t0)));
    return pts;
  }
  function deBoor(p, U, P, W, t) {
    let k = p;
    for (let i = p; i < U.length - p - 1; i++) if (t >= U[i] && t < U[i + 1]) { k = i; break; }
    const d = [];
    for (let j = 0; j <= p; j++) {
      const pi = P[Math.min(P.length - 1, Math.max(0, j + k - p))];
      const wi = W[Math.min(W.length - 1, Math.max(0, j + k - p))];
      d.push([pi[0] * wi, pi[1] * wi, wi]);
    }
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const i = j + k - p;
        const den = U[i + p - r + 1] - U[i];
        const a = den === 0 ? 0 : (t - U[i]) / den;
        d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1], (1 - a) * d[j - 1][2] + a * d[j][2]];
      }
    }
    const q = d[p];
    return [q[0] / q[2], q[1] / q[2]];
  }

  /** HATCH の境界ループ */
  function hatchLoops(e, tol) {
    const loops = [];
    const codes = e.codes;
    let i = 0;
    // 91 = 境界ループ数
    while (i < codes.length && codes[i][0] !== 91) i++;
    if (i >= codes.length) return loops;
    const nLoops = parseInt(codes[i][1], 10); i++;
    for (let L = 0; L < nLoops && i < codes.length; L++) {
      while (i < codes.length && codes[i][0] !== 92) i++;
      if (i >= codes.length) break;
      const type = parseInt(codes[i][1], 10); i++;
      const pts = [];
      if (type & 2) { // ポリライン境界
        let hasBulge = 0, closed = 0, nv = 0;
        for (; i < codes.length; i++) {
          const c = codes[i][0];
          if (c === 72) hasBulge = parseInt(codes[i][1], 10);
          else if (c === 73) closed = parseInt(codes[i][1], 10);
          else if (c === 93) { nv = parseInt(codes[i][1], 10); i++; break; }
        }
        const verts = [];
        let cur = null;
        for (; i < codes.length && verts.length <= nv; i++) {
          const [c, v] = codes[i];
          if (c === 10) { if (verts.length === nv) break; cur = { x: num(v), y: 0, b: 0 }; verts.push(cur); }
          else if (c === 20 && cur) cur.y = num(v);
          else if (c === 42 && cur) cur.b = num(v);
          else if (c !== 10 && c !== 20 && c !== 42) break;
        }
        loops.push(bulgePolyline(verts, true, tol));
      } else { // エッジ境界
        let ne = 0;
        for (; i < codes.length; i++) if (codes[i][0] === 93) { ne = parseInt(codes[i][1], 10); i++; break; }
        for (let k = 0; k < ne && i < codes.length; k++) {
          while (i < codes.length && codes[i][0] !== 72) i++;
          if (i >= codes.length) break;
          const et = parseInt(codes[i][1], 10); i++;
          const vals = {};
          const order = [];
          for (; i < codes.length && codes[i][0] !== 72 && codes[i][0] !== 92 && codes[i][0] !== 97; i++) {
            const c = codes[i][0];
            if (!(c in vals)) vals[c] = [];
            vals[c].push(num(codes[i][1])); order.push(c);
          }
          const g = (c, j) => (vals[c] && vals[c][j || 0]) || 0;
          if (et === 1) { pts.push([g(10), g(20)], [g(11), g(21)]); }
          else if (et === 2) {
            let a0 = g(50) * Math.PI / 180, a1 = g(51) * Math.PI / 180;
            const ccw = vals[73] ? g(73) !== 0 : true;
            if (!ccw) { a0 = -a0; a1 = -a1; }
            if (ccw) while (a1 <= a0) a1 += Math.PI * 2; else while (a1 >= a0) a1 -= Math.PI * 2;
            pts.push(...G.arcPoints(g(10), g(20), g(40), a0, a1, tol));
          } else if (et === 3) {
            const cx = g(10), cy = g(20), mx = g(11), my = g(21), ratio = g(40);
            let a0 = g(50) * Math.PI / 180, a1 = g(51) * Math.PI / 180;
            while (a1 <= a0) a1 += Math.PI * 2;
            const a = Math.hypot(mx, my), ang = Math.atan2(my, mx);
            for (let s = 0; s <= 32; s++) {
              const tt = a0 + (a1 - a0) * s / 32, x = a * Math.cos(tt), y = a * ratio * Math.sin(tt);
              pts.push([cx + x * Math.cos(ang) - y * Math.sin(ang), cy + x * Math.sin(ang) + y * Math.cos(ang)]);
            }
          } else if (et === 4) { // スプライン: 制御点で近似
            const xs = vals[10] || [], ys = vals[20] || [];
            for (let s = 0; s < xs.length; s++) pts.push([xs[s], ys[s] || 0]);
          }
        }
        if (pts.length >= 3) loops.push(pts);
      }
    }
    return loops;
  }

  const D = { parse };
  if (typeof module !== 'undefined' && module.exports) module.exports = D; else root.LDXF = D;
})(typeof self !== 'undefined' ? self : this);
