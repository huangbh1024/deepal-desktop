'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const acorn = require('../tools/node_modules/acorn');

const modules = new Map();
function functions(file) {
  if (modules.has(file)) return modules.get(file);
  const source = fs.readFileSync(path.resolve(__dirname, '../app/assets/www', file), 'utf8');
  const map = new Map();
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'FunctionDeclaration') map.set(node.id.name, source.slice(node.start, node.end));
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') walk(value);
    }
  }
  walk(acorn.parse(source, { ecmaVersion: 'latest' }));
  modules.set(file, map);
  return map;
}
function run(file, names, context) {
  if (!vm.isContext(context)) vm.createContext(context);
  vm.runInContext(names.map(name => {
    assert.ok(functions(file).has(name), `生产函数必须存在：${name}`);
    return functions(file).get(name);
  }).join('\n'), context, { filename: file });
  return context;
}
function node() {
  const classes = new Set(), events = new Map();
  const el = {
    children: [], style: { setProperty(key, value) { this[key] = value; } }, dataset: {}, isConnected: false, parentNode: null,
    classList: {
      add: (...values) => values.forEach(value => classes.add(value)),
      remove: (...values) => values.forEach(value => classes.delete(value)),
      contains: value => classes.has(value),
      toggle(value, enabled) {
        if (enabled === undefined) enabled = !classes.has(value);
        if (enabled) classes.add(value); else classes.delete(value);
      }
    },
    appendChild(child) { el.children.push(child); child.parentNode = el; return child; },
    append(child) { return el.appendChild(child); },
    removeChild(child) { el.children.splice(el.children.indexOf(child), 1); },
    addEventListener(type, fn) { events.set(type, fn); },
    removeEventListener(type, fn) { if (events.get(type) === fn) events.delete(type); },
    emit(type, extra = {}) { events.get(type)?.({ type, preventDefault() {}, stopPropagation() {}, ...extra }); },
    setAttribute() {}, removeAttribute() {}, getAttribute() { return null; },
    contains(child) { return child === el || el.children.some(item => item.contains ? item.contains(child) : item === child); },
    querySelector() { return null; }, querySelectorAll() { return []; },
    getBoundingClientRect: () => ({ left: 50, top: 50, right: 450, bottom: 350, width: 400, height: 300 })
  };
  Object.defineProperty(el, 'textContent', {
    get: () => el.text || '',
    set(value) { el.text = value; el.children = []; }
  });
  return el;
}

test('会话索引零不会高亮或切换本地首曲的播放状态，显式点击会转本地', () => {
  const commands = [];
  let toggles = 0;
  const c = run('js/music.js', ['applyMedia', 'playAt', 'current', 'loadTracks'], {
    state: { tracks: [{ title: '本地首曲', artist: '本地歌手' }], index: 0, source: 'local' },
    render() {}, syncSoon() {}, useMock: () => false, togglePlay() { toggles++; },
    invokeArg: (...args) => commands.push(args), parseJSON: v => v, num: (v, d) => typeof v === 'number' ? v : d,
    invoke: () => [{ title: '本地首曲', artist: '本地歌手' }]
  });
  c.applyMedia({ source: 'session', index: 0, title: '第三方歌曲', playing: false });
  assert.equal(c.state.index, -1);
  assert.equal(c.current(), null);
  c.loadTracks();
  assert.equal(c.state.title, '第三方歌曲');
  c.playAt(0);
  assert.deepEqual(commands, [['playIndex', 0]]);
  assert.equal(toggles, 0);
  assert.equal(c.state.source, 'local');
  c.playAt(0);
  assert.equal(toggles, 1);
});

test('会话专辑随快照更新，不可用会话清空旧专辑，缺省增量字段仍保留', () => {
  const c = run('js/music.js', ['applyMedia'], {
    state: { source: 'local', index: 0, album: 'Music' }, render() {}, useMock: () => false
  });
  c.applyMedia({ source: 'session', index: -1, album: '第三方专辑', playing: false });
  assert.equal(c.state.album, '第三方专辑');
  c.applyMedia({ source: 'session', pos: 2000 });
  assert.equal(c.state.album, '第三方专辑', '未提供专辑的增量快照不应清空专辑');
  c.applyMedia({
    source: 'session', index: -1, unavailable: true, title: '', artist: '', album: '', art: '',
    playing: false, pos: 0, dur: 0
  });
  assert.equal(c.state.album, '', '不可用会话必须清空本地或旧会话专辑');
  assert.equal(c.state.title, '');
  assert.equal(c.state.artist, '');
  assert.equal(c.state.art, '');
  assert.equal(c.state.pos, 0);
  assert.equal(c.state.dur, 0);
});

