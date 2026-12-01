/* Rhinoceros (.3dm) パーサ
 * McNeel 公式の rhino3dm.js（WebAssembly 版 openNURBS）を CDN から読み込んで使う。
 * - 曲線（Line / Polyline / Arc / NURBS / PolyCurve）を上面図（XY）でベクターとして読み込む
 * - 色は Rhino と同じ規則（レイヤー / オブジェクト / 親）で決める。非表示のオブジェクトは除外、
 *   非表示のレイヤーは読み込んだうえでレイヤー一覧で初期状態 OFF にする
 * - ブロック（インスタンス参照）は展開する
 * - 3D の形状（ポリサーフェス・押し出し・メッシュ）、文字・寸法、ハッチは読み込まない（警告を出す）
 * 出力は DXF と同じ形式: { items, warnings, unitsName }
 */
(function (root) {
  'use strict';
  const VERSION = '8.17.0';
  const CDN = `https://cdn.jsdelivr.net/npm/rhino3dm@${VERSION}/`;
  const SAG = 0.0015; // 曲線分割の許容誤差 [inch]（AI と同じ値。円の分割数が ULS ドライバとほぼ一致する）
  const T = (k, v) => (root.LI18N ? root.LI18N.t(k, v) : k);

  let libPromise = null;
  function loadLib() {
    if (!libPromise) {
      libPromise = new Promise((resolve, reject) => {
        if (root.rhino3dm) return resolve();
        const s = document.createElement('script');
        s.src = CDN + 'rhino3dm.min.js';
        s.onload = () => resolve();
        s.onerror = () => reject(new Error(T('r3.noLib')));
        document.head.appendChild(s);
      }).then(() => root.rhino3dm({ locateFile: (f) => CDN + f }));
      libPromise.catch(() => { libPromise = null; });
    }
    return libPromise;
  }

  // UnitSystem の値 → [表示名, inch への倍率]
  const UNITS = {
    1: ['µm', 1 / 25400], 2: ['mm', 1 / 25.4], 3: ['cm', 1 / 2.54], 4: ['m', 1000 / 25.4],
    8: ['inch', 1], 9: ['feet', 12], 13: ['mil', 0.001],
  };

  const enumVal = (e) => (e && typeof e === 'object' && 'value' in e) ? e.value : e;
  const rgbOf = (c) => c ? [c.r | 0, c.g | 0, c.b | 0] : [0, 0, 0];

  // 4×4 変換行列（Rhino の Transform）を 2D アフィン [a,b,c,d,e,f]（x' = a x + c y + e, y' = b x + d y + f）に
  function xformToAffine(x) {
    return [x.m00, x.m10, x.m01, x.m11, x.m03, x.m13];
  }

  async function parse(arrayBuffer) {
    const R = await loadLib();
    const doc = R.File3dm.fromByteArray(new Uint8Array(arrayBuffer));
    if (!doc) throw new Error(T('r3.bad'));
    const warnings = [];
    const counts = { solid: 0, text: 0, hatch: 0, other: {} };
    let nonPlanar = false;

    // 単位
    const u = UNITS[enumVal(doc.settings().modelUnitSystem)];
    const unitsName = u ? u[0] : T('units.mmUnknown');
    const scale = u ? u[1] : 1 / 25.4;
    const tol = SAG / scale; // モデル単位での弦誤差

    // レイヤー（親レイヤーが非表示なら子も非表示）
    const layers = [];
    const layerById = {};
    const lt = doc.layers();
    for (let i = 0; i < lt.count; i++) {
      const l = lt.get(i);
      const info = { color: rgbOf(l.color), visible: l.visible, id: l.id, parentId: l.parentLayerId, name: l.fullPath || l.name };
      layers[l.index !== undefined ? l.index : i] = info;
      layerById[l.id] = info;
    }
    const layerVisible = (info) => {
      for (let k = 0, cur = info; cur && k < 64; k++) {
        if (!cur.visible) return false;
        cur = layerById[cur.parentId];
      }
      return true;
    };

    const items = [];
    const objTable = doc.objects();
    const idefTable = doc.instanceDefinitions();

    function colorFor(attr, parentRgb) {
      const src = enumVal(attr.colorSource);
      const layer = layers[attr.layerIndex];
      if (src === 1) return rgbOf(attr.objectColor);              // オブジェクト
      if (src === 3 && parentRgb) return parentRgb.slice();        // 親（ブロック）
      return layer ? layer.color.slice() : [0, 0, 0];              // レイヤー（マテリアルもレイヤー色で代用）
    }

    function flattenCurve(curve, m) {
      const nc = curve.toNurbsCurve ? curve.toNurbsCurve() : null;
      if (!nc) return null;
      try {
        const dom = nc.domain;
        const deg = nc.degree;
        const kl = nc.knots();
        const breaks = [dom[0]];
        const eps = Math.abs(dom[1] - dom[0]) * 1e-9;
        for (let i = 0; i < kl.count; i++) {
          const k = kl.get(i);
          if (k > breaks[breaks.length - 1] + eps && k < dom[1] - eps) breaks.push(k);
        }
        breaks.push(dom[1]);
        const P = (t) => nc.pointAt(t);
        const p0 = P(dom[0]);
        const z0 = p0[2];
        const out = [p0];
        const sub = (a, b, pa, pb, d) => {
          const tm = (a + b) / 2, pm = P(tm);
          const dx = pb[0] - pa[0], dy = pb[1] - pa[1];
          const L = Math.hypot(dx, dy);
          const dev = L > 1e-12 ? Math.abs((pm[0] - pa[0]) * dy - (pm[1] - pa[1]) * dx) / L : Math.hypot(pm[0] - pa[0], pm[1] - pa[1]);
          if (d < 14 && (dev > tol || d < 2)) { sub(a, tm, pa, pm, d + 1); sub(tm, b, pm, pb, d + 1); }
          else out.push(pb);
        };
        for (let s = 0; s + 1 < breaks.length; s++) {
          const a = breaks[s], b = breaks[s + 1];
          const pa = out[out.length - 1], pb = P(b);
          if (deg <= 1) out.push(pb); else sub(a, b, pa, pb, 0);
        }
        for (const p of out) if (Math.abs(p[2] - z0) > tol * 10) { nonPlanar = true; break; }
        const pts = out.map(p => G().apply(m, p[0], p[1]));
        const closed = !!curve.isClosed;
        if (closed) { const a = pts[0], b = pts[pts.length - 1]; if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-9) pts.push(a.slice()); }
        return { pts, closed };
      } finally { try { if (nc.delete) nc.delete(); } catch (e) { /* 無視 */ } }
    }

    function processObject(obj, m, parentRgb, depth) {
      const attr = obj.attributes();
      const geo = obj.geometry();
      try {
        const mode = enumVal(attr.mode);
        if (attr.visible === false || mode === 1) return;               // 非表示
        const layer = layers[attr.layerIndex];
        const lname = layer ? layer.name : '(レイヤーなし)';
        if (layer) layer.used = true;
        const rgb = colorFor(attr, parentRgb);
        const type = geo && geo.constructor ? geo.constructor.name : '';
        if (geo && typeof geo.toNurbsCurve === 'function' && /Curve$/.test(type)) {
          const c = flattenCurve(geo, m);
          if (c && c.pts.length >= 2) { items.push({ type: 'vector', rgb, pts: c.pts, closed: c.closed, layer: lname }); if (layer) layer.hasItems = true; }
        } else if (type === 'InstanceReference') {
          if (depth > 16) { warn(T('dxf.deepBlock')); return; }
          const idef = idefTable.findId(geo.parentIdefId);
          if (!idef) { warn(T('r3.noIdef')); return; }
          const xf = geo.xform;
          const mm = G().matMul(xformToAffine(xf), m);
          const ids = idef.getObjectIds() || [];
          for (const id of ids) {
            const child = objTable.findId(id);
            if (child) processObject(child, mm, rgb, depth + 1);
          }
        } else if (/^(Brep|Extrusion|Mesh)$/.test(type)) {
          // 3D モデルは mesh.js で読む
        } else if (/SubD|Surface|PointCloud/.test(type)) {
          counts.solid++;
        } else if (/Text|Dimension|Leader|Annotation|Centermark/.test(type)) {
          counts.text++;
        } else if (type === 'Hatch') {
          counts.hatch++;
        } else if (type === 'Point') {
          // 点は無視
        } else {
          counts.other[type || '不明'] = (counts.other[type || '不明'] || 0) + 1;
        }
      } finally {
        // ObjectAttributes / GeometryBase の delete() は rhino3dm 8.17 でクラッシュするため呼ばない
      }
    }
    function warn(s) { if (!warnings.includes(s)) warnings.push(s); }

    // モデル単位 → inch、Y 反転（左上原点への平行移動は app 側で行う）
    const base = [scale, 0, 0, -scale, 0, 0];
    for (let i = 0; i < objTable.count; i++) {
      const obj = objTable.get(i);
      const attr = obj.attributes();
      const isIdefObj = attr.isInstanceDefinitionObject || enumVal(attr.mode) === 3;
      if (isIdefObj) continue; // ブロック定義の中身（インスタンス参照から描く）
      processObject(obj, base, null, 0);
    }

    if (!items.length) warnings.push(T('r3.noCurves'));
    if (counts.solid) warnings.push(T('r3.solid', { n: counts.solid }));
    if (counts.text) warnings.push(T('r3.text', { n: counts.text }));
    if (counts.hatch) warnings.push(T('r3.hatch', { n: counts.hatch }));
    for (const k in counts.other) warnings.push(T('r3.other', { t: k, n: counts.other[k] }));
    if (nonPlanar) warnings.push(T('r3.nonPlanar'));
    const layerList = layers.filter(l => l && l.hasItems).map(l => ({ name: l.name, visible: layerVisible(l) }));
    if (items.some(it => it.layer === '(レイヤーなし)')) layerList.push({ name: '(レイヤーなし)', visible: true });
    return { items, warnings, unitsName, layers: layerList };
  }

  const G = () => root.LG;
  root.LR3 = { parse, loadLib, VERSION };
})(typeof self !== 'undefined' ? self : this);
