'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const acorn = require('../tools/node_modules/acorn');

function functionsFrom(relativePath) {
  const file = path.resolve(__dirname, relativePath);
  const source = fs.readFileSync(file, 'utf8');
  const result = new Map();
  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'FunctionDeclaration') result.set(node.id.name, source.slice(node.start, node.end));
    Object.values(node).forEach(value => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') walk(value);
    });
  }
  walk(acorn.parse(source, { ecmaVersion: 'latest' }));
  return result;
}

const widgets = functionsFrom('../app/assets/www/js/widgets.js');
const embedded = functionsFrom('../app/assets/www/js/embedded.js');

function element(...classes) {
  const values = new Set(classes);
  const listeners = new Map();
  const node = {
    style: {},
    classList: {
      contains: value => values.has(value),
      add: value => values.add(value),
      remove: value => values.delete(value)
    },
    isConnected: true,
    closest: () => null,
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(listener);
    },
    removeEventListener(type, listener) { listeners.get(type)?.delete(listener); },
    setPointerCapture() {},
    releasePointerCapture() {},
    emit(type, properties = {}) {
      const event = {
        type, target: node, pointerId: 1, clientX: 300,
        stopPropagation() {}, preventDefault() {}, ...properties
      };
      [...(listeners.get(type) || [])].forEach(listener => listener(event));
    },
    listeners
  };
  return node;
}

function setup(options = {}) {
  const two = !!options.two;
  const paneCount = two ? 2 : 3;
  const d = element('split');
  const track = element('split-track');
  const viewport = element('split-viewport');
  viewport.getBoundingClientRect = () => ({ width: two ? 616 : 932 });
  const panes = Array.from({ length: paneCount }, (_, i) => Object.assign(element('pane'), {
    clientWidth: 300, offsetLeft: i * 316,
    computedWidth: 300, computedTransform: 'matrix(1, 0, 0, 1, 0, 0)', boxSizing: 'border-box',
    borderLeftWidth: '1px', borderRightWidth: '1px', paddingLeft: '0px', paddingRight: '0px'
  }));
  const handles = Array.from({ length: paneCount - 1 }, () => element('split-handle'));
  handles.forEach((handle, i) => { handle.offsetLeft = 300 + i * 316; });
  track.querySelectorAll = () => handles;
  track.computedTransform = 'matrix(1, 0, 0, 1, 0, 0)';
  const document = element();
  const pager = { style: {} };
  document.getElementById = () => pager;
  const window = element();
  const frames = new Map();
  const timers = new Map();
  const visibility = [];
  const layouts = [];
  let time = 0;
  let sequence = 0;
  const context = {
    d, track, viewport, paneEls: panes, handleEls: [], document, window,
    spans: Array(paneCount).fill(1), viewportOffset: 0, paneCount, gap: 16, unitW: 300, stepW: 316,
    innerW: two ? 616 : 932, two, threshold: 0.32, sensitivity: 1, snapEnabled: true,
    previewBaseW: null, previewBaseLeft: null, previewBaseHandleLeft: null,
    resizeGeneration: 0, resizeMaskHeld: false, resizeSettleRaf: 0, resizeSettleTimer: 0,
    resizeWarmTimer: 0, resizeTransitionEnd: null, resizeDragCancel: null,
    dragMaskCount: 0, pendingDragReleases: 0, restoreTimer: 0, settleTimer: 0,
    applyVisibility() { visibility.push({ time, count: context.dragMaskCount }); },
    applyLayout(reflow) { layouts.push({ time, reflow }); },
    saveState() {},
    getComputedStyle(node) {
      return {
        transform: node.computedTransform || 'none',
        width: `${node.computedWidth}px`, transitionDuration: '0.28s',
        boxSizing: node.boxSizing, borderLeftWidth: node.borderLeftWidth,
        borderRightWidth: node.borderRightWidth, paddingLeft: node.paddingLeft, paddingRight: node.paddingRight
      };
    },
    requestAnimationFrame(callback) { frames.set(++sequence, callback); return sequence; },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout(callback, delay) { timers.set(++sequence, { callback, at: time + delay }); return sequence; },
    clearTimeout(id) { timers.delete(id); }
  };
  vm.createContext(context);
  const widgetNames = [
    'splitTransformMatches', 'resizeGeometrySettled', 'cancelResizeSettle', 'releaseResizeMask',
    'watchResizeSettle', 'clearSnapPreview', 'spanToPx', 'clampTwoRatio', 'snapTwoRatio',
    'setTwoRatio', 'computeDrag', 'snapState', 'bindDragHandle'
  ];
  const sources = widgetNames.map(name => {
    assert.ok(widgets.has(name), `缺少分屏函数：${name}`);
    return widgets.get(name);
  });
  sources.push(embedded.get('finishDragMask'), embedded.get('setDragMask'));
  vm.runInContext(sources.join('\n'), context);
  window.EmbeddedPane = { setDragMask: context.setDragMask, finishDragMask: context.finishDragMask };
  context.bindDragHandle(handles[0], 0, false);
  if (handles[1]) context.bindDragHandle(handles[1], 1, false);
  return {
    context, d, track, panes, handles, window, frames, timers, visibility, layouts,
    down(index = 0) { handles[index].emit('pointerdown'); },
    up(index = 0, type = 'pointerup', clientX = 700) { handles[index].emit(type, { clientX }); },
    moving() {
      panes.forEach(pane => { pane.computedTransform = 'matrix(0.8, 0, 0, 1, 10, 0)'; });
    },
    settled() {
      panes.forEach((pane, i) => {
        pane.computedTransform = 'matrix(1, 0, 0, 1, 0, 0)';
        pane.computedWidth = context.spanToPx(context.spans[i]);
      });
      track.computedTransform = `matrix(1, 0, 0, 1, ${-context.viewportOffset * context.stepW}, 0)`;
    },
    transition(target = panes[0], propertyName = 'transform', type = 'transitionend') {
      track.emit(type, { target, propertyName });
    },
    frame() {
      time += 16;
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(callback => callback(time));
    },
    advance(milliseconds) {
      time += milliseconds;
      const due = [...timers].filter(([, timer]) => timer.at <= time);
      due.forEach(([id, timer]) => { timers.delete(id); timer.callback(); });
    }
  };
}

