/* 3D モデル（メッシュ）の読み込み: STL（バイナリ / ASCII）・OBJ・Rhino 3DM（メッシュ、ポリサーフェス・押し出しは保存されたレンダーメッシュ）
 * 出力は三角形の配列 Float32Array [x0,y0,z0, x1,y1,z1, x2,y2,z2, ...]（mm、モデルの座標のまま）
 */
(function (root) {
  'use strict';
  const T = (k, v) => (root.LI18N ? root.LI18N.t(k, v) : k);

  function bounds(tris) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < tris.length; i += 3) {
      const x = tris[i], y = tris[i + 1], z = tris[i + 2];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; if (z < z0) z0 = z; if (z > z1) z1 = z;
    }
    return isFinite(x0) ? { x0, y0, z0, x1, y1, z1 } : null;
  }

  /** STL（単位はファイルにないので mm とみなす） */
  function parseSTL(buffer) {
    const bytes = new Uint8Array(buffer);
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 512)));
    const dv = new DataView(buffer);
    const nBin = bytes.length >= 84 ? dv.getUint32(80, true) : -1;
    const isBinary = nBin >= 0 && 84 + nBin * 50 === bytes.length;
    let tris;
    if (!isBinary && /^\s*solid/i.test(head)) {
      const text = new TextDecoder('latin1').decode(bytes);
      const re = /vertex\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)\s+([-+0-9.eE]+)/g;
      const v = [];
      let m;
      while ((m = re.exec(text))) v.push(+m[1], +m[2], +m[3]);
      tris = new Float32Array(v.length - (v.length % 9));
      tris.set(v.slice(0, tris.length));
    } else {
      if (nBin < 0) throw new Error(T('mesh.bad'));
      tris = new Float32Array(nBin * 9);
      for (let i = 0; i < nBin; i++) {
        const o = 84 + i * 50 + 12;
        for (let k = 0; k < 9; k++) tris[i * 9 + k] = dv.getFloat32(o + k * 4, true);
      }
    }
    if (!tris.length) throw new Error(T('mesh.empty'));
    return { meshes: [{ name: '', layer: '', tris }], warnings: [T('mesh.unitsMm')], unitsName: 'mm' };
  }

  /** OBJ（v / f。多角形は扇形に三角形化。単位は mm とみなす） */
  function parseOBJ(text) {
    const vs = [];
    const out = [];
    const groups = {};
    let cur = '';
    for (const line of text.split(/\r?\n/)) {
      const s = line.trim();
      if (s.startsWith('v ')) { const p = s.split(/\s+/); vs.push([+p[1], +p[2], +p[3]]); }
      else if (s.startsWith('o ') || s.startsWith('g ')) cur = s.slice(2).trim();
      else if (s.startsWith('f ')) {
        const idx = s.split(/\s+/).slice(1).map(tok => { const n = parseInt(tok.split('/')[0], 10); return n < 0 ? vs.length + n : n - 1; });
        if (!groups[cur]) groups[cur] = [];
        for (let k = 1; k + 1 < idx.length; k++) {
          const a = vs[idx[0]], b = vs[idx[k]], c = vs[idx[k + 1]];
          if (a && b && c) groups[cur].push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
        }
      }
    }
    // OBJ は 1 つのモデルとして扱う
    for (const g in groups) out.push(...groups[g]);
    if (!out.length) throw new Error(T('mesh.empty'));
    return { meshes: [{ name: '', layer: '', tris: new Float32Array(out) }], warnings: [T('mesh.unitsMm')], unitsName: 'mm' };
  }

  // Rhino の単位 → mm
  const R_UNITS = { 1: 0.001, 2: 1, 3: 10, 4: 1000, 8: 25.4, 9: 304.8, 13: 0.0254 };
  const ev = (e) => (e && typeof e === 'object' && 'value' in e) ? e.value : e;

  /** 3DM のメッシュ（レイヤーごとに 1 つにまとめる） */
  async function read3dm(buffer) {
    const R = await root.LR3.loadLib();
    const doc = R.File3dm.fromByteArray(new Uint8Array(buffer));
    if (!doc) throw new Error(T('r3.bad'));
    const scale = R_UNITS[ev(doc.settings().modelUnitSystem)] || 1;
    const layers = [];
    const lt = doc.layers();
    for (let i = 0; i < lt.count; i++) { const l = lt.get(i); layers[l.index !== undefined ? l.index : i] = { name: l.fullPath || l.name, visible: l.visible }; }
    const byLayer = new Map();
    let missing = 0, nObj = 0;
    const addMesh = (mesh, lname) => {
      if (!mesh) return false;
      const v = mesh.vertices(), f = mesh.faces();
      const arr = byLayer.get(lname) || [];
      const P = (k) => { const p = v.get(k); return [p[0] * scale, p[1] * scale, p[2] * scale]; };
      for (let i = 0; i < f.count; i++) {
        const q = f.get(i);
        const a = P(q[0]), b = P(q[1]), c = P(q[2]);
        arr.push(...a, ...b, ...c);
        if (q[3] !== q[2]) { const d = P(q[3]); arr.push(...a, ...c, ...d); }
      }
      byLayer.set(lname, arr);
      return true;
    };
    const objs = doc.objects();
    for (let i = 0; i < objs.count; i++) {
      const o = objs.get(i);
      const attr = o.attributes();
      if (attr.visible === false || ev(attr.mode) === 1 || attr.isInstanceDefinitionObject || ev(attr.mode) === 3) continue;
      const g = o.geometry();
      const type = g && g.constructor ? g.constructor.name : '';
      const lay = layers[attr.layerIndex];
      const lname = lay ? lay.name : '';
      if (type === 'Mesh') { addMesh(g, lname); nObj++; }
      else if (type === 'Brep') {
        nObj++;
        const fs = g.faces();
        let ok = true;
        for (let k = 0; k < fs.count; k++) {
          let m = null;
          try { m = fs.get(k).getMesh(R.MeshType.Render); } catch (e) { m = null; }
          if (!addMesh(m, lname)) ok = false;
        }
        if (!ok) missing++;
      } else if (type === 'Extrusion') {
        nObj++;
        let m = null;
        try { m = g.getMesh(R.MeshType.Render); } catch (e) { m = null; }
        if (!addMesh(m, lname)) missing++;
      }
    }
    const meshes = [];
    for (const [lname, arr] of byLayer) if (arr.length) meshes.push({ name: lname, layer: lname, tris: new Float32Array(arr) });
    const warnings = [];
    if (missing) warnings.push(T('mesh.noRender', { n: missing }));
    return { meshes, warnings, nObj };
  }

  /** Float32Array ⇔ base64（作業ファイルに保存するため） */
  function toB64(f32) {
    const u8 = new Uint8Array(f32.buffer, f32.byteOffset, f32.byteLength);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function fromB64(b64) {
    const s = atob(b64);
    const u8 = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return new Float32Array(u8.buffer);
  }

  root.LMESH = { parseSTL, parseOBJ, read3dm, bounds, toB64, fromB64 };
})(typeof self !== 'undefined' ? self : this);
