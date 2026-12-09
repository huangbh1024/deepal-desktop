/* engine.js — 场景布局引擎
   消费原 APK canvas layout JSON：AxisSpec{FIXED|PERCENT|FILL} + START/END/CENTER 锚点 + 容器主轴流式布局。
   修复：
   1) offsetStartPercent / offsetEndPercent 纳入 FILL 尺寸与 flow() 计算；
   2) flow() 扣除 gap 总间距，并在固定/百分比子项之和超出容器时等比收拢，杜绝三分屏卡片底部裁切与挤压重叠；
   3) depth > 0（嵌套在分屏窗格内的场景）改用百分比坐标输出，支持窗格实时拖拽缩放而不偏移裁切；
   4) 避免给 split-pane 叠加多余的整条模糊背景（由各窗格独立呈现卡片质感）。 */

(function () {
  'use strict';

  var DEBUG = !!window.FLYNN_DEBUG;

  /* ───────── 颜色：Android #AARRGGBB → CSS rgba() ───────── */
  function cssColor(c) {
    if (!c || typeof c !== 'string') return c;
    if (c.charAt(0) !== '#' || c.length !== 9) return c;
    var a = parseInt(c.substr(1, 2), 16) / 255;
    var r = parseInt(c.substr(3, 2), 16);
    var g = parseInt(c.substr(5, 2), 16);
    var b = parseInt(c.substr(7, 2), 16);
    if (a >= 0.999) return 'rgb(' + r + ',' + g + ',' + b + ')';
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a.toFixed(3) + ')';
  }
  window.cssColor = cssColor;

  /* ───────── 单轴求解（像素偏移 + 百分比偏移统一结算） ───────── */
  function axisOffsets(spec, parent) {
    if (!spec) return { os: 0, oe: 0 };
    var os = (+spec.offsetStartPx || 0) + (+spec.offsetStartPercent || 0) * parent;
    var oe = (+spec.offsetEndPx || 0) + (+spec.offsetEndPercent || 0) * parent;
    return { os: os, oe: oe };
  }

  function resolveAxis(spec, parent) {
    if (!spec) return { start: 0, size: parent };
    var off = axisOffsets(spec, parent);
    var os = off.os, oe = off.oe;
    var mode = spec.sizeMode || 'FILL';
    var size;
    if (mode === 'FIXED') size = +spec.sizePx || 0;
    else if (mode === 'PERCENT') size = (+spec.sizePercent || 0) * parent;
    else size = parent - os - oe;
    if (size < 0) size = 0;

    var minA = spec.minAnchor || 'START';
    var start;
    if (minA === 'END') start = parent - oe - size;
    else if (minA === 'CENTER') start = (parent - size) / 2 + (os - oe) / 2;
    else start = os;

    return { start: start, size: size };
  }

  /* ───────── 容器主轴流式：三趟 + 防挤压溢出等比收敛 ───────── */
  function flow(children, box, cl) {
    var V = !(cl && cl.mode === 'HORIZONTAL');
    var pl = (cl && cl.paddingLeft) || 0, pt = (cl && cl.paddingTop) || 0;
    var pr = (cl && cl.paddingRight) || 0, pb = (cl && cl.paddingBottom) || 0;
    var gap = (cl && cl.gapPx) || 0;

    var mainSize = Math.max(0, (V ? box.h : box.w) - (V ? pt + pb : pl + pr));
    var crossSize = Math.max(0, (V ? box.w : box.h) - (V ? pl + pr : pt + pb));
    var out = new Array(children.length);
    if (!children.length) return out;

    var meta = new Array(children.length);
    var fixedSum = 0, fillCount = 0, marginSum = 0, flowCount = 0;
    var endPinnedSum = 0, i, n, ax;

    for (i = 0; i < children.length; i++) {
      n = children[i];
      ax = (V ? n.vertical : n.horizontal) || {};
      var off = axisOffsets(ax, mainSize);
      var mode = ax.sizeMode || 'FILL';
      var endPinned = (ax.minAnchor === 'END') && mode !== 'FILL';
      var rawSize = 0;
      if (n.componentId === 'status-bar') rawSize = 18;
      else if (mode === 'FIXED') rawSize = Math.max(0, +ax.sizePx || 0);
      else if (mode === 'PERCENT') rawSize = Math.max(0, (+ax.sizePercent || 0) * mainSize);

      meta[i] = { ax: ax, os: off.os, oe: off.oe, mode: mode, endPinned: endPinned, size: rawSize };
      if (mode === 'FILL') {
        fillCount++;
        flowCount++;
        marginSum += off.os + off.oe;
      } else if (endPinned) {
        endPinnedSum += rawSize + off.os + off.oe;
      } else {
        flowCount++;
        fixedSum += rawSize;
        marginSum += off.os + off.oe;
      }
    }

    var totalGap = Math.max(0, flowCount - 1) * gap;
    var usedNoFill = fixedSum + marginSum + totalGap + endPinnedSum;

    // 当固定/百分比子项总和超出主轴空间时（如三分屏卡片 45px + 96% 或 105%），等比压缩防止底部控件被裁切或重叠
    var compress = 1;
    if (usedNoFill > mainSize && usedNoFill > 0) {
      compress = mainSize / usedNoFill;
      fixedSum *= compress;
      marginSum *= compress;
      endPinnedSum *= compress;
      totalGap *= compress;
    }

    var freeMain = Math.max(0, mainSize - fixedSum - marginSum - totalGap - endPinnedSum);
    var fillSize = fillCount ? freeMain / fillCount : 0;

    var cursor = 0;
    var endCursor = mainSize;
    for (i = 0; i < children.length; i++) {
      n = children[i];
      var m = meta[i];
      var os2 = m.os * compress;
      var oe2 = m.oe * compress;
      var mSize = m.mode === 'FILL' ? fillSize : m.size * compress;
      mSize = Math.max(0, mSize);

      var cAx = (V ? n.horizontal : n.vertical) || {};
      var c = resolveAxis(cAx, crossSize);
      var cOff = axisOffsets(cAx, crossSize);
      var noOffset = !cOff.os && !cOff.oe && (cAx.sizeMode !== 'FILL');
      if (noOffset && cl && cl.crossAlignment) {
        var al = cl.crossAlignment;
        if (al === 'CENTER') c.start = (crossSize - c.size) / 2;
        else if (al === 'END') c.start = crossSize - c.size;
        else c.start = 0;
      }

      var mStart;
      if (m.endPinned) {
        mStart = endCursor - oe2 - mSize;
        endCursor = mStart - os2;
      } else {
        mStart = cursor + os2;
        cursor = mStart + mSize + oe2 + gap * compress;
      }

      var x = (V ? c.start + pl : mStart + pl);
      var y = (V ? mStart + pt : c.start + pt);
      out[i] = { x: x, y: y, w: (V ? c.size : mSize), h: (V ? mSize : c.size) };
    }
    return out;
  }

  /* ───────── 无 containerLayout 的容器：子节点各自绝对定位 ───────── */
  function freeBoxes(children, box) {
    var out = [];
    for (var i = 0; i < children.length; i++) {
      var n = children[i];
      var h = resolveAxis(n.horizontal, box.w);
      var v = resolveAxis(n.vertical, box.h);
      out.push({ x: h.start, y: v.start, w: h.size, h: v.size });
    }
    return out;
  }

  /* ───────── 容器样式 ───────── */
  function applyContainer(el, cl) {
    if (!cl) return;
    if (cl.backgroundColor && cl.backgroundColor !== '#00000000') el.style.background = cssColor(cl.backgroundColor);
    if (cl.cornerRadiusPx) el.style.borderRadius = cl.cornerRadiusPx + 'px';
    if (cl.borderWidthPx) {
      el.style.border = cl.borderWidthPx + 'px solid ' + cssColor(cl.borderColor || 'rgba(255,255,255,.12)');
    }
  }

  function pctStr(v, total) {
    if (!total) return '0%';
    return (v / total * 100).toFixed(4) + '%';
  }

  /* ───────── 节点渲染 ───────── */
  function renderNode(node, box, depth, parentBox) {
    var el = document.createElement('div');
    el.className = 'node';
    if (depth > 0 && parentBox && parentBox.w > 0 && parentBox.h > 0) {
      el.style.left = pctStr(box.x, parentBox.w);
      el.style.top = pctStr(box.y, parentBox.h);
      el.style.width = pctStr(box.w, parentBox.w);
      el.style.height = pctStr(box.h, parentBox.h);
    } else {
      el.style.left = box.x + 'px';
      el.style.top = box.y + 'px';
      el.style.width = box.w + 'px';
      el.style.height = box.h + 'px';
    }
    el.dataset.nodeId = node.id || '';
    if (node.componentId) el.dataset.componentId = node.componentId;
    if (DEBUG) el.title = (node.id || '') + ' · ' + (node.componentId || node.kind);

    var id = node.componentId;
    var inst = node.instanceData || {};

    if (node.kind === 'CONTAINER') {
      var inner = document.createElement('div');
      inner.className = 'w';
      applyContainer(inner, inst.containerLayout);
      var kids = node.children || [];
      var localBox = { x: 0, y: 0, w: box.w, h: box.h };
      var boxes = inst.containerLayout
        ? flow(kids, localBox, inst.containerLayout)
        : freeBoxes(kids, localBox);
      for (var i = 0; i < kids.length; i++) {
        inner.appendChild(renderNode(kids[i], boxes[i], depth, localBox));
      }
      el.appendChild(inner);
    } else {
      var r = (window.Widgets.renderers || {})[id];
      var content;
      if (r) {
        try { content = r(node, box, depth, inst); }
        catch (e) { console.warn('render error', id, e); content = window.Widgets.fallback(id, box); }
      } else {
        content = window.Widgets.fallback(id, box);
      }
      if (!content) content = window.Widgets.fallback(id, box);
      content.classList.add('w');
      el.appendChild(content);
    }

    // _appearance：节点自带玻璃底（split-pane 由三个子窗格独立呈现，不叠整条底板）
    var ap = inst._appearance;
    if (ap && ap.showBackground && node.kind !== 'CONTAINER' && id !== 'split-pane' && id !== 'scene-color-background') {
      var bg = document.createElement('div');
      bg.className = 'w node-glass-bg';
      bg.style.borderRadius = (ap.backgroundCornerRadiusDp || 24.65) + 'px';
      bg.style.background = 'rgba(255,255,255,' + ((ap.backgroundOpacityPercent || 60) / 100 * 0.14).toFixed(3) + ')';
      bg.style.border = '1px solid rgba(255,255,255,.10)';
      el.insertBefore(bg, el.firstChild);
    }
    return el;
  }

  /* ───────── 布局渲染 ───────── */
  function renderLayout(layout, hostEl, w, h, depth) {
    depth = depth || 0;
    if (!layout) return null;
    var scene = document.createElement('div');
    scene.className = 'scene';
    scene.style.position = 'absolute';
    scene.style.left = '0';
    scene.style.top = '0';
    if (depth > 0) {
      scene.style.width = '100%';
      scene.style.height = '100%';
    } else {
      scene.style.width = w + 'px';
      scene.style.height = h + 'px';
    }
    scene.style.overflow = 'hidden';

    var rootBox = { x: 0, y: 0, w: w, h: h };
    var layers = (layout.layers || []).slice().sort(function (a, b) {
      return (a.zIndex || 0) - (b.zIndex || 0);
    });
    for (var i = 0; i < layers.length; i++) {
      var L = layers[i];
      if (L.visible === false) continue;
      var layerEl = document.createElement('div');
      layerEl.className = 'layer';
      var kids = L.children || [];
      for (var j = 0; j < kids.length; j++) {
        var n = kids[j];
        var hx = resolveAxis(n.horizontal, w);
        var vy = resolveAxis(n.vertical, h);
        layerEl.appendChild(renderNode(n, { x: hx.start, y: vy.start, w: hx.size, h: vy.size }, depth, rootBox));
      }
      scene.appendChild(layerEl);
    }
    hostEl.appendChild(scene);
    return scene;
  }

  window.Engine = {
    renderLayout: renderLayout,
    renderNode: renderNode,
    resolveAxis: resolveAxis,
    flow: flow
  };
})();