test('真实过渡结束当帧恢复，不再等待340毫秒遮罩计时', () => {
  const h = setup();
  h.down();
  assert.equal(h.context.dragMaskCount, 1);
  h.up();
  h.moving();
  h.transition();
  assert.equal(h.context.dragMaskCount, 1);
  h.settled();
  h.transition();
  assert.equal(h.context.dragMaskCount, 0);
  assert.equal(h.visibility.at(-1).time, 0);
  assert.equal(h.frames.size, 0);
  assert.equal(h.timers.size, 1, '只剩暖层计时器');
});

test('同手柄连续拖动沿用遮罩，旧事件和迟到帧不能释放新拖动', () => {
  const h = setup();
  h.down(); h.up(); h.moving();
  const oldFrame = [...h.frames.values()][0];
  const oldEvent = h.context.resizeTransitionEnd;
  h.down();
  assert.equal(h.context.dragMaskCount, 1);
  const activeGeneration = h.context.resizeGeneration;
  oldEvent({ target: h.panes[0], propertyName: 'transform' });
  oldFrame();
  assert.equal(h.context.resizeGeneration, activeGeneration);
  assert.equal(h.context.dragMaskCount, 1);
  h.up(); h.settled(); h.transition();
  assert.equal(h.context.dragMaskCount, 0);
});

