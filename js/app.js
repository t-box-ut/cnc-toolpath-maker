/* 画面ロジック（ShopBot SBP 作成）
 * 画面構成は VCarve と同じ考え方: 左 = 作図（ファイル・レイヤー・シェイプの編集・ビス穴）、中央 = 2D ビュー、右 = 工具経路
 * - シェイプ（ファイルの 1 本 1 本の線・閉じた形）をクリックで選択（Shift / Ctrl で複数）、ピンクで表示
 * - 選択したシェイプはドラッグかガムボールで移動（軸をクリックすると数値入力）、Delete で削除、Ctrl+Z で元に戻す
 * - 工具経路はレイヤーごと（既定）。選択したシェイプから「個別の工具経路」を作ると、そのシェイプだけ別の設定で加工できる
 */
(function () {
  'use strict';
  const G = window.LG, CAM = window.LCAM, SBP = window.LSBP;
  const I = window.LI18N;
  const t = (k, v) => I.t(k, v);
  const $ = (id) => document.getElementById(id);
  const STORE_KEY = 'tbox-sbp-v1';
  const NOLAYER = '(レイヤーなし)';
  const BED = { w: SBP.MACHINE.x, h: SBP.MACHINE.y };
  const RULER = 22;        // 定規の幅 [px]
  const SCREW = 'SCREW';   // ビス穴の工具経路の key
  const PINK = '#ff2d95';  // 選択したシェイプ

  // 加工の種類: 輪郭加工（Profile）は 位置 = 自動 / 外側 / 内側 / 中心（線上）
  const OP_TYPES = ['profile', 'pocket', 'drill', 'rough3d', 'finish3d', 'skip'];
  const OPS3D = ['rough3d', 'finish3d'];
  const SIDES = ['auto', 'outside', 'inside', 'on'];
  const OP_PRIORITY = { drill: 0, pocket: 1, rough3d: 1.5, finish3d: 1.6, on: 2, inside: 3, auto: 4, outside: 5, skip: 6 };
  const OP_EN = { auto: 'Profile auto (outside + holes)', outside: 'Profile outside', inside: 'Profile inside', on: 'Profile on line', pocket: 'Pocket', drill: 'Drill', rough3d: '3D roughing (Z-level)', finish3d: '3D finishing (raster)' };

  const DEFAULT_TOOLS = [
    { id: 't1', toolNo: 1, name: 'Flat 6mm 2F', type: 'flat', diameter: 6, flutes: 2, rpm: 18000, feed: 50, plunge: 12, passDepth: 6, stepover: 40, clearStepover: 40 },
    { id: 't2', toolNo: 2, name: 'Flat 3mm 2F', type: 'flat', diameter: 3, flutes: 2, rpm: 18000, feed: 25, plunge: 6, passDepth: 3, stepover: 40, clearStepover: 40 },
    { id: 't3', toolNo: 3, name: 'Flat 1/4in (6.35mm) 2F', type: 'flat', unit: 'inch', feedUnit: 'in/s', diameter: 6.35, flutes: 2, rpm: 18000, feed: 50.8, plunge: 12.7, passDepth: 6.35, stepover: 40, clearStepover: 40 },
    { id: 't4', toolNo: 4, name: 'Flat 12mm 2F', type: 'flat', diameter: 12, flutes: 2, rpm: 16000, feed: 60, plunge: 12, passDepth: 6, stepover: 45, clearStepover: 45 },
    { id: 'b6', toolNo: 5, name: 'Ball 6mm 2F', type: 'ball', diameter: 6, flutes: 2, rpm: 18000, feed: 40, plunge: 10, passDepth: 3, stepover: 10, clearStepover: 40 },
    { id: 'b3', toolNo: 6, name: 'Ball 3mm 2F', type: 'ball', diameter: 3, flutes: 2, rpm: 18000, feed: 20, plunge: 5, passDepth: 1.5, stepover: 10, clearStepover: 40 },
    { id: 'tb3', toolNo: 7, name: '1/8" Taper ball nose', type: 'taperball', unit: 'inch', feedUnit: 'in/s', diameter: 3.175, angle: 5, tipR: 1.5875, flutes: 2, rpm: 14000, feed: 25.4, plunge: 25.4, passDepth: 1.524, stepover: 10, clearStepover: 10,
      note: '仕上げ加工ビット\n※2D切削で使用が想定されていません。\n折れるリスクがとても高いので注意。' },
  ];
  const TOOL_TYPES = ['flat', 'ball', 'taperball', 'taperflat', 'vbit', 'drill'];
  const roundTip = (tl) => ['ball', 'taperball', 'vbit'].includes(tl.type);
  const MAT_PRESETS = [
    { w: 1820, h: 910, label: '3×6 (1820×910)' },
    { w: 2440, h: 1220, label: '4×8 (2440×1220)' },
    { w: 900, h: 600, label: '900×600' },
  ];
  const DEFAULT_CFG = () => ({
    material: { w: 1820, h: 910, t: 12 },
    origin: { zZero: 'table', place: 'file', offX: 20, offY: 20, overcut: 0.5, safeZ: 20, clearance: 3 },
    out: { units: 'mm', spindle: 'vfd', spinUp: 5, jogXY: 100, jogZ: 40, endPos: 'origin', firstPause: true, split: false },
    file: { groupBy: 'layer', joinTol: 0.05 },
    view: { showWidth: true, showMoves: true, show3dMat: true, show3dModel: true, simMode: 'dev', simScale: 0.1, simRes: 'auto' },
    tools: JSON.parse(JSON.stringify(DEFAULT_TOOLS)),
    groupOps: {},
    screw: { d: 5 },
    tab: { w: 8, h: 3 }, // タブの幅・高さ (mm)。タブの位置はシェイプごと（state.edit.tabs）
    fillet: { type: 'dogbone', d: 6.35, unit: 'in', side: 'auto', dir: 'long' }, // d は工具径 (mm)、unit は入力の単位（既定 1/4"） // コーナーの逃げ（シェイプの編集）
    screws: [],   // [{id, x, y}]（材料の左下が原点, mm）
  });
  const EMPTY_EDIT = () => ({ xf: {}, del: {}, fil: {}, tabs: {}, lay: {}, customs: [], seq: 1 }); // customs: [{id, name, op, srcLayer, ids:[シェイプ id]}]
  const IDENT = [1, 0, 0, 1, 0, 0];
  /** シェイプの変換 [a,b,c,d,e,f]（x' = a x + c y + e, y' = b x + d y + f）。旧形式の移動量 off も読み替える */
  function normEdit(E) {
    E = Object.assign(EMPTY_EDIT(), E || {});
    if (!E.xf) E.xf = {};
    if (!Array.isArray(E.customs)) E.customs = [];
    // 前の版: シェイプ → 工具経路（2D に 1 つ・3D 粗加工に 1 つ・3D 仕上げに 1 つ）を、工具経路 → シェイプの一覧（c.ids）に直す
    const A = E.assign || {}, A3 = E.assign3 || {};
    for (const c of E.customs) if (!Array.isArray(c.ids)) {
      const ids = [];
      for (const id in A) if (A[id] === c.id) ids.push(id);
      for (const id in A3) for (const sl in A3[id]) if (A3[id][sl] === c.id && !ids.includes(id)) ids.push(id);
      c.ids = ids;
    }
    delete E.assign; delete E.assign3;
    if (!E.lay || typeof E.lay !== 'object') E.lay = {}; // レイヤー key → { name, color }（名前・色の変更）
    if (!E.tabs || typeof E.tabs !== 'object') E.tabs = {}; // シェイプ id → [[x, y]]（手で置いたタブ。ファイル座標）
    if (!E.fil || typeof E.fil !== 'object') E.fil = {}; // シェイプ id → [{p, t, d, dir, side}]（角ごとのフィレット）
    delete E.geo;
    if (E.off) { for (const id in E.off) { const o = E.off[id]; if (o && !E.xf[id]) E.xf[id] = [1, 0, 0, 1, +o[0] || 0, +o[1] || 0]; } delete E.off; }
    return E;
  }
  const isIdent = (m) => !m || (Math.abs(m[0] - 1) < 1e-9 && Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9 && Math.abs(m[3] - 1) < 1e-9 && Math.abs(m[4]) < 1e-6 && Math.abs(m[5]) < 1e-6);

  // ---------------- 状態 ----------------
  const state = {
    cfg: DEFAULT_CFG(),
    file: null, doc: null, paths: null,
    layers: [],      // [{key, label, rawName, colors, fileVisible, dup}]
    items: [],       // シェイプ [{id, layer, kind:'closed'|'open', pts(ファイル座標 mm), m(材料座標)}]
    edit: EMPTY_EDIT(), // 移動量・削除・個別の工具経路（元に戻せる）
    undo: [],
    enabled: {},     // レイヤー key -> ON/OFF
    tpOn: {},        // 工具経路 key -> 保存に含める
    order: [], manualOrder: false,
    selTp: null,     // 選択中の工具経路
    sel: new Set(),  // 選択中のシェイプ id（ビス穴は 'S:' + id）
    hover: null,
    last: null, view: null, fitNext: 'material', shift: [0, 0],
    editKey: null, // 編集欄を開いている工具経路（新しく作ったとき・一覧でダブルクリックしたときだけ開く）
    layerEdit: null, // 名前・色を編集中のレイヤー key
    screwMode: false, filletMode: false, tabMode: false, tabHot: null, filHot: null, filCache: null, gumball: null, error: null,
    baseBB: null,    // 配置の基準（ファイルの図形全体の範囲。レイヤーの ON/OFF や削除では変わらない）
    imports: [],       // インポートしたファイル名
    splits: new Set(), // この工具経路の後でファイルを分ける（工具経路 key）
    fileNames: {},     // ファイルの名前（'' = ファイル 1、それ以外は分割した工具経路 key）
    box: null,       // 領域選択の枠 {x0, y0, x1, y1}（画面座標）
    space: false,    // Space を押している間は左ドラッグで画面を移動
  };

  function loadStore() {
    try { const s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null'); if (s) mergeCfg(s); } catch (e) { /* 無視 */ }
  }
  function mergeCfg(s) {
    const d = DEFAULT_CFG();
    // 単位のない前の版のフィレット設定: 前の既定（6 mm）は新しい既定（1/4"）に、ほかの値は mm のまま
    if (s.fillet && !s.fillet.unit) { if (+s.fillet.d === 6 || s.fillet.d === undefined) s.fillet = Object.assign({}, s.fillet, { d: 6.35, unit: 'in' }); else s.fillet = Object.assign({}, s.fillet, { unit: 'mm' }); }
    for (const k of ['material', 'origin', 'out', 'file', 'view', 'screw', 'fillet', 'tab']) state.cfg[k] = Object.assign(d[k], s[k] || {});
    state.cfg.file.groupBy = 'layer';
    // 工具番号のない（前の版の）工具は上から 1, 2, … と番号を付ける
    state.cfg.tools = Array.isArray(s.tools) && s.tools.length ? s.tools.map((x, i) => normTool(Object.assign({ toolNo: i + 1 }, x))) : d.tools.map(normTool);
    // 工具番号が重なっていたら（前の版で全部 1 になったものなど）上から振り直す
    if (new Set(state.cfg.tools.map(x => x.toolNo)).size < state.cfg.tools.length) state.cfg.tools.forEach((x, i) => { x.toolNo = i + 1; });
    // テーパーボールがなければ初期値のものを足す（3D 仕上げ用）
    if (!state.cfg.tools.some(x => x.type === 'taperball')) {
      const no = Math.max(0, ...state.cfg.tools.map(x => x.toolNo)) + 1;
      state.cfg.tools.push(...DEFAULT_TOOLS.filter(x => x.type === 'taperball').map(x => normTool(Object.assign({}, x, { toolNo: no }))));
    }
    // 3D 仕上げ用のボールエンドミルがなければ初期値のものを足す
    if (!state.cfg.tools.some(x => roundTip(x))) state.cfg.tools.push(...DEFAULT_TOOLS.filter(x => x.type === 'ball').map(normTool));
    state.cfg.groupOps = s.groupOps && typeof s.groupOps === 'object' ? s.groupOps : {};
    let n = 1;
    state.cfg.screws = (Array.isArray(s.screws) ? s.screws : []).filter(q => q && isFinite(q.x) && isFinite(q.y))
      .map(q => ({ id: String(q.id || ('s' + Date.now().toString(36) + (n++))), x: +q.x, y: +q.y }));
  }
  function saveStore() { try { localStorage.setItem(STORE_KEY, JSON.stringify(state.cfg)); } catch (e) { /* 無視 */ } }
  function normTool(tl) {
    const n = (v, d) => (isFinite(+v) && +v > 0 ? +v : d);
    return {
      id: String(tl.id || ('t' + Date.now())), name: String(tl.name || 'Tool'), diameter: n(tl.diameter, 6), flutes: Math.round(n(tl.flutes, 2)),
      rpm: Math.round(n(tl.rpm, 18000)), feed: n(tl.feed, 50), plunge: n(tl.plunge, 12), passDepth: n(tl.passDepth, 6), stepover: n(tl.stepover, 40),
      type: TOOL_TYPES.includes(tl.type) ? tl.type : (tl.shape === 'ball' ? 'ball' : 'flat'),
      clearStepover: n(tl.clearStepover, n(tl.stepover, 40)),
      angle: n(tl.angle, tl.type === 'vbit' ? 90 : 5), tipR: n(tl.tipR, n(tl.diameter, 6) / 2),
      unit: tl.unit === 'inch' ? 'inch' : 'mm', feedUnit: ['mm/s', 'mm/min', 'in/s', 'in/min'].includes(tl.feedUnit) ? tl.feedUnit : 'mm/s',
      toolNo: Math.max(1, Math.round(n(tl.toolNo, 1))), note: String(tl.note || ''),
    };
  }
  const tools = () => state.cfg.tools;
  const toolById = (id) => tools().find(x => x.id === id) || tools()[0];
  const layerLabel = (n) => n === NOLAYER ? t('layer.none') : n;
  const num = (v, d) => { const x = parseFloat(v); return isFinite(x) ? x : d; };
  const fmt = (v, d) => (+v).toFixed(d === undefined ? 1 : d).replace(/\.0+$/, '');
  const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = (name, cls) => `<svg class="${cls || ''}"><use href="#i-${name}"/></svg>`;
  const setStatus = (s) => { $('status').textContent = s || t('status.ready'); };
  const layerOf = (key) => state.layers.find(l => l.key === key);
  const itemById = (id) => state.items.find(it => it.id === id);
  const screwById = (id) => state.cfg.screws.find(q => q.id === id);

  // ---------------- 加工の設定 ----------------
  function guessOp(name) {
    const n = String(name).toLowerCase();
    if (/pocket|ポケット|掘/.test(n)) return ['pocket'];
    if (/drill|ドリル|穴あけ/.test(n)) return ['drill'];
    if (/engrave|on.?line|線上|彫|けがき|ケガキ|score/.test(n)) return ['profile', 'on'];
    if (/skip|guide|ガイド|参考|下書き|寸法|dim|text|文字|material|材料/.test(n)) return ['skip'];
    if (/inside|内側|穴|hole|(^|[^a-z])in($|[^a-z])/.test(n)) return ['profile', 'inside'];
    if (/outside|外側|外形|(^|[^a-z])out($|[^a-z])/.test(n)) return ['profile', 'outside'];
    return ['profile', 'auto'];
  }
  const firstTool = (shape) => (tools().find(x => shape === 'ball' ? x.type === 'ball' : x.type === 'flat') || tools().find(x => shape === 'ball' ? roundTip(x) : !roundTip(x)) || tools()[0]).id;
  function defaultOp(type, side) {
    side = side || 'auto';
    const prof = type === 'profile';
    if (OPS3D.includes(type)) return {
      type, side, toolId: firstTool(type === 'finish3d' ? 'ball' : 'flat'),
      through: false, depth: 0, direction: 'climb', passDepth: '', stepover: '', allowance: type === 'rough3d' ? 0.5 : 0,
      finishStep: '', finishPattern: 'raster', rasterDir: 'x', rasterWay: 'zigzag', floor: '', tabs: false, tabCount: 4, tabWidth: 8, tabHeight: 3, tabsInside: false,
      ramp: type === 'rough3d', rampType: 'smooth', rampAngle: 10, rampLength: '', pauseAfter: false,
      boundary: 'model', boundaryOffset: 0,
    };
    return {
      type, side, toolId: firstTool('flat'),
      through: type === 'drill' || (prof && side !== 'on'),
      depth: type === 'pocket' ? 3 : (prof && side === 'on') ? 1 : 5,
      direction: 'climb', passDepth: '', stepover: '', allowance: 0,
      tabs: prof && (side === 'auto' || side === 'outside'), tabCount: 4, tabWidth: 8, tabHeight: 3, tabsInside: false,
      ramp: prof || type === 'pocket', rampType: 'smooth', rampAngle: 10, rampLength: '', pauseAfter: false,
    };
  }
  /** 旧形式（auto/outside/inside/on を種類として持つ）を Profile ＋ 位置に直す */
  function normOp(op) {
    if (SIDES.includes(op.type)) { op.side = op.type; op.type = 'profile'; }
    if (!OP_TYPES.includes(op.type)) op.type = 'profile';
    if (!SIDES.includes(op.side)) op.side = 'auto';
    const d = defaultOp(op.type, op.side);
    for (const k in d) if (op[k] === undefined) op[k] = d[k];
    if (!tools().find(x => x.id === op.toolId)) op.toolId = tools()[0].id;
    return op;
  }
  function screwOp() {
    const d = num(state.cfg.screw.d, 5);
    // ビス穴は穴あけ（ビスの位置の印）で深さ 1 mm。輪郭で貫通すると遅く、経路も多くなる
    // 工具は先の平らなもの（なければ先の丸くないもの）のうち、ビス穴の径以下でいちばん太いもの
    const flat = tools().filter(x => x.type === 'flat');
    const cand = flat.length ? flat : tools().filter(x => !roundTip(x));
    const fit = cand.filter(x => x.diameter <= d + 0.05).sort((a, b) => b.diameter - a.diameter)[0];
    const op = defaultOp('drill');
    op.through = false; op.depth = 1;
    op.toolId = fit ? fit.id : firstTool('flat');
    op.tabs = false; op.pauseAfter = true; op.screwV = 2;
    return op;
  }
  const customOf = (key) => key && key.startsWith('T:') ? state.edit.customs.find(c => 'T:' + c.id === key) : null;
  function opOf(key) {
    const c = customOf(key);
    if (c) return normOp(c.op);
    if (key !== SCREW) return null;
    const ops = state.cfg.groupOps;
    if (!ops[SCREW] || !ops[SCREW].screwV) ops[SCREW] = screwOp(); // 前の版の既定（内側を貫通）は穴あけに置き換える
    return normOp(ops[SCREW]);
  }
  /** CAM に渡す種類（Profile は位置を種類として渡す） */
  const effType = (op) => op.type === 'profile' ? op.side : op.type;
  function setOpType(op, type, side) {
    const prevThrough = op.through, prevType = op.type;
    op.type = type;
    if (side) op.side = side;
    const d = defaultOp(type, op.side);
    op.through = d.through; op.tabs = d.tabs; op.ramp = d.ramp;
    if (!op.through && prevThrough) op.depth = d.depth;
    if (OPS3D.includes(type)) {
      // 3D: 粗加工はフラット、仕上げはボールの工具にする。仕上げ代の初期値も種類に合わせる
      const want = type === 'finish3d' ? 'ball' : 'flat';
      if ((roundTip(toolById(op.toolId)) ? 'ball' : 'flat') !== want) op.toolId = firstTool(want);
      if (op.rasterDir === undefined) op.rasterDir = 'x';
      op.allowance = d.allowance;
    } else if (prevType === 'finish3d' && type !== 'skip' && ['ball', 'taperball'].includes(toolById(op.toolId).type)) op.toolId = firstTool('flat'); // 3D 仕上げから 2D にしたときはフラットに戻す
  }
  function tpLabel(key) {
    if (key === SCREW) return t('screw.label');
    const c = customOf(key);
    if (c) return c.name || t('tp.custom', { n: c.id });
    const l = layerOf(key);
    return l ? l.label : key;
  }
  function tpColors(key) {
    if (key === SCREW) return ['#808080'];
    const c = customOf(key);
    if (c) return [PINK];
    const l = layerOf(key);
    return l ? l.colors : [];
  }
  function opText(op) {
    if (op.type === 'profile') return `${t('op.profile')}（${t('side.' + op.side)}）`;
    if (op.type === 'finish3d') return op.finishPattern === 'offset' ? t('op.finish3dOffset') : op.rasterWay === 'plus' || op.rasterWay === 'minus' ? t('op.finish3dOneway') : t('op.finish3dRaster');
    return t('op.' + op.type);
  }
  const opIcon = (op) => op.type === 'profile' ? op.side : op.type;
  const isClosedItem = (it) => it.kind !== 'open'; // 3D モデルは上から見た範囲（四角）を閉じた形として扱う

  // ---------------- ファイル ----------------
  async function loadFile(f) {
    const name = f.name;
    const ext = name.split('.').pop().toLowerCase();
    if (ext === PROJECT_EXT) { await openProject(f); return; }
    state.projHandle = null; // 別の作業なので、前の作業ファイルに上書きしない
    const buffer = await f.arrayBuffer();
    state.file = { name, ext, buffer };
    state.enabled = {}; state.tpOn = {}; state.splits = new Set(); state.fileNames = {}; state.imports = []; state.selTp = null; state.editKey = null; state.sel.clear();
    state.manualOrder = false;
    state.fitNext = 'parts';
    $('aiPage').innerHTML = '';
    $('outName').value = defaultOutName(name);
    await parseCurrent();
  }
  function defaultOutName(name) {
    const base = name.replace(/\.[^.]+$/, '');
    const a = base.normalize('NFKC').replace(/[^A-Za-z0-9_\-.]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
    if (a.replace(/[_\-.]/g, '').length >= 2) return a;
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return `job_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  }

  async function parseCurrent() {
    const f = state.file;
    if (!f || f.project) return; // 作業ファイルは元のファイルを読み直さない（図形は作業ファイルの中にある）
    setStatus(t('file.loading'));
    $('unitWrap').hidden = !['dxf', 'dwg', 'stl', 'obj'].includes(f.ext);
    $('pageWrap').hidden = true;
    try {
      const doc = await readDoc(f, parseInt($('aiPage').value || '1', 10));
      if (doc.kind === 'ai' && doc.numPages > 1) {
        $('pageWrap').hidden = false;
        if ($('aiPage').options.length !== doc.numPages) {
          $('aiPage').innerHTML = Array.from({ length: doc.numPages }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
          $('aiPage').value = String(doc.page);
        }
      }
      state.doc = doc;
      state.paths = docToPaths(doc);
      state.error = null;
      buildShapes();
      setStatus();
    } catch (err) {
      console.error(err);
      state.doc = null; state.paths = null; state.layers = []; state.items = [];
      state.error = err.message || String(err);
      syncOrder();
      setStatus(t('file.failed', { msg: state.error }));
    }
    renderFileInfo();
    renderAll();
    compute();
  }

  /** ファイル（{name, ext, buffer}）を読んでパーサの結果を返す（開く・インポートで共通） */
  async function readDoc(f, page) {
    if (!window.ClipperLib) throw new Error(t('err.noClipper'));
    let doc;
    if (f.ext === 'dxf') {
      let text = new TextDecoder('utf-8').decode(f.buffer);
      if (text.indexOf('�') >= 0) text = new TextDecoder('shift_jis').decode(f.buffer);
      if (text.indexOf('AutoCAD Binary DXF') === 0) throw new Error(t('err.binaryDxf'));
      doc = window.LDXF.parse(text, { units: $('dxfUnits').value });
      doc.kind = 'dxf';
    } else if (f.ext === 'dwg') {
      setStatus(t('file.loadingDwg'));
      doc = await window.LDWG.parse(f.buffer.slice(0), { units: $('dxfUnits').value });
      doc.kind = 'dwg';
    } else if (f.ext === '3dm') {
      setStatus(t('file.loading3dm'));
      doc = await window.LR3.parse(f.buffer.slice(0));
      doc.kind = '3dm';
      // 3D モデル（メッシュ・保存されたレンダーメッシュ）も読む
      try {
        const m = await window.LMESH.read3dm(f.buffer.slice(0));
        doc.meshes = m.meshes;
        if (m.meshes.length) doc.warnings = doc.warnings.filter(w => w !== t('r3.noCurves'));
        doc.warnings.push(...m.warnings);
      } catch (e) { console.warn(e); }
    } else if (f.ext === 'stl' || f.ext === 'obj') {
      const m = f.ext === 'stl' ? window.LMESH.parseSTL(f.buffer.slice(0)) : window.LMESH.parseOBJ(new TextDecoder('utf-8').decode(f.buffer));
      // 単位: 「DXF / DWG / STL / OBJ の単位」で指定（自動 = mm）
      const sc = { mm: 1, cm: 10, m: 1000, inch: 25.4 }[$('dxfUnits').value] || 1;
      if (sc !== 1) for (const mm of m.meshes) for (let k = 0; k < mm.tris.length; k++) mm.tris[k] *= sc;
      const base = f.name.replace(/\.[^.]+$/, '');
      for (const mm of m.meshes) mm.layer = mm.layer || base;
      doc = { kind: f.ext, items: [], layers: [], warnings: $('dxfUnits').value === 'auto' ? m.warnings : [], unitsName: $('dxfUnits').value === 'auto' ? 'mm' : $('dxfUnits').value, meshes: m.meshes };
    } else if (f.ext === 'ai' || f.ext === 'pdf') {
      doc = await window.LAI.parse(f.buffer.slice(0), { page: page || 1 });
      doc.kind = 'ai';
    } else {
      throw new Error(t('err.ext'));
    }
    return doc;
  }

  /** インポート: いまの作業はそのままで、別のファイルのシェイプを追加する。
   *  同じ名前のレイヤーはまとめる。追加したシェイプは今あるシェイプの右に置いて選択する（ガムボールで動かせる） */
  async function importFile(f) {
    const name = f.name;
    const ext = name.split('.').pop().toLowerCase();
    if (!state.doc || !state.paths) { await loadFile(f); return; } // まだ何も開いていなければ「開く」と同じ
    if (ext === PROJECT_EXT) { alert(t('imp.noProject')); return; }
    setStatus(t('imp.loading', { name }));
    let doc;
    try { doc = await readDoc({ name, ext, buffer: await f.arrayBuffer() }, 1); }
    catch (err) { console.error(err); setStatus(t('file.failed', { msg: err.message || String(err) })); alert(t('file.failed', { msg: err.message || String(err) })); return; }
    const paths = docToPaths(doc);
    if (!paths.length && !(doc.meshes && doc.meshes.length)) { setStatus(t('imp.empty', { name })); return; }
    pushUndo();
    const no = state.imports.length + 1;
    const vis = {};
    for (const l of (doc.layers || [])) vis[l.name] = l.visible;
    const groups = new Map();
    for (const p of paths) {
      const key = 'L:' + p.layer;
      if (!groups.has(key)) groups.set(key, { key, rawName: p.layer, raw: [], colors: new Set(), fileVisible: vis[p.layer] !== false });
      const g = groups.get(key); g.raw.push(p); g.colors.add(G.rgbHex(p.rgb));
    }
    const tol = Math.max(0, num(state.cfg.file.joinTol, 0.05));
    const added = [];
    for (const g of groups.values()) {
      const ch = CAM.chain(g.raw, tol);
      if (ch.unfolded && doc.warnings) doc.warnings.push(t('w.unfolded', { name: layerLabel(g.rawName), n: ch.unfolded }));
      let lay = layerOf(g.key);
      if (!lay) {
        lay = { key: g.key, rawName: g.rawName, label: layerLabel(g.rawName), colors: [...g.colors], fileVisible: g.fileVisible, dup: ch.duplicates, idx: state.layers.length };
        state.layers.push(lay);
        state.enabled[g.key] = g.fileVisible;
      } else {
        lay.colors = [...new Set(lay.colors.concat([...g.colors]))];
        lay.dup = (lay.dup || 0) + ch.duplicates;
      }
      ch.closed.forEach((l, i) => added.push({ id: `${g.key}#i${no}c${i}`, layer: g.key, kind: 'closed', pts: l }));
      ch.open.forEach((l, i) => added.push({ id: `${g.key}#i${no}o${i}`, layer: g.key, kind: 'open', pts: l }));
    }
    // 置き場所: 今あるシェイプ（表示中・削除していないもの）の右に 20 mm あけて、下端をそろえる（同じファイルの線と 3D モデルは一緒に動かす）
    added.push(...meshItems(doc, 'i' + no, (n) => ensureLayer(n, vis[n])));
    const cur = CAM.bbox(state.items.filter(it => it.m && !state.edit.del[it.id] && state.enabled[it.layer]).map(it => it.m));
    const ib = CAM.bbox(added.map(it => it.pts));
    if (ib) {
      const [sx, sy] = state.shift || [0, 0];
      const tx0 = cur ? cur.x1 + 20 : num(state.cfg.origin.offX, 0), ty0 = cur ? cur.y0 : num(state.cfg.origin.offY, 0);
      const tx = tx0 - (ib.x0 + sx), ty = ty0 - (ib.y0 + sy);
      for (const it of added) state.edit.xf[it.id] = [1, 0, 0, 1, tx, ty];
    }
    state.items.push(...added);
    state.paths.push(...paths);
    state.imports.push(name);
    if (doc.warnings && doc.warnings.length) state.doc.warnings = (state.doc.warnings || []).concat(doc.warnings.map(w => `[${name}] ${w}`));
    state.sel = new Set(added.filter(it => state.enabled[it.layer]).map(it => it.id));
    syncOrder();
    renderFileInfo();
    computeNow();
    fitView('shapes');
    selectionChanged();
    renderAll();
    setStatus(t('imp.done', { name, n: added.length }));
  }

  /** 3D モデルのシェイプ（上から見た範囲の四角を pts に持つ）*/
  function meshItems(doc, idPrefix, layerFor) {
    const out = [];
    (doc.meshes || []).forEach((m, i) => {
      if (!m.tris || m.tris.length < 9) return;
      const bb3 = window.LMESH.bounds(m.tris);
      const key = layerFor(m.layer || doc.kind || 'model');
      out.push({ id: `${key}#${idPrefix}m${i}`, layer: key, kind: 'mesh', mesh: { tris: m.tris, bb3 },
        pts: [[bb3.x0, bb3.y0], [bb3.x1, bb3.y0], [bb3.x1, bb3.y1], [bb3.x0, bb3.y1]] });
    });
    return out;
  }
  /** レイヤーがなければ作る（3D モデル用） */
  function ensureLayer(rawName, visible) {
    const key = 'L:' + rawName;
    if (!layerOf(key)) {
      state.layers.push({ key, rawName, label: layerLabel(rawName), colors: ['#9aa0b4'], fileVisible: visible !== false, dup: 0, idx: state.layers.length });
      if (state.enabled[key] === undefined) state.enabled[key] = visible !== false;
    }
    return key;
  }

  /** パーサの出力（inch・Y 下向き）→ mm・Y 上向き（ShopBot と同じ）の線 */
  function docToPaths(doc) {
    const out = [];
    const yOff = doc.kind === 'ai' && doc.artboard ? doc.artboard.h : 0;
    const cv = (p) => [p[0] * 25.4, (yOff - p[1]) * 25.4];
    for (const it of doc.items) {
      const layer = it.layer || NOLAYER;
      if (it.type === 'vector') out.push({ layer, rgb: it.rgb, pts: it.pts.map(cv), closed: !!it.closed });
      else for (const sp of (it.subpaths || [])) if (sp.length >= 2) out.push({ layer, rgb: it.rgb, pts: sp.map(cv), closed: it.paint === 'fill' || !!sp.closed });
    }
    return out;
  }

  /** レイヤー（または色）とシェイプを作る。シェイプの編集はリセット（keepLayers: 同じファイルの読み直しではレイヤーの名前・色を残す） */
  function buildShapes(keepLayers) {
    const lay = keepLayers && state.edit && state.edit.lay ? state.edit.lay : {};
    state.edit = EMPTY_EDIT(); state.edit.lay = lay; state.undo = []; state.sel.clear();
    if (!state.paths) { state.layers = []; state.items = []; state.baseBB = null; syncOrder(); return; }
    state.meshCache = new Map();
    const by = 'layer'; // 工具経路はレイヤーごと（色ごとの振り分けはなし）
    const vis = {};
    for (const l of (state.doc.layers || [])) vis[l.name] = l.visible;
    const map = new Map();
    for (const p of state.paths) {
      const hex = G.rgbHex(p.rgb);
      const key = by === 'color' ? 'C:' + hex : 'L:' + p.layer;
      if (!map.has(key)) map.set(key, { key, rawName: by === 'color' ? hex : p.layer, label: by === 'color' ? hex : layerLabel(p.layer), colors: new Set(), raw: [], fileVisible: true });
      const g = map.get(key);
      g.raw.push(p); g.colors.add(hex);
      if (by === 'layer' && vis[p.layer] === false) g.fileVisible = false;
    }
    const tol = Math.max(0, num(state.cfg.file.joinTol, 0.05));
    state.layers = []; state.items = [];
    let idx = 0;
    for (const g of map.values()) {
      const ch = CAM.chain(g.raw, tol);
      const uw = ch.unfolded ? t('w.unfolded', { name: g.label, n: ch.unfolded }) : '';
      if (uw && state.doc && state.doc.warnings && !state.doc.warnings.includes(uw)) state.doc.warnings.push(uw);
      state.layers.push({ key: g.key, rawName: g.rawName, label: g.label, colors: [...g.colors], fileVisible: g.fileVisible, dup: ch.duplicates, idx: idx++ });
      ch.closed.forEach((l, i) => state.items.push({ id: g.key + '#c' + i, layer: g.key, kind: 'closed', pts: l }));
      ch.open.forEach((l, i) => state.items.push({ id: g.key + '#o' + i, layer: g.key, kind: 'open', pts: l }));
    }
    for (const l of state.layers) {
      if (state.enabled[l.key] === undefined) state.enabled[l.key] = l.fileVisible;
    }
    // 3D モデル
    state.items.push(...meshItems(state.doc, '', (n) => ensureLayer(n, vis[n])));
    // 配置の基準: 元のファイルで表示されているレイヤーの図形全体（線と 3D モデル。なければすべて）。ON/OFF・削除・加工の種類では変えない
    const shown = new Set(state.layers.filter(l => l.fileVisible).map(l => l.key));
    const base = state.items.filter(it => shown.has(it.layer));
    state.baseBB = CAM.bbox((base.length ? base : state.items).map(it => it.pts));
    syncOrder();
    saveStore();
  }

  // ---------------- 工具経路の一覧 ----------------
  /** その工具経路で加工するシェイプ（削除・レイヤー OFF を除く） */
  function itemsOf(key) {
    const E = state.edit;
    const c = customOf(key);
    if (!c) return [];
    return state.items.filter(it => !E.del[it.id] && state.enabled[it.layer] && inTp(c, it.id));
  }
  /** 新しい工具経路の初期設定（レイヤー名から種類を推測。「加工しない」と推測したときは輪郭加工にする） */
  function newOpFor(it) {
    const l = it && layerOf(it.layer);
    if (it && it.kind === 'mesh') return defaultOp('rough3d');
    let [ty, sd] = guessOp(l ? l.rawName : '');
    if (ty === 'skip') { ty = 'profile'; sd = 'auto'; }
    return defaultOp(ty, sd);
  }
  /** いま存在する工具経路の key（中身のあるものだけ） */
  function existingTps() {
    const keys = [];
    if (state.cfg.screws.length) keys.push(SCREW);
    for (const c of state.edit.customs) if (itemsOf('T:' + c.id).length) keys.push('T:' + c.id);
    return keys;
  }
  function priority(key) { return key === SCREW ? -1 : OP_PRIORITY[effType(opOf(key))]; }
  function syncOrder() {
    const ex = existingTps();
    const set = new Set(ex);
    state.order = state.order.filter(k => set.has(k));
    for (const k of ex) if (!state.order.includes(k)) {
      if (state.manualOrder) {
        // 個別の工具経路は元のレイヤーの直前に入れる
        const c = customOf(k);
        const src = c && c.srcLayer ? state.order.indexOf(c.srcLayer) : -1;
        if (src >= 0) state.order.splice(src, 0, k); else state.order.push(k);
      } else state.order.push(k);
    }
    for (const k of ex) if (state.tpOn[k] === undefined) state.tpOn[k] = true;
    for (const k of [...state.splits]) if (!set.has(k)) state.splits.delete(k);
    if (!state.manualOrder) {
      const idx = (k) => { const c = customOf(k); return c ? c.id : -1; };
      state.order.sort((a, b) => (priority(a) - priority(b)) || (idx(a) - idx(b)));
    }
    if (!state.selTp || !set.has(state.selTp)) state.selTp = state.order[0] || null;
  }

  function renderFileInfo() {
    const el = $('fileInfo');
    if (!state.file) { el.hidden = true; return; }
    el.hidden = false;
    if (state.error) { el.innerHTML = `<b>${esc(state.file.name)}</b><br><span class="err">${esc(t('file.failed', { msg: state.error }))}</span>`; return; }
    const bb = CAM.bbox(state.paths.map(p => p.pts));
    el.innerHTML = `<b>${esc(state.file.name)}</b>` + (state.file.project ? ` <span class="tag">${esc(t('proj.tag'))}</span><br><span class="muted">${esc(t('proj.source', { name: state.file.source || '-' }))}</span>` : '') + '<br>' +
      esc(t('file.info', { units: state.doc.unitsName, n: state.paths.length }) + (bb ? t('file.range', { w: fmt(bb.w), h: fmt(bb.h) }) : '') +
        (state.items.some(it => it.kind === 'mesh') ? t('file.meshes', { n: state.items.filter(it => it.kind === 'mesh').length }) : '')) +
      state.imports.map(n => `<br><span class="muted">＋ ${esc(t('imp.item', { name: n }))}</span>`).join('');
  }

  // ---------------- 左: レイヤー ----------------
  /** レイヤーの名前・色の変更（state.edit.lay）を反映する。ファイルの名前・色は label0 / colors0 に残す */
  function applyLayerMeta() {
    const ov = (state.edit && state.edit.lay) || {};
    for (const l of state.layers) {
      if (l.label0 === undefined) { l.label0 = l.label; l.colors0 = l.colors; }
      const o = ov[l.key] || {};
      l.label = o.name ? o.name : l.label0;
      l.colors = o.color ? [o.color] : l.colors0;
      l.custom = o.color || null;
    }
  }
  function renderLayers() {
    applyLayerMeta();
    const box = $('layerList');
    if (!state.layers.length) { box.innerHTML = `<p class="muted small-note">${esc(t('layer.empty'))}</p>`; return; }
    const E = state.edit;
    box.innerHTML = state.layers.map(l => {
      const its = state.items.filter(it => it.layer === l.key && !E.del[it.id]);
      const nc = its.filter(it => it.kind === 'closed').length, nm = its.filter(it => it.kind === 'mesh').length, no = its.length - nc - nm;
      const sw = l.colors.slice(0, 6).map(c => `<span class="sw" style="background:${c}"></span>`).join('');
      const cnt = [nm ? t('ops.mesh', { n: nm }) : '', nc ? t('ops.closed', { n: nc }) : '', no ? t('ops.open', { n: no }) : ''].filter(Boolean).join(' · ');
      const on = !!state.enabled[l.key];
      if (state.layerEdit === l.key) return layerEditRow(l, on);
      return `<div class="layer-item${on ? '' : ' off'}" data-lrow="${esc(l.key)}" title="${esc(l.label + ' — ' + t('layer.dblTip'))}">
        <button type="button" class="bulb${on ? ' on' : ''}" data-bulb="${esc(l.key)}" aria-pressed="${on}" title="${esc(t(on ? 'layer.hide' : 'layer.show'))}" aria-label="${esc(t(on ? 'layer.hide' : 'layer.show') + ': ' + l.label)}">${icon(on ? 'bulb-on' : 'bulb-off')}</button>
        <span class="layer-sw">${sw}</span><span class="layer-name">${esc(l.label)}</span>
        ${l.fileVisible ? '' : `<span class="tag" title="${esc(t('ops.hiddenTip'))}">${esc(t('ops.hidden'))}</span>`}
        <span class="layer-cnt">${esc(cnt)}</span></div>`;
    }).join('');
  }
  /** 名前・色を編集中の行 */
  function layerEditRow(l, on) {
    const c0 = (l.custom || (l.colors0 && l.colors0[0]) || '#9aa0b4');
    const hex = /^#[0-9a-f]{6}$/i.test(c0) ? c0 : '#9aa0b4';
    return `<div class="layer-item editing${on ? '' : ' off'}" data-lrow="${esc(l.key)}">
        <input type="color" class="lay-col" value="${esc(hex)}" title="${esc(t('layer.colorTip'))}" aria-label="${esc(t('layer.colorTip'))}">
        <input type="text" class="lay-name" value="${esc(l.label)}" placeholder="${esc(l.label0 || '')}" maxlength="60" spellcheck="false" aria-label="${esc(t('layer.nameAria'))}">
        <button type="button" class="ibtn xs lay-ok" title="${esc(t('layer.ok'))}" aria-label="${esc(t('layer.ok'))}">✓</button>
        <button type="button" class="ibtn xs lay-reset" title="${esc(t('layer.resetTip'))}" aria-label="${esc(t('layer.resetTip'))}">↺</button></div>`;
  }
  function renderJobSize() {
    if (!$('jobSize')) return;
    const m = state.cfg.material;
    $('jobSize').innerHTML = [t('job.w', { v: fmt(m.w) }), t('job.h', { v: fmt(m.h) }), t('job.t', { v: fmt(m.t) })].map(esc).join('<br>');
  }
  function renderShapeInfo() {
    const E = state.edit;
    const moved = Object.values(E.xf).filter(m => !isIdent(m)).length;
    const deleted = Object.keys(E.del).length;
    const parts = [];
    if (state.sel.size) parts.push(t('shape.selected', { n: state.sel.size }));
    if (moved) parts.push(t('place.moved', { n: moved }));
    if (deleted) parts.push(t('shape.deleted', { n: deleted }));
    const noTp = state.items.filter(it => !E.del[it.id] && state.enabled[it.layer] && !tpsOfItem(it).length).length;
    if (noTp && state.items.length) parts.push(t('shape.noTp', { n: noTp }));
    const si = $('shapeInfo'); if (si) si.textContent = parts.join(' ・ ');
    $('screwCount').textContent = t('screw.count', { n: state.cfg.screws.length });
    renderFillet(); renderTab();
  }

  // ---------------- フィレット（ドッグボーン / T ボーン）: シェイプの形を変える ----------------
  // 角ごとに state.edit.fil[シェイプ id] = [{ p:[x,y]（ファイル座標の頂点）, t:'dogbone'|'tbone', d:工具径, dir:'long'|'short', side:'hole'|'part' }]
  const FILLET_CLR = 0.05; // 円の半径 = 工具の半径 ＋ この余裕（工具が円の中を動けるように）
  const filletTargets = () => selItems().filter(it => it.kind === 'closed' && !state.edit.del[it.id]);
  const filOf = (it) => (state.edit.fil && state.edit.fil[it.id]) || [];
  const samePt = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
  /** フィレットを付けた形（ファイル座標）。なければ元の点列。結果はキャッシュ */
  function filletedPts(it) {
    const fl = it.kind === 'closed' ? filOf(it) : [];
    if (!fl.length) return it.pts;
    const key = JSON.stringify(fl);
    if (it._filKey !== key || it._filSrc !== it.pts) {
      const r = CAM.filletApply(it.pts, fl.map(f => ({ p: f.p, r: num(f.d, 6) / 2 + FILLET_CLR, mode: f.t, dir: f.dir, side: f.side })));
      it._filKey = key; it._filSrc = it.pts; it._filPts = r.loop;
    }
    return it._filPts;
  }
  /** ファイル座標の点 → 材料の座標（配置のずれ＋シェイプの移動・回転） */
  function itemXY(it, q) {
    const [sx, sy] = state.shift || [0, 0], M = state.edit.xf[it.id];
    const x = q[0] + sx, y = q[1] + sy;
    return M ? [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]] : [x, y];
  }
  /** 長さ (mm) を入力欄の表示に。インチは 1/64 単位で割り切れれば分数（1/4、1-1/2 など） */
  function fmtLen(mm, unit) {
    if (!(mm > 0)) return '';
    if (unit !== 'in') return String(+mm.toFixed(3));
    const v = mm / 25.4;
    for (const den of [1, 2, 4, 8, 16, 32, 64]) {
      const n = Math.round(v * den);
      if (Math.abs(v * den - n) < 1e-4) {
        const w = Math.floor(n / den), r = n - w * den;
        if (!r) return String(w);
        let g = r, h = den; while (h) [g, h] = [h, g % h];
        const fr = `${r / g}/${den / g}`;
        return w ? `${w}-${fr}` : fr;
      }
    }
    return String(+v.toFixed(4));
  }
  /** 入力欄の文字 → mm。インチは 0.25、1/4、1-1/4、1 1/4（" は付けても可） */
  function parseLen(str, unit) {
    const s = String(str || '').trim().replace(/["”″]|in(ch)?$/gi, '').trim();
    let v = NaN;
    const m = s.match(/^(\d+(?:\.\d+)?)?(?:[\s-]+)?(?:(\d+)\s*\/\s*(\d+))?$/);
    if (m && (m[1] || m[2])) {
      v = (m[1] ? +m[1] : 0) + (m[2] ? +m[2] / +m[3] : 0);
      if (m[2] && !(+m[3] > 0)) v = NaN;
    }
    if (!(v > 0)) return NaN;
    return unit === 'in' ? v * 25.4 : v;
  }
  function fillFillet() {
    const f = state.cfg.fillet;
    $('filletType').value = f.type === 'tbone' ? 'tbone' : 'dogbone';
    $('filletUnit').value = f.unit === 'mm' ? 'mm' : 'in';
    $('filletD').value = fmtLen(f.d, $('filletUnit').value);
    $('filletSide').value = ['hole', 'part'].includes(f.side) ? f.side : 'auto';
    $('filletDir').value = f.dir === 'short' ? 'short' : 'long';
    $('filletDirRow').hidden = f.type !== 'tbone';
  }
  function renderFillet() {
    if (!$('filletApply')) return;
    const its = filletTargets();
    $('filletApply').disabled = !its.length;
    let n = 0;
    for (const it of state.items) if (!state.edit.del[it.id]) n += filOf(it).length;
    $('filletInfo').textContent = n ? t('fillet.count', { n }) : '';
  }
  /** 入れ子の深さで、穴（内側を削る）か部品（外側を削る）かを決める */
  function filletSide(it) {
    const side = state.cfg.fillet.side;
    if (side === 'hole' || side === 'part') return side;
    if (!it.m || !it.m.length) return 'part';
    const a0 = Math.abs(CAM.area(it.m)), p = it.m[0];
    let d = 0;
    for (const o of state.items) {
      if (o === it || o.kind !== 'closed' || state.edit.del[o.id] || !state.enabled[o.layer] || !o.m) continue;
      if (Math.abs(CAM.area(o.m)) > a0 && CAM.pointInPoly(p, o.m)) d++;
    }
    return d % 2 ? 'hole' : 'part';
  }
  /** 表示中の閉じた線の、フィレットを付けられる角と付けた角 [{it, p(ファイル座標), xy(材料座標), side, on}]（キャッシュ） */
  function filletCornerList() {
    if (state.filCache) return state.filCache;
    const out = [];
    for (const it of state.items) {
      if (it.kind !== 'closed' || state.edit.del[it.id] || !state.enabled[it.layer]) continue;
      if (it._candSrc !== it.pts) { it._cand = CAM.filletCorners(it.pts); it._candSrc = it.pts; }
      const side = filletSide(it), fl = filOf(it);
      for (const c of it._cand) {
        const f = fl.find(x => samePt(x.p, c.p));
        if (!f && (side === 'hole') !== c.convex) continue; // 付けられない角（外形の出っ張った角・穴の凹んだ角）
        out.push({ it, p: c.p, xy: itemXY(it, c.p), side: f ? f.side : side, on: !!f });
      }
    }
    return (state.filCache = out);
  }
  /** 画面の点（px）にいちばん近い角（10 px 以内） */
  function filletCornerAt(mx, my) {
    const v = state.view; if (!v) return null;
    let best = null, bd = 10;
    for (const c of filletCornerList()) {
      const d = Math.hypot(v.ox + c.xy[0] * v.s - mx, v.oy - c.xy[1] * v.s - my);
      if (d < bd) { bd = d; best = c; }
    }
    return best;
  }
  const filletEntry = (p, side) => { const f = state.cfg.fillet; return { p: [p[0], p[1]], t: f.type === 'tbone' ? 'tbone' : 'dogbone', d: num(f.d, 6), dir: f.dir === 'short' ? 'short' : 'long', side }; };
  /** クリックした角のフィレットを付ける / 外す */
  function filletClick(mx, my) {
    const c = filletCornerAt(mx, my);
    if (!c) { setStatus(t('fillet.noCorner')); return; }
    if (!c.on && !(num(state.cfg.fillet.d, NaN) > 0)) { setStatus(t('fillet.badD')); return; }
    pushUndo();
    const E = state.edit, id = c.it.id;
    if (c.on) {
      E.fil[id] = filOf(c.it).filter(x => !samePt(x.p, c.p));
      if (!E.fil[id].length) delete E.fil[id];
    } else E.fil[id] = filOf(c.it).concat([filletEntry(c.p, c.side)]);
    editChanged();
    setStatus(t(c.on ? 'fillet.removed' : 'fillet.added') + ' ' + t('fillet.status'));
  }
  /** 選択したシェイプの付けられる角すべてに付ける（付いている角はそのまま） */
  function applyFillet() {
    const its = filletTargets();
    if (!its.length) return;
    if (!(num(state.cfg.fillet.d, NaN) > 0)) { setStatus(t('fillet.badD')); return; }
    pushUndo();
    let nC = 0, nS = 0;
    for (const it of its) {
      const side = filletSide(it), fl = filOf(it).slice();
      let k = 0;
      for (const c of CAM.filletCorners(it.pts)) {
        if ((side === 'hole') !== c.convex || fl.some(x => samePt(x.p, c.p))) continue;
        fl.push(filletEntry(c.p, side)); k++;
      }
      if (k) { state.edit.fil[it.id] = fl; nC += k; nS++; }
    }
    if (!nC) { state.undo.pop(); setStatus(t('fillet.none')); renderFillet(); return; }
    editChanged();
    setStatus(t('fillet.done', { n: nS, c: nC }));
  }
  function setFilletMode(on) {
    state.filletMode = !!on;
    if (state.filletMode && state.screwMode) setScrewMode(false);
    if (state.filletMode && state.tabMode) setTabMode(false);
    $('filletMode').classList.toggle('on', state.filletMode);
    $('filletSec').hidden = !state.filletMode; if (state.filletMode) $('filletSec').scrollIntoView({ block: 'nearest' }); // 設定の欄はモード中だけ出す
    $('filletMode').setAttribute('aria-pressed', state.filletMode);
    $('filletTool').classList.toggle('on', state.filletMode);
    $('preview').classList.toggle('fillet-mode', state.filletMode);
    state.filHot = null;
    setStatus(state.filletMode ? t('fillet.status') : '');
    drawPreview();
  }

  // ---------------- タブ（手で置く。工具経路の設定とは別） ----------------
  // state.edit.tabs[シェイプ id] = [[x, y], …]（ファイル座標。シェイプの線の上の点）
  // 輪郭加工のとき、いちばん近い輪郭パスのその位置に、幅 cfg.tab.w・高さ cfg.tab.h のタブを残す
  const tabsOf = (it) => (state.edit.tabs && state.edit.tabs[it.id]) || [];
  const tabItems = () => state.items.filter(it => it.kind === 'closed' && !state.edit.del[it.id] && state.enabled[it.layer] && it.m && it.m.length > 2);
  /** 材料の座標 → ファイル座標（itemXY の逆） */
  function itemInv(it, q) {
    const [sx, sy] = state.shift || [0, 0], M = state.edit.xf[it.id];
    let x = q[0], y = q[1];
    if (M) {
      const det = M[0] * M[3] - M[2] * M[1], X = x - M[4], Y = y - M[5];
      x = (M[3] * X - M[2] * Y) / det; y = (-M[1] * X + M[0] * Y) / det;
    }
    return [x - sx, y - sy];
  }
  function fillTab() { $('tabW').value = state.cfg.tab.w; $('tabH').value = state.cfg.tab.h; }
  function renderTab() {
    if (!$('tabInfo')) return;
    let n = 0;
    for (const it of state.items) if (!state.edit.del[it.id]) n += tabsOf(it).length;
    $('tabInfo').textContent = n ? t('tab.count', { n }) : '';
    $('tabClear').disabled = !n;
  }
  /** 画面の点（px）: 近くのタブ（10 px 以内）→ 削除、なければ近くの閉じた線（8 px 以内）→ 追加 */
  function tabHit(mx, my) {
    const v = state.view; if (!v) return null;
    const its = tabItems();
    let best = null, bd = 10;
    for (const it of its) tabsOf(it).forEach((p, i) => {
      const xy = itemXY(it, p), d = Math.hypot(v.ox + xy[0] * v.s - mx, v.oy - xy[1] * v.s - my);
      if (d < bd) { bd = d; best = { del: true, it, i, xy }; }
    });
    if (best) return best;
    const q = [(mx - v.ox) / v.s, (v.oy - my) / v.s], lim = 8 / v.s;
    let bm = lim;
    for (const it of its) {
      const m = it.m;
      for (let i = 0; i < m.length; i++) {
        const a = m[i], b = m[(i + 1) % m.length];
        if (Math.min(a[0], b[0]) - bm > q[0] || Math.max(a[0], b[0]) + bm < q[0] || Math.min(a[1], b[1]) - bm > q[1] || Math.max(a[1], b[1]) + bm < q[1]) continue;
        const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
        let u = l2 ? ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / l2 : 0; u = Math.max(0, Math.min(1, u));
        const px = a[0] + u * dx, py = a[1] + u * dy, d = Math.hypot(px - q[0], py - q[1]);
        if (d < bm) { bm = d; best = { del: false, it, xy: [px, py] }; }
      }
    }
    return best;
  }
  /** クリックした所にタブを追加 / クリックしたタブを削除 */
  function tabClick(mx, my) {
    const h = tabHit(mx, my);
    if (!h) { setStatus(t('tab.noLine')); return; }
    pushUndo();
    const E = state.edit, id = h.it.id;
    if (h.del) { E.tabs[id] = tabsOf(h.it).filter((_, k) => k !== h.i); if (!E.tabs[id].length) delete E.tabs[id]; }
    else E.tabs[id] = tabsOf(h.it).concat([itemInv(h.it, h.xy).map(v => Math.round(v * 1000) / 1000)]);
    state.tabHot = null;
    editChanged();
    setStatus(t(h.del ? 'tab.removed' : 'tab.added') + ' ' + t('tab.status'));
  }
  function setTabMode(on) {
    state.tabMode = !!on;
    if (state.tabMode) { if (state.screwMode) setScrewMode(false); if (state.filletMode) setFilletMode(false); }
    $('tabMode').classList.toggle('on', state.tabMode);
    $('tabSec').hidden = !state.tabMode; if (state.tabMode) $('tabSec').scrollIntoView({ block: 'nearest' }); // 設定の欄はモード中だけ出す
    $('tabMode').setAttribute('aria-pressed', state.tabMode);
    $('tabTool').classList.toggle('on', state.tabMode);
    $('preview').classList.toggle('tab-mode', state.tabMode);
    state.tabHot = null;
    setStatus(state.tabMode ? t('tab.status') : '');
    drawPreview();
  }

  // ---------------- 右: 素材設定のまとめ ----------------
  function renderMatSummary() {
    const c = state.cfg;
    const z = c.origin.zZero === 'table' ? t('org.zTable') : t('org.zTop');
    $('matSummary').innerHTML = [
      `${esc(t('mat.sumSize'))}: <b>${fmt(c.material.w)} × ${fmt(c.material.h)} × ${fmt(c.material.t)} mm</b> ・ ${esc(t('mat.sumXY'))}: <b>${esc(t('mat.sumLL'))}</b>`,
      `Z0: <b>${esc(z)}</b> ・ ${esc(t('mat.sumSafe'))}: <b>${fmt(c.origin.safeZ)} mm</b>`,
      `${esc(t('org.overcut'))}: <b>${fmt(c.origin.overcut, 2)} mm</b>`,
    ].join('<br>');
  }

  // ---------------- 右: 選択したシェイプ ----------------
  // ---- シェイプの工具経路への所属 ----
  // 工具経路（個別）ごとに、加工するシェイプの一覧 c.ids を持つ。1 つのシェイプをいくつの工具経路に入れてもよい
  // （例: 同じ形をポケットで掘ってから輪郭で切り抜く、3D モデルを粗加工と仕上げで削る）
  // c.ids は書き換えずに新しい配列に置き換える（下の Set のキャッシュのため）
  const SLOTS = ['2d', 'rough3d', 'finish3d'];
  const slotOf = (type) => OPS3D.includes(type) ? type : '2d';
  const cslot = (c) => slotOf(c.op.type);
  const _idSets = new WeakMap();
  function idSet(c) {
    if (!Array.isArray(c.ids)) c.ids = [];
    let s = _idSets.get(c.ids);
    if (!s) { s = new Set(c.ids); _idSets.set(c.ids, s); }
    return s;
  }
  const inTp = (c, id) => idSet(c).has(id);
  /** 前の版との互換（種類をまたいでもシェイプの所属は変わらない） */
  function reslot(key) { const c = customOf(key); if (c) c.slot = cslot(c); }
  /** シェイプが入っているすべての工具経路の key */
  function tpsOfItem(it) { return state.edit.customs.filter(c => inTp(c, it.id)).map(c => 'T:' + c.id); }
  /** シェイプを工具経路から外す（key を省くとすべてから） */
  function removeFromTps(ids, key) {
    const rm = new Set(ids);
    for (const c of state.edit.customs) if (!key || 'T:' + c.id === key) { if (c.ids.some(id => rm.has(id))) c.ids = c.ids.filter(id => !rm.has(id)); }
  }
  function selItems() { return [...state.sel].map(itemById).filter(Boolean); }
  /** 選択したシェイプで新しい工具経路を作る。シェイプはほかの工具経路にも入ったまま（同じ形を何度でも加工できる） */
  function makeCustom(type, side) {
    const items = selItems();
    if (!items.length) return null;
    const E = state.edit;
    pushUndo();
    const slot = type ? slotOf(type) : (items.every(it => it.kind === 'mesh') ? 'rough3d' : '2d');
    const base = JSON.parse(JSON.stringify(type ? defaultOp(type, side) : slot === '2d' ? newOpFor(items[0]) : defaultOp(slot)));
    base.pauseAfter = false;
    const id = E.seq++;
    // 名前: シェイプがすべて同じレイヤーならレイヤー名（重なれば「名前 2」…）
    const lays = [...new Set(items.map(it => it.layer))];
    let name = '';
    if (lays.length === 1) {
      const l = layerOf(lays[0]);
      const baseName = l ? l.label : '';
      const used = new Set(E.customs.map(x => x.name));
      name = baseName; for (let j = 2; name && used.has(name); j++) name = `${baseName} ${j}`;
    }
    const c = { id, name, op: base, srcLayer: items[0].layer, ids: items.map(it => it.id) };
    if (type) setOpType(c.op, type, side);
    if (OPS3D.includes(c.op.type)) {
      // 一緒に選んだ閉じた線を加工範囲にする
      const cl = items.filter(it => it.kind === 'closed').map(it => it.id);
      if (cl.length) { c.op.boundary = 'shapes'; c.op.boundaryIds = cl; }
      else c.op.boundary = c.op.boundary === 'shapes' ? 'model' : (c.op.boundary || 'model');
    }
    c.slot = cslot(c);
    E.customs.push(c);
    return 'T:' + id;
  }
  /** 選択したシェイプを工具経路から外す（key を渡すとその工具経路からだけ） */
  function unassignSelected(key) {
    const items = selItems().filter(it => key ? tpsOfItem(it).includes(key) : tpsOfItem(it).length);
    if (!items.length) return;
    pushUndo();
    removeFromTps(items.map(it => it.id), key);
    cleanCustoms();
  }
  /** 工具経路を削除する（シェイプはそのまま残り、工具経路なしになる。ビス穴の工具経路はビス穴ごと消す） */
  function deleteToolpath(key) {
    if (!key) return;
    const label = tpLabel(key);
    if (key === SCREW) {
      if (!confirm(t('tp.delScrewConfirm'))) return;
      pushUndo();
      state.cfg.screws = [];
      for (const id of [...state.sel]) if (id.startsWith('S:')) state.sel.delete(id);
      saveStore();
    } else {
      const c = customOf(key); if (!c) return;
      pushUndo();
      state.edit.customs = state.edit.customs.filter(x => x !== c);
    }
    if (state.selTp === key) state.selTp = null;
    if (state.editKey === key) state.editKey = null;
    editChanged();
    setStatus(t('tp.deleted', { name: label }));
  }
  /** シェイプのなくなった個別の工具経路を消す */
  function cleanCustoms() {
    const E = state.edit;
    E.customs = E.customs.filter(c => Array.isArray(c.ids) && c.ids.length);
  }

  // ---------------- 右: 工具経路の一覧 ----------------
  function blockOf(key) { return state.last ? state.last.blocks.findIndex(b => b.key === key) : -1; }
  function renderToolpaths() {
    const box = $('tpList');
    const keys = state.order;
    const fg = fileGroups();
    if (!keys.length) box.innerHTML = `<p class="tp-empty">${esc(t('list.empty'))}<br><small>${esc(t('list.emptyHint'))}</small></p>`;
    else box.innerHTML = keys.map((key, i) => {
      const op = opOf(key), tl = toolById(op.toolId);
      const on = state.tpOn[key] && op.type !== 'skip';
      const bi = blockOf(key);
      const tm = bi >= 0 && state.last.out.perBlock[bi] ? SBP.fmtTime(state.last.out.perBlock[bi].time) : '';
      const depth = op.through ? state.cfg.material.t + state.cfg.origin.overcut : +op.depth || 0;
      const sub = op.type === 'skip' ? t('op.skip') : OPS3D.includes(op.type) ? `${opText(op)} · ${tl.name} · ${t('ops.allow3')} ${fmt(+op.allowance || 0, 2)}` : `${opText(op)} · ${tl.name} · ${fmt(depth, 2)} mm`;
      const n = key === SCREW ? state.cfg.screws.length : itemsOf(key).length;
      const custom = key.startsWith('T:');
      // 行の間: マウスを近づけると ＋（分割）、分割済みなら −（分割を削除）
      const sp = state.splits.has(key);
      const gap = i === keys.length - 1 ? '' : `<div class="tp-gap${sp ? ' split' : ''}" data-after="${esc(key)}"${sp ? '' : ` title="${esc(t('tp.splitTip'))}"`}>
        <button type="button" class="gap-btn" title="${esc(t(sp ? 'tp.unsplitTip' : 'tp.splitTip'))}" aria-label="${esc(t(sp ? 'tp.unsplitTip' : 'tp.splitTip'))}">${sp ? '−' : '+'}</button>${sp ? fileNameField(fg.find(f => f.anchor === key)) : ''}</div>`;
      return `<div class="tp-row${key === state.selTp ? ' sel' : ''}${key === state.editKey ? ' editing' : ''}${on ? '' : ' off'}${custom ? ' custom' : ''}" data-key="${esc(key)}" tabindex="0" title="${esc(t('tp.rowTip'))}">
        <input type="checkbox" data-tpon${state.tpOn[key] ? ' checked' : ''} aria-label="${esc(tpLabel(key))}">
        <span class="tp-no">${i + 1}</span>${icon(opIcon(op), 'tp-ic')}
        <span class="tp-main"><span class="tp-name">${esc(tpLabel(key))} <small class="muted">(${n})</small>${key === SCREW && state.last && state.last.screwHits && state.last.screwHits.size ? ` <small class="tp-hit" title="${esc(state.last.screwWarn)}">${esc(t('screw.hitTag', { n: state.last.screwHits.size }))}</small>` : ''}</span><span class="tp-sub">${esc(sub)}</span></span>
        <span class="tp-time">${tm}</span>
        <button type="button" class="tp-del" data-deltp="${esc(key)}" title="${esc(t(key === SCREW ? 'tp.delScrewTip' : 'tp.delTip'))}" aria-label="${esc(t('tp.del') + ': ' + tpLabel(key))}">×</button></div>${gap}`;
    }).join('');
    if (state.splits.size && keys.length) box.insertAdjacentHTML('afterbegin', `<div class="tp-file-top">${fileNameField(fg[0])}</div>`);
    const i = keys.indexOf(state.selTp);
    $('tpUp').disabled = i <= 0;
    $('tpDown').disabled = i < 0 || i >= keys.length - 1;
    $('tpDel').disabled = i < 0;
    // 加工の種類アイコン: シェイプを選んでいれば選択に、そうでなければ選択中の工具経路に効く
    const target = selItems().length ? null : state.selTp;
    document.querySelectorAll('#opIcons .op').forEach(b => {
      b.disabled = !selItems().length && !state.selTp;
      b.classList.toggle('on', !!target && !!opOf(target) && opOf(target).type === b.dataset.op);
    });
  }

  // ---------------- 右: 編集 ----------------
  function toolOptions(sel) {
    return tools().map(x => `<option value="${esc(x.id)}"${x.id === sel ? ' selected' : ''}>#${x.toolNo} ${esc(x.name)} (⌀${fmt(x.diameter, 2)} ${esc(t('ttype.' + x.type))})</option>`).join('');
  }
  /** 編集の対象: 編集欄を開いている工具経路（開いていなければ null で、編集欄は出さない） */
  function editTarget() {
    const key = state.editKey && state.order.includes(state.editKey) ? state.editKey : null;
    return { key, pending: false, lines3d: false, n: 0, op: key ? opOf(key) : null };
  }
  function openEditor(key) {
    state.editKey = key || null;
    renderToolpaths(); renderEditor();
    if (key) { const sec = $('editSec'); if (sec.scrollIntoView) sec.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  }
  function editorHead(tg) {
    if (tg.pending) return [t('edit.titleSel', { n: tg.n }), t(tg.none ? 'edit.scopeNew' : 'edit.scopePending', { n: tg.n })];
    const key = tg.key, custom = customOf(key);
    if (tg.lines3d) return [t('edit.title', { name: tpLabel(key) }), t('edit.scopeLines3d', { n: tg.n })];
    return [t('edit.title', { name: tpLabel(key) }), custom ? t('edit.scopeCustom', { n: itemsOf(key).length }) : t('edit.scopeScrew')];
  }
  function renderEditor() {
    const box = $('editor');
    const tg = editTarget();
    const key = tg.key;
    // 編集欄は、工具経路を新しく作ったときと、一覧の行をダブルクリックしたときだけ出す
    $('editSec').hidden = !tg.op;
    if (!tg.op) { box.innerHTML = ''; return; }
    // 選択したシェイプのうち、この工具経路に入っているもの（「工具経路から外す」の対象）
    const selIn = key !== SCREW && selItems().some(it => tpsOfItem(it).includes(key));
    const [title, scope] = editorHead(tg);
    $('editTitle').textContent = title;
    $('editSec').classList.toggle('pending', tg.pending);
    const op = tg.op, tl = toolById(op.toolId);
    const custom = tg.pending ? null : customOf(key);
    const T = state.cfg.material.t + state.cfg.origin.overcut;
    const prof = op.type === 'profile', pocket = op.type === 'pocket', drill = op.type === 'drill', skip = op.type === 'skip';
    const is3d = OPS3D.includes(op.type), rough = op.type === 'rough3d';
    const dis = (b) => b ? '' : ' disabled';
    box.innerHTML = `
      <p class="ed-scope full">${esc(scope)}</p>
      ${custom ? `<label class="full"><span>${esc(t('edit.name'))}</span><span class="toolpick"><input type="text" data-f="name" value="${esc(custom.name)}" placeholder="${esc(t('tp.custom', { n: custom.id }))}" maxlength="40">
        <button type="button" class="ghost small" data-deltp title="${esc(t('tp.delTip'))}">${esc(t('edit.delCustom'))}</button></span></label>` : ''}
      ${!tg.pending && key === SCREW ? `<div class="full"><button type="button" class="ghost small" data-deltp title="${esc(t('tp.delScrewTip'))}">${esc(t('tp.delScrew'))}</button></div>` : ''}
      ${tg.pending || selIn ? `<div class="full btns tight">${tg.pending ? `<button type="button" class="small" data-create>${esc(t(tg.none ? 'edit.create' : 'edit.createSep'))}</button>` : ''}
        ${selIn ? `<button type="button" class="ghost small" data-unassign title="${esc(t('sel.unassignTip'))}">${esc(t('sel.unassign'))}</button>` : ''}</div>` : ''}
      ${prof ? `<div class="full"><span class="lbl">${esc(t('ops.side'))}</span><div class="seg-row" role="radiogroup">
        ${SIDES.map(sd => `<button type="button" class="seg-btn${op.side === sd ? ' on' : ''}" data-side="${sd}" role="radio" aria-checked="${op.side === sd}" title="${esc(t('side.' + sd + 'Tip'))}">${icon(sd)}<span>${esc(t('side.' + sd))}</span></button>`).join('')}
      </div></div>` : ''}
      ${skip ? '' : `
      <label class="check full" title="${esc(t('ops.pauseAfterTip'))}"><input type="checkbox" data-f="pauseAfter"${op.pauseAfter ? ' checked' : ''}>${esc(t('ops.pauseAfter'))}</label>
      <label class="full"><span>${esc(t('ops.tool'))}</span><span class="toolpick"><select data-f="toolId">${toolOptions(op.toolId)}</select>
        <button type="button" class="ibtn sm" data-opentools title="${esc(t('btn.tools'))}">${icon('tool')}</button></span></label>
      ${!OPS3D.includes(op.type) && ['taperball', 'taperflat', 'vbit'].includes(tl.type) ? `<p class="ed-scope full warn-note">${esc(t('ops.not2d'))}</p>` : ''}
      ${tl.note ? `<p class="ed-scope full tool-note">${esc(tl.note)}</p>` : ''}
      ${is3d ? `
      ${rough ? `<label><span>${esc(t('ops.pass'))}</span><input type="number" min="0" step="0.1" data-f="passDepth" value="${op.passDepth}" placeholder="${esc(t('ops.passPh', { v: fmt(tl.passDepth, 2) }))}"></label>
      <label><span>${esc(t('ops.so'))}</span><input type="number" min="5" max="95" step="1" data-f="stepover" value="${op.stepover}" placeholder="${esc(t('ops.passPh', { v: tl.stepover }))}"></label>`
      : `<label title="${esc(t('ops.finishStepTip'))}"><span>${esc(t('ops.finishStep'))}</span><input type="number" min="0.05" step="0.05" data-f="finishStep" value="${op.finishStep}" placeholder="${esc(t('ops.passPh', { v: fmt(tl.diameter * 0.1, 2) }))}"></label>
      <label><span>${esc(t('ops.pattern'))}</span><select data-f="finishPattern"><option value="raster"${op.finishPattern !== 'offset' ? ' selected' : ''}>${esc(t('ops.patRaster'))}</option><option value="offset"${op.finishPattern === 'offset' ? ' selected' : ''}>${esc(t('ops.patOffset'))}</option></select></label>
      ${op.finishPattern === 'offset' ? `<label><span>${esc(t('ops.dir'))}</span><select data-f="direction">
        <option value="climb"${op.direction !== 'conventional' ? ' selected' : ''}>${esc(t('ops.climb'))}</option>
        <option value="conventional"${op.direction === 'conventional' ? ' selected' : ''}>${esc(t('ops.conv'))}</option></select></label>` : (() => {
        const ax = op.rasterDir === 'y' ? 'Y' : 'X', w = op.rasterWay || 'zigzag';
        return `<label><span>${esc(t('ops.rasterDir'))}</span><select data-f="rasterDir"><option value="x"${op.rasterDir !== 'y' ? ' selected' : ''}>${esc(t('ops.rasterX'))}</option><option value="y"${op.rasterDir === 'y' ? ' selected' : ''}>${esc(t('ops.rasterY'))}</option></select></label>
      <label title="${esc(t('ops.rasterWayTip'))}"><span>${esc(t('ops.rasterWay'))}</span><select data-f="rasterWay">
        <option value="zigzag"${w === 'zigzag' ? ' selected' : ''}>${esc(t('ops.wayZigzag'))}</option>
        <option value="plus"${w === 'plus' ? ' selected' : ''}>${esc(t('ops.wayOne', { d: '+' + ax }))}</option>
        <option value="minus"${w === 'minus' ? ' selected' : ''}>${esc(t('ops.wayOne', { d: '−' + ax }))}</option></select></label>`;
      })()}`}
      <label title="${esc(t('ops.allow3Tip'))}"><span>${esc(t('ops.allow3'))}</span><input type="number" min="0" step="0.1" data-f="allowance" value="${op.allowance}"></label>
      <label title="${esc(t('ops.floorTip'))}"><span>${esc(t('ops.floor'))}</span><input type="number" step="0.5" data-f="floor" value="${op.floor === undefined ? '' : op.floor}" placeholder="${esc(t('ops.floorPh'))}"></label>
      ${rough ? `<label><span>${esc(t('ops.dir'))}</span><select data-f="direction">
        <option value="climb"${op.direction !== 'conventional' ? ' selected' : ''}>${esc(t('ops.climb'))}</option>
        <option value="conventional"${op.direction === 'conventional' ? ' selected' : ''}>${esc(t('ops.conv'))}</option></select></label>` : ''}
      ${(roundTip(toolById(op.toolId)) ? 'ball' : 'flat') !== (rough ? 'flat' : 'ball') ? `<p class="ed-scope full">${esc(t(rough ? 'ops.wantFlat' : 'ops.wantBall'))}</p>` : ''}
      ${boundaryUI(op, tg)}
      ${rough ? rampUI(op, dis) : ''}
      ` : `
      <label><span>${esc(t('ops.depth'))}</span>
        <span class="inline"><input type="number" min="0" step="0.1" data-f="depth" value="${op.through ? fmt(T, 2) : op.depth}"${op.through ? ' disabled' : ''}>
        <label class="check" title="${esc(t('ops.throughTip'))}"><input type="checkbox" data-f="through"${op.through ? ' checked' : ''}>${esc(t('ops.through'))}</label></span></label>
      <label><span>${esc(t('ops.pass'))}</span><input type="number" min="0" step="0.1" data-f="passDepth" value="${op.passDepth}" placeholder="${esc(t('ops.passPh', { v: fmt(tl.passDepth, 2) }))}"></label>
      ${drill ? '' : `<label><span>${esc(t('ops.dir'))}</span><select data-f="direction">
        <option value="climb"${op.direction !== 'conventional' ? ' selected' : ''}>${esc(t('ops.climb'))}</option>
        <option value="conventional"${op.direction === 'conventional' ? ' selected' : ''}>${esc(t('ops.conv'))}</option></select></label>`}
      ${pocket ? `<label><span>${esc(t('ops.so'))}</span><input type="number" min="5" max="95" step="1" data-f="stepover" value="${op.stepover}" placeholder="${esc(t('ops.passPh', { v: tl.stepover }))}"></label>` : ''}
      ${(prof && op.side !== 'on') || pocket ? `<label title="${esc(t('ops.allowTip'))}"><span>${esc(t('ops.allow'))}</span><input type="number" step="0.05" data-f="allowance" value="${op.allowance}"></label>` : ''}
      ${prof ? rampUI(op, dis) : ''}`}
      ${pocket ? rampUI(op, dis) : ''}`}`;
  }

  /** 3D の加工範囲の線: 作ったときに選んだ閉じた線（op.boundaryIds）と、工具経路に入っている閉じた線 */
  function boundaryItems(op, members) {
    const ids = new Set(op.boundaryIds || []);
    for (const it of members) if (it.kind === 'closed') ids.add(it.id);
    return state.items.filter(it => ids.has(it.id) && it.kind === 'closed' && !state.edit.del[it.id]);
  }
  /** 3D の加工範囲の設定欄 */
  function boundaryUI(op, tg) {
    const nB = tg.pending ? selItems().filter(it => it.kind === 'closed').length || boundaryItems(op, []).length
      : tg.key ? boundaryItems(op, itemsOf(tg.key)).length : 0;
    const mode = op.boundary || 'model';
    const o = (v, k) => `<option value="${v}"${mode === v ? ' selected' : ''}>${esc(t(k, { n: nB }))}</option>`;
    return `<div class="ed-sub">
      <label class="mini" title="${esc(t('ops.boundaryTip'))}"><span>${esc(t('ops.boundary'))}</span><select data-f="boundary">
        ${o('model', 'ops.bModel')}${o('material', 'ops.bMaterial')}${o('shapes', 'ops.bShapes')}</select></label>
      <label class="mini" title="${esc(t('ops.bOffsetTip'))}"><span>${esc(t('ops.bOffset'))}</span><input type="number" step="0.5" data-f="boundaryOffset" value="${op.boundaryOffset === undefined ? 0 : op.boundaryOffset}"></label>
      ${mode === 'shapes' && !nB ? `<p class="ed-scope full warn-note">${esc(t('ops.bNone'))}</p>` : ''}
    </div>`;
  }

  /** 傾斜進入（ランプ）の設定欄 */
  function rampUI(op, dis) {
    const zz = op.rampType === 'zigzag';
    return `<div class="ed-sub">
      <label class="check" title="${esc(t('ops.rampTip'))}"><input type="checkbox" data-f="ramp"${op.ramp ? ' checked' : ''}>${esc(t('ops.ramp'))}</label>
      <label class="mini"><span>${esc(t('ops.rampType'))}</span><select data-f="rampType"${dis(op.ramp)}>
        <option value="smooth"${zz ? '' : ' selected'}>${esc(t('ops.rampSmooth'))}</option>
        <option value="zigzag"${zz ? ' selected' : ''}>${esc(t('ops.rampZigzag'))}</option></select></label>
      <label class="mini" title="${esc(t('ops.rampAngleTip'))}"><span>${esc(t('ops.rampAngle'))}</span><input type="number" min="1" max="60" step="1" data-f="rampAngle" value="${op.rampAngle}"${dis(op.ramp)}></label>
      ${zz ? `<label class="mini" title="${esc(t('ops.rampLenTip'))}"><span>${esc(t('ops.rampLen'))}</span><input type="number" min="1" step="1" data-f="rampLength" value="${op.rampLength}" placeholder="${esc(t('ops.rampPh'))}"${dis(op.ramp)}></label>` : ''}
    </div>`;
  }

  function onEditorEvent(e) {
    const tg = editTarget();
    let key = tg.key;
    if (!tg.op) return;
    // 選択したシェイプだけの設定にする（必要なら工具経路を作る）
    let created = false;
    const ensure = (split) => {
      if (tg.pending || (split && tg.lines3d)) { key = makeCustom(); state.selTp = key; syncOrder(); tg.pending = false; created = true; }
      return opOf(key);
    };
    if (e.type === 'click') {
      if (e.target.closest('[data-opentools]')) { openDlg('dlgTools'); return; }
      if (e.target.closest('[data-create]')) { ensure(); editChanged(); return; }
      if (e.target.closest('[data-unassign]')) { unassignSelected(key); editChanged(); return; }
      if (e.target.closest('[data-deltp]')) { deleteToolpath(tg.pending ? null : key); return; }
      const sb = e.target.closest('[data-side]');
      if (sb) { setOpType(ensure(true), 'profile', sb.dataset.side); afterOpChange(); }
      return;
    }
    const el = e.target.closest('[data-f]');
    if (!el) return;
    const f = el.dataset.f;
    const isNum = el.type === 'number', isText = el.type === 'text';
    if ((isNum || isText) && e.type === 'change') return; // input で反映済み
    if (!isNum && !isText && e.type === 'input' && el.tagName !== 'SELECT') return;
    if (f === 'name') { const c = tg.pending ? null : customOf(key); if (c) { c.name = el.value.trim(); renderToolpaths(); $('editTitle').textContent = t('edit.title', { name: tpLabel(key) }); compute(); } return; }
    if (f === 'type') { setOpType(ensure(true), el.value); afterOpChange(); return; }
    const op = ensure();
    if (el.type === 'checkbox') op[f] = el.checked;
    else if (isNum) op[f] = el.value === '' ? '' : num(el.value, '');
    else op[f] = el.value;
    saveStore();
    if (!isNum) renderEditor();
    else if (created) {
      // 入力中の欄はそのままにして、見出しと一覧だけ更新
      const [title, scope] = editorHead(editTarget());
      $('editTitle').textContent = title; $('editSec').classList.remove('pending');
      const sc = $('editor').querySelector('.ed-scope'); if (sc) sc.textContent = scope;
    }
    if (created) { renderToolpaths(); renderShapeInfo(); }
    compute();
  }
  function afterOpChange() {
    for (const c of state.edit.customs) reslot('T:' + c.id);
    if (!state.manualOrder) syncOrder();
    saveStore(); renderAll(); compute();
  }

  function renderAll() { renderLayers(); renderToolpaths(); renderEditor(); renderMatSummary(); renderJobSize(); renderShapeInfo(); }

  // ---------------- 編集の記録（元に戻す） ----------------
  function snapshot() {
    return JSON.stringify({ e: state.edit, s: state.cfg.screws, o: state.order, m: state.manualOrder,
      n: [state.items.length, state.layers.length, state.paths ? state.paths.length : 0, state.imports.length, state.doc && state.doc.warnings ? state.doc.warnings.length : 0] });
  }
  function pushUndo() { state.undo.push(snapshot()); if (state.undo.length > 100) state.undo.shift(); }
  function undo() {
    const s = state.undo.pop();
    if (!s) return;
    const d = JSON.parse(s);
    state.edit = normEdit(d.e); state.cfg.screws = d.s; state.order = d.o; state.manualOrder = d.m;
    if (d.n) {
      // インポートを取り消す
      const [ni, nl, np, nm, nw] = d.n;
      if (state.items.length > ni) state.items.length = ni;
      if (state.layers.length > nl) { for (const l of state.layers.slice(nl)) delete state.enabled[l.key]; state.layers.length = nl; }
      if (state.paths && state.paths.length > np) state.paths.length = np;
      if (state.imports.length > nm) state.imports.length = nm;
      if (state.doc && state.doc.warnings && state.doc.warnings.length > nw) state.doc.warnings.length = nw;
      renderFileInfo();
    }
    for (const id of [...state.sel]) if (id.startsWith('S:') ? !screwById(id.slice(2)) : (!itemById(id) || state.edit.del[id])) state.sel.delete(id);
    saveStore(); editChanged();
  }
  function editChanged() { syncOrder(); hideGumInput(); renderAll(); compute(); }

  // ---------------- シェイプの操作 ----------------
  /** 移動するもの: 選択したシェイプと、選択した閉じた形の中にあるシェイプ、選択したビス穴 */
  function moveSet() {
    const ids = new Set(), screws = [];
    const sel = selItems();
    for (const it of sel) ids.add(it.id);
    const outers = sel.filter(it => isClosedItem(it) && it.m).map(it => ({ l: it.m, bb: CAM.bbox([it.m]) }));
    if (outers.length) for (const it of state.items) {
      if (ids.has(it.id) || state.edit.del[it.id] || !state.enabled[it.layer] || !it.m) continue;
      const p = it.m[0];
      if (outers.some(o => p[0] >= o.bb.x0 && p[0] <= o.bb.x1 && p[1] >= o.bb.y0 && p[1] <= o.bb.y1 && CAM.pointInPoly(p, o.l))) ids.add(it.id);
    }
    for (const id of state.sel) if (id.startsWith('S:')) { const q = screwById(id.slice(2)); if (q) screws.push(q); }
    return { ids: [...ids], screws, startXf: [...ids].map(id => (state.edit.xf[id] || IDENT).slice()), startScrew: screws.map(q => [q.x, q.y]) };
  }
  function applyMove(ms, dx, dy) {
    ms.ids.forEach((id, i) => { const m = ms.startXf[i].slice(); m[4] += dx; m[5] += dy; state.edit.xf[id] = m; });
    ms.screws.forEach((q, i) => { q.x = round(ms.startScrew[i][0] + dx, 0.001); q.y = round(ms.startScrew[i][1] + dy, 0.001); });
  }
  /** 点 (px, py) を中心に deg 度（反時計回りが正）回す */
  function applyRotate(ms, deg, px, py) {
    const r = deg * Math.PI / 180;
    // 90° の倍数はぴったりの値にする
    let c = Math.cos(r), sn = Math.sin(r);
    if (Math.abs(deg % 90) < 1e-9) { c = Math.round(c); sn = Math.round(sn); }
    const R = [c, sn, -sn, c, px - c * px + sn * py, py - sn * px - c * py];
    ms.ids.forEach((id, i) => { state.edit.xf[id] = G.matMul(ms.startXf[i], R); });
    ms.screws.forEach((q, i) => { const p = G.apply(R, ms.startScrew[i][0], ms.startScrew[i][1]); q.x = round(p[0], 0.001); q.y = round(p[1], 0.001); });
  }
  function rotateSelection(deg) {
    const g = gumballGeom();
    if (!state.sel.size || !deg || !g) return;
    pushUndo();
    applyRotate(moveSet(), deg, g.cx, g.cy);
    saveStore(); renderShapeInfo(); computeNow();
  }
  /** 回転角のスナップ: 90° の倍数の近く（±8°）は吸い付く。Shift で 90° ごと。それ以外は 1° 単位 */
  function snapAngle(deg, strict) {
    const n = Math.round(deg / 90) * 90;
    if (strict || Math.abs(deg - n) <= 8) return n;
    return Math.round(deg);
  }
  const round = (v, st) => Math.round(v / st) * st;
  function moveSelection(dx, dy) {
    if (!state.sel.size || (!dx && !dy)) return;
    pushUndo();
    applyMove(moveSet(), dx, dy);
    saveStore(); renderShapeInfo(); computeNow();
  }
  function deleteSelection() {
    if (!state.sel.size) return;
    pushUndo();
    const gone = [];
    for (const id of state.sel) {
      if (id.startsWith('S:')) state.cfg.screws = state.cfg.screws.filter(q => q.id !== id.slice(2));
      else { state.edit.del[id] = true; gone.push(id); }
    }
    removeFromTps(gone);
    state.sel.clear();
    cleanCustoms(); saveStore(); editChanged();
  }
  function selectAll() {
    state.sel = new Set(state.items.filter(it => !state.edit.del[it.id] && state.enabled[it.layer]).map(it => it.id).concat(state.cfg.screws.map(q => 'S:' + q.id)));
    selectionChanged();
  }
  function selectionChanged() {
    // 選択したシェイプが 1 つの工具経路に入っていれば、その工具経路を編集できるようにする
    // 選んだシェイプがすべて入っている工具経路（今選んでいる行が当てはまればそのまま、なければ一覧で最初のもの）
    const its = selItems();
    const both = its.length ? state.order.filter(k => { const c = customOf(k); return c && its.every(it => inTp(c, it.id)); }) : [];
    if (both.length) { if (!both.includes(state.selTp)) state.selTp = both[0]; }
    else if (!selItems().length && [...state.sel].some(id => id.startsWith('S:'))) state.selTp = SCREW;
    // 編集中の工具経路に入っていないものを選んだら、編集欄を閉じる
    const ek = state.editKey;
    if (ek && [...state.sel].some(id => id.startsWith('S:') ? ek !== SCREW : !(itemById(id) && tpsOfItem(itemById(id)).includes(ek)))) state.editKey = null;
    hideGumInput();
    renderToolpaths(); renderEditor(); renderShapeInfo(); drawPreview();
  }

  // ---------------- ビス穴 ----------------
  function circleLoop(x, y, r) {
    const n = Math.max(24, Math.ceil(2 * Math.PI * r / 0.25));
    return Array.from({ length: n }, (_, i) => [x + r * Math.cos(i / n * 2 * Math.PI), y + r * Math.sin(i / n * 2 * Math.PI)]);
  }
  function screwsChanged() { saveStore(); editChanged(); }
  function setScrewMode(on) {
    state.screwMode = !!on;
    if (state.screwMode && state.filletMode) setFilletMode(false);
    if (state.screwMode && state.tabMode) setTabMode(false);
    $('screwMode').classList.toggle('on', state.screwMode);
    $('screwSec').hidden = !state.screwMode; if (state.screwMode) $('screwSec').scrollIntoView({ block: 'nearest' }); // 設定の欄はモード中だけ出す
    $('screwMode').setAttribute('aria-pressed', state.screwMode);
    $('screwTool').classList.toggle('on', state.screwMode);
    $('preview').classList.toggle('screw-mode', state.screwMode);
    setStatus(state.screwMode ? t('screw.status') : '');
  }

  // ---------------- 工具データベース ----------------
  /** 刃あたりの送り（チップ負荷, mm） */
  function chipLoad(tl) { return tl.feed * 60 / (tl.rpm * tl.flutes); }
  function usedTools() { return new Set(state.order.map(opOf).filter(o => o.type !== 'skip').map(o => o.toolId)); }
  // 表示の単位（中は mm・mm/s で持つ）
  const LEN = (tl) => tl.unit === 'inch' ? 25.4 : 1;
  const FEED = { 'mm/s': 1, 'mm/min': 60, 'in/s': 1 / 25.4, 'in/min': 60 / 25.4 };
  const fmtL = (v, tl) => { const d = tl.unit === 'inch' ? 4 : 3; return String(+(+v).toFixed(d)); };
  const fmtF = (v, tl) => String(+(v * FEED[tl.feedUnit]).toFixed(tl.feedUnit.startsWith('in') ? 3 : 2));
  /** 工具の形の図（D・R・角度） */
  function toolFigure(tl) {
    const W = 120, H = 170, cx = 60, sh = 26; // 軸の半分の幅
    const tip = 150; let body = '';
    const typ = tl.type;
    if (typ === 'ball') body = `<path d="M${cx - sh},20 V${tip - sh} A${sh},${sh} 0 0 0 ${cx + sh},${tip - sh} V20" />`;
    else if (typ === 'taperball') body = `<path d="M${cx - sh},20 V80 L${cx - 9},${tip - 9} A9,9 0 0 0 ${cx + 9},${tip - 9} L${cx + sh},80 V20" />`;
    else if (typ === 'taperflat') body = `<path d="M${cx - sh},20 V80 L${cx - 8},${tip} H${cx + 8} L${cx + sh},80 V20" />`;
    else if (typ === 'vbit') body = `<path d="M${cx - sh},20 V90 L${cx},${tip} L${cx + sh},90 V20" />`;
    else if (typ === 'drill') body = `<path d="M${cx - sh},20 V${tip - 18} L${cx},${tip} L${cx + sh},${tip - 18} V20" />`;
    else body = `<path d="M${cx - sh},20 V${tip} H${cx + sh} V20" />`;
    const lbl = (x, y, s) => `<text x="${x}" y="${y}" text-anchor="middle">${s}</text>`;
    return `<svg viewBox="0 0 ${W} ${H}" class="tool-fig" aria-hidden="true">
      <g fill="var(--accent-soft)" stroke="currentColor" stroke-width="1.6">${body}</g>
      <g stroke="currentColor" stroke-width="1"><path d="M${cx - sh},12 H${cx + sh} M${cx - sh},8 v8 M${cx + sh},8 v8"/></g>
      <g font-size="11" fill="currentColor">${lbl(cx, 9, 'D')}${['taperball', 'taperflat', 'ball'].includes(typ) ? lbl(cx - 20, tip + 14, 'R') : ''}${['taperball', 'taperflat', 'vbit'].includes(typ) ? lbl(cx + 38, 120, 'A') : ''}</g>
    </svg>`;
  }
  function renderTools() {
    const used = usedTools();
    if (!tools().find(x => x.id === state.toolSel)) state.toolSel = tools()[0] && tools()[0].id;
    $('toolList').innerHTML = tools().map(tl => `<li class="${tl.id === state.toolSel ? 'on' : ''}${used.has(tl.id) ? ' used' : ''}" data-id="${esc(tl.id)}" tabindex="0">
      <span class="tl-no">#${tl.toolNo}</span><span class="tl-name">${esc(tl.name)}</span><small>${esc(t('ttype.' + tl.type))} ⌀${fmtL(tl.diameter / LEN(tl), tl)}${tl.unit === 'inch' ? '"' : ' mm'}</small></li>`).join('');
    $('toolDel').disabled = !state.toolSel || used.has(state.toolSel) || tools().length < 2;
    $('toolDel').title = used.has(state.toolSel) ? t('tool.inUse') : t('tool.del');
    renderToolForm();
  }
  function renderToolForm() {
    const tl = tools().find(x => x.id === state.toolSel);
    const box = $('toolForm');
    if (!tl) { box.innerHTML = ''; return; }
    const u = tl.unit === 'inch' ? t('tool.inch') : 'mm';
    const fu = { 'mm/s': 'mm/s', 'mm/min': 'mm/min', 'in/s': t('tool.inps'), 'in/min': t('tool.inpm') }[tl.feedUnit];
    const L = (f, step) => `<input type="number" data-t="${f}" data-kind="len" value="${fmtL(tl[f] / LEN(tl), tl)}" step="${step || 'any'}" min="0">`;
    const F = (f) => `<input type="number" data-t="${f}" data-kind="feed" value="${fmtF(tl[f], tl)}" step="any" min="0">`;
    const pct = (f) => `<input type="number" data-t="${f}" data-kind="pct" value="${tl[f]}" step="1" min="1" max="100">`;
    const typ = tl.type, taper = ['taperball', 'taperflat'].includes(typ);
    const cl = chipLoad(tl);
    const bad = cl < 0.025 ? t('tool.clLow') : cl > 0.4 ? t('tool.clHigh') : '';
    box.innerHTML = `
      <div class="tf-head"><input type="text" class="tf-name" data-t="name" value="${esc(tl.name)}" maxlength="60" aria-label="${esc(t('tool.name'))}"></div>
      <div class="tf-grid">
        <div class="tf-main">
          <label class="tf-row tf-note"><span>${esc(t('tool.note'))}</span><textarea data-t="note" rows="3">${esc(tl.note)}</textarea></label>
          <label class="tf-row"><span>${esc(t('tool.type'))}</span><select data-t="type">${TOOL_TYPES.map(k => `<option value="${k}"${k === typ ? ' selected' : ''}>${esc(t('ttype.' + k))}</option>`).join('')}</select></label>
          <h4>${esc(t('tool.secShape'))}</h4>
          <label class="tf-row"><span>${esc(t('tool.unit'))}</span><select data-t="unit"><option value="mm"${tl.unit !== 'inch' ? ' selected' : ''}>mm</option><option value="inch"${tl.unit === 'inch' ? ' selected' : ''}>${esc(t('tool.inch'))}</option></select></label>
          <label class="tf-row"><span>${esc(t('tool.dia'))}</span>${L('diameter')}<em>${u}</em></label>
          ${taper ? `<label class="tf-row"><span>${esc(t('tool.sideAngle'))}</span><input type="number" data-t="angle" value="${tl.angle}" step="0.5" min="0.5" max="45"><em>°</em></label>` : ''}
          ${typ === 'vbit' ? `<label class="tf-row"><span>${esc(t('tool.vAngle'))}</span><input type="number" data-t="angle" value="${tl.angle}" step="1" min="10" max="170"><em>°</em></label>` : ''}
          ${taper ? `<label class="tf-row"><span>${esc(t('tool.tipR'))}</span>${L('tipR')}<em>${u}</em></label>` : ''}
          ${typ === 'ball' ? `<label class="tf-row"><span>${esc(t('tool.tipR'))}</span><input type="number" value="${fmtL(tl.diameter / 2 / LEN(tl), tl)}" disabled><em>${u}</em></label>` : ''}
          <label class="tf-row"><span>${esc(t('tool.fl'))}</span><input type="number" data-t="flutes" value="${tl.flutes}" step="1" min="1"></label>
          <h4>${esc(t('tool.secCut'))}</h4>
          <label class="tf-row"><span>${esc(t('tool.passDepth'))}</span>${L('passDepth')}<em>${u}</em></label>
          <label class="tf-row" title="${esc(t('tool.soTip'))}"><span>${esc(t('tool.step'))}</span><input type="number" data-t="stepover" data-kind="abs" value="${fmtL(tl.diameter * tl.stepover / 100 / LEN(tl), tl)}" step="any" min="0"><em>${u}</em>${pct('stepover')}<em>%</em></label>
          <label class="tf-row" title="${esc(t('tool.clearSoTip'))}"><span>${esc(t('tool.clearStep'))}</span><input type="number" data-t="clearStepover" data-kind="abs" value="${fmtL(tl.diameter * tl.clearStepover / 100 / LEN(tl), tl)}" step="any" min="0"><em>${u}</em>${pct('clearStepover')}<em>%</em></label>
          <h4>${esc(t('tool.secFeed'))}</h4>
          <label class="tf-row"><span>${esc(t('tool.rpm'))}</span><input type="number" data-t="rpm" value="${tl.rpm}" step="500" min="1000"><em>rpm</em></label>
          <label class="tf-row"><span>${esc(t('tool.unit'))}</span><select data-t="feedUnit">${['mm/s', 'mm/min', 'in/s', 'in/min'].map(k => `<option value="${k}"${k === tl.feedUnit ? ' selected' : ''}>${esc({ 'mm/s': 'mm/s', 'mm/min': 'mm/min', 'in/s': t('tool.inps'), 'in/min': t('tool.inpm') }[k])}</option>`).join('')}</select>
            <span class="tf-cl${bad ? ' bad' : ''}" title="${esc(bad || t('tool.clTip'))}">${esc(t('tool.cl'))} <b id="tfChip">${fmtL(cl / LEN(tl), tl)}</b> ${u}</span></label>
          <label class="tf-row"><span>${esc(t('tool.feedRate'))}</span>${F('feed')}<em>${fu}</em></label>
          <label class="tf-row"><span>${esc(t('tool.plungeRate'))}</span>${F('plunge')}<em>${fu}</em></label>
          <label class="tf-row"><span>${esc(t('tool.no'))}</span><input type="number" data-t="toolNo" value="${tl.toolNo}" step="1" min="1"></label>
        </div>
        <div class="tf-fig">${toolFigure(tl)}</div>
      </div>`;
  }
  function onToolEvent(e) {
    const tl = tools().find(x => x.id === state.toolSel);
    if (!tl) return;
    const el = e.target.closest('[data-t]');
    if (!el) return;
    if ((el.type === 'number' || el.type === 'text' || el.tagName === 'TEXTAREA') && e.type === 'change') { renderTools(); renderToolpaths(); renderEditor(); return; }
    if (el.tagName === 'SELECT' && e.type === 'input') return;
    const f = el.dataset.t, kind = el.dataset.kind;
    if (f === 'name') { tl.name = el.value.trim() || tl.name; }
    else if (f === 'note') { tl.note = el.value; }
    else if (f === 'type') { tl.type = el.value; if (tl.type === 'vbit' && !(tl.angle > 5)) tl.angle = 90; if (['taperball', 'taperflat'].includes(tl.type) && tl.angle > 45) tl.angle = 5; }
    else if (f === 'unit' || f === 'feedUnit') { tl[f] = el.value; }
    else {
      const v = num(el.value, NaN);
      if (!(v > 0)) return;
      if (kind === 'len') tl[f] = v * LEN(tl);
      else if (kind === 'feed') tl[f] = v / FEED[tl.feedUnit];
      else if (kind === 'abs') {
        // ステップを長さで入れたら % に直し、隣の % の欄もそろえる
        tl[f] = Math.max(1, Math.min(100, v * LEN(tl) / tl.diameter * 100));
        const p = el.parentElement.querySelector('[data-kind="pct"]'); if (p) p.value = +tl[f].toFixed(1);
      } else if (kind === 'pct') {
        tl[f] = Math.max(1, Math.min(100, v));
        const ab = el.parentElement.querySelector('[data-kind="abs"]'); if (ab) ab.value = fmtL(tl.diameter * tl[f] / 100 / LEN(tl), tl);
      } else tl[f] = (f === 'flutes' || f === 'rpm' || f === 'toolNo') ? Math.round(v) : v;
    }
    saveStore();
    if (el.tagName === 'SELECT') renderTools();
    else { const c = $('tfChip'); if (c) c.textContent = fmtL(chipLoad(tl) / LEN(tl), tl); }
    state.plan3dCache = new Map();
    compute();
  }

  // ---------------- 計算 ----------------
  let timer = null;
  function compute() { clearTimeout(timer); timer = setTimeout(computeNow, 80); }

  function settings() {
    const c = state.cfg;
    const zTop = c.origin.zZero === 'table' ? c.material.t : 0;
    return {
      units: c.out.units, zTop, safeZ: c.origin.safeZ, clearance: c.origin.clearance, jogXY: c.out.jogXY, jogZ: c.out.jogZ,
      spindle: c.out.spindle, spinUp: c.out.spinUp, firstPause: c.out.firstPause, endPos: c.out.endPos,
      material: c.material, zZero: c.origin.zZero, sourceName: state.file ? (state.file.project ? state.file.source || state.file.name : state.file.name) : '',
    };
  }

  function computeNow() {
    applyLayerMeta();
    clearTimeout(timer);
    const c = state.cfg;
    const s = settings();
    const E = state.edit;
    const warnings = (state.doc && state.doc.warnings ? state.doc.warnings.slice() : []);
    const active = state.order.filter(k => state.tpOn[k] && opOf(k).type !== 'skip');
    // 配置の基準はファイルの図形全体の左下（レイヤーの ON/OFF・削除・シェイプの移動では動かない）
    const bb = state.baseBB;
    let dx = 0, dy = 0;
    if (bb && c.origin.place === 'offset') { dx = num(c.origin.offX, 0) - bb.x0; dy = num(c.origin.offY, 0) - bb.y0; }
    state.shift = [dx, dy];
    for (const it of state.items) {
      const M = E.xf[it.id];
      const ddx = dx, ddy = dy; // 3D モデルも線と同じ配置（同じファイルの線とモデルがずれないように）
      const tr = (q) => { const x = q[0] + ddx, y = q[1] + ddy; return M ? [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]] : [x, y]; };
      it.m = filletedPts(it).map(tr);
    }
    state.filCache = null; // フィレットの角の印は位置が変わるので作り直す
    // 3D モデルの高さ: モデルの Z=0 がテーブル面
    const zOff = c.origin.zZero === 'table' ? 0 : -c.material.t;
    const tableZ = zOff;
    for (const it of state.items) if (it.kind === 'mesh' && !E.del[it.id] && state.enabled[it.layer]) {
      const b = it.mesh.bb3;
      if (b.z1 + zOff > s.zTop + 0.01) warnings.push(t('w3.aboveTop', { name: layerOf(it.layer) ? layerOf(it.layer).label : '', d: fmt(b.z1 + zOff - s.zTop, 2) }));
      if (b.z0 + zOff < tableZ - 0.01) warnings.push(t('w3.belowTable', { name: layerOf(it.layer) ? layerOf(it.layer).label : '', d: fmt(tableZ - b.z0 - zOff, 2) }));
    }
    for (const l of state.layers) if (l.dup && state.enabled[l.key]) warnings.push(t('w.dup', { name: l.label, n: l.dup }));
    const blocks = [];
    let pos = [0, 0];
    for (const key of active) {
      const op = opOf(key), tool = toolById(op.toolId);
      let closed, open, tabPts = [];
      if (key === SCREW) { const r = op.type === 'drill' ? tool.diameter / 2 : num(c.screw.d, 5) / 2; closed = c.screws.map(q => circleLoop(q.x, q.y, r)); open = []; }
      else { const its = itemsOf(key); closed = its.filter(isClosedItem).map(it => it.m); open = its.filter(it => it.kind === 'open').map(it => it.m);
        tabPts = its.filter(it => it.kind === 'closed').flatMap(it => tabsOf(it).map(p => itemXY(it, p))); }
      const label = tpLabel(key);
      let res;
      if (OPS3D.includes(op.type)) {
        const meshes = itemsOf(key).filter(it => it.kind === 'mesh').map(it => machineMesh(it, zOff));
        if (!meshes.length) res = { cuts: [], warnings: [t('w3.noMesh', { name: label })], depth: 0, nLevels: 0, pos };
        else {
          setStatus(t('w3.computing'));
          const mem = itemsOf(key);
          // 前の版で作った工具経路: 入っている閉じた線を範囲の線として覚える（あとで線だけ別の工具経路にしても範囲が消えないように）
          if (op.boundary === 'shapes' && !op.boundaryIds) op.boundaryIds = mem.filter(it => it.kind === 'closed').map(it => it.id);
          const boundary = boundaryItems(op, mem).filter(it => it.m).map(it => it.m);
          res = plan3d(key, meshes, op, tool, { zTop: s.zTop, pos, zOff, boundary, material: { w: c.material.w, h: c.material.h } });
          setStatus();
        }
      } else res = CAM.planGroup({ label, closed, open, op: Object.assign({}, op, { type: effType(op) }), tool, tabs: { pts: tabPts, w: num(c.tab.w, 8), h: num(c.tab.h, 3) } },
        { zTop: s.zTop, thickness: c.material.t, overcut: c.origin.overcut, pos });
      if (res.pos) pos = res.pos;
      warnings.push(...res.warnings);
      const cu = customOf(key);
      if (res.cuts.length) blocks.push({
        key, label: key === SCREW ? 'Screw holes' : cu ? (SBP.ascii(cu.name).replace(/\?/g, '').trim() || 'Custom ' + cu.id) : label, colors: tpColors(key),
        opType: effType(op), opName: OP_EN[effType(op)], tool, cuts: res.cuts, depth: res.depth, nLevels: res.nLevels,
        pauseAfter: !!op.pauseAfter, pauseMsg: key === SCREW ? 'Screw the material down through the holes just cut, keep screws clear of the toolpaths, then press OK' : '',
      });
    }
    const out = SBP.write(blocks, s);
    const ex = out.extents;
    if (ex) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const b of blocks) {
        const r = b.tool.diameter / 2;
        for (const cu of b.cuts) {
          const pts = cu.type === 'drill' ? [[cu.x, cu.y]] : cu.pts;
          for (const p of pts) { x0 = Math.min(x0, p[0] - r); y0 = Math.min(y0, p[1] - r); x1 = Math.max(x1, p[0] + r); y1 = Math.max(y1, p[1] + r); }
        }
      }
      out.cutBox = { x0, y0, x1, y1 };
      const e = 0.01;
      if (x0 < -e || y0 < -e) warnings.push(t('w.negative'));
      if (x0 < -e || y0 < -e || x1 > c.material.w + e || y1 > c.material.h + e) warnings.push(t('w.outMaterial', { x0: fmt(x0), x1: fmt(x1), y0: fmt(y0), y1: fmt(y1) }));
      if (x1 > BED.w + e || y1 > BED.h + e || x0 < -e - 20 || y0 < -e - 20) warnings.push(t('w.outMachine'));
      const spoil = (s.zTop - c.material.t) - ex.z0;
      if (spoil > 0.01) warnings.push(t('w.spoil', { d: fmt(spoil, 2) }));
    }
    if (c.material.t + c.origin.safeZ > 160) warnings.push(t('w.zTravel'));
    // ビス穴と他の工具経路の接触（工具の外周がビス穴の外周＋余裕 SCREW_CLR 以内に来る）
    const screwHits = new Set();
    let screwWarn = '';
    if (c.screws.length) {
      const sr = num(c.screw.d, 5) / 2, names = new Set();
      for (const b of blocks) {
        if (b.key === SCREW) continue;
        const rr = b.tool.diameter / 2 + sr + SCREW_CLR;
        const bx = b.cuts.map(cutBox);
        for (const q of c.screws) {
          if (!b.cuts.some((cu, k) => q.x > bx[k][0] - rr && q.x < bx[k][2] + rr && q.y > bx[k][1] - rr && q.y < bx[k][3] + rr && nearCut(cu, q, rr))) continue;
          screwHits.add(q.id); names.add(tpLabel(b.key));
        }
      }
      if (screwHits.size) screwWarn = t('w.screwHit', { n: screwHits.size, names: [...names].map(x => `「${x}」`).join('') });
    }
    const distinct = new Set(blocks.map(b => b.tool.id)).size;
    if (distinct && out.toolChanges > distinct - 1) warnings.push(t('w.toolOrder', { n: out.toolChanges }));
    if (screwWarn) warnings.unshift(screwWarn); // いちばん大事なので先頭に
    state.last = { blocks, out, warnings: [...new Set(warnings)], screwHits, screwWarn, id: (state.last ? state.last.id || 0 : 0) + 1 };
    if (state.fitNext) { fitView(state.fitNext); state.fitNext = null; }
    renderResult();
    renderToolpaths();
    drawPreview();
  }
  /** 3D モデルを材料の座標に（XY はガムボールの移動・回転、Z はモデルの Z ＋ Z 原点の補正）。結果はキャッシュ */
  function machineMesh(it, zOff) {
    const M = state.edit.xf[it.id] || IDENT;
    const [sx, sy] = state.shift || [0, 0];
    const key = it.id + '|' + M.join(',') + '|' + zOff + '|' + sx + ',' + sy;
    state.meshCache = state.meshCache || new Map();
    const ck = it.id + '|' + zOff;
    let m = state.meshCache.get(ck);
    if (m && m.key === key) return m;
    const src = it.mesh.tris, tr = new Float32Array(src.length);
    for (let k = 0; k < src.length; k += 3) {
      const x = src[k] + sx, y = src[k + 1] + sy;
      tr[k] = M[0] * x + M[2] * y + M[4]; tr[k + 1] = M[1] * x + M[3] * y + M[5]; tr[k + 2] = src[k + 2] + zOff;
    }
    m = { key, id: it.id, tris: tr, bb3: window.LMESH.bounds(tr) };
    state.meshCache.set(ck, m);
    return m;
  }
  /** 3D の工具経路（重いので、モデル・設定・工具・材料が同じなら前の結果を使う） */
  function plan3d(key, meshes, op, tool, ctx) {
    const sig = JSON.stringify([meshes.map(m => m.key), op, tool, ctx.zTop, op.boundary === 'shapes' ? ctx.boundary : 0, op.boundary === 'material' ? ctx.material : 0]);
    state.plan3dCache = state.plan3dCache || new Map();
    const hit = state.plan3dCache.get(key);
    let r;
    if (hit && (hit.sig === sig || state.dragging)) r = hit.r;
    else {
      r = op.type === 'rough3d' ? window.LCAM3D.rough(meshes, op, tool, ctx) : window.LCAM3D.finish(meshes, op, tool, ctx);
      delete r.grid;
      state.plan3dCache.set(key, { sig, r });
    }
    return Object.assign({}, r, { warnings: r.warnings.map(w => `「${tpLabel(key)}」: ${w}`) });
  }

  const SCREW_CLR = 2; // ビス穴と工具の間に空けたい距離 (mm)
  function cutBox(cu) {
    if (cu.type === 'drill') return [cu.x, cu.y, cu.x, cu.y];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of cu.pts) { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; }
    return [x0, y0, x1, y1];
  }
  function nearCut(cu, q, r) {
    if (cu.type === 'drill') return Math.hypot(cu.x - q.x, cu.y - q.y) < r;
    const p = cu.pts;
    for (let i = 1; i < p.length; i++) {
      const a = p[i - 1], b = p[i];
      const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
      let u = l2 ? ((q.x - a[0]) * dx + (q.y - a[1]) * dy) / l2 : 0; u = Math.max(0, Math.min(1, u));
      if (Math.hypot(q.x - a[0] - u * dx, q.y - a[1] - u * dy) < r) return true;
    }
    return false;
  }

  // ---------------- 結果 ----------------
  function renderResult() {
    const L = state.last;
    const blocks = L ? L.blocks : [];
    renderFiles();
    $('download').disabled = !blocks.length; $('quickSave').disabled = !blocks.length;
    if (!L || !blocks.length) {
      $('totalTime').textContent = '--:--';
      $('totalNote').textContent = state.file && state.error ? t('file.failed', { msg: state.error }) : state.order.length ? t('res.nothing') : t('res.none');
      $('breakBar').innerHTML = ''; $('breakLegend').innerHTML = '';
      $('warnings').innerHTML = L ? L.warnings.map(w => `<li>${esc(w)}</li>`).join('') : '';
      $('sbpText').value = '';
      return;
    }
    const { out, warnings } = L;
    $('totalTime').textContent = SBP.fmtTime(out.time.total);
    $('totalNote').textContent = t('res.note', { cut: SBP.fmtTime(out.time.cut), rapid: SBP.fmtTime(out.time.rapid), tc: out.toolChanges });
    const parts = [['cut', 'var(--bar-cut)'], ['plunge', 'var(--bar-raster)'], ['rapid', 'var(--bar-move)'], ['pause', 'var(--line)']];
    const tot = out.time.total || 1;
    $('breakBar').innerHTML = parts.map(([k, col]) => `<div style="width:${(out.time[k] / tot * 100).toFixed(2)}%;background:${col}"></div>`).join('');
    $('breakLegend').innerHTML = parts.map(([k, col]) => `<span><i style="background:${col}"></i>${esc(t('res.' + k))} ${SBP.fmtTime(out.time[k])}</span>`).join('');
    $('warnings').innerHTML = warnings.map(w => `<li${w === L.screwWarn ? ' class="danger"' : ''}>${esc(w)}</li>`).join('');
    $('sbpText').value = out.text;
  }

  const cleanName = (v) => String(v || '').trim().replace(/\.sbp$/i, '').replace(/[\\/:*?"<>|]+/g, '_').replace(/^\.+/, '').trim();
  function baseName() { return cleanName($('outName').value) || 'job'; }
  /** 一覧の分割で区切ったファイル: [{anchor, keys, blocks, idx(書き出す番号・加工がなければ 0), defName, name}] */
  function fileGroups() {
    const groups = [];
    let cur = { anchor: '', keys: [] };
    groups.push(cur);
    state.order.forEach((k, i) => {
      cur.keys.push(k);
      if (state.splits.has(k) && i < state.order.length - 1) { cur = { anchor: k, keys: [] }; groups.push(cur); }
    });
    const L = state.last;
    let n = 0;
    for (const g of groups) { g.blocks = L ? L.blocks.filter(b => g.keys.includes(b.key)) : []; g.idx = g.blocks.length ? ++n : 0; }
    // 加工のないファイル（加工しない工具経路だけ等）は書き出さず、番号を詰める
    const base = baseName();
    const used = new Set();
    for (const g of groups) {
      g.defName = n > 1 ? `${base}_${g.idx || '-'}` : base;
      let name = cleanName(state.fileNames[g.anchor]) || g.defName;
      if (g.idx) {
        // 同じ名前は _2, _3 … を付けて重ならないようにする
        let nm = name, j = 2;
        while (used.has(nm.toLowerCase())) nm = `${name}_${j++}`;
        used.add(nm.toLowerCase()); name = nm;
      }
      g.name = name + '.sbp';
    }
    return groups;
  }
  /** ファイル名の入力欄（一覧の分割帯・保存ダイアログで共通） */
  function fileNameField(g, inDialog) {
    if (!g) return '';
    const v = state.fileNames[g.anchor] || '';
    return `<span class="fname${g.idx ? '' : ' empty'}">${inDialog ? '' : `<span class="fname-no">${esc(t('tp.fileN', { n: g.idx || '–' }))}</span>`}
      <input type="text" class="fname-in" data-anchor="${esc(g.anchor)}" value="${esc(v)}" placeholder="${esc(g.idx ? g.defName : t('files.noCut'))}" maxlength="80" spellcheck="false" aria-label="${esc(t('files.nameAria', { n: g.idx || '–' }))}"><span class="fname-ext">.sbp</span></span>`;
  }
  /** 書き出すファイル: [{name, blocks, out}]（一覧の順） */
  function exportFiles() {
    const L = state.last;
    if (!L || !L.blocks.length) return [];
    const groups = fileGroups().filter(g => g.idx);
    if (groups.length === 1) return [{ name: groups[0].name, blocks: L.blocks, out: L.out, g: groups[0] }];
    // 別のファイルは単独で実行するので、最初に工具と Z の原点の確認を必ず入れる
    return groups.map(g => ({ name: g.name, blocks: g.blocks, out: SBP.write(g.blocks, Object.assign(settings(), { firstPause: true })), g }));
  }
  function renderFiles() {
    const box = $('fileList');
    if (!box) return;
    const files = exportFiles();
    if (!files.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<div class="file-head">${esc(t(files.length > 1 ? 'files.many' : 'files.one', { n: files.length }))}</div>` + files.map(f =>
      `<div class="file-row"><div class="file-row-top">${files.length > 1 ? `<b class="fname-no">${esc(t('tp.fileN', { n: f.g.idx }))}</b>` : ''}${fileNameField(f.g, true)}
       <span class="muted">${esc(SBP.fmtTime(f.out.time.total))}</span></div>
       <span class="file-tps">${f.blocks.map(b => esc(tpLabel(b.key))).join(' → ')}</span>
       ${f.name.toLowerCase() !== (cleanName(state.fileNames[f.g.anchor]) || f.g.defName).toLowerCase() + '.sbp' ? `<span class="file-warn">${esc(t('files.renamed', { name: f.name }))}</span>` : ''}</div>`).join('');
  }
  /** 名前の入力: 一覧と保存ダイアログの同じファイルの欄をそろえる（入力中の欄は描き直さない） */
  function onFileNameInput(e) {
    const el = e.target.closest('.fname-in');
    if (!el) return;
    state.fileNames[el.dataset.anchor] = el.value;
    document.querySelectorAll('.fname-in').forEach(x => { if (x !== el && x.dataset.anchor === el.dataset.anchor) x.value = el.value; });
  }
  function download() {
    const files = exportFiles();
    if (!files.length) { $('exportMsg').textContent = t('exp.nothing'); return; }
    files.forEach((f, i) => setTimeout(() => saveText(f.name, f.out.text), i * 500));
    const msg = t('exp.done', { files: files.map(f => f.name).join(', ') });
    $('exportMsg').textContent = msg; setStatus(msg);
  }
  function saveText(name, text) {
    const blob = new Blob([text], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------------- 2D ビュー ----------------
  function canvasSize() {
    const a = $('canvasArea');
    return { w: Math.max(200, a.clientWidth), h: Math.max(200, a.clientHeight) };
  }
  function fitView(mode) {
    const { w, h } = canvasSize();
    const c = state.cfg;
    let r;
    const cb = state.last && state.last.out.cutBox;
    const shapesBB = () => CAM.bbox(state.items.filter(it => it.m && !state.edit.del[it.id] && state.enabled[it.layer]).map(it => it.m));
    if (mode === 'shapes') { const b = shapesBB(); if (b) r = { x0: Math.min(0, b.x0), y0: Math.min(0, b.y0), x1: Math.max(b.x1, 1), y1: Math.max(b.y1, 1) }; }
    if (r) { /* 決定済み */ }
    else if (mode === 'parts' && cb && isFinite(cb.x0)) r = cb;
    else if (mode === 'bed') r = { x0: -20, y0: -20, x1: BED.w + 20, y1: BED.h + 20 };
    else r = { x0: 0, y0: 0, x1: c.material.w, y1: c.material.h };
    const rw = Math.max(1, r.x1 - r.x0), rh = Math.max(1, r.y1 - r.y0);
    const pad = 28, aw = w - RULER, ah = h - RULER;
    const s = Math.min((aw - pad * 2) / rw, (ah - pad * 2) / rh);
    state.view = { s, ox: RULER + (aw - rw * s) / 2 - r.x0 * s, oy: RULER + ah - ((ah - rh * s) / 2 - r.y0 * s) };
  }
  function niceStep(s) {
    const target = 70 / s;
    const p = Math.pow(10, Math.floor(Math.log10(target)));
    for (const m of [1, 2, 5, 10]) if (p * m >= target) return p * m;
    return p * 10;
  }

  function drawPreview() {
    const cv = $('preview');
    const { w: cssW, h: cssH } = canvasSize();
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(cssW * dpr); cv.height = Math.round(cssH * dpr);
    if (!state.view) fitView('material');
    const { s, ox, oy } = state.view;
    const ctx = cv.getContext('2d');
    const cs = getComputedStyle(document.documentElement);
    const col = (n) => cs.getPropertyValue(n).trim();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = col('--canvas-bg'); ctx.fillRect(0, 0, cssW, cssH);
    const P = (x, y) => [ox + x * s, oy - y * s];
    const c = state.cfg;
    ctx.save();
    ctx.beginPath(); ctx.rect(RULER, RULER, cssW - RULER, cssH - RULER); ctx.clip();
    {
      const [x, y] = P(0, BED.h);
      ctx.strokeStyle = col('--muted'); ctx.lineWidth = 1; ctx.setLineDash([5, 4]); ctx.globalAlpha = 0.6;
      ctx.strokeRect(x, y, BED.w * s, BED.h * s); ctx.setLineDash([]); ctx.globalAlpha = 1;
    }
    {
      const [x, y] = P(0, c.material.h);
      ctx.fillStyle = col('--sheet'); ctx.fillRect(x, y, c.material.w * s, c.material.h * s);
      const step = niceStep(s) * 2;
      ctx.strokeStyle = col('--sheet-line'); ctx.lineWidth = 1; ctx.beginPath();
      for (let gx = step; gx < c.material.w; gx += step) { const a = P(gx, 0), b = P(gx, c.material.h); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
      for (let gy = step; gy < c.material.h; gy += step) { const a = P(0, gy), b = P(c.material.w, gy); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); }
      ctx.stroke();
      ctx.strokeStyle = col('--ink'); ctx.lineWidth = 1; ctx.globalAlpha = 0.6; ctx.strokeRect(x, y, c.material.w * s, c.material.h * s); ctx.globalAlpha = 1;
    }
    {
      const [x, y] = P(0, 0);
      const L = 30;
      const arrow = (dx, dy, color) => {
        ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + dx * L, y + dy * L); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x + dx * (L + 6), y + dy * (L + 6));
        ctx.lineTo(x + dx * L - dy * 4, y + dy * L + dx * 4); ctx.lineTo(x + dx * L + dy * 4, y + dy * L - dx * 4); ctx.fill();
      };
      arrow(1, 0, '#e03030'); arrow(0, -1, '#20a040');
      ctx.fillStyle = '#e03030'; ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
    }
    drawPaths(ctx, P, s, col);
    drawGumball(ctx, P, col);
    if (state.box) {
      const b = state.box, crossing = b.x1 < b.x0;
      const x = Math.min(b.x0, b.x1), y = Math.min(b.y0, b.y1), w = Math.abs(b.x1 - b.x0), h = Math.abs(b.y1 - b.y0);
      const c2 = crossing ? '#1f9d55' : '#2563eb';
      ctx.fillStyle = c2; ctx.globalAlpha = 0.08; ctx.fillRect(x, y, w, h); ctx.globalAlpha = 1;
      ctx.strokeStyle = c2; ctx.lineWidth = 1; ctx.setLineDash(crossing ? [5, 3] : []); ctx.strokeRect(x + 0.5, y + 0.5, w, h); ctx.setLineDash([]);
    }
    ctx.restore();
    drawRulers(ctx, cssW, cssH, s, ox, oy, col);
    schedule3d();
  }

  function drawPaths(ctx, P, s, col) {
    const L = state.last;
    const c = state.cfg;
    $('bboxInfo').textContent = '';
    $('prevLegend').innerHTML = '';
    const poly = (path, pts, close) => {
      if (!pts || !pts.length) return;
      let q = P(pts[0][0], pts[0][1]); path.moveTo(q[0], q[1]);
      for (let i = 1; i < pts.length; i++) { q = P(pts[i][0], pts[i][1]); path.lineTo(q[0], q[1]); }
      if (close) path.closePath();
    };
    // シェイプ（ファイルの線）
    const vis = state.items.filter(it => it.m && !state.edit.del[it.id] && state.enabled[it.layer]);
    // 3D モデル: 高さを濃淡で（高いほど明るい）
    for (const it of vis) if (it.kind === 'mesh') {
      const img = meshImage(it);
      if (!img) continue;
      const a = P(img.x0 - img.res / 2, img.y0 + (img.ny - 0.5) * img.res);
      ctx.imageSmoothingEnabled = true;
      ctx.globalAlpha = 0.9; ctx.drawImage(img.canvas, a[0], a[1], img.nx * img.res * s, img.ny * img.res * s); ctx.globalAlpha = 1;
    }
    {
      const p = new Path2D();
      const byCol = new Map(); // 色を変えたレイヤーはその色で描く
      for (const it of vis) {
        const l = layerOf(it.layer), cc = l && l.custom;
        if (cc) { if (!byCol.has(cc)) byCol.set(cc, new Path2D()); poly(byCol.get(cc), it.m, isClosedItem(it)); }
        else poly(p, it.m, isClosedItem(it));
      }
      ctx.strokeStyle = col('--ink'); ctx.lineWidth = 0.9; ctx.globalAlpha = 0.5; ctx.stroke(p); ctx.globalAlpha = 1;
      for (const [cc, pp] of byCol) { ctx.strokeStyle = cc; ctx.lineWidth = 1.2; ctx.globalAlpha = 0.9; ctx.stroke(pp); ctx.globalAlpha = 1; }
    }
    // ビス穴（仕上がりの穴）
    let screwHitPath = null;
    if (c.screws.length) {
      const r = num(c.screw.d, 5) / 2 * s;
      const sp = new Path2D();
      for (const q of c.screws) { const [x, y] = P(q.x, q.y); sp.moveTo(x + Math.max(r, 3), y); sp.arc(x, y, Math.max(r, 3), 0, Math.PI * 2); sp.moveTo(x - 4, y - 4); sp.lineTo(x + 4, y + 4); sp.moveTo(x + 4, y - 4); sp.lineTo(x - 4, y + 4); }
      ctx.strokeStyle = col('--tp-screw'); ctx.lineWidth = 1.4; ctx.stroke(sp);
      // 他の工具経路と接触するビス穴は赤い輪で囲む（工具経路の上に描く）
      const hits = L && L.screwHits;
      if (hits && hits.size) {
        const hp = new Path2D(), rr = Math.max(r, 3) + 5;
        for (const q of c.screws) if (hits.has(q.id)) { const [x, y] = P(q.x, q.y); hp.moveTo(x + rr, y); hp.arc(x, y, rr, 0, Math.PI * 2); }
        screwHitPath = hp;
      }
    }
    if (L && L.blocks.length) drawToolpaths(ctx, P, s, col, poly);
    if (screwHitPath) { ctx.fillStyle = 'rgba(255,40,40,0.28)'; ctx.fill(screwHitPath); ctx.strokeStyle = '#ff2828'; ctx.lineWidth = 2.5; ctx.stroke(screwHitPath); } // 選択のピンクと間違えない赤
    // 選択したシェイプ（ピンク）とマウスの下のシェイプ
    const selP = new Path2D(), hovP = new Path2D();
    const addShape = (path, id) => {
      if (id.startsWith('S:')) {
        const q = screwById(id.slice(2)); if (!q) return;
        const [x, y] = P(q.x, q.y), r = Math.max(num(c.screw.d, 5) / 2 * s, 3) + 3;
        path.moveTo(x + r, y); path.arc(x, y, r, 0, Math.PI * 2);
      } else { const it = itemById(id); if (it && it.m) poly(path, it.m, isClosedItem(it)); }
    };
    for (const id of state.sel) addShape(selP, id);
    if (state.hover && !state.sel.has(state.hover)) addShape(hovP, state.hover);
    ctx.lineJoin = 'round';
    ctx.strokeStyle = PINK; ctx.globalAlpha = 0.25; ctx.lineWidth = 7; ctx.stroke(selP);
    ctx.globalAlpha = 1; ctx.lineWidth = 2.2; ctx.stroke(selP);
    ctx.globalAlpha = 0.85; ctx.lineWidth = 1.6; ctx.setLineDash([5, 4]); ctx.stroke(hovP); ctx.setLineDash([]); ctx.globalAlpha = 1;
    ctx.lineJoin = 'miter';
    if (state.filletMode) {
      const FIL = '#ff9f1a';
      for (const fc of filletCornerList()) {
        const [x, y] = P(fc.xy[0], fc.xy[1]), hot = fc === state.filHot;
        ctx.beginPath(); ctx.arc(x, y, hot ? 7 : 5, 0, Math.PI * 2);
        if (fc.on) { ctx.fillStyle = FIL; ctx.fill(); }
        ctx.strokeStyle = FIL; ctx.lineWidth = hot ? 2.4 : 1.6; ctx.stroke();
      }
    }
    // タブ（シェイプの線の上の四角）。タブのモード中は大きく、マウスの下は枠で示す
    const tabCol = col('--tp-tab'), tsz = state.tabMode ? 4.5 : 3;
    ctx.fillStyle = tabCol;
    for (const it of tabItems()) for (const p of tabsOf(it)) { const q = itemXY(it, p), [x, y] = P(q[0], q[1]); ctx.fillRect(x - tsz, y - tsz, tsz * 2, tsz * 2); }
    const th = state.tabMode ? state.tabHot : null;
    if (th) {
      const [x, y] = P(th.xy[0], th.xy[1]);
      ctx.strokeStyle = th.del ? '#ff2828' : tabCol; ctx.lineWidth = 2; ctx.strokeRect(x - 7.5, y - 7.5, 15, 15);
      if (th.del) { ctx.beginPath(); ctx.moveTo(x - 5, y - 5); ctx.lineTo(x + 5, y + 5); ctx.moveTo(x + 5, y - 5); ctx.lineTo(x - 5, y + 5); ctx.stroke(); }
    }
  }

  /** 3D モデルの表示用の画像（材料の座標・移動・回転後。キャッシュ）*/
  function meshImage(it) {
    const mm = machineMesh(it, 0);
    state.meshImg = state.meshImg || new Map();
    const c = state.meshImg.get(it.id);
    if (c && c.key === mm.key) return c;
    const pv = window.LCAM3D.preview([mm], 360);
    const cv = document.createElement('canvas');
    cv.width = pv.nx; cv.height = pv.ny;
    const g = cv.getContext('2d'), im = g.createImageData(pv.nx, pv.ny);
    const z0 = pv.bb.z0, dz = Math.max(1e-6, pv.bb.z1 - pv.bb.z0);
    for (let j = 0; j < pv.ny; j++) for (let i = 0; i < pv.nx; i++) {
      const h = pv.H[j * pv.nx + i], o = ((pv.ny - 1 - j) * pv.nx + i) * 4;
      if (!isFinite(h)) { im.data[o + 3] = 0; continue; }
      const v = 70 + Math.round(170 * (h - z0) / dz);
      im.data[o] = v; im.data[o + 1] = v; im.data[o + 2] = Math.min(255, v + 18); im.data[o + 3] = 255;
    }
    g.putImageData(im, 0, 0);
    const r = { key: mm.key, canvas: cv, x0: pv.x0, y0: pv.y0, nx: pv.nx, ny: pv.ny, res: pv.res };
    state.meshImg.set(it.id, r);
    return r;
  }

  function drawToolpaths(ctx, P, s, col, poly) {
    const L = state.last, c = state.cfg;
    const KC = { profile: col('--tp-profile'), pocket: col('--tp-pocket'), on: col('--tp-on'), drill: col('--tp-drill'), rough3d: col('--tp-rough'), finish3d: col('--tp-finish') };
    const kindOf = (cu) => cu.type === 'drill' ? 'drill' : cu.kind;
    const hasSel = L.blocks.some(b => b.key === state.selTp);
    if (c.view.showWidth) {
      for (const b of L.blocks) {
        const byKind = {};
        for (const cu of b.cuts) {
          const k = kindOf(cu);
          if (!byKind[k]) byKind[k] = new Path2D();
          if (cu.type === 'drill') { const [x, y] = P(cu.x, cu.y); byKind[k].moveTo(x + b.tool.diameter / 2 * s, y); byKind[k].arc(x, y, b.tool.diameter / 2 * s, 0, Math.PI * 2); }
          else poly(byKind[k], cu.pts, false);
        }
        ctx.globalAlpha = hasSel && b.key !== state.selTp ? 0.08 : 0.18; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
        for (const k in byKind) {
          ctx.strokeStyle = KC[k]; ctx.fillStyle = KC[k];
          if (k === 'drill') ctx.fill(byKind[k]);
          else { ctx.lineWidth = Math.max(1, b.tool.diameter * s); ctx.stroke(byKind[k]); }
        }
        ctx.globalAlpha = 1; ctx.lineCap = 'butt'; ctx.lineJoin = 'miter';
      }
    }
    if (c.view.showMoves) {
      const p = new Path2D();
      let cur = [0, 0];
      for (const b of L.blocks) for (const cu of b.cuts) {
        const st = cu.type === 'drill' ? [cu.x, cu.y] : cu.pts[0];
        const en = cu.type === 'drill' ? [cu.x, cu.y] : cu.pts[cu.pts.length - 1];
        const a = P(cur[0], cur[1]), q = P(st[0], st[1]);
        p.moveTo(a[0], a[1]); p.lineTo(q[0], q[1]);
        cur = en;
      }
      ctx.strokeStyle = col('--tp-move'); ctx.lineWidth = 0.8; ctx.setLineDash([2, 4]); ctx.stroke(p); ctx.setLineDash([]);
    }
    const tabs = new Path2D(), starts = new Path2D();
    const used = new Set();
    for (const b of L.blocks) {
      const isSel = b.key === state.selTp;
      const byKind = {};
      for (const cu of b.cuts) {
        const k = kindOf(cu); used.add(k);
        if (!byKind[k]) byKind[k] = new Path2D();
        if (cu.type === 'drill') {
          const [x, y] = P(cu.x, cu.y), r = Math.max(2, b.tool.diameter / 2 * s);
          byKind[k].moveTo(x + r, y); byKind[k].arc(x, y, r, 0, Math.PI * 2);
          byKind[k].moveTo(x - r * 0.6, y); byKind[k].lineTo(x + r * 0.6, y); byKind[k].moveTo(x, y - r * 0.6); byKind[k].lineTo(x, y + r * 0.6);
        } else {
          poly(byKind[k], cu.pts, false);
          const [x, y] = P(cu.pts[0][0], cu.pts[0][1]);
          starts.moveTo(x + 2.5, y); starts.arc(x, y, 2.5, 0, Math.PI * 2);
          for (const m of (cu.tabMarks || [])) { const [tx, ty] = P(m[0], m[1]); tabs.moveTo(tx + 3.5, ty); tabs.arc(tx, ty, 3.5, 0, Math.PI * 2); used.add('tab'); }
        }
      }
      for (const k in byKind) {
        ctx.globalAlpha = hasSel && !isSel ? 0.45 : 1;
        if (isSel) { ctx.strokeStyle = col('--sel'); ctx.lineWidth = 4; ctx.globalAlpha = 0.3; ctx.stroke(byKind[k]); ctx.globalAlpha = 1; }
        ctx.strokeStyle = KC[k]; ctx.lineWidth = isSel ? 1.6 : 1.1; ctx.stroke(byKind[k]);
        ctx.globalAlpha = 1;
      }
    }
    ctx.fillStyle = col('--ink'); ctx.fill(starts);
    ctx.fillStyle = col('--tp-tab'); ctx.fill(tabs);
    const cb = L.out.cutBox;
    if (cb && isFinite(cb.x0)) $('bboxInfo').textContent = t('prev.bbox', { w: fmt(cb.x1 - cb.x0), h: fmt(cb.y1 - cb.y0), mw: fmt(c.material.w, 0), mh: fmt(c.material.h, 0) });
    const lg = [['profile', 'prev.lgProfile', '--tp-profile'], ['pocket', 'prev.lgPocket', '--tp-pocket'], ['on', 'prev.lgOn', '--tp-on'], ['drill', 'prev.lgDrill', '--tp-drill'], ['rough3d', 'prev.lgRough', '--tp-rough'], ['finish3d', 'prev.lgFinish', '--tp-finish'], ['tab', 'prev.lgTab', '--tp-tab']];
    $('prevLegend').innerHTML = lg.filter(x => used.has(x[0])).map(([, k, v]) => `<span><i style="background:${col(v)}"></i>${esc(t(k))}</span>`).join('') +
      `<span><i style="background:${PINK}"></i>${esc(t('prev.lgSel'))}</span>`;
  }

  // ---------------- ガムボール ----------------
  const GB = { len: 70, head: 10, box: 7, rot: 46 };
  const ROT_COLOR = '#2563eb';
  /** 選択したものの範囲の中心（材料座標）と画面座標 */
  function gumballGeom() {
    if (!state.sel.size || !state.view) return null;
    const pts = [];
    for (const id of state.sel) {
      if (id.startsWith('S:')) { const q = screwById(id.slice(2)); if (q) pts.push([q.x, q.y]); }
      else { const it = itemById(id); if (it && it.m && !state.edit.del[id]) for (const p of it.m) pts.push(p); }
    }
    const bb = CAM.bbox([pts]);
    if (!bb) return null;
    const cx = (bb.x0 + bb.x1) / 2, cy = (bb.y0 + bb.y1) / 2;
    const { s, ox, oy } = state.view;
    return { cx, cy, sx: ox + cx * s, sy: oy - cy * s, bb };
  }
  function drawGumball(ctx, P, col) {
    const g = gumballGeom();
    state.gumball = g;
    if (!g) return;
    const { sx, sy } = g;
    const arrow = (dx, dy, color, hot) => {
      ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = hot ? 3.5 : 2.2;
      ctx.beginPath(); ctx.moveTo(sx + dx * 10, sy + dy * 10); ctx.lineTo(sx + dx * (GB.len - GB.head), sy + dy * (GB.len - GB.head)); ctx.stroke();
      const tx = sx + dx * GB.len, ty = sy + dy * GB.len, bx = sx + dx * (GB.len - GB.head - 2), by = sy + dy * (GB.len - GB.head - 2);
      const w = hot ? 7 : 5.5;
      ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(bx - dy * w, by + dx * w); ctx.lineTo(bx + dy * w, by - dx * w); ctx.closePath(); ctx.fill();
    };
    const hot = state.gbHot;
    arrow(1, 0, '#e02424', hot === 'x');
    arrow(0, -1, '#14a03c', hot === 'y');
    // 回転のハンドル（X と Y の間の円弧）
    {
      const R = GB.rot, k = Math.SQRT1_2;
      ctx.strokeStyle = ROT_COLOR; ctx.fillStyle = ROT_COLOR; ctx.lineWidth = hot === 'r' ? 3.5 : 2;
      ctx.beginPath(); ctx.arc(sx, sy, R, -Math.PI / 2 + 0.12, -0.12); ctx.stroke();
      ctx.beginPath(); ctx.arc(sx + R * k, sy - R * k, hot === 'r' ? 6.5 : 5, 0, Math.PI * 2); ctx.fill();
      const rs = state.gbRot;
      if (rs) {
        // 回している角度（始めの向き → 今の向き）
        const p = P(rs.px, rs.py), a0 = -rs.a0, a1 = -(rs.a0 + rs.deg * Math.PI / 180);
        ctx.globalAlpha = 0.18; ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.arc(p[0], p[1], R + 14, a0, a1, rs.deg > 0); ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
        ctx.lineWidth = 1.2; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(p[0] + Math.cos(a0) * (R + 22), p[1] + Math.sin(a0) * (R + 22));
        ctx.moveTo(p[0], p[1]); ctx.lineTo(p[0] + Math.cos(a1) * (R + 22), p[1] + Math.sin(a1) * (R + 22)); ctx.stroke(); ctx.setLineDash([]);
        ctx.font = 'bold 13px sans-serif'; ctx.textBaseline = 'bottom';
        const label = `${rs.deg > 0 ? '+' : ''}${rs.deg}°`;
        const lw = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fillRect(p[0] + R + 10, p[1] - R - 26, lw + 8, 18);
        ctx.fillStyle = ROT_COLOR; ctx.fillText(label, p[0] + R + 14, p[1] - R - 9);
      }
    }
    ctx.fillStyle = hot === 'c' ? PINK : '#ffffff'; ctx.strokeStyle = PINK; ctx.lineWidth = 2;
    ctx.fillRect(sx - GB.box, sy - GB.box, GB.box * 2, GB.box * 2); ctx.strokeRect(sx - GB.box, sy - GB.box, GB.box * 2, GB.box * 2);
    ctx.font = 'bold 11px sans-serif'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e02424'; ctx.fillText('X', sx + GB.len + 4, sy);
    ctx.fillStyle = '#14a03c'; ctx.fillText('Y', sx - 4, sy - GB.len - 9);
  }
  /** ガムボールのどこを指しているか: 'x' | 'y' | 'c'（中央）| 'r'（回転）| null */
  function gumballHit(mx, my) {
    const g = state.gumball;
    if (!g) return null;
    const { sx, sy } = g;
    if (Math.abs(mx - sx) <= GB.box + 3 && Math.abs(my - sy) <= GB.box + 3) return 'c';
    if (mx >= sx + 8 && mx <= sx + GB.len + 12 && Math.abs(my - sy) <= 8) return 'x';
    if (my <= sy - 8 && my >= sy - GB.len - 18 && Math.abs(mx - sx) <= 8) return 'y';
    const d = Math.hypot(mx - sx, my - sy), ang = Math.atan2(sy - my, mx - sx) * 180 / Math.PI;
    if (Math.abs(d - GB.rot) <= 8 && ang >= 4 && ang <= 86) return 'r';
    return null;
  }
  function showGumInput(axis) {
    const g = state.gumball;
    if (!g) return;
    const f = $('gbInput');
    f.dataset.axis = axis;
    const rot = axis === 'r';
    $('gbAxis').textContent = rot ? '⟲' : axis.toUpperCase();
    $('gbAxis').style.color = rot ? ROT_COLOR : axis === 'x' ? '#e02424' : '#14a03c';
    $('gbVerb').textContent = t(rot ? 'gb.rotate' : 'gb.move');
    $('gbUnit').textContent = rot ? '°' : 'mm';
    $('gbValue').title = rot ? t('gb.rotTip') : '';
    $('gbValue').value = '';
    $('gbValue').placeholder = '0';
    f.hidden = false;
    const area = $('canvasArea').getBoundingClientRect();
    const w = f.offsetWidth, h = f.offsetHeight;
    let left = axis === 'x' ? g.sx + GB.len + 20 : rot ? g.sx + GB.rot + 12 : g.sx + 14;
    let top = axis === 'x' ? g.sy - h / 2 : rot ? g.sy - GB.rot - h / 2 : g.sy - GB.len - h - 6;
    left = Math.max(RULER + 4, Math.min(area.width - w - 4, left));
    top = Math.max(RULER + 4, Math.min(area.height - h - 4, top));
    f.style.left = left + 'px'; f.style.top = top + 'px';
    $('gbValue').focus();
  }
  function hideGumInput() { $('gbInput').hidden = true; }

  function drawRulers(ctx, W, H, s, ox, oy, col) {
    ctx.fillStyle = col('--ruler');
    ctx.fillRect(0, 0, W, RULER); ctx.fillRect(0, 0, RULER, H);
    ctx.strokeStyle = col('--panel-line'); ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, RULER + 0.5); ctx.lineTo(W, RULER + 0.5); ctx.moveTo(RULER + 0.5, 0); ctx.lineTo(RULER + 0.5, H); ctx.stroke();
    const step = niceStep(s), minor = step / 5;
    ctx.fillStyle = col('--muted'); ctx.strokeStyle = col('--muted');
    ctx.font = '10px sans-serif'; ctx.textBaseline = 'top';
    ctx.beginPath();
    const x0 = (RULER - ox) / s, x1 = (W - ox) / s;
    for (let v = Math.floor(x0 / minor) * minor; v <= x1; v += minor) {
      const px = Math.round(ox + v * s) + 0.5;
      if (px < RULER) continue;
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
      ctx.moveTo(px, RULER); ctx.lineTo(px, RULER - (major ? 9 : 4));
      if (major) ctx.fillText(fmtRuler(v), px + 2, 2);
    }
    const y0 = (oy - H) / s, y1 = (oy - RULER) / s;
    for (let v = Math.floor(y0 / minor) * minor; v <= y1; v += minor) {
      const py = Math.round(oy - v * s) + 0.5;
      if (py < RULER) continue;
      const major = Math.abs(v / step - Math.round(v / step)) < 1e-6;
      ctx.moveTo(RULER, py); ctx.lineTo(RULER - (major ? 9 : 4), py);
      if (major) { ctx.save(); ctx.translate(2, py - 2); ctx.rotate(-Math.PI / 2); ctx.fillText(fmtRuler(v), 0, 0); ctx.restore(); }
    }
    ctx.globalAlpha = 0.7; ctx.stroke(); ctx.globalAlpha = 1;
    ctx.fillStyle = col('--panel'); ctx.fillRect(0, 0, RULER, RULER);
    ctx.fillStyle = col('--muted'); ctx.fillText('mm', 2, 6);
  }
  const fmtRuler = (v) => { const r = Math.round(v * 1000) / 1000; return String(Math.abs(r) < 1e-9 ? 0 : r); };

  /** 領域選択: 左→右にドラッグ = 枠に全部入るもの（窓選択）、右→左 = 枠にかかるもの（交差選択） */
  function boxSelect(sx0, sy0, sx1, sy1, add, remove) {
    const v = state.view;
    const [ax, ay] = [(sx0 - v.ox) / v.s, (v.oy - sy0) / v.s], [bx, by] = [(sx1 - v.ox) / v.s, (v.oy - sy1) / v.s];
    const r = { x0: Math.min(ax, bx), x1: Math.max(ax, bx), y0: Math.min(ay, by), y1: Math.max(ay, by) };
    const crossing = sx1 < sx0;
    const inR = (p) => p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1;
    const segHit = (a, b) => {
      // 線分と枠の交差（Liang–Barsky）
      let t0 = 0, t1 = 1;
      const dx = b[0] - a[0], dy = b[1] - a[1];
      for (const [p, q] of [[-dx, a[0] - r.x0], [dx, r.x1 - a[0]], [-dy, a[1] - r.y0], [dy, r.y1 - a[1]]]) {
        if (p === 0) { if (q < 0) return false; continue; }
        const u = q / p;
        if (p < 0) { if (u > t1) return false; if (u > t0) t0 = u; } else { if (u < t0) return false; if (u < t1) t1 = u; }
      }
      return true;
    };
    const hits = [];
    for (const it of state.items) {
      if (!it.m || state.edit.del[it.id] || !state.enabled[it.layer]) continue;
      const pts = it.m;
      let ok;
      if (!crossing) ok = pts.every(inR);
      else {
        ok = pts.some(inR);
        const n = pts.length, closed = isClosedItem(it);
        for (let i = 0; !ok && i < (closed ? n : n - 1); i++) ok = segHit(pts[i], pts[(i + 1) % n]);
        // 枠が閉じた形の内側にすっぽり入っている場合も「かかっている」とみなさない（線にかかったものだけ）
      }
      if (ok) hits.push(it.id);
    }
    const rr = num(state.cfg.screw.d, 5) / 2;
    for (const q of state.cfg.screws) {
      const ok = crossing ? (q.x + rr >= r.x0 && q.x - rr <= r.x1 && q.y + rr >= r.y0 && q.y - rr <= r.y1)
        : (q.x - rr >= r.x0 && q.x + rr <= r.x1 && q.y - rr >= r.y0 && q.y + rr <= r.y1);
      if (ok) hits.push('S:' + q.id);
    }
    if (remove) hits.forEach(id => state.sel.delete(id));
    else { if (!add) state.sel.clear(); hits.forEach(id => state.sel.add(id)); }
    selectionChanged();
  }

  /** 画面座標の位置にあるシェイプの id（線の近く → ビス穴 → いちばん内側の閉じた形の中） */
  function shapeAt(mx, my) {
    const v = state.view;
    if (!v) return null;
    const X = (mx - v.ox) / v.s, Y = (v.oy - my) / v.s, tol = 6 / v.s;
    // ビス穴
    const sr = Math.max(num(state.cfg.screw.d, 5) / 2 * v.s + 3, 7);
    let best = null, bd = sr;
    for (const q of state.cfg.screws) { const d = Math.hypot(v.ox + q.x * v.s - mx, v.oy - q.y * v.s - my); if (d <= bd) { bd = d; best = 'S:' + q.id; } }
    if (best) return best;
    const vis = state.items.filter(it => it.m && !state.edit.del[it.id] && state.enabled[it.layer]);
    // 線の近く
    bd = tol;
    for (const it of vis) {
      const l = it.m, n = l.length, closed = isClosedItem(it);
      const b = it.mbb = CAM.bbox([l]);
      if (X < b.x0 - tol || X > b.x1 + tol || Y < b.y0 - tol || Y > b.y1 + tol) continue;
      for (let i = 0; i < (closed ? n : n - 1); i++) {
        const a = l[i], c = l[(i + 1) % n];
        const dx = c[0] - a[0], dy = c[1] - a[1], l2 = dx * dx + dy * dy;
        let u = l2 ? ((X - a[0]) * dx + (Y - a[1]) * dy) / l2 : 0; u = Math.max(0, Math.min(1, u));
        const d = Math.hypot(X - a[0] - u * dx, Y - a[1] - u * dy);
        if (d < bd) { bd = d; best = it.id; }
      }
    }
    if (best) return best;
    // 閉じた形の中（いちばん小さいもの）
    let ba = Infinity;
    for (const it of vis) {
      if (!isClosedItem(it)) continue;
      const b = it.mbb || CAM.bbox([it.m]);
      if (X < b.x0 || X > b.x1 || Y < b.y0 || Y > b.y1) continue;
      if (CAM.pointInPoly([X, Y], it.m)) { const a = b.w * b.h; if (a < ba) { ba = a; best = it.id; } }
    }
    return best;
  }

  function bindPreview() {
    const cv = $('preview');
    cv.addEventListener('wheel', (e) => {
      if (!state.view) return;
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const v = state.view;
      const X = (mx - v.ox) / v.s, Y = (v.oy - my) / v.s;
      const f = Math.exp(-e.deltaY * 0.0015);
      v.s = Math.max(0.02, Math.min(400, v.s * f));
      v.ox = mx - X * v.s; v.oy = my + Y * v.s;
      hideGumInput();
      drawPreview();
    }, { passive: false });
    let drag = null, raf = 0;
    const live = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; computeNow(); }); };
    const local = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    const toMM = (mx, my) => [(mx - state.view.ox) / state.view.s, (state.view.oy - my) / state.view.s];
    const gumCursor = (h) => h === 'x' ? 'ew-resize' : h === 'y' ? 'ns-resize' : h === 'r' ? 'grab' : 'move';
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointerdown', (e) => {
      if (!state.view) return;
      const [mx, my] = local(e);
      hideGumInput();
      drag = { x: e.clientX, y: e.clientY, mx, my, moved: false, mode: 'pan', ox: state.view.ox, oy: state.view.oy, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey };
      if (e.button === 0 && !state.space) {
        const gh = state.screwMode || state.filletMode || state.tabMode ? null : gumballHit(mx, my);
        if (gh) { drag.mode = 'gum'; drag.axis = gh; cv.style.cursor = gumCursor(gh); }
        else drag.mode = 'box';
      }
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* 無視 */ }
    });
    cv.addEventListener('pointermove', (e) => {
      const [mx, my] = local(e);
      if (state.view) { const [X, Y] = toMM(mx, my); $('cursorPos').textContent = `X: ${X.toFixed(1)}  Y: ${Y.toFixed(1)}`; }
      if (!drag) {
        if (!state.view) return;
        // カーソルは通常の矢印。ガムボールの上だけ移動用の形にする
        if (state.tabMode) {
          // タブ: マウスの下のタブ（削除）か線の上の点（追加）を示す
          const th = tabHit(mx, my);
          cv.style.cursor = state.space ? 'grab' : th ? 'pointer' : '';
          const same = (a, b) => a === b || (a && b && a.del === b.del && a.it === b.it && Math.abs(a.xy[0] - b.xy[0]) < 1e-9 && Math.abs(a.xy[1] - b.xy[1]) < 1e-9);
          if (!same(th, state.tabHot)) { state.tabHot = th; drawPreview(); }
          return;
        }
        if (state.filletMode) {
          // フィレット: マウスの下の角を目立たせる
          const fc = filletCornerAt(mx, my);
          cv.style.cursor = state.space ? 'grab' : fc ? 'pointer' : '';
          if (fc !== state.filHot) { state.filHot = fc; drawPreview(); }
          return;
        }
        const hot = state.screwMode ? null : gumballHit(mx, my);
        const hv = hot || state.screwMode ? null : shapeAt(mx, my);
        cv.style.cursor = state.space ? 'grab' : hot ? gumCursor(hot) : '';
        if (hv !== state.hover || hot !== state.gbHot) { state.hover = hv; state.gbHot = hot; drawPreview(); }
        return;
      }
      if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 3) {
        drag.moved = true;
        if (drag.mode === 'pan') cv.classList.add('panning');
        if (drag.mode === 'gum') {
          pushUndo(); drag.ms = moveSet(); state.dragging = true;
          if (drag.axis === 'r') {
            const g = state.gumball;
            drag.px = g.cx; drag.py = g.cy;
            drag.a0 = Math.atan2(g.sy - drag.my, drag.mx - g.sx);
            cv.style.cursor = 'grabbing';
          }
        }
      }
      if (!drag.moved) return;
      if (drag.mode === 'pan') { state.view.ox = drag.ox + e.clientX - drag.x; state.view.oy = drag.oy + e.clientY - drag.y; drawPreview(); }
      else if (drag.mode === 'box') {
        state.box = { x0: drag.mx, y0: drag.my, x1: mx, y1: my };
        drawPreview();
      } else if (drag.mode === 'gum' && drag.axis === 'r') {
        // 回転: 中心から見たマウスの向きの変化
        const v = state.view, cx = v.ox + drag.px * v.s, cy = v.oy - drag.py * v.s;
        let a = (Math.atan2(cy - my, mx - cx) - drag.a0) * 180 / Math.PI;
        while (a > 180) a -= 360;
        while (a <= -180) a += 360;
        const deg = snapAngle(a, e.shiftKey);
        applyRotate(drag.ms, deg, drag.px, drag.py);
        state.gbRot = { deg, a0: drag.a0, px: drag.px, py: drag.py };
        live();
        setStatus(t('gb.rotStatus', { deg }));
      } else if (drag.mode === 'gum') {
        const ddx = (e.clientX - drag.x) / state.view.s, ddy = -(e.clientY - drag.y) / state.view.s;
        const ax = drag.axis, step = 0.1;
        const dx = ax === 'y' ? 0 : round(ddx, step), dy = ax === 'x' ? 0 : round(ddy, step);
        applyMove(drag.ms, dx, dy);
        live();
        setStatus(t('gb.status', { dx: fmt(dx, 1), dy: fmt(dy, 1) }));
      }
    });
    cv.addEventListener('pointerleave', () => { $('cursorPos').textContent = ''; if (!drag && (state.hover || state.gbHot)) { state.hover = null; state.gbHot = null; drawPreview(); } });
    const endDrag = () => { cv.classList.remove('panning'); cv.style.cursor = ''; state.box = null; state.gbRot = null; state.dragging = false; };
    cv.addEventListener('pointerup', (e) => {
      const d = drag; drag = null;
      endDrag();
      if (!d) return;
      const [mx, my] = local(e);
      if (d.moved) {
        if (d.mode === 'gum') { saveStore(); setStatus(); renderShapeInfo(); compute(); }
        else if (d.mode === 'box') boxSelect(d.mx, d.my, mx, my, d.shift, d.ctrl);
        else drawPreview();
        return;
      }
      if (e.button !== 0) return;
      if (state.tabMode) { tabClick(mx, my); return; }
      if (state.filletMode) { filletClick(mx, my); return; }
      if (state.screwMode) {
        // ビス穴の追加（既存のビス穴をクリックすると削除）
        const id = shapeAt(mx, my);
        pushUndo();
        if (id && id.startsWith('S:')) { state.cfg.screws = state.cfg.screws.filter(q => q.id !== id.slice(2)); state.sel.delete(id); }
        else { const [X, Y] = toMM(mx, my); state.cfg.screws.push({ id: 's' + Date.now().toString(36) + Math.floor(Math.random() * 1e4), x: round(X, 0.5), y: round(Y, 0.5) }); }
        screwsChanged();
        return;
      }
      if (d.mode === 'gum') { if (d.axis !== 'c') showGumInput(d.axis); return; }
      // クリックで選択（Shift で追加、Ctrl で外す）
      const id = shapeAt(mx, my);
      if (id) {
        if (d.ctrl) state.sel.delete(id);
        else if (d.shift) state.sel.add(id);
        else { state.sel.clear(); state.sel.add(id); }
      } else if (!d.shift && !d.ctrl) state.sel.clear();
      selectionChanged();
    });
    cv.addEventListener('pointercancel', () => { drag = null; endDrag(); compute(); });
    // Space を押している間は左ドラッグで画面を移動
    document.addEventListener('keydown', (e) => { if (e.code === 'Space' && !typing(document.activeElement) && !document.querySelector('dialog[open]')) { if (!state.space) { state.space = true; cv.style.cursor = 'grab'; } e.preventDefault(); } });
    document.addEventListener('keyup', (e) => { if (e.code === 'Space') { state.space = false; cv.style.cursor = ''; } });
    cv.addEventListener('dblclick', (e) => { const [mx, my] = local(e); if (!shapeAt(mx, my)) { fitView('parts'); drawPreview(); } });
    document.querySelectorAll('[data-fit]').forEach(b => b.addEventListener('click', () => { fitView(b.dataset.fit); hideGumInput(); drawPreview(); }));
    // ガムボールの数値入力
    $('gbInput').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = num($('gbValue').value, NaN);
      const axis = $('gbInput').dataset.axis;
      hideGumInput();
      if (isFinite(v) && v) { if (axis === 'r') rotateSelection(v); else moveSelection(axis === 'x' ? v : 0, axis === 'y' ? v : 0); }
      cv.focus && cv.focus();
    });
    $('gbValue').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); hideGumInput(); } });
    let last = canvasSize();
    const ro = new ResizeObserver(() => {
      const now = canvasSize();
      if (state.view) { state.view.ox += (now.w - last.w) / 2; state.view.oy += (now.h - last.h) / 2; }
      last = now; hideGumInput(); drawPreview();
    });
    ro.observe($('canvasArea'));
    // 左右のパネルを畳む / 開く（キャンバスを広くする。状態はブラウザに保存）
    const PANE_KEY = 'tbox-sbp-panes';
    const setPane = (side, off) => {
      const el = side === 'left' ? document.querySelector('.panel-left') : document.querySelector('.panel-right');
      el.classList.toggle('collapsed', off);
      $('workspace').classList.toggle(side === 'left' ? 'l-off' : 'r-off', off);
      const tt = el.querySelector('.pane-title');
      tt.setAttribute('aria-expanded', !off);
      tt.querySelector('.pane-chev').textContent = (side === 'left') === off ? '»' : '«';
    };
    let panes = {};
    try { panes = JSON.parse(localStorage.getItem(PANE_KEY) || '{}') || {}; } catch (e) { panes = {}; }
    setPane('left', !!panes.left); setPane('right', !!panes.right);
    const togglePane = (side) => {
      panes[side] = !panes[side]; setPane(side, panes[side]);
      try { localStorage.setItem(PANE_KEY, JSON.stringify(panes)); } catch (e) { /* 無視 */ }
    };
    for (const tt of document.querySelectorAll('.pane-title[data-pane]')) {
      tt.addEventListener('click', () => togglePane(tt.dataset.pane));
      tt.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePane(tt.dataset.pane); } });
    }
  }

  // ---------------- 作業ファイル（.tbcnc）----------------
  // 中身は JSON。読み込んだ図形そのもの（mm）と、シェイプの編集・工具経路・分割・ファイル名・ビス穴・各種設定を保存する。
  // 元の DXF / AI などがなくても、作業ファイルだけで続きから作業できる。
  const PROJECT_EXT = 'tbcnc';
  const PROJECT_APP = 'tbox-shopbot-sbp';
  // 座標は丸めずに保存する（開き直したときに SBP がまったく同じになるように）
  const r4 = (pts) => pts.map(p => [p[0], p[1]]);
  function projectData() {
    const f = state.file;
    return {
      app: PROJECT_APP, version: 2, savedAt: new Date().toISOString(),
      imports: state.imports,
      source: f ? { name: f.project ? f.source : f.name, kind: state.doc && state.doc.kind, unitsName: state.doc && state.doc.unitsName,
        warnings: (state.doc && state.doc.warnings) || [], layers: (state.doc && state.doc.layers) || [] } : null,
      paths: (state.paths || []).map(p => ({ layer: p.layer, rgb: p.rgb, closed: p.closed, pts: r4(p.pts) })),
      layers: state.layers,
      items: state.items.map(it => it.kind === 'mesh' ? { id: it.id, layer: it.layer, kind: 'mesh', pts: r4(it.pts), mesh: { b64: window.LMESH.toB64(it.mesh.tris), bb3: it.mesh.bb3 } } : { id: it.id, layer: it.layer, kind: it.kind, pts: r4(it.pts) }),
      baseBB: state.baseBB,
      edit: state.edit,
      enabled: state.enabled, tpOn: state.tpOn, order: state.order, manualOrder: state.manualOrder,
      splits: [...state.splits], fileNames: state.fileNames, selTp: state.selTp,
      outName: $('outName').value,
      cfg: state.cfg,
    };
  }
  function projectName() {
    const n = state.file && state.file.project ? state.file.name.replace(/\.[^.]+$/, '') : cleanName($('outName').value) || 'job';
    return cleanName(n) || 'job';
  }
  async function saveProject() {
    const text = JSON.stringify(projectData());
    const name = projectName() + '.' + PROJECT_EXT;
    // 対応しているブラウザ（Chrome / Edge）は保存場所を選べる。前回と同じ場所なら上書き
    if (window.showSaveFilePicker) {
      try {
        if (!state.projHandle || state.projHandleName !== name) {
          state.projHandle = await window.showSaveFilePicker({ suggestedName: name, types: [{ description: t('proj.type'), accept: { 'application/json': ['.' + PROJECT_EXT] } }] });
          state.projHandleName = state.projHandle.name;
        }
        const w = await state.projHandle.createWritable();
        await w.write(text); await w.close();
        afterProjectSaved(state.projHandle.name);
        return;
      } catch (e) {
        if (e && e.name === 'AbortError') return; // 保存をやめた
        console.warn(e); state.projHandle = null;
      }
    }
    const blob = new Blob([text], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    afterProjectSaved(name);
  }
  function afterProjectSaved(name) {
    state.dirty = false;
    if (state.file && state.file.project) state.file.name = name;
    renderFileInfo();
    setStatus(t('proj.saved', { name }));
  }
  /** 旧形式の作業ファイル: レイヤーごとの自動の工具経路を、同じ設定の工具経路（個別）に置き換える */
  function migrateLayerToolpaths(d) {
    const ops = (d.cfg && d.cfg.groupOps) || {};
    const E = state.edit;
    state.order = state.order.map(k => {
      if (!(k.startsWith('L:') || k.startsWith('C:'))) return k;
      const items = state.items.filter(it => it.layer === k && !E.del[it.id] && !tpsOfItem(it).length);
      if (!items.length || !ops[k]) return null;
      const id = E.seq++;
      const l = layerOf(k);
      E.customs.push({ id, name: l ? l.label : k, op: JSON.parse(JSON.stringify(ops[k])), srcLayer: k, ids: items.map(it => it.id) });
      const nk = 'T:' + id;
      if (k in state.tpOn) state.tpOn[nk] = state.tpOn[k];
      if (state.splits.has(k)) { state.splits.delete(k); state.splits.add(nk); }
      if (k in state.fileNames) { state.fileNames[nk] = state.fileNames[k]; delete state.fileNames[k]; }
      if (state.selTp === k) state.selTp = nk;
      return nk;
    }).filter(Boolean);
  }
  async function openProject(f) {
    let d;
    try { d = JSON.parse(await f.text()); } catch (e) { d = null; }
    if (!d || d.app !== PROJECT_APP || !Array.isArray(d.items)) { alert(t('proj.bad')); return; }
    mergeCfg(d.cfg || {}); saveStore(); fillForm();
    const src = d.source || {};
    state.file = { name: f.name, ext: PROJECT_EXT, buffer: null, project: true, source: src.name || '' };
    state.doc = { kind: src.kind, unitsName: src.unitsName || 'mm', warnings: src.warnings || [], layers: src.layers || [] };
    state.paths = (d.paths || []).map(p => ({ layer: p.layer, rgb: p.rgb || [0, 0, 0], closed: !!p.closed, pts: p.pts }));
    state.layers = (d.layers || []).map((l, i) => Object.assign({ idx: i, colors: [], dup: 0, fileVisible: true }, l));
    state.items = d.items.map(it => it.kind === 'mesh' && it.mesh
      ? { id: it.id, layer: it.layer, kind: 'mesh', pts: it.pts, mesh: { tris: window.LMESH.fromB64(it.mesh.b64), bb3: it.mesh.bb3 } }
      : { id: it.id, layer: it.layer, kind: it.kind, pts: it.pts });
    // シェイプを作り直すとき（線の結合距離の変更）のために 3D モデルも元データに入れておく
    state.doc.meshes = state.items.filter(it => it.kind === 'mesh').map(it => ({ layer: it.layer.replace(/^L:/, ''), tris: it.mesh.tris }));
    state.meshCache = new Map(); state.meshImg = new Map(); state.plan3dCache = new Map();
    state.baseBB = d.baseBB || CAM.bbox(state.items.map(it => it.pts));
    state.edit = normEdit(d.edit);
    state.undo = [];
    state.enabled = d.enabled || {}; state.tpOn = d.tpOn || {};
    for (const l of state.layers) if (state.enabled[l.key] === undefined) state.enabled[l.key] = l.fileVisible;
    state.order = Array.isArray(d.order) ? d.order : []; state.manualOrder = !!d.manualOrder;
    state.splits = new Set(d.splits || []); state.fileNames = d.fileNames || {};
    state.imports = Array.isArray(d.imports) ? d.imports : [];
    if (!(d.version >= 2)) migrateLayerToolpaths(d);
    state.sel.clear(); state.selTp = d.selTp || null; state.editKey = null;
    state.error = null; state.projHandle = null;
    $('unitWrap').hidden = true; $('pageWrap').hidden = true;
    $('outName').value = d.outName || f.name.replace(/\.[^.]+$/, '');
    state.fitNext = 'parts';
    syncOrder();
    state.dirty = false;
    renderFileInfo(); renderAll(); compute();
    setStatus(t('proj.opened', { name: f.name }));
  }

  // ---------------- 3D ビュー ----------------
  // 2D ビューと同じ内容（材料・3D モデル・シェイプ・工具経路・早送り）を three.js で表示する
  function setViewMode(mode) {
    state.viewMode = ['3d', 'sim'].includes(mode) ? mode : '2d';
    const is3 = state.viewMode !== '2d', sim = state.viewMode === 'sim';
    document.querySelectorAll('.viewtab').forEach(b => { const on = b.dataset.view === state.viewMode; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
    $('tools2d').hidden = is3; $('tools3d').hidden = !is3; $('toolsSim').hidden = !sim;
    document.querySelector('#tools3d .v3opts').hidden = sim;
    document.querySelector('.viewtools-common').hidden = sim;
    $('preview').hidden = is3; $('view3d').hidden = !is3;
    $('simInfo').hidden = !sim; $('prevLegend').hidden = sim;
    if (sim) { renderSimTools(); runSim(); }
    hideGumInput();
    if (!is3) { drawPreview(); return; }
    if (state.screwMode) setScrewMode(false);
    if (state.filletMode) setFilletMode(false);
    if (state.tabMode) setTabMode(false);
    const V = window.LVIEW3D;
    if (V.ready) { V.resize(); state.sig3d = null; schedule3d(); return; }
    $('view3dMsg').textContent = t('v3.loading'); $('view3dMsg').hidden = false;
    V.load().then(() => {
      V.init($('view3d'));
      V.onSelect = select3d;
      $('view3dMsg').hidden = true;
      state.sig3d = null; schedule3d();
    }).catch(() => { $('view3dMsg').textContent = t('v3.loadFail'); });
  }
  let raf3d = 0;
  /** 3D ビューを（内容が変わったときだけ）描き直す */
  function schedule3d() {
    if (state.viewMode === '2d' || !window.LVIEW3D || !window.LVIEW3D.ready || raf3d) return;
    raf3d = requestAnimationFrame(() => {
      raf3d = 0;
      const c = state.cfg;
      if (state.viewMode === 'sim') {
        runSim();
        const sm = state.sim;
        const sig = ['sim', sm ? sm.ver : 0, c.view.simMode, c.view.simScale, document.documentElement.dataset.theme || '', matchMedia('(prefers-color-scheme: dark)').matches].join('|');
        if (sig === state.sig3d) return;
        state.sig3d = sig;
        window.LVIEW3D.update(scene3d());
        return;
      }
      const sig = [state.last ? state.last.id : 0, [...state.sel].join(','), state.selTp, c.view.showMoves, c.view.show3dMat, c.view.show3dModel,
        document.documentElement.dataset.theme || '', matchMedia('(prefers-color-scheme: dark)').matches, c.material.w, c.material.h, c.material.t, c.origin.zZero,
        state.items.length, Object.keys(state.edit.del).length, JSON.stringify(state.edit.xf).length, JSON.stringify(state.edit.fil || {}).length, state.layers.map(l => state.enabled[l.key] ? 1 : 0).join('')].join('|');
      if (sig === state.sig3d) return;
      state.sig3d = sig;
      window.LVIEW3D.update(scene3d());
    });
  }
  /** 3D ビューでの選択（左クリック・左ドラッグの領域選択）。Shift で追加、Ctrl で外す */
  function select3d(ev) {
    const V = window.LVIEW3D, c = state.cfg, s = settings();
    const zOff = c.origin.zZero === 'table' ? 0 : -c.material.t;
    // 画面に写したシェイプ: {id, pts(画面), closed}
    const shapes = [];
    for (const it of state.items) {
      if (!it.m || state.edit.del[it.id] || !state.enabled[it.layer]) continue;
      if (it.kind === 'mesh') {
        const b = machineMesh(it, zOff).bb3;
        const corners = [];
        for (const x of [b.x0, b.x1]) for (const y of [b.y0, b.y1]) for (const z of [b.z0, b.z1]) corners.push([x, y, z]);
        const pr = V.project(corners).filter(Boolean);
        if (!pr.length) continue;
        const xs = pr.map(p => p[0]), ys = pr.map(p => p[1]);
        const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        shapes.push({ id: it.id, pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], closed: true, mesh: true });
      } else {
        const pr = V.project(it.m.map(p => [p[0], p[1], s.zTop]));
        if (pr.some(p => !p)) continue;
        shapes.push({ id: it.id, pts: pr, closed: isClosedItem(it) });
      }
    }
    for (const q of c.screws) { const p = V.project([[q.x, q.y, s.zTop]])[0]; if (p) shapes.push({ id: 'S:' + q.id, pts: [p], closed: false, point: true }); }
    const segs = (sh) => { const out = [], n = sh.pts.length; for (let i = 0; i < (sh.closed ? n : n - 1); i++) out.push([sh.pts[i], sh.pts[(i + 1) % n]]); return out; };
    let hits = [];
    if (ev.click) {
      // 線（点）の近く → 閉じた形の内側（いちばん小さいもの）
      const P = [ev.x1, ev.y1];
      let best = null, bd = 7;
      for (const sh of shapes) {
        if (sh.point) { const d = Math.hypot(sh.pts[0][0] - P[0], sh.pts[0][1] - P[1]); if (d < bd + 3) { bd = d; best = sh.id; } continue; }
        for (const [p, q] of segs(sh)) {
          const dx = q[0] - p[0], dy = q[1] - p[1], l2 = dx * dx + dy * dy;
          let u = l2 ? ((P[0] - p[0]) * dx + (P[1] - p[1]) * dy) / l2 : 0; u = Math.max(0, Math.min(1, u));
          const d = Math.hypot(P[0] - p[0] - u * dx, P[1] - p[1] - u * dy);
          if (d < bd) { bd = d; best = sh.id; }
        }
      }
      if (!best) {
        let ba = Infinity;
        for (const sh of shapes) if (sh.closed && CAM.pointInPoly(P, sh.pts)) { const a = Math.abs(CAM.area(sh.pts)); if (a < ba) { ba = a; best = sh.id; } }
      }
      if (best) hits = [best];
    } else {
      const r = { x0: Math.min(ev.x0, ev.x1), x1: Math.max(ev.x0, ev.x1), y0: Math.min(ev.y0, ev.y1), y1: Math.max(ev.y0, ev.y1) };
      const inR = (p) => p[0] >= r.x0 && p[0] <= r.x1 && p[1] >= r.y0 && p[1] <= r.y1;
      const segHit = (a, b) => {
        let t0 = 0, t1 = 1; const dx = b[0] - a[0], dy = b[1] - a[1];
        for (const [p, q] of [[-dx, a[0] - r.x0], [dx, r.x1 - a[0]], [-dy, a[1] - r.y0], [dy, r.y1 - a[1]]]) {
          if (p === 0) { if (q < 0) return false; continue; }
          const u = q / p;
          if (p < 0) { if (u > t1) return false; if (u > t0) t0 = u; } else { if (u < t0) return false; if (u < t1) t1 = u; }
        }
        return true;
      };
      for (const sh of shapes) {
        const ok = ev.crossing ? (sh.pts.some(inR) || segs(sh).some(([p, q]) => segHit(p, q))) : sh.pts.every(inR);
        if (ok) hits.push(sh.id);
      }
    }
    if (ev.ctrl) hits.forEach(id => state.sel.delete(id));
    else { if (!ev.shift) state.sel.clear(); hits.forEach(id => state.sel.add(id)); }
    selectionChanged();
  }

  function scene3d() {
    const c = state.cfg, s = settings();
    const cs = getComputedStyle(document.documentElement);
    const col = (n) => cs.getPropertyValue(n).trim();
    const zOff = c.origin.zZero === 'table' ? 0 : -c.material.t;
    const vis = state.items.filter(it => it.m && !state.edit.del[it.id] && state.enabled[it.layer]);
    const L = state.last;
    const blocks = L ? L.blocks : [];
    return {
      colors: {
        bg: col('--canvas-bg'), ink: col('--ink'), wood: col('--wood'), bed: col('--muted'), move: col('--tp-move'), sel: PINK,
        kinds: { profile: col('--tp-profile'), pocket: col('--tp-pocket'), on: col('--tp-on'), drill: col('--tp-drill'), rough3d: col('--tp-rough'), finish3d: col('--tp-finish') },
      },
      material: { w: c.material.w, h: c.material.h, t: c.material.t, zTop: s.zTop },
      bed: { w: BED.w, h: BED.h, z: s.zTop - c.material.t },
      meshes: vis.filter(it => it.kind === 'mesh').map(it => ({ tris: machineMesh(it, zOff).tris, sel: state.sel.has(it.id) })),
      shapes: vis.filter(it => it.kind !== 'mesh').map(it => ({ pts: it.m, closed: isClosedItem(it), sel: state.sel.has(it.id) }))
        .concat(c.screws.map(q => ({ pts: circleLoop(q.x, q.y, num(c.screw.d, 5) / 2), closed: true, sel: state.sel.has('S:' + q.id) }))),
      blocks: blocks.map(b => ({ key: b.key, cuts: b.cuts, sel: b.key === state.selTp })),
      dim: blocks.some(b => b.key === state.selTp),
      showMoves: !!c.view.showMoves, showMat: !!c.view.show3dMat, showModel: !!c.view.show3dModel,
      safe: s.zTop + c.origin.safeZ, clear: s.zTop + c.origin.clearance,
      fitKey: (state.file ? state.file.name : '') + '|' + c.material.w + '|' + c.material.h + (state.viewMode === 'sim' && state.sim && state.sim.Z ? '|sim|' + state.sim.dom : ''),
      sim: state.viewMode === 'sim' ? simScene(col('--wood'), col('--muted')) : null,
    };
  }

  // ---------------- 加工プレビュー（シミュレーション） ----------------
  /** 工程（どこまで加工するか）と表示の設定欄 */
  function renderSimTools() {
    const v = state.cfg.view, L = state.last;
    const blocks = L ? L.blocks : [];
    const sel = $('simUpto'), cur = state.simUpto === undefined ? 'all' : String(state.simUpto);
    sel.innerHTML = `<option value="all">${esc(t('sim.all'))}</option>` + blocks.map((b, i) => `<option value="${i}">${esc(t('sim.uptoN', { n: i + 1, name: tpLabel(b.key) }))}</option>`).join('');
    sel.value = [...sel.options].some(o => o.value === cur) ? cur : 'all';
    $('simMode').value = v.simMode || 'dev';
    $('simScale').value = String(v.simScale || 0.1);
    if ($('simScale').selectedIndex < 0) $('simScale').value = '0.1';
    $('simRes').value = String(v.simRes || 'auto');
    if ($('simRes').selectedIndex < 0) $('simRes').value = 'auto';
    $('simScaleWrap').hidden = (v.simMode || 'dev') !== 'dev';
  }
  function simWorker() {
    if (state.simW === false) return null;
    if (state.simW) return state.simW;
    try {
      const src = document.querySelector('script[src*="js/sim.js"]').src;
      const w = new Worker(src);
      w.onmessage = (e) => simMessage(e.data);
      w.onerror = (e) => { e.preventDefault(); w.terminate(); state.simW = false; const sm = state.sim; if (sm && sm.busy) { sm.sig = null; runSim(); } };
      state.simW = w;
      return w;
    } catch (err) { state.simW = false; return null; }
  }
  /** 今の工具経路で、材料を削った結果を計算する（内容が変わったときだけ） */
  function runSim() {
    if (state.viewMode !== 'sim') return;
    const L = state.last, c = state.cfg, s = settings(), v = c.view;
    const blocksAll = L ? L.blocks : [];
    const upto = state.simUpto === undefined || state.simUpto === 'all' ? blocksAll.length - 1 : Math.min(+state.simUpto, blocksAll.length - 1);
    const sig = [L ? L.id : 0, upto, v.simRes, c.material.w, c.material.h, c.material.t, s.zTop].join('|');
    if (state.sim && state.sim.sig === sig) return;
    renderSimTools(); // 工程の一覧を今の工具経路に合わせる
    if (state.sim && state.sim.busy && state.simW) { state.simW.terminate(); state.simW = null; }
    const zOff = c.origin.zZero === 'table' ? 0 : -c.material.t;
    const meshes = state.items.filter(it => it.kind === 'mesh' && it.m && !state.edit.del[it.id] && state.enabled[it.layer]).map(it => machineMesh(it, zOff));
    if (!blocksAll.length) { state.sim = { sig, ver: (state.sim ? state.sim.ver : 0) + 1, empty: true }; renderSimInfo(); schedule3d(); return; }
    // 範囲: 工具経路（全部の工程）と 3D モデルのまわり。材料の外は切り捨て
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, rMax = 0;
    const ext = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
    for (const b of blocksAll) {
      rMax = Math.max(rMax, b.tool.diameter / 2);
      for (const cu of b.cuts) { if (cu.type === 'drill') ext(cu.x, cu.y); else for (const p of cu.pts) ext(p[0], p[1]); }
    }
    for (const m of meshes) { ext(m.bb3.x0, m.bb3.y0); ext(m.bb3.x1, m.bb3.y1); }
    x0 = Math.max(0, x0 - rMax - 2); y0 = Math.max(0, y0 - rMax - 2); x1 = Math.min(c.material.w, x1 + rMax + 2); y1 = Math.min(c.material.h, y1 + rMax + 2);
    if (!(x1 > x0 && y1 > y0)) { state.sim = { sig, ver: (state.sim ? state.sim.ver : 0) + 1, empty: true }; renderSimInfo(); schedule3d(); return; }
    const area = (x1 - x0) * (y1 - y0);
    let res = v.simRes === 'auto' || !(+v.simRes > 0) ? Math.max(0.05, Math.sqrt(area / 1.2e6)) : +v.simRes;
    const want = res;
    while (((x1 - x0) / res + 1) * ((y1 - y0) / res + 1) > 2.5e6) res *= 1.1;
    const nx = Math.ceil((x1 - x0) / res) + 1, ny = Math.ceil((y1 - y0) / res) + 1;
    const g = { x0, y0, nx, ny, res };
    const zBottom = s.zTop - c.material.t;
    const blocks = blocksAll.slice(0, upto + 1).map(b => ({ tool: { type: b.tool.type, shape: b.tool.shape, diameter: b.tool.diameter, angle: b.tool.angle, tipR: b.tool.tipR }, cuts: b.cuts }));
    const job = { x0, y0, nx, ny, res, zTop: s.zTop, zBottom, blocks };
    const id = (state.simId = (state.simId || 0) + 1);
    // 3D モデルの高さ（比べる相手）
    const Hm = meshes.length ? window.LCAM3D.heightmap(meshes, x0, y0, nx, ny, res, -Infinity) : null;
    state.sim = { sig, id, ver: (state.sim ? state.sim.ver : 0) + 1, busy: true, progress: 0, g, zTop: s.zTop, zBottom, Hm, coarse: res > want * 1.001, dom: [x0, y0, x1, y1].map(q => q.toFixed(1)).join(','),
      finish: blocksAll.slice(0, upto + 1).filter(b => b.opType === 'finish3d' || (b.cuts[0] && b.cuts[0].kind === 'finish3d')).map(b => ({ key: b.key, tool: b.tool })) };
    renderSimInfo();
    const w = simWorker();
    if (w) w.postMessage({ id, job, cam3d: document.querySelector('script[src*="js/cam3d.js"]').src });
    else setTimeout(() => { if (state.simId !== id) return; try { simMessage({ id, Z: window.LSIM.simulate(job) }); } catch (err) { simMessage({ id, error: String(err.message || err) }); } }, 30);
  }
  function simMessage(m) {
    const sm = state.sim;
    if (!sm || m.id !== sm.id) return;
    if (m.progress !== undefined) { sm.progress = m.progress; renderSimInfo(); return; }
    sm.busy = false;
    if (m.error) { sm.error = m.error; sm.ver++; renderSimInfo(); return; }
    sm.Z = m.Z;
    // モデルとの差の統計
    if (sm.Hm) {
      // 差 = 削り残し（となりの格子も含めたモデルの最高点より上）／削りすぎ（最低点より下）。
      // 垂直な壁では格子 1 つのずれで差が大きく出るので、となりの格子（3×3）の範囲に入っていれば 0 とする
      let mx = -Infinity, mn = Infinity, sum = 0, n = 0;
      const Z = sm.Z, H = sm.Hm, { nx, ny } = sm.g;
      const D = new Float32Array(Z.length).fill(NaN);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const k = j * nx + i;
        if (!isFinite(H[k])) continue;
        let hi = -Infinity, lo = Infinity;
        for (let b = Math.max(0, j - 1); b <= Math.min(ny - 1, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(nx - 1, i + 1); a++) {
          const h = Math.max(isFinite(H[b * nx + a]) ? H[b * nx + a] : sm.zBottom, sm.zBottom);
          if (h > hi) hi = h; if (h < lo) lo = h;
        }
        const z = Z[k], d = z > hi ? z - hi : z < lo ? z - lo : 0;
        D[k] = d;
        if (d > mx) mx = d; if (d < mn) mn = d; sum += d; n++;
      }
      sm.D = D;
      sm.stats = n ? { max: mx, min: mn, mean: sum / n, n } : null;
    }
    sm.ver++;
    renderSimInfo();
    schedule3d();
  }
  /** 表示の色（頂点ごと） */
  function simScene(wood, through) {
    const sm = state.sim;
    if (!sm || !sm.Z) return null;
    const v = state.cfg.view, Z = sm.Z, H = sm.Hm, n = Z.length;
    const col = new Float32Array(n * 3);
    const rgb = (hex) => { const c = parseInt(hex.replace('#', '').slice(0, 6), 16); return [(c >> 16 & 255) / 255, (c >> 8 & 255) / 255, (c & 255) / 255]; };
    const W = rgb(/^#[0-9a-f]{6}/i.test(wood) ? wood : '#c8a165'), TH = rgb(/^#[0-9a-f]{6}/i.test(through) ? through : '#6b7280');
    const G = [0.184, 0.659, 0.31], Y = [0.949, 0.761, 0.188], R = [0.878, 0.255, 0.184], B = [0.184, 0.435, 0.878];
    const dev = v.simMode !== 'finish' && H, sc = +v.simScale || 0.1, tolNeg = Math.min(0.01, sc * 0.1);
    for (let k = 0; k < n; k++) {
      let c = W;
      if (Z[k] <= sm.zBottom + 1e-4) c = TH;
      else if (dev && sm.D && !isNaN(sm.D[k])) {
        const d = sm.D[k];
        if (d < -tolNeg) { const u = Math.min(1, -d / sc); c = [B[0] + (1 - u) * 0.35, B[1] + (1 - u) * 0.35, B[2]]; }
        else {
          const u = Math.max(0, Math.min(1, d / sc));
          c = u < 0.5 ? [G[0] + (Y[0] - G[0]) * u * 2, G[1] + (Y[1] - G[1]) * u * 2, G[2] + (Y[2] - G[2]) * u * 2]
            : [Y[0] + (R[0] - Y[0]) * (u - 0.5) * 2, Y[1] + (R[1] - Y[1]) * (u - 0.5) * 2, Y[2] + (R[2] - Y[2]) * (u - 0.5) * 2];
        }
      }
      // 明るすぎると陰影（ボールの山）が見えにくいので少し暗く
      col[k * 3] = c[0] * 0.78; col[k * 3 + 1] = c[1] * 0.78; col[k * 3 + 2] = c[2] * 0.78;
    }
    return { g: sm.g, Z, col, zBottom: sm.zBottom, side: wood };
  }
  /** 加工プレビューの説明（進み具合・凡例・統計） */
  function renderSimInfo() {
    const box = $('simInfo');
    if (state.viewMode !== 'sim') { box.hidden = true; return; }
    box.hidden = false;
    const sm = state.sim, v = state.cfg.view;
    $('simScaleWrap').hidden = (v.simMode || 'dev') !== 'dev';
    if (!sm || sm.empty) { box.innerHTML = esc(t('sim.none')); return; }
    if (sm.error) { box.innerHTML = `<span class="err">${esc(t('sim.error', { e: sm.error }))}</span>`; return; }
    const lines = [];
    if (sm.busy) lines.push(`${esc(t('sim.computing', { p: sm.progress || 0 }))}<div class="prog"><i style="width:${sm.progress || 0}%"></i></div>`);
    const sc = +v.simScale || 0.1;
    if (v.simMode !== 'finish' && sm.Hm) {
      lines.push(`<b>${esc(t('sim.devTitle'))}</b><div class="bar"></div><div class="ticks"><span>0</span><span>${fmt(sc / 2, 3)}</span><span>≥ ${fmt(sc, 3)} mm</span></div>
        <div><span class="sw" style="background:#2f6fe0"></span>${esc(t('sim.gouge'))}　<span class="sw" style="background:var(--wood)"></span>${esc(t('sim.noModel'))}</div>`);
      if (sm.stats) lines.push(esc(t('sim.stats', { max: fmt(Math.max(0, sm.stats.max), 3), min: fmt(Math.min(0, sm.stats.min), 3), mean: fmt(sm.stats.mean, 3) })));
    } else if (v.simMode !== 'finish' && !sm.Hm) lines.push(esc(t('sim.needModel')));
    else lines.push(esc(t('sim.finishHint')));
    // 仕上げの理論上の山の高さ（ボール・平面のとき）
    for (const f of sm.finish || []) {
      const op = opOf(f.key), tl = f.tool;
      if (!op || !tl) continue;
      const step = +op.finishStep > 0 ? +op.finishStep : Math.max(0.05, tl.diameter * (+tl.stepover > 0 ? +tl.stepover : 10) / 100);
      const r = ['ball', 'taperball'].includes(tl.type) ? (tl.type === 'taperball' && +tl.tipR > 0 ? Math.min(+tl.tipR, tl.diameter / 2) : tl.diameter / 2) : 0;
      if (r > step / 2) lines.push(esc(t('sim.scallop', { name: tpLabel(f.key), step: fmt(step, 3), h: fmt(r - Math.sqrt(r * r - step * step / 4), 4) })));
    }
    if (sm.g) lines.push(`<span class="muted">${esc(t('sim.grid', { r: fmt(sm.g.res, 3), w: fmt((sm.g.nx - 1) * sm.g.res, 1), h: fmt((sm.g.ny - 1) * sm.g.res, 1) }))}${sm.coarse ? ' ' + esc(t('sim.coarse')) : ''}</span>`);
    box.innerHTML = lines.join('<br>');
  }

  // ---------------- 設定フォーム ----------------
  const FORM = [
    ['matW', 'material', 'w', 'num'], ['matH', 'material', 'h', 'num'], ['matT', 'material', 't', 'num'],
    ['zZero', 'origin', 'zZero'], ['place', 'origin', 'place'], ['overcut', 'origin', 'overcut', 'num'],
    ['offX', 'origin', 'offX', 'num'], ['offY', 'origin', 'offY', 'num'], ['safeZ', 'origin', 'safeZ', 'num'], ['clearance', 'origin', 'clearance', 'num'],
    ['units', 'out', 'units'], ['spindle', 'out', 'spindle'], ['spinUp', 'out', 'spinUp', 'num'], ['jogXY', 'out', 'jogXY', 'num'], ['jogZ', 'out', 'jogZ', 'num'],
    ['endPos', 'out', 'endPos'], ['firstPause', 'out', 'firstPause', 'bool'],
    ['joinTol', 'file', 'joinTol', 'num'],
    ['showWidth', 'view', 'showWidth', 'bool'], ['showMoves', 'view', 'showMoves', 'bool'],
    ['show3dMat', 'view', 'show3dMat', 'bool'], ['show3dModel', 'view', 'show3dModel', 'bool'],
  ];
  function fillForm() {
    for (const [id, sec, k, type] of FORM) {
      const el = $(id), v = state.cfg[sec][k];
      if (type === 'bool') el.checked = !!v; else el.value = v;
    }
    $('screwD').value = state.cfg.screw.d;
    fillFillet(); fillTab();
    document.querySelectorAll('.offsetOnly').forEach(el => { el.hidden = state.cfg.origin.place !== 'offset'; });
    $('spinUp').disabled = state.cfg.out.spindle === 'manual';
    renderMatSummary(); renderJobSize();
  }
  function renderPresets() {
    $('matPresets').innerHTML = `<span class="muted">${esc(t('mat.preset'))}</span>` + MAT_PRESETS.map((p, i) => `<button type="button" class="ghost small" data-mp="${i}">${esc(p.label)}</button>`).join('');
  }
  function bindForm() {
    for (const [id, sec, k, type] of FORM) {
      const el = $(id);
      const ev = type === 'num' ? 'input' : 'change';
      el.addEventListener(ev, () => {
        let v;
        if (type === 'bool') v = el.checked;
        else if (type === 'num') { v = num(el.value, NaN); if (!isFinite(v)) return; if (['w', 'h', 't', 'safeZ', 'clearance', 'jogXY', 'jogZ'].includes(k) && v <= 0) return; }
        else v = el.value;
        if (sec === 'file' && (state.edit.customs.length || Object.keys(state.edit.xf).length || Object.keys(state.edit.del).length || Object.keys(state.edit.fil || {}).length) && !confirm(t('shape.rebuildConfirm'))) { fillForm(); return; }
        state.cfg[sec][k] = v;
        saveStore();
        if (sec === 'view') { drawPreview(); schedule3d(); return; }
        if (k === 'place' || k === 'spindle') fillForm();
        if (sec === 'file') { buildShapes(true); renderAll(); }
        if (sec === 'material' || sec === 'origin' || k === 'units') { renderMatSummary(); renderJobSize(); }
        if (k === 't' || k === 'overcut') { renderEditor(); renderToolpaths(); }
        compute();
      });
    }
    renderPresets();
    $('matPresets').addEventListener('click', (e) => {
      const b = e.target.closest('[data-mp]'); if (!b) return;
      const p = MAT_PRESETS[+b.dataset.mp];
      state.cfg.material.w = p.w; state.cfg.material.h = p.h;
      saveStore(); fillForm(); state.fitNext = 'material'; compute();
    });
  }

  // ---------------- ダイアログ ----------------
  const APP_VERSION = '1.0.0', APP_DATE = '2026-11-28'; // 「このアプリについて」とステータスバーに出す
  function openDlg(id) {
    const d = $(id);
    if (id === 'dlgTools') renderTools();
    if (id === 'dlgSave') { $('exportMsg').textContent = ''; renderFiles(); }
    if (!d.open) d.showModal();
  }
  function bindDialogs() {
    document.querySelectorAll('dialog.dlg').forEach(d => {
      d.addEventListener('click', (e) => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    });
    $('openMaterial').addEventListener('click', () => openDlg('dlgMaterial'));
    $('openTools').addEventListener('click', () => openDlg('dlgTools'));
    $('quickSave').addEventListener('click', () => openDlg('dlgSave'));
    $('openAbout').addEventListener('click', () => openDlg('dlgAbout'));
    document.querySelectorAll('.app-ver').forEach(el => { el.textContent = APP_VERSION; });
    document.querySelectorAll('.app-date').forEach(el => { el.textContent = APP_DATE; });
  }

  // ---------------- イベント ----------------
  const typing = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
  function bind() {
    $('file').addEventListener('change', (e) => { if (e.target.files[0]) loadFile(e.target.files[0]); e.target.value = ''; });
    $('importFile').addEventListener('change', async (e) => { const fs = [...e.target.files]; e.target.value = ''; for (const f of fs) await importFile(f); });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      const fs = e.dataTransfer ? [...e.dataTransfer.files].filter(f => !/\.json$/i.test(f.name)) : [];
      if (!fs.length) return;
      // Shift を押しながらドロップするとインポート（今の作業に追加）
      if (e.shiftKey && state.doc) { for (const f of fs) await importFile(f); }
      else await loadFile(fs[0]);
    });
    $('dxfUnits').addEventListener('change', () => { state.fitNext = 'parts'; parseCurrent(); });
    $('aiPage').addEventListener('change', () => { state.fitNext = 'parts'; parseCurrent(); });
    // レイヤー
    $('layerList').addEventListener('click', (e) => {
      const b = e.target.closest('[data-bulb]'); if (!b) return;
      const k = b.dataset.bulb;
      state.enabled[k] = !state.enabled[k];
      for (const id of [...state.sel]) { const it = itemById(id); if (it && !state.enabled[it.layer]) state.sel.delete(id); }
      editChanged();
    });
    // レイヤー名をクリック: そのレイヤーのシェイプをすべて選択（Shift で追加）。非表示なら表示にしてから
    $('layerList').addEventListener('click', (e) => {
      if (e.target.closest('[data-bulb]') || e.target.closest('.editing') || e.detail > 1) return;
      const row = e.target.closest('[data-lrow]'); if (!row) return;
      const k = row.dataset.lrow;
      if (!state.enabled[k]) { state.enabled[k] = true; editChanged(); computeNow(); }
      if (!e.shiftKey) state.sel.clear();
      for (const it of state.items) if (it.layer === k && !state.edit.del[it.id]) state.sel.add(it.id);
      selectionChanged();
    });
    // レイヤーをダブルクリック: 名前と色を変える（Enter / ✓ で決定、Esc で取り消し、↺ でファイルの名前・色に戻す）
    const commitLayer = (row, reset) => {
      const k = row.dataset.lrow, l = layerOf(k); if (!l) return;
      const name = reset ? '' : row.querySelector('.lay-name').value.trim();
      const color = reset ? '' : row.querySelector('.lay-col').value;
      const cur = state.edit.lay[k] || {};
      const orig0 = (l.colors0 && l.colors0[0] || '').toLowerCase();
      const next = {};
      if (name && name !== l.label0) next.name = name;
      if (color && (cur.color || color.toLowerCase() !== orig0)) next.color = color;
      state.layerEdit = null;
      if (JSON.stringify(next) !== JSON.stringify(cur)) {
        pushUndo();
        if (Object.keys(next).length) state.edit.lay[k] = next; else delete state.edit.lay[k];
        editChanged();
      } else renderLayers();
    };
    $('layerList').addEventListener('dblclick', (e) => {
      if (e.target.closest('[data-bulb]') || e.target.closest('.editing')) return;
      const row = e.target.closest('[data-lrow]'); if (!row) return;
      window.getSelection && window.getSelection().removeAllRanges();
      state.layerEdit = row.dataset.lrow;
      renderLayers();
      const inp = $('layerList').querySelector('.editing .lay-name');
      if (inp) { inp.focus(); inp.select(); }
    });
    $('layerList').addEventListener('click', (e) => {
      const row = e.target.closest('.editing'); if (!row) return;
      if (e.target.closest('.lay-ok')) commitLayer(row);
      else if (e.target.closest('.lay-reset')) commitLayer(row, true);
    });
    $('layerList').addEventListener('keydown', (e) => {
      const row = e.target.closest('.editing'); if (!row) return;
      if (e.key === 'Enter') { e.preventDefault(); commitLayer(row); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); state.layerEdit = null; renderLayers(); }
    });
    // 編集中の行の外に移ったら決定（色のダイアログを開いている間は決めない）
    $('layerList').addEventListener('focusout', (e) => {
      const row = e.target.closest('.editing'); if (!row) return;
      setTimeout(() => {
        if (!row.isConnected || row.contains(document.activeElement) || state.layerEdit !== row.dataset.lrow) return;
        if (document.activeElement === document.body && e.target.classList.contains('lay-col')) return;
        commitLayer(row);
      }, 0);
    });
    // シェイプの編集
    // 工具経路の一覧
    const toggleSplit = (k) => { if (state.splits.has(k)) state.splits.delete(k); else state.splits.add(k); renderToolpaths(); renderFiles(); };
    // ファイル名（一覧の分割帯・保存ダイアログ）
    for (const id of ['tpList', 'fileList']) {
      $(id).addEventListener('input', onFileNameInput);
      $(id).addEventListener('change', (e) => {
        const el = e.target.closest('.fname-in');
        if (!el) return;
        state.fileNames[el.dataset.anchor] = cleanName(el.value); // 「.sbp」や使えない文字を整える
        renderToolpaths(); renderFiles();
      });
      $(id).addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.closest('.fname-in')) e.target.blur(); });
    }
    $('filesByTool').addEventListener('click', () => {
      // 工具が変わるところでファイルを分ける（一覧の順、加工しない工具経路は見ない）
      state.splits = new Set();
      const keys = state.order.filter(k => state.tpOn[k] && opOf(k).type !== 'skip');
      for (let i = 0; i + 1 < keys.length; i++) if (opOf(keys[i]).toolId !== opOf(keys[i + 1]).toolId) state.splits.add(state.order[state.order.indexOf(keys[i + 1]) - 1]);
      renderToolpaths(); renderFiles();
    });
    $('filesMerge').addEventListener('click', () => { state.splits = new Set(); renderToolpaths(); renderFiles(); });
    $('outName').addEventListener('input', () => { renderFiles(); renderToolpaths(); });
    let tpClick = null; // 一覧の行の直前のクリック（ダブルクリックの判定用）
    $('tpList').addEventListener('click', (e) => {
      const del = e.target.closest('.tp-del');
      if (del) { deleteToolpath(del.dataset.deltp); return; }
      const gap = e.target.closest('.tp-gap');
      if (gap) {
        // 分割していない所はどこをクリックしても分割、分割帯は − ボタンだけで分割をやめる（名前の欄は入力）
        if (!gap.classList.contains('split') || e.target.closest('.gap-btn')) toggleSplit(gap.dataset.after);
        return;
      }
      if (e.target.closest('.tp-file-top')) return;
      const row = e.target.closest('.tp-row'); if (!row) return;
      const k = row.dataset.key;
      // ダブルクリック: 1 回目のクリックで一覧を描き直すので行の要素が入れ替わり、ブラウザの dblclick が来ない。
      // 同じ行を続けてクリックしたら（0.45 秒以内）ここで編集欄を開く
      const now = Date.now(), prev = tpClick;
      tpClick = { k, t: now };
      if (!e.target.matches('[data-tpon]') && prev && prev.k === k && now - prev.t < 450) { tpClick = null; state.selTp = k; openEditor(k); return; }
      if (e.target.matches('[data-tpon]')) { state.tpOn[k] = e.target.checked; }
      else if (state.sel.size) { state.sel.clear(); renderShapeInfo(); }
      state.selTp = k;
      if (state.editKey && state.editKey !== k) state.editKey = null; // 別の工具経路を選んだら編集欄を閉じる（ダブルクリックで開く）
      renderToolpaths(); renderEditor();
      if (e.target.matches('[data-tpon]')) compute(); else drawPreview();
    });
    $('tpList').addEventListener('dblclick', (e) => {
      if (e.target.closest('.tp-del, .tp-gap, .tp-file-top, [data-tpon], input, select, button')) return;
      const row = e.target.closest('.tp-row'); if (!row) return;
      state.selTp = row.dataset.key; openEditor(row.dataset.key);
    });
    $('editClose').addEventListener('click', () => openEditor(null));
    const move = (d) => {
      const i = state.order.indexOf(state.selTp), j = i + d;
      if (i < 0 || j < 0 || j >= state.order.length) return;
      [state.order[i], state.order[j]] = [state.order[j], state.order[i]];
      state.manualOrder = true;
      renderToolpaths(); compute();
    };
    $('tpUp').addEventListener('click', () => move(-1));
    $('tpDown').addEventListener('click', () => move(1));
    $('opIcons').addEventListener('click', (e) => {
      const b = e.target.closest('[data-op]'); if (!b) return;
      const type = b.dataset.op;
      if (selItems().length) {
        // 選択したシェイプを、この種類の個別の工具経路にする
        const k = makeCustom(type);
        if (k) { state.selTp = k; state.editKey = k; } // 作った工具経路の編集欄を開く
        editChanged();
        return;
      }
      if (!state.selTp || !opOf(state.selTp)) { setStatus(t('ops.needSel')); return; }
      setOpType(opOf(state.selTp), type); afterOpChange();
    });
    $('tpDel').addEventListener('click', () => deleteToolpath(state.selTp));
    $('tpList').addEventListener('keydown', (e) => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && e.target.closest('.tp-row') && !e.target.closest('input,select')) { e.preventDefault(); deleteToolpath(e.target.closest('.tp-row').dataset.key); }
      else if (e.key === 'Enter' && e.target.matches('.tp-row')) { e.preventDefault(); state.selTp = e.target.dataset.key; openEditor(e.target.dataset.key); }
    });
    const ed = $('editor');
    ['click', 'change', 'input'].forEach(tp => ed.addEventListener(tp, onEditorEvent));
    const tf = $('toolForm');
    ['change', 'input'].forEach(tp => tf.addEventListener(tp, onToolEvent));
    const newToolNo = () => Math.max(0, ...tools().map(x => x.toolNo || 0)) + 1;
    $('toolList').addEventListener('click', (e) => { const li = e.target.closest('li[data-id]'); if (!li) return; state.toolSel = li.dataset.id; renderTools(); });
    $('toolList').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { const li = e.target.closest('li[data-id]'); if (li) { e.preventDefault(); state.toolSel = li.dataset.id; renderTools(); } } });
    $('addTool').addEventListener('click', () => {
      const tl = normTool({ id: 't' + Date.now().toString(36), toolNo: newToolNo(), name: t('tool.newName'), type: 'flat', diameter: 6, flutes: 2, rpm: 18000, feed: 50, plunge: 12, passDepth: 6, stepover: 40, clearStepover: 40 });
      tools().push(tl); state.toolSel = tl.id;
      saveStore(); renderTools(); renderEditor();
    });
    $('copyTool').addEventListener('click', () => {
      const src = tools().find(x => x.id === state.toolSel); if (!src) return;
      const tl = normTool(Object.assign({}, src, { id: 't' + Date.now().toString(36), toolNo: newToolNo(), name: src.name + ' ' + t('tool.copySuffix') }));
      tools().push(tl); state.toolSel = tl.id;
      saveStore(); renderTools(); renderEditor();
    });
    $('toolDel').addEventListener('click', () => {
      const tl = tools().find(x => x.id === state.toolSel);
      if (!tl || usedTools().has(tl.id) || tools().length < 2) return;
      if (!confirm(t('tool.delConfirm', { name: tl.name }))) return;
      state.cfg.tools = tools().filter(x => x !== tl); state.toolSel = null;
      saveStore(); renderTools(); renderAll(); compute();
    });
    $('resetTools').addEventListener('click', () => {
      if (!confirm(t('tool.resetConfirm'))) return;
      state.cfg.tools = DEFAULT_TOOLS.map(normTool);
      saveStore(); renderTools(); renderAll(); compute();
    });
    $('download').addEventListener('click', download);
    $('saveProject').addEventListener('click', saveProject);
    $('saveSettings').addEventListener('click', () => saveText('shopbot-sbp-settings.json', JSON.stringify(state.cfg, null, 2)));
    $('loadSettings').addEventListener('change', async (e) => {
      const f = e.target.files[0]; e.target.value = '';
      if (!f) return;
      try { mergeCfg(JSON.parse(await f.text())); saveStore(); fillForm(); editChanged(); }
      catch (err) { alert(t('save.bad')); }
    });
    $('resetAll').addEventListener('click', () => {
      if (!confirm(t('save.resetConfirm'))) return;
      state.cfg = DEFAULT_CFG(); saveStore(); fillForm(); buildShapes(); state.fitNext = 'material'; editChanged();
    });
    // ビス穴
    $('screwD').addEventListener('input', () => { const v = num($('screwD').value, NaN); if (!(v > 0)) return; state.cfg.screw.d = v; screwsChanged(); });
    $('screwMode').addEventListener('click', () => setScrewMode(!state.screwMode));
    $('screwTool').addEventListener('click', () => setScrewMode(!state.screwMode));
    $('screwClear').addEventListener('click', () => {
      if (!state.cfg.screws.length || !confirm(t('screw.clearConfirm'))) return;
      pushUndo(); state.cfg.screws = []; for (const id of [...state.sel]) if (id.startsWith('S:')) state.sel.delete(id);
      screwsChanged();
    });
    // コーナーの逃げ
    const filletIn = (e) => {
      const f = state.cfg.fillet, el = e.target;
      if (el.id === 'filletD') { const v = parseLen(el.value, f.unit === 'mm' ? 'mm' : 'in'); el.classList.toggle('bad', !(v > 0)); if (!(v > 0)) return; f.d = v; }
      else if (el.id === 'filletUnit') { f.unit = el.value; $('filletD').value = fmtLen(f.d, f.unit); $('filletD').classList.remove('bad'); }
      else if (el.id === 'filletType') f.type = el.value;
      else if (el.id === 'filletSide') f.side = el.value;
      else if (el.id === 'filletDir') f.dir = el.value;
      $('filletDirRow').hidden = f.type !== 'tbone';
      if (el.id === 'filletSide') { state.filCache = null; drawPreview(); }
      saveStore();
    };
    for (const id of ['filletType', 'filletD', 'filletUnit', 'filletSide', 'filletDir']) $(id).addEventListener(id === 'filletD' ? 'input' : 'change', filletIn);
    $('filletD').addEventListener('change', () => { const f = state.cfg.fillet; $('filletD').value = fmtLen(f.d, f.unit === 'mm' ? 'mm' : 'in'); $('filletD').classList.remove('bad'); }); // 入力を終えたら整えて表示
    $('filletApply').addEventListener('click', applyFillet);
    $('filletMode').addEventListener('click', () => setFilletMode(!state.filletMode));
    $('filletTool').addEventListener('click', () => setFilletMode(!state.filletMode));
    const tabIn = (e) => {
      const v = num(e.target.value, NaN); if (!(v > 0)) return;
      state.cfg.tab[e.target.id === 'tabW' ? 'w' : 'h'] = v;
      saveStore(); compute();
    };
    $('tabW').addEventListener('input', tabIn); $('tabH').addEventListener('input', tabIn);
    $('tabMode').addEventListener('click', () => setTabMode(!state.tabMode));
    $('tabTool').addEventListener('click', () => setTabMode(!state.tabMode));
    $('tabClear').addEventListener('click', () => {
      if (!Object.keys(state.edit.tabs).length || !confirm(t('tab.clearConfirm'))) return;
      pushUndo(); state.edit.tabs = {}; editChanged();
    });
    // キーボード: Delete で削除、Ctrl+Z で元に戻す、Ctrl+A で全選択、Esc で解除、矢印キーで 1 mm（Shift で 10 mm）移動
    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S') && typing(document.activeElement)) { e.preventDefault(); document.activeElement.blur(); saveProject(); return; }
      if (document.querySelector('dialog[open]') || typing(document.activeElement)) return;
      const mod = e.ctrlKey || e.metaKey;
      if (e.key === 'Delete' || e.key === 'Backspace') { if (state.sel.size) { e.preventDefault(); deleteSelection(); } }
      else if (mod && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); undo(); }
      else if (mod && (e.key === 'a' || e.key === 'A')) { e.preventDefault(); selectAll(); }
      else if (mod && (e.key === 's' || e.key === 'S')) { e.preventDefault(); saveProject(); }
      else if (e.key === 'Escape') { if (state.tabMode) setTabMode(false); else if (state.filletMode) setFilletMode(false); else if (state.screwMode) setScrewMode(false); else if (state.sel.size) { state.sel.clear(); selectionChanged(); } else if (state.editKey) openEditor(null); }
      else if (state.sel.size && e.key.startsWith('Arrow')) {
        e.preventDefault();
        const st = e.shiftKey ? 10 : 1;
        moveSelection(e.key === 'ArrowLeft' ? -st : e.key === 'ArrowRight' ? st : 0, e.key === 'ArrowDown' ? -st : e.key === 'ArrowUp' ? st : 0);
      }
    });
    document.querySelectorAll('.lang').forEach(b => b.addEventListener('click', () => setLanguage(b.dataset.lang)));
    document.querySelectorAll('.theme').forEach(b => b.addEventListener('click', () => setTheme(b.dataset.themeOpt)));
    try { window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => drawPreview()); } catch (e) { /* 古いブラウザ */ }
    bindPreview();
    bindForm();
    bindDialogs();
    document.querySelectorAll('.viewtab').forEach(b => b.addEventListener('click', () => setViewMode(b.dataset.view)));
    document.querySelectorAll('[data-v3]').forEach(b => b.addEventListener('click', () => window.LVIEW3D.setView(b.dataset.v3)));
    for (const id of ['simMode', 'simScale', 'simRes']) $(id).addEventListener('change', (e) => {
      const v = e.target.value;
      state.cfg.view[id] = id === 'simScale' ? +v : v;
      saveStore(); renderSimTools(); renderSimInfo(); schedule3d();
    });
    $('simUpto').addEventListener('change', (e) => { state.simUpto = e.target.value; renderSimInfo(); schedule3d(); });
  }

  // ---------------- 表示テーマ ----------------
  const THEME_KEY = 'tbox-sbp-theme';
  function currentTheme() {
    try { const v = localStorage.getItem(THEME_KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch (e) { return 'auto'; }
  }
  function renderThemeButtons() {
    const cur = currentTheme();
    document.querySelectorAll('.theme').forEach(b => { const on = b.dataset.themeOpt === cur; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  }
  function setTheme(v) {
    try { if (v === 'auto') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, v); } catch (e) { /* 無視 */ }
    if (v === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = v;
    renderThemeButtons();
    drawPreview();
  }

  // ---------------- 表示言語 ----------------
  function renderLangButtons() {
    document.querySelectorAll('.lang').forEach(b => { const on = b.dataset.lang === I.lang; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); });
  }
  function applyOpTitles() {
    document.querySelectorAll('#opIcons [data-op]').forEach(b => { const s = t('op.' + b.dataset.op) + ' — ' + t('ops.iconTip'); b.title = s; b.setAttribute('aria-label', t('op.' + b.dataset.op)); });
    document.querySelectorAll('.ibtn[title]').forEach(b => { if (!b.getAttribute('aria-label')) b.setAttribute('aria-label', b.title); });
  }
  function setLanguage(l) {
    if (l === I.lang) return;
    I.setLang(l);
    renderLangButtons();
    applyOpTitles();
    renderPresets();
    setScrewMode(state.screwMode);
    setFilletMode(state.filletMode);
    setTabMode(state.tabMode);
    $('exportMsg').textContent = '';
    for (const lay of state.layers) if (lay.rawName === NOLAYER) lay.label = layerLabel(NOLAYER);
    renderAll(); compute();
  }

  loadStore();
  I.apply();
  applyOpTitles();
  renderLangButtons();
  renderThemeButtons();
  fillForm();
  bind();
  syncOrder();
  setScrewMode(false);
  renderAll();
  compute();
})();
