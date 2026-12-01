/* 3 次元切削の工具経路
 * - モデル（三角形メッシュ）を上から見た高さマップ（Z バッファ）にする
 * - 工具の形で高さマップを補正（ドロップカッター）: フラット = 円の範囲の最大、ボール = 球の当たる高さ
 * - 粗加工: 等高線（Z レベル）。各深さで「工具中心が行ける範囲」を等高線で取り出し、等高線状に掘る（仕上げ代を残す）
 * - 仕上げ: ラスター（X または Y 方向。往復か片道）か、オフセット（加工範囲の縁から内側へ等間隔）で表面をなぞる
 * 座標はすべて材料の座標（mm、ShopBot と同じ X 右・Y 奥・Z 上）。
 */
(function (root) {
  'use strict';
  const CAM = () => root.LCAM;
  const T = (k, v) => (root.LI18N ? root.LI18N.t(k, v) : k);
  const MAX_CELLS = 6e6;

  /** 高さマップ。範囲外・モデルのない所は floor */
  function heightmap(meshes, x0, y0, nx, ny, res, floor) {
    const H = new Float32Array(nx * ny).fill(-Infinity);
    const put = (i, j, z) => { if (i >= 0 && j >= 0 && i < nx && j < ny) { const k = j * nx + i; if (z > H[k]) H[k] = z; } };
    for (const m of meshes) {
      const tr = m.tris;
      for (let t = 0; t + 8 < tr.length; t += 9) {
        const ax = tr[t], ay = tr[t + 1], az = tr[t + 2], bx = tr[t + 3], by = tr[t + 4], bz = tr[t + 5], cx = tr[t + 6], cy = tr[t + 7], cz = tr[t + 8];
        // 頂点も入れておく（細い形・垂直な面の取りこぼしを減らす）
        put(Math.round((ax - x0) / res), Math.round((ay - y0) / res), az);
        put(Math.round((bx - x0) / res), Math.round((by - y0) / res), bz);
        put(Math.round((cx - x0) / res), Math.round((cy - y0) / res), cz);
        const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
        if (Math.abs(d) < 1e-12) continue; // 真横から見て線になる（垂直な）三角形
        const i0 = Math.max(0, Math.ceil((Math.min(ax, bx, cx) - x0) / res)), i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - x0) / res));
        const j0 = Math.max(0, Math.ceil((Math.min(ay, by, cy) - y0) / res)), j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - y0) / res));
        for (let j = j0; j <= j1; j++) {
          const py = y0 + j * res;
          for (let i = i0; i <= i1; i++) {
            const px = x0 + i * res;
            const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / d;
            if (l1 < -1e-9) continue;
            const l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / d;
            if (l2 < -1e-9 || l1 + l2 > 1 + 1e-9) continue;
            const z = l1 * az + l2 * bz + (1 - l1 - l2) * cz;
            const k = j * nx + i;
            if (z > H[k]) H[k] = z;
          }
        }
      }
    }
    for (let k = 0; k < H.length; k++) if (H[k] < floor) H[k] = floor;
    return H;
  }

  function bounds3(meshes) {
    let b = null;
    for (const m of meshes) {
      const c = m.bb3;
      if (!b) b = Object.assign({}, c);
      else { b.x0 = Math.min(b.x0, c.x0); b.y0 = Math.min(b.y0, c.y0); b.z0 = Math.min(b.z0, c.z0); b.x1 = Math.max(b.x1, c.x1); b.y1 = Math.max(b.y1, c.y1); b.z1 = Math.max(b.z1, c.z1); }
    }
    return b;
  }

  /** 加工範囲（工具の中心が動ける範囲）の閉じた輪郭
   * op.boundary: 'model' = モデルの範囲＋工具の半径、'material' = 材料全体、'shapes' = ctx.boundary の閉じた形（穴は除く）
   * op.boundaryOffset: 範囲を広げる（＋）・狭める（−）mm */
  function regionLoops(meshes, op, r, ctx, warnings) {
    const C = CAM();
    const bb = bounds3(meshes);
    const rect = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    let mode = op.boundary || 'model', loops = null;
    if (mode === 'shapes') {
      loops = (ctx.boundary || []).filter(p => p && p.length >= 3 && Math.abs(C.area(p)) > 1e-6);
      if (!loops.length) { warnings.push(T('w3.noBoundary')); mode = 'model'; }
    }
    if (mode === 'material' && ctx.material && ctx.material.w > 0 && ctx.material.h > 0) loops = [rect(0, 0, ctx.material.w, ctx.material.h)];
    else if (mode !== 'shapes') loops = [rect(bb.x0 - r, bb.y0 - r, bb.x1 + r, bb.y1 + r)];
    const off = +op.boundaryOffset || 0;
    // 重なり・穴を整理（偶奇で塗るので、外周と穴の向きにかかわらず同じ結果）
    loops = C.offsetRegion(loops, off || 0);
    if (!loops.length) warnings.push(T('w3.emptyBoundary'));
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of loops) for (const q of p) { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); }
    return { loops, bb: loops.length ? { x0, y0, x1, y1 } : null };
  }
  /** 輪郭（偶奇）の内側の格子点 = 1 */
  function rasterMask(loops, g) {
    const { nx, ny, res } = g;
    const M = new Uint8Array(nx * ny);
    const xs = [];
    for (let j = 0; j < ny; j++) {
      const y = g.y0 + j * res;
      xs.length = 0;
      for (const p of loops) {
        const n = p.length;
        for (let k = 0; k < n; k++) {
          const a = p[k], b = p[(k + 1) % n];
          if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
        }
      }
      xs.sort((u, v) => u - v);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const i0 = Math.max(0, Math.ceil((xs[k] - g.x0) / res - 1e-9)), i1 = Math.min(nx - 1, Math.floor((xs[k + 1] - g.x0) / res + 1e-9));
        for (let i = i0; i <= i1; i++) M[j * nx + i] = 1;
      }
    }
    return M;
  }
  /** 格子の中で、印のある点を囲む範囲 */
  function maskBox(M, nx, ny) {
    let i0 = nx, j0 = ny, i1 = -1, j1 = -1;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) if (M[j * nx + i]) { if (i < i0) i0 = i; if (i > i1) i1 = i; if (j < j0) j0 = j; if (j > j1) j1 = j; }
    return i1 < 0 ? null : { i0, i1, j0, j1 };
  }

  /** 格子。area = {x0,y0,x1,y1}（加工範囲）があればその範囲＋margin、なければモデル＋margin
   * 高さマップ H はモデルの範囲＋margin の部分だけ持つ（hi0, hj0 から hnx × hny）。その外は floor */
  function buildGrid(meshes, margin, res, floor, area, maxCells) {
    const bb = bounds3(meshes);
    const a = area || bb;
    const x0 = a.x0 - margin, y0 = a.y0 - margin, x1 = a.x1 + margin, y1 = a.y1 + margin;
    const mx0 = Math.max(x0, bb.x0 - margin), my0 = Math.max(y0, bb.y0 - margin), mx1 = Math.min(x1, bb.x1 + margin), my1 = Math.min(y1, bb.y1 + margin);
    const cells = (w, h, r) => (Math.max(0, w) / r + 1) * (Math.max(0, h) / r + 1);
    while (cells(x1 - x0, y1 - y0, res) > (maxCells || MAX_CELLS) || cells(mx1 - mx0, my1 - my0, res) > MAX_CELLS) res *= 1.25;
    const nx = Math.ceil((x1 - x0) / res) + 1, ny = Math.ceil((y1 - y0) / res) + 1;
    const fl = isFinite(floor) ? floor : bb.z0;
    const g = { x0, y0, nx, ny, res, bb, floor: fl };
    if (mx1 >= mx0 && my1 >= my0) {
      g.hi0 = Math.max(0, Math.floor((mx0 - x0) / res)); g.hj0 = Math.max(0, Math.floor((my0 - y0) / res));
      const hi1 = Math.min(nx - 1, Math.ceil((mx1 - x0) / res)), hj1 = Math.min(ny - 1, Math.ceil((my1 - y0) / res));
      g.hnx = hi1 - g.hi0 + 1; g.hny = hj1 - g.hj0 + 1;
      g.H = heightmap(meshes, x0 + g.hi0 * res, y0 + g.hj0 * res, g.hnx, g.hny, res, fl);
    } else { g.hi0 = g.hj0 = 0; g.hnx = g.hny = 0; g.H = new Float32Array(0); }
    return g;
  }

  function toolProfile(tool) {
    const R = tool.diameter / 2;
    const type = tool.type || (tool.shape === 'ball' ? 'ball' : 'flat');
    if (type === 'ball') return (d) => R - Math.sqrt(Math.max(0, R * R - d * d));
    if (type === 'taperball') {
      const A = Math.max(0.5, Math.min(45, +tool.angle || 5)) * Math.PI / 180;
      const r = Math.min(+tool.tipR > 0 ? +tool.tipR : R, R);
      const dt = r * Math.cos(A), ht = r - r * Math.sin(A);
      return (d) => d <= dt ? r - Math.sqrt(Math.max(0, r * r - d * d)) : ht + (d - dt) / Math.tan(A);
    }
    if (type === 'taperflat') {
      const A = Math.max(0.5, Math.min(45, +tool.angle || 5)) * Math.PI / 180;
      const r0 = Math.min(+tool.tipR > 0 ? +tool.tipR : R, R);
      return (d) => d <= r0 ? 0 : (d - r0) / Math.tan(A);
    }
    if (type === 'vbit') {
      const half = Math.max(1, Math.min(89, (+tool.angle || 90) / 2)) * Math.PI / 180;
      return (d) => d / Math.tan(half);
    }
    return () => 0;
  }
  /** 工具の当たる範囲（円）の格子のずれと、刃の形の高さの補正 */
  function diskOffsets(R, res, tool) {
    const h = toolProfile(tool);
    const rc = Math.ceil(R / res);
    const di = [], dj = [], dz = [];
    for (let j = -rc; j <= rc; j++) for (let i = -rc; i <= rc; i++) {
      const d = Math.hypot(i, j) * res;
      if (d > R + 1e-9) continue;
      di.push(i); dj.push(j); dz.push(-h(d));
    }
    return { di, dj, dz, n: di.length, rc };
  }
  const roundTip = (tool) => ['ball', 'taperball', 'vbit'].includes(tool.type || (tool.shape === 'ball' ? 'ball' : 'flat'));
  /** 格子点 (i, j) に工具中心を置いたとき、モデルに当たらない最も低い工具先端の高さ */
  function dropAt(g, o, i, j) {
    const { hnx, hny, H } = g;
    let m = g.floor;
    const ci = i - g.hi0, cj = j - g.hj0;
    // 工具の範囲に高さマップ（モデル）がなければ floor（工具の先端の中心は高さ 0 なので）
    if (ci + o.rc < 0 || cj + o.rc < 0 || ci - o.rc >= hnx || cj - o.rc >= hny) return m;
    for (let k = 0; k < o.n; k++) {
      const ii = ci + o.di[k], jj = cj + o.dj[k];
      if (ii < 0 || jj < 0 || ii >= hnx || jj >= hny) continue;
      const v = H[jj * hnx + ii] + o.dz[k];
      if (v > m) m = v;
    }
    return m;
  }

  /** 3D の折れ線の簡略化（RDP） */
  function simplify3(pts, tol) {
    if (pts.length < 3) return pts;
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const st = [[0, pts.length - 1]];
    while (st.length) {
      const [a, b] = st.pop();
      const A = pts[a], B = pts[b];
      const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], L2 = ux * ux + uy * uy + uz * uz;
      let md = -1, mi = -1;
      for (let i = a + 1; i < b; i++) {
        const P = pts[i];
        const wx = P[0] - A[0], wy = P[1] - A[1], wz = P[2] - A[2];
        let tt = L2 ? (wx * ux + wy * uy + wz * uz) / L2 : 0; tt = Math.max(0, Math.min(1, tt));
        const d = Math.hypot(wx - tt * ux, wy - tt * uy, wz - tt * uz);
        if (d > md) { md = d; mi = i; }
      }
      if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }

  /** 範囲 {値 >= 0} の境界線（マーチングスクエア）。V は (nx+2)*(ny+2)、外周は必ず負 */
  function contours(V, W, Hh, x0, y0, res) {
    const segs = [];
    const val = (i, j) => V[j * W + i];
    const P = (ia, ja, ib, jb) => {
      // 同じ辺は隣のマスでも同じ値になるよう、向きをそろえて補間
      if (ib < ia || jb < ja) { const ti = ia, tj = ja; ia = ib; ja = jb; ib = ti; jb = tj; }
      const va = val(ia, ja), vb = val(ib, jb);
      const f = va / (va - vb);
      return [x0 + (ia - 1 + (ib - ia) * f) * res, y0 + (ja - 1 + (jb - ja) * f) * res];
    };
    for (let j = 0; j < Hh - 1; j++) for (let i = 0; i < W - 1; i++) {
      const a = val(i, j) >= 0, b = val(i + 1, j) >= 0, c = val(i + 1, j + 1) >= 0, d = val(i, j + 1) >= 0;
      const cs = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0);
      if (cs === 0 || cs === 15) continue;
      const e0 = () => P(i, j, i + 1, j), e1 = () => P(i + 1, j, i + 1, j + 1), e2 = () => P(i, j + 1, i + 1, j + 1), e3 = () => P(i, j, i, j + 1);
      const S = (p, q) => segs.push({ pts: [p, q], closed: false });
      switch (cs) {
        case 1: case 14: S(e3(), e0()); break;
        case 2: case 13: S(e0(), e1()); break;
        case 4: case 11: S(e1(), e2()); break;
        case 8: case 7: S(e2(), e3()); break;
        case 3: case 12: S(e3(), e1()); break;
        case 6: case 9: S(e0(), e2()); break;
        case 5: S(e3(), e0()); S(e1(), e2()); break;
        case 10: S(e0(), e1()); S(e2(), e3()); break;
      }
    }
    return CAM().chain(segs, res * 1e-3).closed;
  }

  // ---------------- 粗加工（等高線） ----------------
  function rough(meshes, op, tool, ctx) {
    const C = CAM();
    const warnings = [];
    const D = tool.diameter, r = D / 2;
    const allow = op.allowance === '' || op.allowance == null ? 0.5 : +op.allowance;
    const sd = +op.passDepth > 0 ? +op.passDepth : tool.passDepth;
    // 粗加工のステップ: 工具の「クリアランスのステップオーバー」（なければステップ）
    const so = Math.max(0.05, D * (+op.stepover > 0 ? +op.stepover : (+tool.clearStepover || tool.stepover)) / 100);
    const floor = op.floor === '' || op.floor == null ? NaN : +op.floor;
    let res = +op.res > 0 ? +op.res : Math.max(0.3, Math.min(1.5, D / 12));
    const reg = regionLoops(meshes, op, r, ctx, warnings);
    if (!reg.bb) return { cuts: [], warnings, depth: 0, nLevels: 0, pos: ctx.pos };
    const g = buildGrid(meshes, r + res * 3, res, floor, reg.bb);
    res = g.res;
    const o = diskOffsets(r, res, tool);
    // 工具中心が行ける高さ（＋仕上げ代）
    const { nx, ny } = g;
    const Hc = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) Hc[j * nx + i] = dropAt(g, o, i, j) + allow;
    // 加工する範囲（工具の中心が動ける格子点）
    const M = rasterMask(reg.loops, g);
    const mb = maskBox(M, nx, ny);
    if (!mb) { warnings.push(T('w3.emptyBoundary')); return { cuts: [], warnings, depth: 0, nLevels: 0, pos: ctx.pos }; }
    const bi0 = mb.i0, bi1 = mb.i1, bj0 = mb.j0, bj1 = mb.j1;
    let minZ = Infinity;
    for (let j = bj0; j <= bj1; j++) for (let i = bi0; i <= bi1; i++) if (M[j * nx + i]) minZ = Math.min(minZ, Hc[j * nx + i]);
    const zTop = ctx.zTop;
    const zs = [];
    for (let z = zTop - sd; z > minZ + 1e-3; z -= sd) zs.push(z);
    if (minZ < zTop - 1e-3) zs.push(minZ);
    const W = nx + 2, Hh = ny + 2;
    const V = new Float32Array(W * Hh);
    const cuts = [];
    let pos = ctx.pos;
    const rs = C.rampSpec(op, tool);
    for (let zi = 0; zi < zs.length; zi++) {
      const z = zs[zi], zFrom = zi ? zs[zi - 1] : zTop;
      V.fill(-1e3); // 範囲の外（大きな負の値にして、等高線が範囲の縁から外へはみ出さないように）
      for (let j = bj0; j <= bj1; j++) for (let i = bi0; i <= bi1; i++) if (M[j * nx + i]) V[(j + 1) * W + (i + 1)] = z - Hc[j * nx + i] + 1e-6;
      const loops = contours(V, W, Hh, g.x0, g.y0, res);
      if (!loops.length) continue;
      // 粗加工なので 0.02 mm で簡略化（頂点が多いとオフセットが遅い）
      const first = C.offsetRegion(loops, -0.001).map(p => C.simplify(p, 0.02)).filter(p => p.length >= 3);
      if (!first.length) continue;
      // 連結成分ごと（外周ごと）に、内側から外側へ等高線状に
      const outers = first.filter(p => C.area(p) > 0);
      const comps = outers.map(ou => ({ outer: ou, region: [ou], rings: [] }));
      for (const h of first.filter(p => C.area(p) <= 0)) { const c = comps.find(c => C.pointInPoly(h[0], c.outer)); if (c) c.region.push(h); }
      const compOf = (ring) => { let best = null, ba = Infinity; for (const c of comps) if (C.pointInPoly(ring[0], c.outer) || c.outer === ring) { const a = Math.abs(C.area(c.outer)); if (a < ba) { ba = a; best = c; } } return best || comps[0]; };
      let cur = first, gen = 0;
      while (cur.length && gen < 5000) {
        for (const ring of cur) { const c = compOf(ring); if (c) { const rr = op.direction === 'conventional' ? ring.slice().reverse() : ring; rr.gen = gen; c.rings.push(rr); } }
        cur = C.offsetPaths(cur, -so).map(p => C.simplify(p, 0.02)).filter(p => p.length >= 3);
        gen++;
      }
      for (const c of comps) {
        let left = c.rings.slice(), curPts = null, here = pos;
        while (left.length) {
          const gmax = Math.max(...left.map(q => q.gen));
          let bi = -1, bd = Infinity;
          for (let i = 0; i < left.length; i++) {
            if (left[i].gen !== gmax) continue;
            const d = here ? C.nearestOnLoop(left[i], here).d : 0;
            if (bi < 0 || d < bd) { bd = d; bi = i; }
          }
          const ring = C.rotateToPoint(left.splice(bi, 1)[0], here);
          const start = ring[0];
          const pts = ring.concat([ring[0]]).map(p => [p[0], p[1], z]);
          if (curPts && here && C.dist(here, start) <= D * 0.9 && C.linkInside(here, start, c.region)) for (const p of pts) curPts.push(p);
          else {
            if (curPts) cuts.push({ type: 'path', pts: curPts, kind: 'rough3d' });
            // 新しく下りる所は傾斜進入（設定があれば）
            curPts = rs ? C.loopCut(ring, [z], zFrom, { ramp: rs }) : pts.slice();
            const e = curPts[curPts.length - 1];
            here = [e[0], e[1]];
            continue;
          }
          here = start;
        }
        if (curPts) cuts.push({ type: 'path', pts: curPts, kind: 'rough3d' });
        pos = here;
      }
    }
    if (!zs.length) warnings.push(T('w3.nothing'));
    return { cuts, warnings, depth: zs.length ? zTop - minZ : 0, nLevels: zs.length, pos, grid: g };
  }

  // ---------------- 仕上げ（平行・ラスター） ----------------
  function finish(meshes, op, tool, ctx) {
    const warnings = [];
    const D = tool.diameter, R = D / 2;
    if (!roundTip(tool)) warnings.push(T('w3.flatFinish'));
    // 仕上げのピッチ: 工具の「ステップ」（既定は工具径の 10 %）
    const step = +op.finishStep > 0 ? +op.finishStep : Math.max(0.05, D * (+tool.stepover > 0 ? +tool.stepover : 10) / 100);
    const allow = +op.allowance || 0;
    const floor = op.floor === '' || op.floor == null ? NaN : +op.floor;
    let res = +op.res > 0 ? +op.res : Math.max(0.1, Math.min(1, step / 2, D / 20));
    const reg = regionLoops(meshes, op, R, ctx, warnings);
    if (!reg.bb) return { cuts: [], warnings, depth: 0, nLevels: 0, pos: ctx.pos };
    // 計算量の上限（点の数 × 工具の範囲の格子数）
    const rb = reg.bb, mb3 = bounds3(meshes);
    const bb = { x0: Math.max(rb.x0, mb3.x0 - R), y0: Math.max(rb.y0, mb3.y0 - R), x1: Math.min(rb.x1, mb3.x1 + R), y1: Math.min(rb.y1, mb3.y1 + R) };
    const est = (rs) => (Math.max(0, bb.x1 - bb.x0) / rs) * (Math.max(0, bb.y1 - bb.y0) / step) * Math.PI * (R / rs) * (R / rs);
    let coarse = false;
    while (est(res) > 4e8) { res *= 1.25; coarse = true; }
    if (coarse) warnings.push(T('w3.coarse', { r: res.toFixed(2) }));
    const g = buildGrid(meshes, R + res * 3, res, floor, reg.bb, 4e7);
    res = g.res;
    const o = diskOffsets(R, res, tool);
    const { nx, ny } = g;
    const M = rasterMask(reg.loops, g);
    const mb = maskBox(M, nx, ny);
    if (!mb) { warnings.push(T('w3.emptyBoundary')); return { cuts: [], warnings, depth: 0, nLevels: 0, pos: ctx.pos }; }
    // 工具先端の高さ（同じ点を何度も計算しないように覚えておく）
    const Zc = new Float32Array(nx * ny).fill(NaN);
    const z = (i, j) => { const k = j * nx + i; let v = Zc[k]; if (v !== v) { v = Zc[k] = dropAt(g, o, i, j) + allow; } return v; };
    const X = (i) => g.x0 + i * res, Y = (j) => g.y0 + j * res;
    if (op.finishPattern === 'offset') return finishOffset();
    const alongX = op.rasterDir !== 'y';
    const way = op.rasterWay === 'plus' || op.rasterWay === 'minus' ? op.rasterWay : 'zigzag';
    const sStep = Math.max(1, Math.round(step / res));
    // 行（alongX なら j 一定）ごとに、範囲の中の連続した区間を取り出す
    const [a0, a1, b0, b1] = alongX ? [mb.j0, mb.j1, mb.i0, mb.i1] : [mb.i0, mb.i1, mb.j0, mb.j1];
    const inM = (u, v) => alongX ? M[u * nx + v] : M[v * nx + u]; // u = 行、v = 行に沿った位置
    const P = (u, v) => alongX ? [X(v), Y(u), z(v, u)] : [X(u), Y(v), z(u, v)];
    const rows = [];
    for (let u = a0; u <= a1; u += sStep) rows.push(u);
    if (rows[rows.length - 1] !== a1) rows.push(a1);
    // 2 点の間を格子でたどる（まっすぐ、だめなら L 字）。全部が範囲の中なら、その点列（表面の高さ）を返す
    const seg = (p, q, out) => {
      const n = Math.max(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]));
      for (let k = 1; k <= n; k++) {
        const u = Math.round(p[0] + (q[0] - p[0]) * k / n), v = Math.round(p[1] + (q[1] - p[1]) * k / n);
        if (!inM(u, v)) return false;
        out.push(P(u, v));
      }
      return true;
    };
    const linkPts = (p, q) => {
      for (const via of [null, [q[0], p[1]], [p[0], q[1]]]) {
        const out = [];
        if (via ? seg(p, via, out) && seg(via, q, out) : seg(p, q, out)) { out.pop(); return out; }
      }
      return null;
    };
    // 次の区間へは、範囲の中をまっすぐ通れるなら表面に沿ってつなぐ（工具径の 2 倍まで）
    const maxLink = Math.max(3 * sStep, Math.round(2 * D / res), 4);
    // 行ごとの区間。区間を 1 つずつたどり、次の行でつなげる区間があれば続ける（穴の両側などは帯ごとに）
    const spans = rows.map(u => {
      const out = [];
      let s = -1;
      for (let v = b0; v <= b1 + 1; v++) {
        const m = v <= b1 && inM(u, v);
        if (m && s < 0) s = v;
        else if (!m && s >= 0) { out.push({ u, v0: s, v1: v - 1, done: false }); s = -1; }
      }
      return out;
    });
    const cuts = [];
    let cur = null;
    const flush = () => { if (cur && cur.length > 1) cuts.push({ type: 'path', pts: cur, kind: 'finish3d' }); cur = null; };
    // 1 行ずつ簡略化して足す（長い経路をまとめて簡略化すると遅いので）
    const add = (seg) => { const q = simplify3(seg, 0.005); for (let k = cur.length && seg.length ? 1 : 0; k < q.length; k++) cur.push(q[k]); };
    const put = (sp, fwd) => {
      sp.done = true;
      const seg = cur.length ? [cur[cur.length - 1]] : [];
      for (let v = fwd ? sp.v0 : sp.v1; fwd ? v <= sp.v1 : v >= sp.v0; v += fwd ? 1 : -1) seg.push(P(sp.u, v));
      add(seg);
      return [sp.u, fwd ? sp.v1 : sp.v0];
    };
    if (way !== 'zigzag') {
      // 片道: どの行も同じ向き（+ または −）。行ごとに上がって戻る
      const fwd = way === 'plus';
      for (const row of spans) for (const sp of row) { flush(); cur = []; put(sp, fwd); }
      flush();
    }
    for (let k0 = 0; k0 < rows.length; k0++) {
      for (const sp0 of spans[k0]) {
        if (sp0.done) continue;
        flush(); cur = [];
        let fwd = true, last = put(sp0, fwd);
        for (let k = k0 + 1; k < rows.length; k++) {
          fwd = !fwd;
          let best = null, bd = Infinity;
          for (const sp of spans[k]) {
            if (sp.done) continue;
            const st = fwd ? sp.v0 : sp.v1;
            const d = Math.abs(st - last[1]);
            if (Math.max(d, Math.abs(sp.u - last[0])) > maxLink || d >= bd) continue;
            const l = linkPts(last, [sp.u, st]);
            if (l) { best = { sp, l }; bd = d; }
          }
          if (!best) break;
          if (best.l.length) add([cur[cur.length - 1]].concat(best.l));
          last = put(best.sp, fwd);
        }
      }
    }
    flush();
    return done(cuts);

    function done(cuts) {
      const lp = cuts.length ? cuts[cuts.length - 1].pts : null;
      return { cuts, warnings, depth: ctx.zTop - g.floor, nLevels: 1, pos: lp ? [lp[lp.length - 1][0], lp[lp.length - 1][1]] : ctx.pos, grid: g };
    }

    /** オフセット: 加工範囲の縁から内側へ、ピッチごとの等高線（平面で見て）を表面に沿ってなぞる */
    function finishOffset() {
      const C = CAM();
      // 点 (x, y) に工具中心を置いたときの工具先端の高さ（格子点に丸めず、その点で計算する）
      const prof = toolProfile(tool), R2 = R * R, rc = Math.ceil(R / res) + 1;
      const zAt = (x, y) => {
        let m = g.floor;
        const ci = Math.round((x - g.x0) / res) - g.hi0, cj = Math.round((y - g.y0) / res) - g.hj0;
        if (ci + rc >= 0 && cj + rc >= 0 && ci - rc < g.hnx && cj - rc < g.hny) {
          for (let jj = Math.max(0, cj - rc); jj <= Math.min(g.hny - 1, cj + rc); jj++) {
            const dy = g.y0 + (jj + g.hj0) * res - y;
            for (let ii = Math.max(0, ci - rc); ii <= Math.min(g.hnx - 1, ci + rc); ii++) {
              const dx = g.x0 + (ii + g.hi0) * res - x, d2 = dx * dx + dy * dy;
              if (d2 > R2) continue;
              const v = g.H[jj * g.hnx + ii] - prof(Math.sqrt(d2));
              if (v > m) m = v;
            }
          }
        }
        return m + allow;
      };
      // 折れ線を格子の間隔で細かくして、表面の高さを付ける
      const drape = (pts) => {
        const out = [];
        for (let k = 0; k < pts.length; k++) {
          const a = pts[k];
          if (k) {
            const p = pts[k - 1], L = Math.hypot(a[0] - p[0], a[1] - p[1]), n = Math.ceil(L / res);
            for (let s = 1; s < n; s++) { const x = p[0] + (a[0] - p[0]) * s / n, y = p[1] + (a[1] - p[1]) * s / n; out.push([x, y, zAt(x, y)]); }
          }
          out.push([a[0], a[1], zAt(a[0], a[1])]);
        }
        return out;
      };
      const region = C.offsetRegion(reg.loops, -0.001);
      const rings = [];
      let cur = region, gen = 0;
      while (cur.length && gen < 20000) {
        for (const r of cur) { const rr = op.direction === 'conventional' ? r.slice().reverse() : r; rr.gen = gen; rings.push(rr); }
        cur = C.offsetPaths(cur, -step).map(p => C.simplify(p, 0.002)).filter(p => p.length >= 3);
        gen++;
      }
      // 外側から内側へ。次の輪へは、範囲の中をまっすぐ通れて近ければ表面に沿ってつなぐ
      const cuts = [];
      let curPts = null, here = ctx.pos;
      const left = rings.slice();
      while (left.length) {
        const gmin = Math.min(...left.map(q => q.gen));
        let bi = -1, bd = Infinity;
        for (let i = 0; i < left.length; i++) {
          if (left[i].gen !== gmin) continue;
          const d = here ? C.nearestOnLoop(left[i], here).d : 0;
          if (bi < 0 || d < bd) { bd = d; bi = i; }
        }
        const ring = C.rotateToPoint(left.splice(bi, 1)[0], here);
        const pts = drape(ring.concat([ring[0]]));
        const st = ring[0];
        if (curPts && here && C.dist(here, st) <= Math.max(step * 3, D) && C.linkInside(here, st, region)) {
          const link = drape([here, st]);
          for (let k = 1; k < link.length; k++) curPts.push(link[k]);
          for (let k = 1; k < pts.length; k++) curPts.push(pts[k]);
        } else {
          if (curPts) cuts.push({ type: 'path', pts: simplify3(curPts, 0.005), kind: 'finish3d' });
          curPts = pts;
        }
        here = st;
      }
      if (curPts) cuts.push({ type: 'path', pts: simplify3(curPts, 0.005), kind: 'finish3d' });
      return done(cuts);
    }
  }

  function preview(meshes, maxSide) {
    const bb = bounds3(meshes);
    const res = Math.max(0.2, Math.max(bb.x1 - bb.x0, bb.y1 - bb.y0) / (maxSide || 400));
    const nx = Math.ceil((bb.x1 - bb.x0) / res) + 1, ny = Math.ceil((bb.y1 - bb.y0) / res) + 1;
    const H = heightmap(meshes, bb.x0, bb.y0, nx, ny, res, -Infinity);
    return { x0: bb.x0, y0: bb.y0, nx, ny, res, H, bb };
  }

  root.LCAM3D = { rough, finish, preview, bounds3, heightmap, toolProfile, regionLoops, rasterMask };
})(typeof self !== 'undefined' ? self : this);