test('跨手柄快拖共享遮罩和预览，新拖动不会被旧回调清空', () => {
  const h = setup();
  h.down(0); h.up(0); h.moving();
  const oldFrame = [...h.frames.values()][0];
  const oldTimer = h.timers.get(h.context.resizeSettleTimer).callback;
  h.down(1);
  const preview = h.context.previewBaseW;
  assert.equal(h.context.dragMaskCount, 1);
  oldTimer(); oldFrame();
  assert.equal(h.context.previewBaseW, preview);
  assert.equal(h.d.classList.contains('is-resizing'), true);
  h.up(1); h.settled();
  const currentFrame = h.context.resizeSettleRaf;
  oldFrame();
  assert.equal(h.context.resizeSettleRaf, currentFrame, '迟到帧不能清除新一轮帧标识');
  h.frame();
  assert.equal(h.context.dragMaskCount, 0);
});

test('缺少过渡事件时逐帧恢复，超时也不强制放开未落定几何', () => {
  const h = setup();
  h.down(); h.up(); h.moving();
  h.advance(1000);
  assert.equal(h.context.dragMaskCount, 1);
  h.frame();
  assert.equal(h.context.dragMaskCount, 1);
  h.settled(); h.frame();
  assert.equal(h.context.dragMaskCount, 0);
});

test('跨手柄接管仍在进行的拖动时先结束旧手势，始终只持有一把锁', () => {
  const h = setup();
  h.down(0);
  h.handles[0].emit('pointermove', { clientX: 700 });
  h.down(1);
  assert.equal(h.context.dragMaskCount, 1);
  assert.equal(h.d.classList.contains('is-resizing'), true);
  h.handles[0].emit('pointerup', { clientX: 700 });
  assert.equal(h.d.classList.contains('is-resizing'), true);
  h.up(1); h.settled(); h.transition();
  assert.equal(h.context.dragMaskCount, 0);
});

test('取消事件等真实终态再释放，重复完成不重复扣锁', () => {
  const h = setup();
  h.down(); h.up(0, 'pointercancel'); h.moving();
  h.transition(h.panes[0], 'transform', 'transitioncancel');
  assert.equal(h.context.dragMaskCount, 1);
  h.settled();
  h.transition(h.panes[0], 'transform', 'transitioncancel');
  assert.equal(h.context.dragMaskCount, 0);
  h.transition(); h.frame();
  assert.equal(h.context.dragMaskCount, 0);
});

test('pane已归零但track或宽度尚未落定时继续保持遮罩', () => {
  const h = setup();
  h.down(); h.up(); h.settled();
  h.track.computedTransform = 'matrix(1, 0, 0, 1, -100, 0)';
  h.transition();
  assert.equal(h.context.dragMaskCount, 1);
  h.settled(); h.panes[0].computedWidth -= 5;
  h.transition();
  assert.equal(h.context.dragMaskCount, 1);
  h.settled(); h.transition();
  assert.equal(h.context.dragMaskCount, 0);
});

test('非几何事件不能触发提前恢复', () => {
  const h = setup();
  h.down(); h.up(); h.settled();
  h.transition(h.panes[0], 'opacity');
  h.transition(element('子控件'), 'transform');
  assert.equal(h.context.dragMaskCount, 1);
  h.frame();
  assert.equal(h.context.dragMaskCount, 0);
});

test('无动画的分屏也在下一帧确认几何后释放', () => {
  const h = setup();
  const original = h.context.getComputedStyle;
  h.context.getComputedStyle = node => ({ ...original(node), transitionDuration: '0s' });
  h.down(); h.up(); h.settled(); h.frame();
  assert.equal(h.context.dragMaskCount, 0);
});

test('离树会取消落定监听并释放共享遮罩', () => {
  const h = setup();
  h.down(); h.up(); h.moving();
  h.d.isConnected = false;
  h.frame();
  assert.equal(h.context.dragMaskCount, 0);
  assert.equal(h.context.resizeTransitionEnd, null);
  assert.equal(h.frames.size, 0);
});

