/* CNC ツールパス生成（2.5D）
 * 内部単位は mm、座標は ShopBot と同じ X 右・Y 奥（上向き）、原点は材料の左下。
 * - 外形（外側）/ 内側 / 自動（入れ子で外側・内側を判定）/ ライン上 / ポケット / 穴あけ
 * - 複数パス（深さを均等割り）、タブ、ランプ進入、ダウンカット/アップカット（クライム/コンベンショナル）
 * オフセットは Clipper（clipper-lib, Angus Johnson, Boost License）を使う。
 */
(function (root) {
  'use strict';
  const T = (k, v) => (root.LI18N ? root.LI18N.t(k, v) : k);
  const CL = () => root.ClipperLib || (typeof globalThis !== 'undefined' && globalThis.ClipperLib) || null;
  const SC = 1000;            // mm → Clipper の整数座標（1 µm）
  const ARC_TOL = 0.01;       // オフセットの丸め誤差 [mm]
  const SIMPLIFY = 0.003;     // 折れ線の簡略化 [mm]

  // ---------------- 基本関数 ----------------
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function area(pts) {
    let a = 0;
    for (let i = 0, n = pts.length; i < n; i++) { const p = pts[i], q = pts[(i + 1) % n]; a += p[0] * q[1] - q[0] * p[1]; }
    return a / 2;
  }
  function perimeter(loop) { let L = 0; for (let i = 0; i < loop.length; i++) L += dist(loop[i], loop[(i + 1) % loop.length]); return L; }
  function pathLength(p) { let L = 0; for (let i = 1; i < p.length; i++) L += dist(p[i - 1], p[i]); return L; }
  function dedupe(pts, eps) {
    eps = eps || 1e-6;
    const out = [];
    for (const p of pts) if (!out.length || dist(out[out.length - 1], p) > eps) out.push([p[0], p[1]]);
    return out;
  }
  /** 閉じた点列の末尾の重複点を取り除く */
  function openLoop(pts) {
    const out = dedupe(pts);
    while (out.length > 1 && dist(out[0], out[out.length - 1]) < 1e-6) out.pop();
    return out;
  }
  function bbox(paths) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of paths) for (const q of p) { if (q[0] < x0) x0 = q[0]; if (q[0] > x1) x1 = q[0]; if (q[1] < y0) y0 = q[1]; if (q[1] > y1) y1 = q[1]; }
    return isFinite(x0) ? { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 } : null;
  }
  function pointInPoly(pt, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if (((a[1] > pt[1]) !== (b[1] > pt[1])) && (pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0])) inside = !inside;
    }
    return inside;
  }
  function insideEvenOdd(pt, polys) { let c = 0; for (const p of polys) if (pointInPoly(pt, p)) c++; return c % 2 === 1; }

  /** Ramer–Douglas–Peucker */
  function simplify(pts, tol) {
    if (pts.length < 3) return pts.slice();
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const A = pts[a], B = pts[b];
      const dx = B[0] - A[0], dy = B[1] - A[1], L = Math.hypot(dx, dy);
      let md = -1, mi = -1;
      for (let i = a + 1; i < b; i++) {
        const P = pts[i];
        const d = L > 1e-12 ? Math.abs((P[0] - A[0]) * dy - (P[1] - A[1]) * dx) / L : dist(P, A);
        if (d > md) { md = d; mi = i; }
      }
      if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }
  function simplifyLoop(loop, tol) {
    if (loop.length < 4) return loop.slice();
    const s = simplify(loop.concat([loop[0]]), tol);
    s.pop();
    return s.length >= 3 ? s : loop.slice();
  }

  // ---------------- 線をつなぐ ----------------
  /** 開いた線の端点がつながるものを連結し、閉じた輪郭と開いた線に分ける */
  function chain(paths, tol) {
    const closed = [], open = [];
    for (const p of paths) {
      const pts = dedupe(p.pts);
      if (pts.length < 2) continue;
      if (p.closed || (pts.length >= 3 && dist(pts[0], pts[pts.length - 1]) <= tol)) {
        const l = openLoop(pts);
        if (l.length >= 3) closed.push(l); else if (l.length === 2) open.push(l);
      } else open.push(pts);
    }
    // 端点の空間ハッシュ
    const cell = Math.max(tol, 1e-4) * 2;
    const key = (p) => Math.round(p[0] / cell) + ',' + Math.round(p[1] / cell);
    const grid = new Map();
    const addEnd = (i, end) => {
      const p = end ? open[i][open[i].length - 1] : open[i][0];
      const k = key(p);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push([i, end]);
    };
    open.forEach((_, i) => { addEnd(i, 0); addEnd(i, 1); });
    const used = new Uint8Array(open.length);
    const find = (p) => {
      const cx = Math.round(p[0] / cell), cy = Math.round(p[1] / cell);
      let best = null, bd = tol;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const arr = grid.get((cx + dx) + ',' + (cy + dy));
        if (!arr) continue;
        for (const [j, end] of arr) {
          if (used[j]) continue;
          const q = end ? open[j][open[j].length - 1] : open[j][0];
          const d = dist(p, q);
          if (d <= bd) { bd = d; best = [j, end]; }
        }
      }
      return best;
    };
    const outOpen = [];
    for (let i = 0; i < open.length; i++) {
      if (used[i]) continue;
      used[i] = 1;
      let cur = open[i].slice();
      for (let guard = 0; guard < open.length + 1; guard++) {
        if (cur.length >= 3 && dist(cur[0], cur[cur.length - 1]) <= tol) break;
        let f = find(cur[cur.length - 1]);
        if (f) {
          used[f[0]] = 1;
          const seg = open[f[0]];
          const add = f[1] ? seg.slice().reverse() : seg;
          cur = cur.concat(add.slice(1));
          continue;
        }
        f = find(cur[0]);
        if (f) {
          used[f[0]] = 1;
          const seg = open[f[0]];
          const add = f[1] ? seg : seg.slice().reverse();
          cur = add.slice(0, -1).concat(cur);
          continue;
        }
        break;
      }
      if (cur.length >= 3 && dist(cur[0], cur[cur.length - 1]) <= tol) {
        const l = openLoop(cur);
        if (l.length >= 3) closed.push(l);
      } else outOpen.push(cur);
    }
    // 重なった同じ輪郭（AI の塗り＋線など）を 1 つに
    const seen = new Set(), uniq = [];
    let dup = 0;
    for (const l of closed) {
      const b = bbox([l]);
      const k = [b.x0, b.y0, b.x1, b.y1, Math.abs(area(l))].map(v => Math.round(v * 100)).join(',');
      if (seen.has(k)) { dup++; continue; }
      seen.add(k); uniq.push(l);
    }
    // 上から見ると同じ所を行って戻る閉じた線（3D の線など）は、なぞっている外形に直す
    let unfolded = 0;
    const fixed = [];
    for (const l of uniq) { const r = unfoldLoop(l); if (r !== null) { unfolded++; fixed.push(...r); } else fixed.push(l); }
    return { closed: fixed.map(l => simplifyLoop(l, SIMPLIFY)), open: outOpen.map(p => simplify(p, SIMPLIFY)), duplicates: dup, unfolded };
  }
  /** 面積がほぼ 0 の閉じた線（行って戻る・裏返しで重なる）なら、線がなぞる範囲の外形（穴は埋める）を返す。ふつうの線は null */
  function unfoldLoop(l) {
    const C = CL();
    const b = bbox([l]);
    if (!C || !b || !(b.w > 0 && b.h > 0) || Math.abs(area(l)) > 0.01 * b.w * b.h) return null;
    const e = Math.max(Math.hypot(b.w, b.h) * 2e-4, 0.01);
    // 線を幅 2e の帯にして、その外側の輪郭だけを取り、e だけ内側へ戻す
    const co = new C.ClipperOffset(2, ARC_TOL * SC);
    co.AddPath(toCl(l), C.JoinType.jtRound, C.EndType.etClosedLine);
    const out = new C.Paths();
    co.Execute(out, e * SC);
    const loops = out.map(fromCl).map(openLoop).filter(p => p.length >= 3);
    if (!loops.length) return null;
    const big = loops.reduce((a, p) => Math.abs(area(p)) > Math.abs(area(a)) ? p : a);
    const sg = Math.sign(area(big));
    const res = offsetRegion(loops.filter(p => Math.sign(area(p)) === sg), -e);
    const tot = res.reduce((s, p) => s + Math.abs(area(p)), 0);
    return tot > 0.02 * b.w * b.h ? res : null;
  }

  // ---------------- オフセット（Clipper） ----------------
  const toCl = (pts) => pts.map(p => ({ X: Math.round(p[0] * SC), Y: Math.round(p[1] * SC) }));
  const fromCl = (path) => path.map(p => [p.X / SC, p.Y / SC]);
  function union(loops) {
    const C = CL();
    const c = new C.Clipper();
    c.AddPaths(loops.map(toCl), C.PolyType.ptSubject, true);
    const u = new C.Paths();
    c.Execute(C.ClipType.ctUnion, u, C.PolyFillType.pftEvenOdd, C.PolyFillType.pftEvenOdd);
    return u;
  }
  /** 領域（偶奇規則）を delta [mm] だけオフセット。結果は「領域が進行方向の左」の向き（外周 CCW・穴 CW） */
  function offsetRegion(loops, delta) {
    const C = CL();
    const co = new C.ClipperOffset(2, ARC_TOL * SC);
    co.AddPaths(union(loops), C.JoinType.jtRound, C.EndType.etClosedPolygon);
    const out = new C.Paths();
    co.Execute(out, delta * SC);
    return out.map(fromCl).map(p => openLoop(p)).filter(p => p.length >= 3 && Math.abs(area(p)) > 1e-6);
  }
  function offsetPaths(clPaths, delta) {
    const C = CL();
    const co = new C.ClipperOffset(2, ARC_TOL * SC);
    co.AddPaths(clPaths.map(toCl), C.JoinType.jtRound, C.EndType.etClosedPolygon);
    const out = new C.Paths();
    co.Execute(out, delta * SC);
    return out.map(fromCl).map(p => openLoop(p)).filter(p => p.length >= 3 && Math.abs(area(p)) > 1e-6);
  }

  // ---------------- フィレット（ドッグボーン / T ボーン）: シェイプの形を変える ----------------
  const FIL_MIN_TURN = 20 * Math.PI / 180;   // これより緩い角は円弧の折れ線とみなす
  const unit2 = (v) => { const L = Math.hypot(v[0], v[1]); return L > 1e-12 ? [v[0] / L, v[1] / L] : null; };
  /** 閉じた線の角の情報。corner(i) → { P, a（入る向き）, b（出る向き）, convex（線の内側から見て出っ張った角か）} | null（尖っていない） */
  function filletPrep(loop) {
    const pts = openLoop(loop), n = pts.length;
    const sg = area(pts) >= 0 ? 1 : -1;
    const corner = (i) => {
      const P = pts[i], A = pts[(i - 1 + n) % n], B = pts[(i + 1) % n];
      const a = unit2([P[0] - A[0], P[1] - A[1]]), b = unit2([B[0] - P[0], B[1] - P[1]]);
      if (!a || !b) return null;
      const tau = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))); // 曲がる角度
      if (tau < FIL_MIN_TURN || tau > Math.PI - 0.02) return null;
      return { i, P, a, b, convex: (a[0] * b[1] - a[1] * b[0]) * sg > 0 };
    };
    // 頂点 i から step（−1: 手前 / +1: 先）の向きに、まっすぐ続く長さ
    const run = (i, step) => {
      let L = 0, j = i, d0 = null;
      for (let k = 0; k < n; k++) {
        const p = pts[j], jn = (j + step + n) % n, q = pts[jn];
        const d = unit2([q[0] - p[0], q[1] - p[1]]);
        if (d0 && d && d0[0] * d[0] + d0[1] * d[1] < 0.9998) break; // 約 1°
        if (!d0) d0 = d;
        L += dist(p, q); j = jn;
      }
      return L;
    };
    return { pts, n, sg, corner, run };
  }
  /** フィレットを付けられる尖った角の一覧 [{ p:[x,y], convex }]（p は loop の頂点そのもの） */
  function filletCorners(loop) {
    const F = filletPrep(loop), out = [];
    if (F.n < 3) return out;
    for (let i = 0; i < F.n; i++) { const c = F.corner(i); if (c) out.push({ p: [c.P[0], c.P[1]], convex: c.convex }); }
    return out;
  }
  /**
   * 閉じた線 loop の指定した角に、工具が角まで届くための丸い切り欠きを付ける。
   * list: [{ p:[x,y]（角の頂点）, r（円の半径＝工具の半径＋余裕）, mode: 'dogbone'|'tbone', dir: 'long'|'short', side: 'hole'|'part' }]
   *   side 'hole' は線の内側を削る（穴。出っ張った角に付ける）、'part' は外側を削る（部品。凹んだ角に付ける）
   *   dogbone: 角の二等分線の上に円 / tbone: 片方の辺の上に円（'long' は長い辺を延ばす＝短い辺の上、'short' はその逆）
   * 戻り値: { loop, n, pieces }  n は切り欠きを付けた角の数（0 なら loop はそのまま）
   */
  function filletApply(loop, list) {
    const C = CL();
    const F = filletPrep(loop), pts = F.pts, n = F.n;
    if (!C || n < 3 || !list || !list.length) return { loop, n: 0 };
    const disk = (c, at, rho) => {
      // 1 つの頂点を角の点 at に置く（折れ線の円が角まで届くように）
      const segs = Math.max(24, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - 0.005 / rho))));
      const a0 = Math.atan2(at[1] - c[1], at[0] - c[0]);
      return Array.from({ length: segs }, (_, k) => { const a = a0 + 2 * Math.PI * k / segs; return [c[0] + rho * Math.cos(a), c[1] + rho * Math.sin(a)]; });
    };
    const add = [], cut = [];
    for (const f of list) {
      const rho = +f.r;
      if (!(rho > 0) || !f.p) continue;
      let i = -1, bd = 1e-3;
      for (let k = 0; k < n; k++) { const d = dist(pts[k], f.p); if (d < bd) { bd = d; i = k; } }
      if (i < 0) continue;
      const c = F.corner(i);
      if (!c || (f.side === 'hole') !== c.convex) continue;
      const P = c.P, a = c.a, b = c.b;
      let ctr;
      if (f.mode === 'tbone') {
        // 円の中心を辺の上に置く（その辺に垂直な向きへ、反対の壁を半円に削る）
        const la = F.run(i, -1), lb = F.run(i, 1);
        const onIn = f.dir === 'short' ? la >= lb : la <= lb;
        const e = onIn ? [-a[0], -a[1]] : b;
        ctr = [P[0] + e[0] * rho, P[1] + e[1] * rho];
      } else {
        const w = unit2([b[0] - a[0], b[1] - a[1]]); // 削る側（角の内側）の二等分線
        if (!w) continue;
        ctr = [P[0] + w[0] * rho, P[1] + w[1] * rho];
      }
      (f.side === 'hole' ? add : cut).push(disk(ctr, P, rho));
    }
    if (!add.length && !cut.length) return { loop, n: 0 };
    let cur = [pts];
    const run = (type, disks) => {
      if (!disks.length) return;
      const cl = new C.Clipper();
      cl.AddPaths(cur.map(toCl), C.PolyType.ptSubject, true);
      cl.AddPaths(disks.map(toCl), C.PolyType.ptClip, true);
      const out = new C.Paths();
      cl.Execute(type, out, C.PolyFillType.pftNonZero, C.PolyFillType.pftNonZero);
      cur = out.map(fromCl).map(openLoop).filter(p => p.length >= 3 && Math.abs(area(p)) > 1e-6);
    };
    run(C.ClipType.ctUnion, add);
    run(C.ClipType.ctDifference, cut);
    if (!cur.length) return { loop, n: 0 };
    let best = cur.reduce((x, p) => Math.abs(area(p)) > Math.abs(area(x)) ? p : x);
    if ((area(best) >= 0 ? 1 : -1) !== F.sg) best = best.reverse();
    return { loop: best, n: add.length + cut.length, pieces: cur.length };
  }

  // ---------------- 深さ ----------------
  function levels(zTop, depth, passDepth) {
    const n = Math.max(1, Math.ceil(depth / Math.max(0.01, passDepth) - 1e-9));
    return Array.from({ length: n }, (_, i) => zTop - depth * (i + 1) / n);
  }

  /** 閉じた輪郭の開始点を pos に最も近い頂点にする */
  function rotateTo(loop, pos) {
    if (!pos) return loop;
    let bi = 0, bd = Infinity;
    for (let i = 0; i < loop.length; i++) { const d = dist(loop[i], pos); if (d < bd) { bd = d; bi = i; } }
    return bi ? loop.slice(bi).concat(loop.slice(0, bi)) : loop;
  }

  /** 折れ線に沿った距離で位置を求める道具（閉じた輪郭は一周を超えても回り続ける） */
  function walker(pts, closed) {
    const n = pts.length, m = closed ? n : n - 1;
    const S = [0];
    for (let i = 0; i < m; i++) S.push(S[i] + dist(pts[i], pts[(i + 1) % n]));
    const P = S[m];
    const norm = (s) => closed ? ((s % P) + P) % P : Math.max(0, Math.min(P, s));
    const posAt = (s) => {
      s = norm(s);
      let lo = 0, hi = m;
      while (hi - lo > 1) { const md = (lo + hi) >> 1; if (S[md] <= s) lo = md; else hi = md; }
      const a = pts[lo], b = pts[(lo + 1) % n];
      const L = S[lo + 1] - S[lo];
      const f = L > 1e-12 ? (s - S[lo]) / L : 0;
      return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    };
    /** sa と sb の間（両端を除く）にある頂点の位置（進む向きの順） */
    const between = (sa, sb, extra) => {
      const lo = Math.min(sa, sb), hi = Math.max(sa, sb), out = [];
      const vals = S.slice(0, closed ? m : m + 1).concat(extra || []);
      if (closed) {
        for (let k = Math.floor(lo / P); k <= Math.floor(hi / P); k++) for (const v0 of vals) { const v = v0 + k * P; if (v > lo + 1e-9 && v < hi - 1e-9) out.push(v); }
      } else for (const v of vals) if (v > lo + 1e-9 && v < hi - 1e-9) out.push(v);
      out.sort((x, y) => sb > sa ? x - y : y - x);
      return out;
    };
    return { P, posAt, between, norm };
  }

  /** 傾斜進入（ランプ）の設定 → {type: 'smooth'|'zigzag', angle(°), span(mm)}。使わないときは null */
  function rampSpec(op, tool) {
    if (!op || !op.ramp) return null;
    return {
      type: op.rampType === 'zigzag' ? 'zigzag' : 'smooth',
      angle: Math.max(1, Math.min(60, +op.rampAngle > 0 ? +op.rampAngle : 10)),
      span: +op.rampLength > 0 ? +op.rampLength : tool.diameter * 3,
    };
  }
  /** 深さ dz を角度 angle で下りるのに必要な水平の距離 */
  const rampDist = (dz, r) => dz / Math.tan(r.angle * Math.PI / 180);

  /** 閉じた輪郭を複数パスで切る 3D 折れ線（傾斜進入・タブ対応）
   *  各パス: 傾斜で下りる（輪郭に沿う: 一周を超えればらせん状 / ジグザグ: 往復）→ その深さで一周（傾斜の部分も平らに削り直す） */
  function loopCut(loop, zs, zTop, o) {
    const W = walker(loop, true);
    const P = W.P;
    if (P < 1e-6) return null;
    const tabs = o.tabs || [];
    const tabTop = o.tabTop;
    const tabEdges = [];
    for (const t of tabs) tabEdges.push(t[0], t[1]);
    const inTab = (s) => { s = W.norm(s); for (const t of tabs) if (s > t[0] && s < t[1]) return true; return false; };
    const zc = (s, z) => (tabs.length && z < tabTop && inTab(s)) ? tabTop : z;
    const out = [];
    const push = (p, z) => {
      const l = out[out.length - 1];
      if (l && Math.abs(l[0] - p[0]) < 1e-7 && Math.abs(l[1] - p[1]) < 1e-7 && Math.abs(l[2] - z) < 1e-7) return;
      out.push([p[0], p[1], z]);
    };
    // 距離 sa → sb を、高さ za → zb で進む（タブの所は持ち上げる）
    const seg = (sa, sb, za, zb) => {
      if (Math.abs(sb - sa) < 1e-9) return;
      const dir = sb > sa ? 1 : -1;
      const br = W.between(sa, sb, tabEdges);
      br.push(sb);
      const zl = (s) => za + (zb - za) * ((s - sa) / (sb - sa));
      for (const b of br) {
        const p = W.posAt(b);
        const z1 = zc(b - dir * 1e-7, zl(b));
        push(p, z1);
        if (b !== sb) { const z2 = zc(b + dir * 1e-7, zl(b)); if (Math.abs(z2 - z1) > 1e-4) push(p, z2); }
      }
    };
    const r = o.ramp || null;
    let s = 0, zPrev = zTop;
    push(W.posAt(0), r ? zTop : zc(1e-7, zs[0]));
    for (const zk of zs) {
      const dz = zPrev - zk;
      if (r && dz > 1e-6) {
        const d = rampDist(dz, r);
        if (r.type === 'zigzag') {
          const span = Math.max(0.5, Math.min(r.span, P / 2));
          const nT = Math.max(2, Math.ceil(d / span / 2) * 2); // 偶数回で始めの点に戻る
          let dr = 1;
          for (let i = 0; i < nT; i++) { const sb = s + dr * span; seg(s, sb, zPrev - dz * i / nT, zPrev - dz * (i + 1) / nT); s = sb; dr = -dr; }
        } else { seg(s, s + d, zPrev, zk); s += d; }
      } else push(W.posAt(s), zc(s + 1e-7, zk));
      seg(s, s + P, zk, zk);
      s += P; zPrev = zk;
    }
    out.tabMarks = o.marks || tabs.map(t => W.posAt((t[0] + t[1]) / 2));
    return out;
  }

  /** 閉じた輪郭の上で点 p にいちばん近い所: { d（距離）, s（始点からの輪郭に沿った距離） } */
  function arcPos(loop, p) {
    let s = 0, best = { d: Infinity, s: 0 };
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy);
      let u = L > 1e-12 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (L * L) : 0; u = Math.max(0, Math.min(1, u));
      const d = Math.hypot(a[0] + u * dx - p[0], a[1] + u * dy - p[1]);
      if (d < best.d) best = { d, s: s + u * L };
      s += L;
    }
    return best;
  }
  /** 手で置いたタブ（中心の位置 s の一覧）→ 区間 [s0, s1]。gap は工具中心の経路で抜ける長さ。始点をまたぐ区間は 2 つに分ける */
  function tabIntervalsAt(P, centers, gap) {
    const res = [];
    for (const c of centers) {
      const a = c - gap / 2, b = c + gap / 2;
      if (a < 0) { res.push([a + P, P + 1e-9], [-1e-9, b]); }
      else if (b > P) { res.push([a, P + 1e-9], [-1e-9, b - P]); }
      else res.push([a, b]);
    }
    return res;
  }

  /** 開いた線を往復で複数パス（傾斜進入はパスの始めでジグザグに下りる） */
  function openCut(path, zs, zTop, r) {
    const out = [];
    let pts = path, zPrev = zTop;
    for (let k = 0; k < zs.length; k++) {
      if (k > 0) pts = pts.slice().reverse();
      const zk = zs[k], dz = zPrev - zk;
      if (r && dz > 1e-6 && pts.length >= 2) {
        const W = walker(pts, false);
        const span = Math.max(0.5, Math.min(r.span, W.P / 2));
        const nT = Math.max(2, Math.ceil(rampDist(dz, r) / span / 2) * 2);
        let sPos = 0, dr = 1;
        if (k === 0) out.push([pts[0][0], pts[0][1], zPrev]);
        for (let i = 0; i < nT; i++) {
          const sb = sPos + dr * span;
          const za = zPrev - dz * i / nT, zb = zPrev - dz * (i + 1) / nT;
          for (const v of W.between(sPos, sb).concat([sb])) { const p = W.posAt(v); out.push([p[0], p[1], za + (zb - za) * ((v - sPos) / (sb - sPos))]); }
          sPos = sb; dr = -dr;
        }
      }
      for (const p of pts) out.push([p[0], p[1], zk]);
      zPrev = zk;
    }
    return out;
  }

  // 線分の交差（端点での接触は除く）
  function segCross(a, b, c, d) {
    const o = (p, q, r) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
    const e = 1e-9;
    return ((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e));
  }
  function linkInside(a, b, region) {
    for (const poly of region) for (let i = 0; i < poly.length; i++) if (segCross(a, b, poly[i], poly[(i + 1) % poly.length])) return false;
    return insideEvenOdd([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], region);
  }

  /** 開始点が近い順に並べる（items: {start(pos?), ...}, startOf(item, pos) → 回転後の開始点） */
  function nearestOrder(items, pos, startOf) {
    const left = items.slice(), out = [];
    let cur = pos;
    while (left.length) {
      let bi = 0, bd = Infinity;
      for (let i = 0; i < left.length; i++) { const s = startOf(left[i], cur); const d = cur ? dist(s, cur) : 0; if (d < bd) { bd = d; bi = i; } }
      const it = left.splice(bi, 1)[0];
      out.push(it);
      cur = it.endPos ? it.endPos(cur) : startOf(it, cur);
    }
    return out;
  }
  /** 輪郭の上でいちばん近い点 {i: 辺の番号, p: 点, d: 距離} */
  function nearestOnLoop(loop, pos) {
    let best = { i: 0, p: loop[0], d: Infinity };
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i], b = loop[(i + 1) % loop.length];
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      let u = l2 ? ((pos[0] - a[0]) * dx + (pos[1] - a[1]) * dy) / l2 : 0; u = Math.max(0, Math.min(1, u));
      const p = [a[0] + u * dx, a[1] + u * dy], d = dist(p, pos);
      if (d < best.d) best = { i, p, d };
    }
    return best;
  }
  /** 閉じた輪郭を、pos にいちばん近い点から始まるようにする（辺の途中なら点を足す） */
  function rotateToPoint(loop, pos) {
    if (!pos) return loop;
    const { i, p } = nearestOnLoop(loop, pos);
    const n = loop.length, out = [p];
    for (let k = 1; k <= n; k++) { const q = loop[(i + k) % n]; if (dist(q, out[out.length - 1]) > 1e-9) out.push(q); }
    if (out.length > 1 && dist(out[out.length - 1], out[0]) < 1e-9) out.pop();
    return out;
  }
  const nearestVertex = (loop, pos) => { if (!pos) return loop[0]; let b = loop[0], bd = Infinity; for (const p of loop) { const d = dist(p, pos); if (d < bd) { bd = d; b = p; } } return b; };

  // ---------------- 加工ごとのパス生成 ----------------
  /**
   * group: { key, label, closed:[loops], open:[paths], op:{...}, tool:{...} }
   * ctx:   { zTop, thickness, overcut, pos }  pos は直前の工具位置（並べ替え用）
   * 戻り値: { cuts:[{type:'path', pts:[[x,y,z]], kind} | {type:'drill', x, y, zs}], warnings:[], nLevels, depth }
   */
  function planGroup(group, ctx) {
    const op = group.op, tool = group.tool;
    const warnings = [];
    const warn = (k, v) => warnings.push(T(k, Object.assign({ name: group.label }, v || {})));
    const r = tool.diameter / 2;
    const allow = +op.allowance || 0;
    const depth = op.through ? ctx.thickness + ctx.overcut : Math.max(0, +op.depth || 0);
    const passDepth = +op.passDepth > 0 ? +op.passDepth : tool.passDepth;
    const zs = levels(ctx.zTop, depth, passDepth);
    const zBottom = ctx.zTop - depth;
    const cuts = [];
    let pos = ctx.pos;
    if (depth <= 0) { warn('w.zeroDepth'); return { cuts, warnings, nLevels: 0, depth }; }
    if (op.type !== 'drill' && depth > tool.diameter * 3 + 1e-9) warn('w.deep', { d: +depth.toFixed(2) });

    const climb = op.direction !== 'conventional';
    const rs = rampSpec(op, tool);
    // タブ: シェイプの線の上に手で置いた点（材料の座標）。group.tabs = { pts:[[x,y]], w（幅）, h（高さ） }
    const TB = group.tabs || null;
    const tabTop = zBottom + (TB ? +TB.h || 0 : 0);
    let tabsOn = !!(TB && TB.pts && TB.pts.length && +TB.h > 0 && +TB.w > 0);
    if (tabsOn && tabTop >= ctx.zTop - 1e-9) { warn('w.tabTooHigh'); tabsOn = false; }

    // 輪郭パス（向き: dir = +1 そのまま / −1 逆）
    const profiles = []; // {loop, tabs:bool, order}
    const addProfile = (loops, reverse, useTabs, order) => {
      for (let l of loops) {
        if (reverse) l = l.slice().reverse();
        profiles.push({ loop: l, tabs: useTabs, order });
      }
    };
    const outsideOf = (loop) => offsetRegion([loop], r + allow);
    const insideOf = (loop) => offsetRegion([loop], -(r + allow));

    const type = op.type;
    if (type === 'drill') {
      const holes = [];
      for (const l of group.closed) {
        const b = bbox([l]);
        const d = Math.max(b.w, b.h);
        if (d < tool.diameter * 0.95) warn('w.drillSmall', { d: d.toFixed(2), t: tool.diameter });
        else if (d > tool.diameter * 1.1) warn('w.drillLarge', { d: d.toFixed(2), t: tool.diameter });
        holes.push({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
      }
      if (group.open.length) warn('w.drillOpen', { n: group.open.length });
      const ord = nearestOrder(holes, pos, (h) => [h.x, h.y]);
      const peck = +op.passDepth > 0 ? +op.passDepth : tool.passDepth;
      const pz = levels(ctx.zTop, depth, peck);
      for (const h of ord) cuts.push({ type: 'drill', x: h.x, y: h.y, zs: pz });
      if (ord.length) pos = [ord[ord.length - 1].x, ord[ord.length - 1].y];
      return { cuts, warnings, nLevels: pz.length, depth, pos };
    }

    if (type === 'pocket') {
      if (!group.closed.length) { warn('w.pocketNoClosed'); }
      else {
        const so = Math.max(0.05, tool.diameter * (+op.stepover > 0 ? +op.stepover : tool.stepover) / 100);
        const first = offsetRegion(group.closed, -(r + allow));
        if (!first.length) warn('w.pocketTooSmall', { t: tool.diameter });
        // 連結成分（外周ごと）に分ける
        const outers = first.filter(p => area(p) > 0);
        const comps = outers.map(o => ({ outer: o, region: [o], rings: [] }));
        for (const h of first.filter(p => area(p) <= 0)) {
          const c = comps.find(c => pointInPoly(h[0], c.outer));
          if (c) c.region.push(h);
        }
        const compOf = (ring) => {
          let best = null, ba = Infinity;
          for (const c of comps) if (pointInPoly(ring[0], c.outer) || c.outer === ring) { const a = Math.abs(area(c.outer)); if (a < ba) { ba = a; best = c; } }
          return best || comps[0];
        };
        let cur = first, iter = 0;
        while (cur.length && iter < 5000) {
          for (const ring of cur) { const c = compOf(ring); if (c) { const rr = climb ? ring : ring.slice().reverse(); rr.gen = iter; c.rings.push(rr); } }
          cur = offsetPaths(cur, -so);
          iter++;
        }
        const compOrder = nearestOrder(comps, pos, (c) => nearestVertex(c.outer, null));
        for (const c of compOrder) {
          for (let zi = 0; zi < zs.length; zi++) {
            const z = zs[zi], zFrom = zi ? zs[zi - 1] : ctx.zTop;
            // 内側から外側へ（後に生成したリングほど内側）。同じ世代の中では近い順
            let left = c.rings.slice(), curPts = null, here = pos;
            while (left.length) {
              const g = Math.max(...left.map(q => q.gen));
              let bi = -1, bd = Infinity;
              for (let i = 0; i < left.length; i++) {
                if (left[i].gen !== g) continue;
                const d = here ? nearestOnLoop(left[i], here).d : 0;
                if (bi < 0 || d < bd) { bd = d; bi = i; }
              }
              let ring = rotateToPoint(left.splice(bi, 1)[0], here);
              const start = ring[0];
              const loopPts = ring.concat([ring[0]]).map(p => [p[0], p[1], z]);
              if (curPts && here && dist(here, start) <= tool.diameter * 0.9 && linkInside(here, start, c.region)) {
                for (const p of loopPts) curPts.push(p);
              } else {
                if (curPts) cuts.push({ type: 'path', pts: curPts, kind: 'pocket' });
                // 新しく下りる所は傾斜進入（設定があれば）
                curPts = rs ? loopCut(ring, [z], zFrom, { ramp: rs }) : loopPts.slice();
                const e = curPts[curPts.length - 1];
                here = [e[0], e[1]];
                continue;
              }
              here = start;
            }
            if (curPts) cuts.push({ type: 'path', pts: curPts, kind: 'pocket' });
            pos = here;
          }
        }
      }
      if (group.open.length) { warn('w.openAsOn', { n: group.open.length }); }
    } else if (type === 'outside' || type === 'inside' || type === 'auto' || type === 'on') {
      if (type === 'on') {
        addProfile(group.closed, false, tabsOn, 0);
      } else {
        let small = 0;
        // 入れ子の深さ（自動判定用）
        const loops = group.closed;
        const bbs = loops.map(l => bbox([l]));
        const absA = loops.map(l => Math.abs(area(l)));
        const depthOf = loops.map((l, i) => {
          let d = 0;
          for (let j = 0; j < loops.length; j++) {
            if (i === j || absA[j] <= absA[i]) continue;
            const b = bbs[j], p = l[0];
            if (p[0] < b.x0 || p[0] > b.x1 || p[1] < b.y0 || p[1] > b.y1) continue;
            if (pointInPoly(p, loops[j])) d++;
          }
          return d;
        });
        loops.forEach((l, i) => {
          const isOut = type === 'outside' || (type === 'auto' && depthOf[i] % 2 === 0);
          if (isOut) {
            // 外側: 部品が進行方向の左 → クライム（ダウンカット）は逆向き
            addProfile(outsideOf(l), climb, tabsOn, -depthOf[i]);
          } else {
            const res = insideOf(l);
            if (!res.length) small++;
            addProfile(res, !climb, tabsOn && (type === 'inside' || op.tabsInside), -depthOf[i]);
          }
        });
        if (small) warn('w.insideTooSmall', { n: small, t: tool.diameter });
      }
      // タブの点を、いちばん近い輪郭パスに割り当てる（線から工具の半径ほど離れた所を通るパス）
      for (const p of profiles) p.tabPts = [];
      if (tabsOn && profiles.length) {
        let lost = 0;
        for (const q of TB.pts) {
          let bp = null, bd = Infinity;
          for (const p of profiles) { const d = arcPos(p.loop, q).d; if (d < bd) { bd = d; bp = p; } }
          if (bp && bd <= (type === 'on' ? 0 : r + allow) + Math.max(1, r)) bp.tabPts.push(q); else lost++;
        }
        if (lost) warn('w.tabsLost', { n: lost });
      }
      // 深い（内側の）輪郭から順に、同じ深さの中では近い順
      const orders = [...new Set(profiles.map(p => p.order))].sort((a, b) => a - b);
      for (const o of orders) {
        const list = profiles.filter(p => p.order === o);
        const ord = nearestOrder(list, pos, (p, c) => nearestVertex(p.loop, c));
        for (const p of ord) {
          const loop = rotateTo(p.loop, pos);
          const P = perimeter(loop);
          const gap = tabsOn ? +TB.w + tool.diameter : 0;
          let centers = p.tabPts.map(q => arcPos(loop, q).s);
          if (centers.length && P < gap * 1.5) { centers = []; warn('w.tabsSkipped'); }
          const tabs = tabIntervalsAt(P, centers, gap);
          const W = centers.length ? walker(loop, true) : null;
          const pts = loopCut(loop, zs, ctx.zTop, { tabs, tabTop, ramp: rs, marks: centers.map(c => W.posAt(c)) });
          if (pts) { cuts.push({ type: 'path', pts, kind: type === 'on' ? 'on' : 'profile', tabs: centers.length, tabMarks: pts.tabMarks }); const e = pts[pts.length - 1]; pos = [e[0], e[1]]; }
        }
      }
      if (group.open.length && type !== 'on') warn('w.openAsOn', { n: group.open.length });
    }
    // 開いた線はライン上で切る
    if (group.open.length && type !== 'drill') {
      const ord = nearestOrder(group.open.map(p => ({ p, endPos() { return this.p[this.p.length - 1]; } })), pos, (it, c) => {
        if (c && dist(it.p[it.p.length - 1], c) < dist(it.p[0], c)) it.p = it.p.slice().reverse();
        return it.p[0];
      });
      for (const it of ord) {
        const pts = openCut(it.p, zs, ctx.zTop, rs);
        cuts.push({ type: 'path', pts, kind: 'on' });
        const lp = pts[pts.length - 1]; pos = [lp[0], lp[1]];
      }
    }
    return { cuts, warnings, nLevels: zs.length, depth, pos };
  }

  root.LCAM = { chain, planGroup, filletCorners, filletApply, loopCut, rampSpec, nearestOnLoop, rotateToPoint, offsetRegion, offsetPaths, area, bbox, perimeter, pathLength, levels, simplify, pointInPoly, linkInside, rotateTo, nearestVertex, dist };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.LCAM;
})(typeof self !== 'undefined' ? self : this);