test('音乐扫描等待请求代次完成才刷新，旧回调与扫描中状态不能报完成', () => {
  const timers = new Map(), toasts = [];
  let refreshes = 0, sequence = 0;
  let nativeState = { generation: 7, completedGeneration: 6, scanning: true, count: 2 };
  const c = run('js/music.js', ['parseJSON', 'requestMediaScan', 'applyScanState', 'updateScanUi'], {
    state: { tracks: [{}, {}] }, dom: { rescan: node() }, scanRequest: 0, scanCompleted: 6,
    scanBusy: false, scanTimer: null, useMock: () => false,
    invoke: name => name === 'rescanMedia' ? 7 : nativeState,
    setInterval(fn) { timers.set(++sequence, fn); return sequence; }, clearInterval(id) { timers.delete(id); },
    loadTracks() { refreshes++; c.state.tracks = [{}, {}, {}]; }, poll() {},
    window: { Launcher: { toast: value => toasts.push(value) } }
  });
  assert.equal(c.requestMediaScan(), 7);
  assert.equal(refreshes, 0);
  assert.equal(toasts.length, 0);
  assert.equal(c.dom.rescan.disabled, true);
  c.applyScanState({ generation: 6, completedGeneration: 6, scanning: false });
  assert.equal(refreshes, 0);
  assert.equal(c.dom.rescan.disabled, true);
  nativeState = { generation: 7, completedGeneration: 7, scanning: false, count: 3 };
  [...timers.values()][0]();
  assert.equal(refreshes, 1);
  assert.match(toasts[0], /3 首/);
  assert.equal(c.dom.rescan.disabled, false);
  assert.equal(timers.size, 0);
  c.applyScanState(nativeState);
  assert.equal(refreshes, 1);
});

test('批量创建两张未挂载照片卡保留全部监听，旧树销毁立即注销闭包', () => {
  const c = run('js/widgets.js', ['widgetEntryGone', 'disposeWidgetTree', 'buildPhotoCard'], {
    window: { Android: { getCardPhoto: () => '' } }, document: { createElement: () => node() }, mk: () => node(),
    setTimeout() {}, clearTimeout() {}, appListListeners: []
  });
  const first = c.buildPhotoCard(), second = c.buildPhotoCard();
  assert.equal(c.window.__photoCardListeners.length, 2);
  first.isConnected = second.isConnected = true;
  c.window.onCardPhotoUpdated('data:image/png;base64,AAAA');
  assert.equal(first.children[0].children.length, 1);
  assert.equal(second.children[0].children.length, 1);
  const tree = node(); tree.append(first); tree.append(second);
  let closed = 0;
  c.window.__cardPopupClosers = [{ el: tree, dispose() { closed++; } }];
  c.disposeWidgetTree(tree);
  assert.equal(c.window.__photoCardListeners.length, 0);
  assert.equal(c.window.__cardPopupClosers.length, 0);
  assert.equal(closed, 1);
});

test('尚未挂载的宠物及应用监听不被判作死亡，已挂载旧卡离树才清理', () => {
  const c = run('js/widgets.js', ['widgetEntryGone', 'disposeWidgetTree'], { window: {}, appListListeners: [] });
  const elements = [node(), node(), node()];
  const entries = elements.map(el => ({ el }));
  entries.forEach(entry => assert.equal(c.widgetEntryGone(entry), false));
  elements.forEach(el => { el.isConnected = true; });
  entries.forEach(entry => assert.equal(c.widgetEntryGone(entry), false));
  elements[0].isConnected = false;
  assert.equal(c.widgetEntryGone(entries[0]), true);
  const tree = node(); elements.forEach(el => tree.append(el));
  let videosStopped = 0;
  c.window.__petMediaListeners = [entries[1]];
  c.window.__petVisListeners = [{ el: elements[1], cleanup() { videosStopped++; } }];
  c.appListListeners.push(Object.assign(() => true, { el: elements[2] }));
  c.disposeWidgetTree(tree);
  assert.equal(videosStopped, 1);
  assert.equal(c.window.__petMediaListeners.length, 0);
  assert.equal(c.appListListeners.length, 0);
});

