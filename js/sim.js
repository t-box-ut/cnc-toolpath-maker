/* 加工のシミュレーション（加工プレビュー）
 * 材料の上面を細かい高さの格子（Z マップ）で表し、工具の形を工具経路に沿って動かして削る。
 * - 工具の形は LCAM3D.toolProfile（フラット・ボール・テーパーボール・テーパーフラット・V ビット）
 * - 結果の Z マップを 3D モデルの高さマップと比べると、削り残し（＋）と削りすぎ（−）がわかる
 * Web Worker でも、ふつうのスクリプトとしても動く（Worker が使えないときは画面側で計算）。
 */
(function (root) {
  'use strict';

  /**
   * job = { x0, y0, nx, ny, res, zTop, zBottom,
   *         blocks: [{ tool: {type, diameter, angle, tipR}, cuts: [{type:'path', pts:[[x,y,z]…]} | {type:'drill', x, y, zs}] }] }
   * 戻り値: Float32Array（nx × ny の材料の上面の高さ）
   */
  function simulate(job, progress) {
    const { x0, y0, nx, ny, res, zTop, zBottom } = job;
    const Z = new Float32Array(nx * ny).fill(zTop);
    // 進み具合（切削の点の数で）
    let total = 0, done = 0, lastP = -1;
    for (const b of job.blocks) for (const c of b.cuts) total += c.type === 'drill' ? 1 : c.pts.length;
    const tick = (n) => {
      done += n;
      if (!progress || !total) return;
      const p = Math.floor(done / total * 100);
      if (p !== lastP) { lastP = p; progress(p); }
    };
    for (const b of job.blocks) {
      const R = b.tool.diameter / 2;
      const prof = root.LCAM3D.toolProfile(b.tool);
      // 工具の高さ（先端からの高さ）を距離で引く表
      const N = 1024, lut = new Float32Array(N + 2);
      for (let k = 0; k <= N + 1; k++) lut[k] = prof(Math.min(R, k / N * R));
      const R2 = R * R, rc = Math.ceil(R / res) + 1;
      // 1 か所に工具を置いて削る
      const stamp = (x, y, z) => {
        const ci = Math.round((x - x0) / res), cj = Math.round((y - y0) / res);
        const i0 = Math.max(0, ci - rc), i1 = Math.min(nx - 1, ci + rc), j0 = Math.max(0, cj - rc), j1 = Math.min(ny - 1, cj + rc);
        if (i0 > i1 || j0 > j1) return;
        for (let j = j0; j <= j1; j++) {
          const dy = y0 + j * res - y, dy2 = dy * dy;
          if (dy2 > R2) continue;
          const row = j * nx;
          for (let i = i0; i <= i1; i++) {
            const dx = x0 + i * res - x, d2 = dx * dx + dy2;
            if (d2 > R2) continue;
            const f = Math.sqrt(d2) / R * N, k = f | 0;
            const zc = z + lut[k] + (lut[k + 1] - lut[k]) * (f - k);
            if (zc < Z[row + i]) Z[row + i] = zc;
          }
        }
      };
      // 点の間隔: 格子の 0.75 倍か、ボールの山（0.001 mm 程度）になる間隔の大きいほう
      const ss = Math.max(res * 0.75, Math.min(R * 0.1, 0.15));
      for (const c of b.cuts) {
        if (c.type === 'drill') { stamp(c.x, c.y, Math.min(...c.zs)); tick(1); continue; }
        const p = c.pts;
        if (!p.length) continue;
        stamp(p[0][0], p[0][1], p[0][2]);
        for (let k = 1; k < p.length; k++) {
          const a = p[k - 1], q = p[k];
          const L = Math.hypot(q[0] - a[0], q[1] - a[1]);
          const n = Math.max(1, Math.ceil(L / ss));
          for (let s = 1; s <= n; s++) {
            const t = s / n;
            stamp(a[0] + (q[0] - a[0]) * t, a[1] + (q[1] - a[1]) * t, a[2] + (q[2] - a[2]) * t);
          }
        }
        tick(p.length);
      }
    }
    for (let k = 0; k < Z.length; k++) if (Z[k] < zBottom) Z[k] = zBottom;
    return Z;
  }

  root.LSIM = { simulate };

  // Web Worker として動いているとき
  if (typeof WorkerGlobalScope !== 'undefined' && root instanceof WorkerGlobalScope) {
    root.onmessage = (e) => {
      const { id, job, cam3d } = e.data;
      try {
        if (!root.LCAM3D) root.importScripts(cam3d);
        const Z = simulate(job, (p) => root.postMessage({ id, progress: p }));
        root.postMessage({ id, Z }, [Z.buffer]);
      } catch (err) {
        root.postMessage({ id, error: String(err && err.message || err) });
      }
    };
  }
})(typeof self !== 'undefined' ? self : this);
