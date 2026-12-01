/* 3D ビュー（three.js r128 を CDN から読み込む）
 * 材料のブロック・テーブル・3D モデル・2D のシェイプ・工具経路（切削・早送り）を 3D で表示する。
 * 座標は材料の座標そのまま（mm、X 右・Y 奥・Z 上）。
 * 操作は Rhinoceros と同じ: 右ドラッグ = 視点の回転、Shift＋右ドラッグ = パン、Ctrl＋右ドラッグ = ドリー（拡大・縮小）、ホイール = 拡大・縮小、
 * 中ボタンのドラッグ = パン、左ドラッグ = 領域選択（左クリック = 選択）。
 * 加工プレビューでは、シミュレーションした材料の上面（高さの格子）を色付きで表示する。
 */
(function (root) {
  'use strict';
  const CDN = 'https://cdn.jsdelivr.net/npm/three@0.128.0/';
  let THREE = null, renderer = null, scene = null, camera = null, controls = null, el = null;
  const groups = {};
  let bounds = null, fitKey = null;
  let loading = null;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src; s.onload = resolve; s.onerror = () => reject(new Error('load ' + src));
      document.head.appendChild(s);
    });
  }
  /** three.js と OrbitControls を読み込む（1 回だけ） */
  function load() {
    if (root.THREE && root.THREE.OrbitControls) return Promise.resolve();
    if (!loading) {
      loading = loadScript(CDN + 'build/three.min.js')
        .then(() => loadScript(CDN + 'examples/js/controls/OrbitControls.js'))
        .catch((e) => { loading = null; throw e; });
    }
    return loading;
  }

  function init(container) {
    if (renderer) return;
    THREE = root.THREE;
    el = container;
    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(root.devicePixelRatio || 1);
    el.appendChild(renderer.domElement);
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(35, 1, 0.5, 200000);
    camera.up.set(0, 0, 1); // Z が上（ShopBot と同じ）
    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.screenSpacePanning = true;
    controls.enableDamping = false;
    // 右ドラッグで回転（Shift で パン）、左は選択に使う
    controls.mouseButtons = { LEFT: -1, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    controls.addEventListener('change', render);
    // Ctrl＋右ドラッグはドリー（OrbitControls より先に受け取って割り当てを変える）
    el.addEventListener('pointerdown', (e) => {
      if (e.button === 2) controls.mouseButtons.RIGHT = (e.ctrlKey || e.metaKey) ? THREE.MOUSE.DOLLY : THREE.MOUSE.ROTATE;
    }, true);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    bindSelect();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x445066, 0.85));
    const dl = new THREE.DirectionalLight(0xffffff, 0.75);
    dl.position.set(0.6, -1, 1.6);
    scene.add(dl);
    const dl2 = new THREE.DirectionalLight(0xffffff, 0.25);
    dl2.position.set(-1, 1, 0.6);
    scene.add(dl2);
    for (const k of ['bed', 'mat', 'axes', 'meshes', 'shapes', 'paths', 'rapids', 'sim']) { groups[k] = new THREE.Group(); scene.add(groups[k]); }
    new ResizeObserver(resize).observe(el);
    resize();
  }

  /** 左ドラッグ = 領域選択（左→右 = 窓、右→左 = 交差）、左クリック = 選択。結果は onSelect に渡す */
  let api = null;
  function bindSelect() {
    const box = document.createElement('div');
    box.className = 'box3d'; box.hidden = true;
    el.appendChild(box);
    let st = null;
    const local = (e) => { const r = el.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    renderer.domElement.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const [x, y] = local(e);
      st = { x, y, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, moved: false };
      try { renderer.domElement.setPointerCapture(e.pointerId); } catch (err) { /* 無視 */ }
    });
    renderer.domElement.addEventListener('pointermove', (e) => {
      if (!st) return;
      const [x, y] = local(e);
      if (!st.moved && Math.hypot(x - st.x, y - st.y) > 3) st.moved = true;
      if (!st.moved) return;
      const crossing = x < st.x;
      box.hidden = false;
      box.classList.toggle('crossing', crossing);
      box.style.left = Math.min(x, st.x) + 'px'; box.style.top = Math.min(y, st.y) + 'px';
      box.style.width = Math.abs(x - st.x) + 'px'; box.style.height = Math.abs(y - st.y) + 'px';
    });
    const end = (e) => {
      if (!st) return;
      const s0 = st; st = null; box.hidden = true;
      if (!e || !api || !api.onSelect) return;
      const [x, y] = local(e);
      api.onSelect({ click: !s0.moved, x0: s0.x, y0: s0.y, x1: x, y1: y, crossing: x < s0.x, shift: s0.shift, ctrl: s0.ctrl });
    };
    renderer.domElement.addEventListener('pointerup', end);
    renderer.domElement.addEventListener('pointercancel', () => { st = null; box.hidden = true; });
  }
  /** 材料の座標の点 → 画面の座標（3D ビューの左上が原点）。カメラの後ろは null */
  function project(pts) {
    const w = el.clientWidth, h = el.clientHeight, v3 = new THREE.Vector3();
    return pts.map(p => {
      v3.set(p[0], p[1], p[2] || 0).project(camera);
      if (v3.z > 1 || v3.z < -1) return null;
      return [(v3.x + 1) / 2 * w, (1 - v3.y) / 2 * h];
    });
  }

  function resize() {
    if (!renderer || !el) return;
    const w = Math.max(10, el.clientWidth), h = Math.max(10, el.clientHeight);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    render();
  }
  function render() { if (renderer && el && el.clientWidth) renderer.render(scene, camera); }

  function clear(g) {
    for (const c of [...g.children]) {
      g.remove(c);
      c.traverse && c.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) (Array.isArray(o.material) ? o.material : [o.material]).forEach(m => m.dispose());
      });
    }
  }
  const color = (c) => new THREE.Color(c || '#888');

  /** 折れ線の集まり → 線分の集まり（1 つの LineSegments にまとめて速く描く） */
  function segments(polys, col, opacity, dashed) {
    let n = 0;
    for (const p of polys) n += Math.max(0, p.length - 1);
    if (!n) return null;
    const a = new Float32Array(n * 6);
    let k = 0;
    for (const p of polys) for (let i = 1; i < p.length; i++) {
      const u = p[i - 1], v = p[i];
      a[k++] = u[0]; a[k++] = u[1]; a[k++] = u[2] || 0; a[k++] = v[0]; a[k++] = v[1]; a[k++] = v[2] || 0;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(a, 3));
    const m = dashed
      ? new THREE.LineDashedMaterial({ color: color(col), dashSize: 3, gapSize: 3, transparent: opacity < 1, opacity })
      : new THREE.LineBasicMaterial({ color: color(col), transparent: opacity < 1, opacity });
    const ls = new THREE.LineSegments(g, m);
    if (dashed) ls.computeLineDistances();
    return ls;
  }
  function add(g, o) { if (o) g.add(o); }
  /** 原点の矢印（X 赤・Y 緑・Z 青）。原点は機械の座標の (0, 0, 0)＝素材設定の XY 原点と Z 原点
   *  （Z 原点がテーブルなら材料の下面の角）。材料に隠れないよう、いつも手前に描く */
  function originAxes(M) {
    const L = Math.max(30, Math.min(150, Math.max(M.w, M.h) * 0.06));
    const o = new THREE.Vector3(0, 0, 0);
    for (const [v, c] of [[[1, 0, 0], 0xe03030], [[0, 1, 0], 0x20a040], [[0, 0, 1], 0x2563eb]]) {
      const a = new THREE.ArrowHelper(new THREE.Vector3(...v), o, L, c, L * 0.18, L * 0.1);
      a.traverse((ob) => { ob.renderOrder = 999; if (ob.material) { ob.material.depthTest = false; ob.material.depthWrite = false; } });
      groups.axes.add(a);
    }
  }

  /**
   * d: {
   *   colors: {bg, ink, wood, bed, kinds:{profile,...}, move, sel},
   *   material: {w, h, t, zTop}, bed: {w, h, z},
   *   meshes: [{tris}], shapes: [{pts, closed, sel}],
   *   blocks: [{key, cuts, sel}], dim: bool, showMoves, safe, clear, showMat, showModel, fitKey
   * }
   */
  function update(d) {
    if (!renderer) return;
    scene.background = color(d.colors.bg);
    Object.values(groups).forEach(clear);
    const M = d.material;
    // テーブル（加工エリア）と目盛り
    {
      const z = d.bed.z;
      const outline = [[0, 0, z], [d.bed.w, 0, z], [d.bed.w, d.bed.h, z], [0, d.bed.h, z], [0, 0, z]];
      add(groups.bed, segments([outline], d.colors.bed, 0.9));
      const grid = [];
      for (let x = 100; x < d.bed.w; x += 100) grid.push([[x, 0, z], [x, d.bed.h, z]]);
      for (let y = 100; y < d.bed.h; y += 100) grid.push([[0, y, z], [d.bed.w, y, z]]);
      add(groups.bed, segments(grid, d.colors.bed, 0.25));
    }
    // 加工プレビュー: 削った後の材料を表示。削る計算は工具経路のまわり（格子）だけなので、
    // 材料の残り（削らない所）は上面が材料の上の箱として周りに足して、材料全体を見せる
    if (d.sim) {
      simMesh(d.sim, d.colors);
      const g = d.sim.g, zb = d.sim.zBottom;
      const gx0 = Math.max(0, g.x0), gy0 = Math.max(0, g.y0);
      const gx1 = Math.min(M.w, g.x0 + (g.nx - 1) * g.res), gy1 = Math.min(M.h, g.y0 + (g.ny - 1) * g.res);
      // 色と質感は格子の削っていない所（端の点）と同じにする（頂点色は linear なので、そのまま入れる）
      const c0 = new THREE.Color();
      if (d.sim.col && d.sim.col.length >= 3) { c0.r = d.sim.col[0]; c0.g = d.sim.col[1]; c0.b = d.sim.col[2]; } else c0.copy(color(d.sim.side || d.colors.wood));
      const matSide = new THREE.MeshStandardMaterial({ color: c0, roughness: 0.42, metalness: 0.05 });
      const block = (xa, xb, ya, yb) => {
        if (xb - xa < 1e-6 || yb - ya < 1e-6) return;
        const m = new THREE.Mesh(new THREE.BoxGeometry(xb - xa, yb - ya, M.zTop - zb), matSide);
        m.position.set((xa + xb) / 2, (ya + yb) / 2, (M.zTop + zb) / 2);
        groups.sim.add(m);
      };
      block(0, gx0, 0, M.h);          // 左
      block(gx1, M.w, 0, M.h);        // 右
      block(gx0, gx1, 0, gy0);        // 手前
      block(gx0, gx1, gy1, M.h);      // 奥
      bounds = new THREE.Box3(new THREE.Vector3(0, 0, zb), new THREE.Vector3(M.w, M.h, M.zTop));
      originAxes(M);
      if (d.fitKey !== fitKey) { fitKey = d.fitKey; setView('iso'); }
      render();
      return;
    }
    // 材料のブロック（半透明）
    if (d.showMat) {
      const geo = new THREE.BoxGeometry(M.w, M.h, M.t);
      const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: color(d.colors.wood), transparent: true, opacity: 0.16, depthWrite: false, roughness: 1 }));
      mesh.position.set(M.w / 2, M.h / 2, M.zTop - M.t / 2);
      groups.mat.add(mesh);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ color: color(d.colors.wood), transparent: true, opacity: 0.8 }));
      edges.position.copy(mesh.position);
      groups.mat.add(edges);
    }
    // 原点の矢印（X 赤・Y 緑・Z 青）
    originAxes(M);
    // 3D モデル
    if (d.showModel) for (const m of d.meshes) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(m.tris, 3));
      g.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({ color: color(m.sel ? d.colors.sel : '#9fb3d1'), roughness: 0.75, metalness: 0, side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
      groups.meshes.add(new THREE.Mesh(g, mat));
    }
    // 2D のシェイプ（材料の上面）
    {
      const close = (s) => s.closed ? s.pts.concat([s.pts[0]]) : s.pts;
      const z = M.zTop + 0.05;
      add(groups.shapes, segments(d.shapes.filter(s => !s.sel).map(s => close(s).map(p => [p[0], p[1], z])), d.colors.ink, 0.55));
      add(groups.shapes, segments(d.shapes.filter(s => s.sel).map(s => close(s).map(p => [p[0], p[1], z])), d.colors.sel, 1));
    }
    // 工具経路（切削）と早送り
    {
      const byStyle = new Map();
      const push = (kind, sel, poly) => {
        const key = kind + '|' + (d.dim && !sel ? 'dim' : 'on');
        if (!byStyle.has(key)) byStyle.set(key, { kind, op: d.dim && !sel ? 0.3 : 1, polys: [] });
        byStyle.get(key).polys.push(poly);
      };
      const rapids = [];
      let cur = [0, 0, d.safe];
      for (const b of d.blocks) for (const cu of b.cuts) {
        if (cu.type === 'drill') {
          const zmin = Math.min(...cu.zs);
          rapids.push([cur, [cur[0], cur[1], d.safe], [cu.x, cu.y, d.safe], [cu.x, cu.y, d.clear]]);
          push('drill', b.sel, [[cu.x, cu.y, d.clear], [cu.x, cu.y, zmin]]);
          cur = [cu.x, cu.y, d.clear];
          continue;
        }
        const p = cu.pts;
        if (!p.length) continue;
        const a = p[0];
        const top = Math.max(d.clear, a[2]);
        rapids.push([cur, [cur[0], cur[1], d.safe], [a[0], a[1], d.safe], [a[0], a[1], top]]);
        push(cu.kind, b.sel, [[a[0], a[1], top]].concat(p));
        const e = p[p.length - 1];
        cur = [e[0], e[1], e[2]];
      }
      rapids.push([cur, [cur[0], cur[1], d.safe]]);
      for (const s of byStyle.values()) add(groups.paths, segments(s.polys, d.colors.kinds[s.kind] || d.colors.ink, s.op));
      if (d.showMoves) add(groups.rapids, segments(rapids, d.colors.move, 0.9, true));
    }
    // 表示範囲: 工具経路・3D モデル・シェイプ（何もなければ材料全体）
    const box = new THREE.Box3();
    for (const g of [groups.paths, groups.meshes, groups.shapes]) box.expandByObject(g);
    if (box.isEmpty()) {
      box.expandByPoint(new THREE.Vector3(0, 0, M.zTop - M.t));
      box.expandByPoint(new THREE.Vector3(M.w, M.h, M.zTop));
    } else box.expandByPoint(new THREE.Vector3(box.min.x, box.min.y, M.zTop - M.t));
    bounds = box;
    if (d.fitKey !== fitKey) { fitKey = d.fitKey; setView('iso'); }
    render();
  }

  /** 加工プレビューの面: s = {g:{x0,y0,nx,ny,res}, Z(Float32Array), col(Float32Array rgb), zBottom, side(色)} */
  function simMesh(s, colors) {
    const { x0, y0, nx, ny, res } = s.g, Z = s.Z;
    const n = nx * ny;
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const k = j * nx + i, z = Z[k];
      pos[k * 3] = x0 + i * res; pos[k * 3 + 1] = y0 + j * res; pos[k * 3 + 2] = z;
      // 法線（中心差分）: 細かい凹凸（ボールの山）も陰影で見える
      const zl = Z[j * nx + Math.max(0, i - 1)], zr = Z[j * nx + Math.min(nx - 1, i + 1)];
      const zd = Z[Math.max(0, j - 1) * nx + i], zu = Z[Math.min(ny - 1, j + 1) * nx + i];
      const gx = (zr - zl) / (res * ((i > 0 && i < nx - 1) ? 2 : 1)), gy = (zu - zd) / (res * ((j > 0 && j < ny - 1) ? 2 : 1));
      const L = Math.hypot(gx, gy, 1);
      nor[k * 3] = -gx / L; nor[k * 3 + 1] = -gy / L; nor[k * 3 + 2] = 1 / L;
    }
    const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
    let q = 0;
    for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
      const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
      idx[q++] = a; idx[q++] = b; idx[q++] = d; idx[q++] = a; idx[q++] = d; idx[q++] = c;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(s.col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    groups.sim.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.05 })));
    // 低い角度からの光（細かい筋・段差を陰影で見やすく）
    const rake = new THREE.DirectionalLight(0xffffff, 0.55);
    rake.position.set(-1, -0.35, 0.3);
    groups.sim.add(rake);
    // 材料の側面（外周を下まで）
    const ring = [];
    for (let i = 0; i < nx; i++) ring.push(i);
    for (let j = 1; j < ny; j++) ring.push(j * nx + nx - 1);
    for (let i = nx - 2; i >= 0; i--) ring.push((ny - 1) * nx + i);
    for (let j = ny - 2; j >= 0; j--) ring.push(j * nx);
    const sp = new Float32Array(ring.length * 6);
    ring.forEach((k, m) => {
      sp[m * 6] = pos[k * 3]; sp[m * 6 + 1] = pos[k * 3 + 1]; sp[m * 6 + 2] = pos[k * 3 + 2];
      sp[m * 6 + 3] = pos[k * 3]; sp[m * 6 + 4] = pos[k * 3 + 1]; sp[m * 6 + 5] = s.zBottom;
    });
    const si = [];
    for (let m = 0; m + 1 < ring.length; m++) { const a = m * 2, b = a + 1, c = a + 2, d = a + 3; si.push(a, c, b, b, c, d); }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    sg.setIndex(si);
    sg.computeVertexNormals();
    groups.sim.add(new THREE.Mesh(sg, new THREE.MeshStandardMaterial({ color: color(s.side || colors.wood), roughness: 0.9, side: THREE.DoubleSide })));
  }

  /** 視点: iso（斜め・手前左から）/ top / front / right / fit（今の向きのまま全体） */
  function setView(name) {
    if (!renderer || !bounds) return;
    const c = new THREE.Vector3(), size = new THREE.Vector3();
    bounds.getCenter(c); bounds.getSize(size);
    const r = Math.max(size.x, size.y, size.z, 10) * 0.6;
    const dist = r / Math.sin((camera.fov * Math.PI / 180) / 2) * 1.05;
    let dir;
    if (name === 'fit') dir = camera.position.clone().sub(controls.target).normalize();
    else dir = ({ iso: new THREE.Vector3(-0.55, -1.25, 1.0), top: new THREE.Vector3(0, -0.0001, 1), front: new THREE.Vector3(0, -1, 0.08), right: new THREE.Vector3(1, 0, 0.08) }[name] || new THREE.Vector3(-0.55, -1.25, 1)).normalize();
    controls.target.copy(c);
    camera.position.copy(c.clone().add(dir.multiplyScalar(dist)));
    camera.near = Math.max(0.1, dist / 1000); camera.far = dist * 100;
    camera.updateProjectionMatrix();
    controls.update();
    render();
  }

  api = { load, init, update, setView, resize, render, project, onSelect: null, get ready() { return !!renderer; } };
  root.LVIEW3D = api;
})(typeof self !== 'undefined' ? self : this);
