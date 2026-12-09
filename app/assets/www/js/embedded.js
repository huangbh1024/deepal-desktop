/* 原生分屏多槽位窗格桥接：
   1) 支持同时在多个应用卡片（pane-0 / pane-1 / pane-2）内各自运行不同外部 App，互不挤掉；
   2) 原生三层合成（Z0 壁纸 -> Z1 原生 TextureView 卡片 -> Z2 透明 WebView 桌面与浮层）：
      打开设置/车况/抽屉/音乐页/歌词墙/卡片菜单等桌面内所有功能时，绝不隐藏或暂停卡片，
      仅通知原生把触控交给 WebView 浮层；仅在拖拽分屏/拖动换位或卡片被挤出屏幕外时临时收起；
   3) 暴露 swapTargets() 支持卡片拖拽换位后无缝迁移到新位置。 */
(function () {
  'use strict';
  var slots = {}; // slotId -> { id, target, info, coverEl, lastVisible }
  var lastState = { state: 'idle', inputReady: false };
  var OVERLAY_IDS = ['appsheet', 'settings', 'musicpage', 'vehiclepanel'];
  var dragMaskCount = 0;
  var pendingDragReleases = 0;
  var menuOpenCount = 0;
  var lastOverlayActive = null;
  var restoreTimer = 0;

  function tell(message) { if (window.Launcher && message) Launcher.toast(message); }

  function readStatus() {
    try {
      if (window.Android && typeof Android.embeddedStatus === 'function') {
        var raw = Android.embeddedStatus();
        if (raw) lastState = typeof raw === 'string' ? JSON.parse(raw) : raw;
      }
    } catch (e) { }
    return lastState;
  }

  function removeCover(rec) {
    if (rec && rec.coverEl && rec.coverEl.parentNode) rec.coverEl.parentNode.removeChild(rec.coverEl);
    if (rec) rec.coverEl = null;
  }

  function showCover(rec, hint) {
    if (!rec || !rec.target) return;
    if (!rec.coverEl) {
      var el = document.createElement('div');
      el.className = 'embedded-cover';
      if (rec.info.icon) {
        var img = document.createElement('img');
        img.src = rec.info.icon;
        el.appendChild(img);
      } else {
        var fb = document.createElement('div');
        fb.className = 'ec-fallback';
        fb.textContent = (rec.info.name || 'A').charAt(0);
        el.appendChild(fb);
      }
      var nm = document.createElement('div');
      nm.className = 'ec-name';
      nm.textContent = rec.info.name || rec.info.pkg || '运行中应用';
      el.appendChild(nm);
      var ht = document.createElement('div');
      ht.className = 'ec-hint';
      ht.textContent = hint || '正在调整窗口 · 松手恢复';
      el.appendChild(ht);
      rec.coverEl = el;
    } else {
      var htEl = rec.coverEl.querySelector('.ec-hint');
      if (htEl && hint) htEl.textContent = hint;
    }
    if (rec.coverEl.parentNode !== rec.target) {
      rec.target.appendChild(rec.coverEl);
    }
  }

  function slotIdOf(el) {
    if (!el) return 'pane-2';
    return (el.dataset && el.dataset.paneId) || el.id || 'pane-2';
  }

  window.onEmbeddedAppState = function (s) {
    if (s) lastState = s;
    window.__embeddedState = s;
    if (s && s.slotId && (s.state === 'idle' || s.state === 'error' || s.state === 'unsupported' || s.state === 'fallback')) {
      var rec = slots[s.slotId];
      if (rec) {
        if (rec.target) rec.target.classList.remove('is-embedded-live');
        removeCover(rec);
        delete slots[s.slotId];
      }
    }
    if (s && s.detail) tell(s.detail);
  };

  function closeSlot(slotId) {
    var rec = slots[slotId];
    if (rec) {
      if (rec.target) rec.target.classList.remove('is-embedded-live');
      removeCover(rec);
      delete slots[slotId];
    }
    if (window.Android && Android.closeEmbedded) Android.closeEmbedded(slotId);
  }

  function closePane(paneEl) {
    for (var id in slots) {
      if (slots[id] && slots[id].target === paneEl) {
        closeSlot(id);
        return;
      }
    }
  }

  function close() {
    if (restoreTimer) { clearTimeout(restoreTimer); restoreTimer = 0; }
    for (var id in slots) {
      if (slots[id] && slots[id].target) slots[id].target.classList.remove('is-embedded-live');
      removeCover(slots[id]);
    }
    slots = {};
    if (settleTimer) { clearTimeout(settleTimer); settleTimer = 0; }
    dragMaskCount = 0; pendingDragReleases = 0;
    syncOverlayTouchState();
    if (window.Android && Android.closeAllEmbedded) Android.closeAllEmbedded();
    else if (window.Android && Android.closeEmbedded) Android.closeEmbedded('');
  }

  function open(pkg, element, meta, mode) {
    if (!window.Android || !Android.openEmbedded) {
      tell('当前环境没有原生应用窗格后端');
      return false;
    }
    if (!element || (element.closest && element.closest('.pz'))) {
      return false;
    }
    var rect = element.getBoundingClientRect();
    var cb = getClipBounds(element);
    var x = Math.max(cb.left, rect.left), y = Math.max(cb.top, rect.top);
    var w = Math.min(cb.right, rect.right) - x, h = Math.min(cb.bottom, rect.bottom) - y;
    if (w < 80 || h < 80) {
      tell('请先将应用窗格滑动到屏幕内');
      return false;
    }
    var id = slotIdOf(element);
    // 若该槽位 ID 当前绑定在另一张仍存活的不同卡片上，分配空闲槽位 ID 防止劫持运行中的应用
    if (slots[id] && slots[id].target && slots[id].target !== element && slots[id].target.isConnected) {
      for (var k = 0; k < 6; k++) {
        var cand = 'pane-' + k;
        if (!slots[cand] || slots[cand].target === element) { id = cand; break; }
      }
      if (element.dataset) element.dataset.paneId = id;
    }
    if (slots[id]) {
      if (slots[id].target && slots[id].target !== element) slots[id].target.classList.remove('is-embedded-live');
      removeCover(slots[id]);
    }
    slots[id] = {
      id: id,
      target: element,
      info: {
        pkg: pkg || '',
        name: (meta && meta.name) || pkg || '',
        icon: (meta && meta.icon) || ''
      },
      coverEl: null,
      lastVisible: true
    };
    element.classList.add('is-embedded-live');
    syncOverlayTouchState();
    var m = mode || 'auto';
    if (typeof Android.openEmbeddedWithMode === 'function') {
      Android.openEmbeddedWithMode(id, pkg, x, y, w, h, innerWidth, innerHeight, m);
    } else {
      Android.openEmbedded(id, pkg, x, y, w, h, innerWidth, innerHeight);
    }
    if (dragMaskCount > 0) applyVisibility();
    return true;
  }

  function isOverlayOpen() {
    var liveMenu = !!document.querySelector('.pane-menu, .ac-mode-mask');
    if (menuOpenCount > 0 && !liveMenu) menuOpenCount = 0;
    if (liveMenu) return true;
    if (window.LyricWall && window.LyricWall.isOpen && window.LyricWall.isOpen()) return true;
    if (window.PaneZoom && window.PaneZoom.isOpen && window.PaneZoom.isOpen()) return true;
    if (window.MusicPage && window.MusicPage.isOpen && window.MusicPage.isOpen()) return true;
    if (window.SettingsPanel && window.SettingsPanel.isOpen && window.SettingsPanel.isOpen()) return true;
    if (window.VehiclePanel && window.VehiclePanel.isOpen && window.VehiclePanel.isOpen()) return true;
    if (window.EngineSound && window.EngineSound.isSettingsOpen && window.EngineSound.isSettingsOpen()) return true;
    if (window.AppDrawer && window.AppDrawer.isOpen && window.AppDrawer.isOpen()) return true;
    return false;
  }

  function syncOverlayTouchState() {
    var active = isOverlayOpen();
    if (active !== lastOverlayActive) {
      lastOverlayActive = active;
      if (window.Android && typeof Android.setWebOverlayActive === 'function') {
        Android.setWebOverlayActive(active);
      }
    }
  }

  function getClipBounds(target) {
    var vp = target && target.closest ? target.closest('.split-viewport') : null;
    if (vp) {
      var bounds = vp.getBoundingClientRect();
      var left = Math.max(0, bounds.left), top = Math.max(0, bounds.top);
      var right = Math.min(innerWidth, bounds.right), bottom = Math.min(innerHeight, bounds.bottom);
      return { left: left, top: top, right: right, bottom: bottom,
        width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
    }
    return { left: 0, top: 0, right: innerWidth, bottom: innerHeight, width: innerWidth, height: innerHeight };
  }

  function syncOne(rec) {
    if (!rec || !rec.target || !window.Android || !Android.resizeEmbedded) return;
    var rect = rec.target.getBoundingClientRect();
    var vp = getClipBounds(rec.target);
    var x = Math.max(vp.left, rect.left), y = Math.max(vp.top, rect.top);
    var r = Math.min(vp.right, rect.right), b = Math.min(vp.bottom, rect.bottom);
    var w = r - x, h = b - y;
    if (w < 60 || h < 60) return;
    Android.resizeEmbedded(rec.id, x, y, w, h, innerWidth, innerHeight);
  }

  var lastExclJson = '';
  function syncTouchExclusions() {
    if (!window.Android || typeof Android.setEmbeddedTouchExclusions !== 'function') return;
    var out = [];
    var els = document.querySelectorAll('.split-edge.on, .split-restore-btn.on, .split-handle, .split-swap-btn, .split-swap-action:not([hidden]), .dock-grip');
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.width <= 0 && r.height <= 0) continue;
      var isHandle = els[i].classList.contains('split-handle');
      var padX = 0, padTop = 0;
      if (isHandle) {
        var stage = els[i].closest && els[i].closest('.stage');
        var sw = stage ? parseFloat(stage.dataset.w) : 0;
        var scale = (stage && sw > 0) ? (stage.getBoundingClientRect().width / sw) : 1;
        if (!(scale > 0 && isFinite(scale))) scale = 1;
        padX = 22 * scale;
        padTop = 56 * scale;
      }
      out.push({
        l: Math.round(r.left - padX), t: Math.round(r.top + padTop),
        r: Math.round(r.right + padX), b: Math.round(r.bottom)
      });
    }
    var json = JSON.stringify(out);
    if (json === lastExclJson) return;
    lastExclJson = json;
    try { Android.setEmbeddedTouchExclusions(json, innerWidth, innerHeight); } catch (e) { }
  }

  function applyVisibility() {
    syncOverlayTouchState();
    syncTouchExclusions();
    if (window.Android && Android.setEmbeddedVisible) {
      for (var id in slots) {
        var rec = slots[id];
        if (!rec || !rec.target || !rec.target.isConnected) continue;
        var rect = rec.target.getBoundingClientRect();
        var vp = getClipBounds(rec.target);
        var visW = Math.min(vp.right, rect.right) - Math.max(vp.left, rect.left);
        var visH = Math.min(vp.bottom, rect.bottom) - Math.max(vp.top, rect.top);
        // 仅在拖拽调宽/换位或卡片被挤出可视区域超 45% 时临时收起；打开任意桌面浮层/菜单一律保持卡片实时显示不隐藏
        var pane = rec.target.closest('.pane');
        var page = rec.target.closest('.page');
        var offScreen = (page && !page.classList.contains('is-active'))
          || (pane && pane.classList.contains('is-off')) || visW < 60 || visH < 60
          || (rect.width > 80 && visW < rect.width * 0.55);
        var shouldShow = dragMaskCount === 0 && !offScreen;

        if (!shouldShow) {
          rec.target.classList.remove('is-embedded-live');
          if (rec.lastVisible) {
            rec.lastVisible = false;
            Android.setEmbeddedVisible(id, false);
          }
          if (dragMaskCount > 0) showCover(rec, '正在调整窗口 · 松手恢复');
          else if (offScreen) showCover(rec, '已收起至边缘 · 拉回恢复');
        } else {
          removeCover(rec);
          rec.target.classList.add('is-embedded-live');
          syncOne(rec);
          if (!rec.lastVisible) {
            rec.lastVisible = true;
            Android.setEmbeddedVisible(id, true);
          }
        }
      }
    }
    if (window.CarSrCard) {
      if (window.CarSrCard.setDragMasked) window.CarSrCard.setDragMasked(dragMaskCount > 0);
      else if (window.CarSrCard.syncNativeBounds) window.CarSrCard.syncNativeBounds();
    }
  }

  function syncBounds() {
    if (dragMaskCount > 0) return;
    // applyVisibility 内部已对所有可见槽位执行一次 syncOne，避免重复发 2 次 resizeEmbedded JNI
    applyVisibility();
  }

  var settleTimer = 0;
  // 分屏已核对真实终态时只释放它持有的锁，不兑现其他拖拽仍在等待的释放。
  function finishDragMask() {
    if (dragMaskCount <= pendingDragReleases) return;
    dragMaskCount--;
    if (dragMaskCount === 0) applyVisibility();
  }

  function setDragMask(active, restoreDelayMs) {
    if (restoreTimer) { clearTimeout(restoreTimer); restoreTimer = 0; }
    if (settleTimer) { clearTimeout(settleTimer); settleTimer = 0; }
    if (active) {
      // 若上一次释放尚在等待动画计时器中，先兑现该释放再加锁，杜绝连续快拖导致计数泄漏永不恢复
      if (pendingDragReleases > 0) {
        dragMaskCount = Math.max(0, dragMaskCount - pendingDragReleases);
        pendingDragReleases = 0;
      }
      dragMaskCount++;
      applyVisibility();
    } else {
      pendingDragReleases++;
      var finish = function () {
        restoreTimer = 0;
        dragMaskCount = Math.max(0, dragMaskCount - pendingDragReleases);
        pendingDragReleases = 0;
        if (dragMaskCount === 0) {
          applyVisibility();
          // CSS 过渡彻底结束后再做一次精确坐标校准，杜绝任何像素错位
          settleTimer = setTimeout(function () {
            settleTimer = 0;
            if (dragMaskCount === 0) {
              applyVisibility();
            }
          }, 180);
        }
      };
      // 确保等待 .split-track / .pane 280ms 吸附动画完成后再量测最终坐标
      var waitMs = Math.max(restoreDelayMs || 0, 340);
      restoreTimer = setTimeout(finish, waitMs);
    }
  }

  function setMenuMask(active) {
    menuOpenCount = Math.max(0, menuOpenCount + (active ? 1 : -1));
    applyVisibility();
  }

  function swapTargets(paneA, paneB) {
    var recA = null, recB = null;
    for (var id in slots) {
      if (slots[id].target === paneA) recA = slots[id];
      else if (slots[id].target === paneB) recB = slots[id];
    }
    if (paneA) paneA.classList.remove('is-embedded-live');
    if (paneB) paneB.classList.remove('is-embedded-live');
    if (recA) {
      recA.target = paneB;
      if (recA.lastVisible) paneB.classList.add('is-embedded-live');
      if (recA.coverEl && recA.coverEl.parentNode !== paneB) paneB.appendChild(recA.coverEl);
    }
    if (recB) {
      recB.target = paneA;
      if (recB.lastVisible) paneA.classList.add('is-embedded-live');
      if (recB.coverEl && recB.coverEl.parentNode !== paneA) paneA.appendChild(recB.coverEl);
    }
  }

  function hasAny() {
    for (var id in slots) return true;
    return false;
  }

  function canEmbed() {
    if (!window.Android || typeof Android.openEmbedded !== 'function') return false;
    var st = readStatus();
    return !!(st && (st.freeform || st.inputReady));
  }

  var resizeTimer = 0;
  window.addEventListener('resize', function () {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      resizeTimer = 0;
      syncBounds();
    }, 120);
  });
  if (typeof MutationObserver === 'function') {
    var observedOverlays = [];
    var overlayRootObserver = new MutationObserver(applyVisibility);
    function attachOverlayChild(child) {
      if (!child || child.nodeType !== 1 || observedOverlays.indexOf(child) >= 0) return;
      observedOverlays.push(child);
      overlayRootObserver.observe(child, { attributes: true, attributeFilter: ['class'] });
    }
    var hostObserver = new MutationObserver(function (muts) {
      for (var mi = 0; mi < muts.length; mi++) {
        var added = muts[mi].addedNodes;
        if (added) {
          for (var ai = 0; ai < added.length; ai++) attachOverlayChild(added[ai]);
        }
      }
      applyVisibility();
    });
    for (var i = 0; i < OVERLAY_IDS.length; i++) {
      var panel = document.getElementById(OVERLAY_IDS[i]);
      if (panel) {
        // 仅监听弹窗容器自身 class 变化与直接根节点挂载，避免子树内进度条/每秒车况重绘触发高频 IPC
        hostObserver.observe(panel, { attributes: true, childList: true, attributeFilter: ['class'] });
        for (var ci = 0; ci < panel.children.length; ci++) attachOverlayChild(panel.children[ci]);
      }
    }
  }

  function rebindTargets() {
    var ids = Object.keys(slots);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      var rec = slots[id];
      if (!rec) continue;
      if (!rec.target || !rec.target.isConnected) {
        var nextPane = document.querySelector('.pane[data-pane-id="' + id + '"]');
        if (nextPane && nextPane.querySelector('.app-card-shell')) {
          removeCover(rec);
          rec.target = nextPane;
        } else {
          closeSlot(id);
        }
      }
    }
    syncBounds();
  }

  function getTargetPane(slotId) {
    var rec = slots[slotId];
    return rec ? rec.target : null;
  }

  function findSlotByPane(element) {
    if (!element) return null;
    for (var id in slots) {
      if (slots[id] && slots[id].target === element) return slots[id];
    }
    return null;
  }

  function isPaneLive(element) {
    return !!findSlotByPane(element);
  }

  function refitPane(element) {
    var rec = findSlotByPane(element);
    if (!rec || !window.Android || typeof Android.refitEmbedded !== 'function') return false;
    syncOne(rec);
    try { return !!Android.refitEmbedded(rec.id); } catch (e) { return false; }
  }

  window.EmbeddedPane = {
    open: open,
    close: close,
    closePane: closePane,
    isPaneLive: isPaneLive,
    refitPane: refitPane,
    syncBounds: syncBounds,
    rebindTargets: rebindTargets,
    setDragMask: setDragMask,
    finishDragMask: finishDragMask,
    setMenuMask: setMenuMask,
    swapTargets: swapTargets,
    getTargetPane: getTargetPane,
    isOpen: hasAny,
    canEmbed: canEmbed,
    status: readStatus
  };
})();