test('拖动中离树通过窗口结束事件清理，只释放一次遮罩', () => {
  const h = setup();
  h.down();
  h.d.isConnected = false;
  h.window.emit('pointerup');
  assert.equal(h.context.dragMaskCount, 0);
  assert.equal(h.context.resizeDragCancel, null);
  h.window.emit('pointercancel');
  assert.equal(h.context.dragMaskCount, 0);
});

test('track到达非零目标平移时允许恢复，暖层三维单位矩阵也有效', () => {
  const h = setup();
  h.down(); h.up();
  h.context.viewportOffset = 1;
  h.settled();
  h.panes[0].computedTransform = 'matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)';
  h.transition(h.track);
  assert.equal(h.context.dragMaskCount, 0);
});

test('分屏立即释放不影响其他卡片仍在等待的默认延迟', () => {
  const h = setup();
  h.down();
  h.context.setDragMask(true);
  h.context.setDragMask(false, 80);
  const restore = h.context.restoreTimer;
  assert.equal(h.context.dragMaskCount, 2);
  h.up(); h.settled(); h.transition();
  assert.equal(h.context.dragMaskCount, 1);
  assert.equal(h.context.pendingDragReleases, 1);
  assert.equal(h.context.restoreTimer, restore);
  h.advance(339);
  assert.equal(h.context.dragMaskCount, 1);
  h.advance(1);
  assert.equal(h.context.dragMaskCount, 0);
});

test('已排队释放的锁不能被立即释放接口重复消费', () => {
  const h = setup();
  h.context.setDragMask(true);
  h.context.setDragMask(false, 80);
  h.context.finishDragMask();
  assert.equal(h.context.dragMaskCount, 1);
  assert.equal(h.context.pendingDragReleases, 1);
  h.advance(340);
  assert.equal(h.context.dragMaskCount, 0);
});

test('双分屏左侧折叠为零时，按左右边框最低2像素恢复遮罩', () => {
  const h = setup({ two: true });
  h.down(); h.up(0, 'pointerup', -300);
  assert.deepEqual([...h.context.spans], [0, 2]);
  h.settled();
  h.panes[0].computedWidth = 2;
  h.frame();
  assert.equal(h.context.dragMaskCount, 0);
  assert.equal(h.frames.size, 0);
});

test('双分屏右侧折叠为零时也能恢复，重复终态事件不重复扣锁', () => {
  const h = setup({ two: true });
  h.down(); h.up();
  assert.deepEqual([...h.context.spans], [2, 0]);
  h.settled();
  h.panes[1].computedWidth = 2;
  h.transition();
  assert.equal(h.context.dragMaskCount, 0);
  h.frame(); h.transition();
  assert.equal(h.context.dragMaskCount, 0);
});

test('非零目标差2像素仍属于动画未完成，不能套用零宽修复提前释放', () => {
  const h = setup({ two: true });
  h.down(); h.up();
  h.settled();
  h.panes[1].computedWidth = 2;
  h.panes[0].computedWidth = 598;
  h.transition(); h.frame();
  assert.equal(h.context.dragMaskCount, 1);
  h.panes[0].computedWidth = 600;
  h.transition();
  assert.equal(h.context.dragMaskCount, 0);
});

test('content-box计算宽度只含内容，不把左右边框及内边距错误加到目标', () => {
  const h = setup({ two: true });
  h.context.spans = [0, 2];
  h.settled();
  Object.assign(h.panes[0], { boxSizing: 'content-box', paddingLeft: '3px', paddingRight: '5px', computedWidth: 0 });
  assert.equal(h.context.resizeGeometrySettled(), true);
  h.panes[0].computedWidth = 10;
  assert.equal(h.context.resizeGeometrySettled(), false);
  h.panes[0].computedWidth = 0;
  Object.assign(h.panes[1], { boxSizing: 'content-box', computedWidth: 600 });
  assert.equal(h.context.resizeGeometrySettled(), true);
  h.panes[1].computedWidth = 602;
  assert.equal(h.context.resizeGeometrySettled(), false);
});