test('实际宠物与应用构造器连续创建时保留两张卡的视频与刷新监听', () => {
  let stoppedVideos = 0, badges = 0;
  const make = () => {
    const el = node();
    el.play = () => Promise.resolve();
    el.pause = () => { stoppedVideos++; };
    el.load = () => {};
    return el;
  };
  const c = run('js/widgets.js', ['widgetEntryGone', 'buildFlynnPetCard', 'buildAppCard'], {
    window: { SYS: { platform: () => ({ sdk: 30, isEmulator: false }) } },
    document: { createElement: make, createElementNS: make, createDocumentFragment: node, addEventListener() {}, body: node() },
    mk: make, S: (key, value) => value, SYS: () => ({}), dateText: () => '12月3日', pad: value => String(value),
    requestAnimationFrame() {}, cancelAnimationFrame() {}, setInterval() { return 1; }, clearInterval() {},
    setTimeout() {}, clearTimeout() {}, SVG: {}, APPS: [], appListListeners: [],
    badge() { badges++; return node(); }
  });
  const firstPet = c.buildFlynnPetCard(), secondPet = c.buildFlynnPetCard();
  assert.equal(c.window.__petMediaListeners.length, 2);
  assert.equal(c.window.__petVisListeners.length, 2);
  assert.equal(stoppedVideos, 0, '第二张尚未挂载时不能销毁第一张的有效视频');
  firstPet.isConnected = secondPet.isConnected = true;
  c.window.onPetMediaUpdated({ kind: 'image', url: 'data:image/png;base64,AAAA' });
  assert.equal(stoppedVideos, 2);
  assert.equal(firstPet.children[1].children[0].src, 'data:image/png;base64,AAAA');
  assert.equal(secondPet.children[1].children[0].src, 'data:image/png;base64,AAAA');
  const firstApp = c.buildAppCard(600, 400).el, secondApp = c.buildAppCard(600, 400).el;
  assert.equal(c.appListListeners.length, 2);
  firstApp.isConnected = secondApp.isConnected = true;
  c.APPS = [{ pkg: 'com.example', name: '示例应用' }];
  c.appListListeners.forEach(listener => assert.equal(listener(), true));
  assert.equal(badges, 2);
});

test('分屏注销立即移除文档监听、ResizeObserver与全局旧闭包，重复注销幂等', () => {
  const d = node(), events = [];
  const reset = () => {}, builder = () => {}, ambient = () => {}, drag = () => events.push('取消原生拖动');
  d.__standaloneCardBuilder = builder; d.__ambientMusicToggle = ambient; d.__nativeCardDrag = drag;
  d.__widgetDisposers = [() => events.push('释放手势监听')];
  const c = run('js/widgets.js', ['disposeSplit'], {
    d, splitDisposed: false, splitResizeObserver: { disconnect: () => events.push('断开尺寸观察') },
    resetAll: reset, closeCardMenu: () => events.push('关闭弹层'), onDocPointerDown() {},
    document: { removeEventListener: type => events.push('移除' + type) },
    window: { __splitReset: reset, __buildStandaloneCard: builder, __toggleAmbientMusic: ambient,
      onNativeCardDrag: drag, __cardPopupClosers: [{ el: d }] }
  });
  c.disposeSplit();
  assert.deepEqual(events, ['关闭弹层', '移除pointerdown', '释放手势监听', '断开尺寸观察', '取消原生拖动']);
  assert.equal(c.window.__cardPopupClosers.length, 0);
  assert.equal(c.window.__buildStandaloneCard, null);
  assert.equal(c.window.__toggleAmbientMusic, null);
  assert.equal(c.window.onNativeCardDrag, null);
  c.disposeSplit();
  assert.equal(events.length, 5);
});

test('音乐进度拖动被系统取消时回退预览，不向原生提交跳转', () => {
  const seeks = [], pointer = node(), progress = node();
  const c = run('js/music.js', ['onDown', 'onMove', 'onUp', 'endDrag', 'bindDrag'], {
    state: { dur: 120000, pos: 10000 }, dragging: false, dragPos: 0, dragPointerId: null,
    dom: { prog: progress }, window: pointer, pctFrom: e => e.clientX / 100,
    mark: (el, key, enabled) => el.classList.toggle(key, enabled),
    renderProgress() {}, invokeArg: (...args) => seeks.push(args)
  });
  pointer.PointerEvent = function () {};
  c.bindDrag();
  progress.emit('pointerdown', { pointerId: 1, clientX: 50, button: 0 });
  pointer.emit('pointermove', { pointerId: 1, clientX: 80 });
  pointer.emit('pointercancel', { pointerId: 1 });
  assert.equal(c.dragging, false);
  assert.equal(c.state.pos, 10000);
  assert.equal(seeks.length, 0);
  assert.equal(progress.classList.contains('on'), false);
});

