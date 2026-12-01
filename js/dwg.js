/* AutoCAD DWG パーサ
 * LibreDWG（GNU のオープンソース DWG ライブラリ）を WebAssembly 化した @mlightcad/libredwg-web を CDN から読み込み、
 * ブラウザ内で DWG → DXF に変換してから、既存の DXF パーサ（dxf.js）で読む。
 * これにより画層・色・ブロック・単位などの扱いは DXF と同じになる。
 * ライブラリ: https://www.npmjs.com/package/@mlightcad/libredwg-web （GPL-3.0。実行時に CDN から読み込むだけで同梱はしない）
 */
(function (root) {
  'use strict';
  const VERSION = '0.8.7';
  const BASE = `https://cdn.jsdelivr.net/npm/@mlightcad/libredwg-web@${VERSION}/wasm/`;
  const T = (k, v) => (root.LI18N ? root.LI18N.t(k, v) : k);

  let modPromise = null;
  function load() {
    if (!modPromise) {
      modPromise = import(BASE + 'libredwg-web.js')
        .then(m => m.default({ locateFile: (f) => BASE + f }))
        .catch(e => { modPromise = null; throw new Error(T('dwg.noLib')); });
    }
    return modPromise;
  }

  /** DWG のバイト列 → DXF テキスト */
  async function toDxf(arrayBuffer) {
    const M = await load();
    const id = Date.now() + '_' + Math.floor(Math.random() * 1e6);
    const inPath = `/in_${id}.dwg`, outPath = `/out_${id}.dxf`;
    M.FS.writeFile(inPath, new Uint8Array(arrayBuffer));
    let rc = 0, data = null;
    try {
      rc = M.dwg_write_dxf(inPath, outPath);
      try { data = M.FS.readFile(outPath); } catch (e) { data = null; }
    } finally {
      try { M.FS.unlink(inPath); } catch (e) { /* 無視 */ }
      try { M.FS.unlink(outPath); } catch (e) { /* 無視 */ }
    }
    if (!data || !data.length) throw new Error(T('dwg.fail', { code: rc }));
    // R2007 以降の DXF は UTF-8。古い DWG の日本語（Shift_JIS）にも対応
    let text = new TextDecoder('utf-8').decode(data);
    if (text.indexOf('�') >= 0) {
      try { text = new TextDecoder('shift_jis').decode(data); } catch (e) { /* そのまま */ }
    }
    return { text, rc };
  }

  async function parse(arrayBuffer, opts) {
    const { text, rc } = await toDxf(arrayBuffer);
    const doc = root.LDXF.parse(text, opts || {});
    // LibreDWG の戻り値は警告ビットを含む。重大（128 以上）なら注意を出す
    if (rc >= 128) doc.warnings.unshift(T('dwg.partial', { code: rc }));
    return doc;
  }

  root.LDWG = { parse, load, toDxf, VERSION };
})(typeof self !== 'undefined' ? self : this);