test('音乐进度拖动只由起始指针控制，第二根手指不能改写或提交进度', () => {
  const seeks = [], pointer = node(), progress = node();
  const c = run('js/music.js', ['onDown', 'onMove', 'onUp', 'endDrag', 'bindDrag'], {
    state: { dur: 120000, pos: 10000 }, dragging: false, dragPos: 0, dragPointerId: null,
    dom: { prog: progress }, window: pointer, pctFrom: e => e.clientX / 100,
    mark: (el, key, enabled) => el.classList.toggle(key, enabled),
    renderProgress() {}, invokeArg: (...args) => seeks.push(args)
  });
  pointer.PointerEvent = function () {};
  c.bindDrag();
  progress.emit('pointerdown', { pointerId: 1, clientX: 50, button: 0 });
  progress.emit('pointerdown', { pointerId: 2, clientX: 90, button: 0 });
  pointer.emit('pointermove', { pointerId: 2, clientX: 95 });
  pointer.emit('pointerup', { pointerId: 2 });
  assert.equal(c.dragging, true);
  assert.equal(c.dragPos, 60000);
  assert.equal(seeks.length, 0);
  pointer.emit('pointermove', { pointerId: 1, clientX: 75 });
  pointer.emit('pointerup', { pointerId: 1 });
  assert.deepEqual(seeks, [['seek', 90000]]);
  assert.equal(c.dragging, false);
});

function embeddedPageContext() {
  const page = node(), otherPage = node(), pane = node(), viewport = node(), calls = [];
  page.classList.add('page', 'is-active'); otherPage.classList.add('page');
  pane.isConnected = true;
  let paneRect = { left: 100, top: 100, right: 500, bottom: 600, width: 400, height: 500 };
  let viewportRect = { left: 50, top: 50, right: 900, bottom: 650, width: 850, height: 600 };
  pane.getBoundingClientRect = () => paneRect;
  viewport.getBoundingClientRect = () => viewportRect;
  pane.closest = selector => selector === '.split-viewport' ? viewport : selector === '.page' ? page : selector === '.pane' ? pane : null;
  const bridge = {
    resizeEmbedded: (...args) => calls.push(['尺寸', ...args]),
    setEmbeddedVisible: (...args) => calls.push(['可见', ...args])
  };
  const c = run('js/embedded.js', ['getClipBounds', 'syncOne', 'applyVisibility', 'syncBounds'], {
    slots: { 'pane-2': { id: 'pane-2', target: pane, lastVisible: true } },
    dragMaskCount: 0, innerWidth: 1000, innerHeight: 700, Android: bridge, window: { Android: bridge },
    syncOverlayTouchState() {}, syncTouchExclusions() {}, removeCover() {}, showCover() {}
  });
  run('js/launcher.js', ['syncDots'], c);
  c.pages = [page, otherPage]; c.activeIndex = 0; c.dots = node();
  c.window.EmbeddedPane = { syncBounds: c.syncBounds };
  return { c, pane, calls, setPaneRect: value => { paneRect = value; }, setViewportRect: value => { viewportRect = value; } };
}

test('桌面切页通过实际同步链隐藏旧页原生窗格，切回恢复且不关闭应用', () => {
  const h = embeddedPageContext();
  h.c.syncDots();
  assert.equal(h.calls.filter(call => call[0] === '尺寸').length, 1);
  h.c.activeIndex = 1; h.c.syncDots();
  assert.deepEqual(h.calls.at(-1), ['可见', 'pane-2', false]);
  assert.equal(h.pane.classList.contains('is-embedded-live'), false);
  h.c.activeIndex = 0; h.c.syncDots();
  assert.deepEqual(h.calls.at(-1), ['可见', 'pane-2', true]);
  assert.equal(h.pane.classList.contains('is-embedded-live'), true);
});

test('原生窗格裁剪同时受屏幕与分屏视口约束，横向或纵向离屏不能提交可见尺寸', () => {
  for (const vertical of [false, true]) {
    const h = embeddedPageContext();
    h.setViewportRect(vertical
      ? { left: 50, top: -800, right: 900, bottom: -100, width: 850, height: 700 }
      : { left: -1200, top: 50, right: -200, bottom: 650, width: 1000, height: 600 });
    h.setPaneRect(vertical
      ? { left: 100, top: -700, right: 500, bottom: -200, width: 400, height: 500 }
      : { left: -1100, top: 100, right: -700, bottom: 600, width: 400, height: 500 });
    h.c.syncBounds();
    assert.deepEqual(h.calls, [['可见', 'pane-2', false]]);
  }
});
