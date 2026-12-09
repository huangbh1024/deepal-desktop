/* launcher.js — 启动装配 / 系统适配 / 状态轮询 / 桌面编辑 / 生命周期
   修复：
   1) 启动只拉一次应用、只 build() 一次，消除冷启动 5 次全量编图标卡顿；
   2) 备份默认 Dock 条目，resetDock() 真正立即恢复默认；
   3) onAndroidBack 完整覆盖 EmbeddedPane / PaneZoom / VehiclePanel / MusicPage / SettingsPanel / AppDrawer / 回 BASE 页；
   4) onAndroidPause / onAndroidResume 切后台停定时器，省电且不阻塞导航；
   5) 增量拉取 mediaStateDelta，避免每 1.2s 重复传输 30KB 封面 Base64；
   6) 标记当前活跃页 .is-active，离屏页暂停动画；修 Dock 长按位移阈值（10px）。 */

(function () {
  'use strict';

  /* ───────── 1. 系统适配层 ───────── */
  var native = (typeof window.Android !== 'undefined' && window.Android) ? window.Android : null;

  function tryJson(fn, def) {
    try {
      var v = fn();
      if (v == null) return def;
      if (typeof v === 'string') return v.length ? JSON.parse(v) : def;
      return v;
    } catch (e) { return def; }
  }

  var MOCK_APPS = [
    { name: '高德地图', pkg: 'com.autonavi.amapauto', system: false, icon: 'nav', color: 'linear-gradient(150deg,#2f7ef8,#12b7f5)' },
    { name: 'QQ音乐', pkg: 'com.tencent.qqmusic', system: false, icon: 'music', color: 'linear-gradient(150deg,#31c27c,#17b06b)' },
    { name: '电话', pkg: 'com.android.dialer', system: true, icon: 'phone', color: 'linear-gradient(150deg,#3ad07a,#1aa85f)' },
    { name: '空调', pkg: 'com.zone.hmi.hvac', system: true, icon: 'snow', color: 'linear-gradient(150deg,#5bc8ff,#2b8fe0)' },
    { name: '车辆', pkg: 'com.mega.car', system: true, icon: 'car', color: 'linear-gradient(150deg,#8f9bff,#5b63e8)' },
    { name: '相机', pkg: 'com.android.camera', system: true, icon: 'camera', color: 'linear-gradient(150deg,#9aa4b2,#5b6472)' },
    { name: '相册', pkg: 'com.android.gallery3d', system: true, icon: 'album', color: 'linear-gradient(150deg,#ffb36b,#f2825c)' },
    { name: '收音机', pkg: 'com.flynn.radio', system: false, icon: 'radio', color: 'linear-gradient(150deg,#ff8a9b,#e4506a)' },
    { name: '应用商店', pkg: 'com.flynn.store', system: false, icon: 'store', color: 'linear-gradient(150deg,#7ad6ff,#2f9fe0)' },
    { name: '设置', pkg: 'com.android.settings', system: true, icon: 'settings', color: 'linear-gradient(150deg,#8e97a6,#4c5563)' }
  ];

  var cachedApps = null;
  var lastArtKey = '';
  var cachedArt = '';

  function readApps(force) {
    if (!force && cachedApps) return cachedApps;
    if (native) {
      var list = tryJson(function () {
        return (force && native.refreshApps) ? native.refreshApps() : native.apps();
      }, null);
      if (Array.isArray(list)) {
        cachedApps = list;
        return cachedApps;
      }
    }
    cachedApps = MOCK_APPS.slice();
    return cachedApps;
  }

  var SYS = {
    native: !!native,
    ready: true,
    platform: function () {
      return tryJson(function () { return native ? native.platform() : null; },
        { sdk: 0, model: 'browser', display: window.innerWidth + 'x' + window.innerHeight, isCar: false, version: '4.17' });
    },
    apps: function (force) { return readApps(!!force); },
    icon: function (pkg) { try { return native ? native.icon(pkg) : ''; } catch (e) { return ''; } },
    launch: function (pkg) {
      if (!pkg) return false;
      if (native) { try { return !!native.launch(pkg); } catch (e) { return false; } }
      toast('浏览器预览：启动 ' + pkg);
      return true;
    },
    status: function () {
      return tryJson(function () { return native ? native.status() : null; },
        { battery: 82, charging: false, wifi: true, bt: true, mem: 38, net: 'wifi', online: true, volume: 60, brightness: 70 });
    },
    vehicle: function () {
      return tryJson(function () { return native ? native.vehicle() : null; },
        {
          source: 'sim', speed: 46, gear: 'D', parkingBrake: false, battery: 68, range: 286,
          hvacTemp: 22.5, fanLevel: 3, fuel: null,
          tireUnit: 'bar', tires: { fl: 2.4, fr: 2.4, rl: 2.5, rr: 2.5 },
          doors: { fl: false, fr: false, rl: false, rr: false }
        });
    },
    prefs: {
      get: function (k, d) {
        try {
          if (native) { var v = native.prefs('get', k, d == null ? '' : String(d)); return v === '' ? d : v; }
          var lv = localStorage.getItem('flynn.' + k);
          return lv == null ? d : lv;
        } catch (e) { return d; }
      },
      put: function (k, v) {
        try {
          if (native) { native.prefs('put', k, String(v)); return; }
          localStorage.setItem('flynn.' + k, String(v));
        } catch (e) { }
      },
      del: function (k) {
        try {
          if (native) native.prefs('del', k, '');
          else localStorage.removeItem('flynn.' + k);
        } catch (e) { }
      }
    },
    clones: {
      list: function () {
        if (native && typeof native.listClones === 'function') {
          return tryJson(function () { return native.listClones(); }, []);
        }
        try {
          var raw = localStorage.getItem('flynn.clones');
          return raw ? JSON.parse(raw) : [];
        } catch (e) { return []; }
      },
      create: function (pkg) {
        if (!pkg) return;
        if (native && typeof native.createClone === 'function') {
          try { native.createClone(pkg); } catch (e) { }
          return;
        }
        try {
          var cur = this.list();
          if (cur.indexOf(pkg) < 0) cur.push(pkg);
          localStorage.setItem('flynn.clones', JSON.stringify(cur));
          setTimeout(function () {
            if (window.onCloneUpdated) window.onCloneUpdated({ action: 'create', pkg: pkg, ok: true, msg: '' });
          }, 260);
        } catch (e) { }
      },
      remove: function (pkg) {
        if (!pkg) return;
        if (native && typeof native.removeClone === 'function') {
          try { native.removeClone(pkg); } catch (e) { }
          return;
        }
        try {
          var cur = this.list().filter(function (x) { return x !== pkg; });
          localStorage.setItem('flynn.clones', JSON.stringify(cur));
          setTimeout(function () {
            if (window.onCloneUpdated) window.onCloneUpdated({ action: 'remove', pkg: pkg, ok: true, msg: '' });
          }, 120);
        } catch (e) { }
      }
    },
    media: {
      state: function () {
        if (native) {
          var st = tryJson(function () {
            if (typeof native.mediaStateDelta === 'function') return native.mediaStateDelta(lastArtKey);
            return native.mediaState();
          }, null);
          if (st) {
            var nextKey = st.artKey || '';
            if (st.art === undefined && lastArtKey && nextKey === lastArtKey) {
              st.art = cachedArt;
            } else {
              cachedArt = st.art || '';
              lastArtKey = nextKey;
              st.art = cachedArt;
            }
            st.mock = false;
            return st;
          }
        }
        if (window.MusicPage && window.MusicPage.state) {
          try { return window.MusicPage.state(); } catch (e) { }
        }
        return null;
      },
      toggle: function () {
        try {
          var st = this.state();
          // 若当前没有活跃的第三方播放会话且本地无歌曲，直接启动默认音乐播放器并尝试自动续播
          if (st && st.source !== 'session' && st.count === 0) {
            var def = window.Widgets && window.Widgets.getDefaultMusicPlayer && window.Widgets.getDefaultMusicPlayer();
            if (def && def.pkg && native) {
              if (typeof native.launchAndPlayMusic === 'function') {
                native.launchAndPlayMusic(def.pkg);
              } else {
                native.launch(def.pkg);
              }
              toast('正在打开 ' + def.name + ' 播放…');
              setTimeout(tickMedia, 1800);
              return;
            }
            if (window.MusicPage) window.MusicPage.open();
            return;
          }
          if (native) { native.toggle(); setTimeout(tickMedia, 120); }
          else if (window.MusicPage && window.MusicPage.togglePlay) window.MusicPage.togglePlay();
          else if (window.MusicPage) window.MusicPage.toggle();
        } catch (e) { }
      },
      next: function () {
        try {
          if (native) { native.next(); setTimeout(tickMedia, 140); }
          else if (window.MusicPage && window.MusicPage.next) window.MusicPage.next();
        } catch (e) { }
      },
      prev: function () {
        try {
          if (native) { native.prev(); setTimeout(tickMedia, 140); }
          else if (window.MusicPage && window.MusicPage.prev) window.MusicPage.prev();
        } catch (e) { }
      },
      seek: function (ms) {
        try {
          if (native) { native.seek(ms | 0); setTimeout(tickMedia, 100); }
          else if (window.MusicPage && window.MusicPage.seek) window.MusicPage.seek(ms | 0);
        } catch (e) { }
      },
      playIndex: function (i) {
        try {
          if (native) { native.playIndex(i | 0); setTimeout(tickMedia, 140); }
          else if (window.MusicPage && window.MusicPage.playAt) window.MusicPage.playAt(i | 0);
        } catch (e) { }
      },
      setLoopMode: function (m) {
        try {
          if (native && native.setLoopMode) native.setLoopMode(m | 0);
        } catch (e) { }
      },
      rescan: function () {
        try {
          if (window.MusicPage && window.MusicPage.rescan) return window.MusicPage.rescan();
          if (native && native.rescanMedia) return native.rescanMedia();
        } catch (e) { }
      }
    },
    brightness: function (v) { try { if (native) native.setBrightness(Math.round(v)); } catch (e) { } },
    volume: function (v) { try { if (native) native.setVolume(Math.round(v)); } catch (e) { } },
    toast: function (m) { try { if (native) native.toast(m); } catch (e) { } },
    openPanel: function (w) { try { if (native) native.openPanel(w); } catch (e) { } }
  };
  window.SYS = SYS;

  /* ───────── 2. 页面装配 ───────── */
  var HOST_ORDER = ['RIGHT'];
  var pager = document.getElementById('pager');
  var dots = document.getElementById('dots');
  var toastEl = document.getElementById('toast');
  var pages = [];
  var activeIndex = 0;
  var DOCK_ID = 'dock-bar';
  var defaultDockBackup = null;
  var backdropSeq = 0;

  function debounce(fn, ms) {
    var t; return function () { clearTimeout(t); t = setTimeout(fn, ms); };
  }

  function pageWidth() {
    return (pager && pager.clientWidth) || window.innerWidth || 1920;
  }

  function fitPage(page) {
    var stage = page.querySelector('.stage');
    if (!stage) return;
    var w = parseFloat(stage.dataset.w), h = parseFloat(stage.dataset.h);
    var availableHeight = (pager && pager.clientHeight) || window.innerHeight;
    var s = Math.min(window.innerWidth / w, availableHeight / h);
    stage.style.transform = 'translate(-50%,-50%) scale(' + s + ')';
  }
  function fitAll() { pages.forEach(fitPage); }

  /* 底栏改左侧竖排：舞台裁掉底栏行高，同容器内卡片节点右移让出侧列，fit 按裁剪后高度缩放 */
  var RAIL_W = 112;
  function railNodePx(n, prop, parent) {
    var v = n.style[prop] || '';
    var num = parseFloat(v) || 0;
    if (v.indexOf('%') >= 0) {
      var base = (prop === 'left' || prop === 'width') ? parent.clientWidth : parent.clientHeight;
      return num / 100 * base;
    }
    return num;
  }
  function railifyStage(stage, interactive) {
    var side = !window.SettingsPanel || window.SettingsPanel.get('dockPosition', 'left') === 'left';
    var hidden = false;
    try { hidden = SYS.prefs.get('dock.hidden', '0') === '1'; } catch (e) { }
    var dockEl = stage.querySelector('.dock');
    if (!dockEl) return;
    var dockNode = dockEl.closest('.node');
    if (!dockNode || !dockNode.parentElement) return;
    var parent = dockNode.parentElement;
    var dockH = railNodePx(dockNode, 'height', parent);
    var fullH = parseFloat(stage.dataset.h) || 1080;
    var crop = side || hidden;
    var newH = crop ? fullH - dockH : fullH;
    if (!(dockH > 0) || !(newH > 0)) return;
    var railW = side && !hidden ? RAIL_W : 0;
    // 侧栏顶边对齐主内容顶边：inset 兜底路径下舞台顶边零余量贴 bar，留出卡片同款安全余量
    var railTop = 0;
    Array.prototype.forEach.call(parent.children, function (n) {
      if (n !== dockNode && n.dataset && n.dataset.componentId === 'split-pane') {
        railTop = railNodePx(n, 'top', parent);
      }
    });
    Array.prototype.forEach.call(parent.children, function (n) {
      if (!n.classList || !n.classList.contains('node')) return;
      if (n === dockNode) {
        if (side) {
          n.style.left = (hidden ? -RAIL_W : 0) + 'px';
          n.style.top = railTop + 'px';
          n.style.width = RAIL_W + 'px';
          n.style.height = (newH - railTop) + 'px';
        } else if (hidden) {
          n.style.top = newH + 'px';
        }
      } else {
        n.style.left = (railNodePx(n, 'left', parent) + railW) + 'px';
        n.style.width = Math.max(0, railNodePx(n, 'width', parent) - railW) + 'px';
      }
    });
    var scene = stage.querySelector('.scene');
    if (scene) scene.style.height = newH + 'px';
    stage.dataset.h = newH;
    stage.style.height = newH + 'px';
    if (side) dockEl.classList.add('rail');
    if (dockEl.__dockNode && window.Widgets.renderers['dock-bar']) {
      var dockW = side ? RAIL_W : (railNodePx(dockNode, 'width', parent) || parseFloat(stage.dataset.w) || 1920);
      var fresh = window.Widgets.renderers['dock-bar'](dockEl.__dockNode, { x: 0, y: 0, w: dockW, h: side ? (newH - railTop) : dockH }, 0, dockEl.__dockInst);
      if (fresh) dockNode.replaceChild(fresh, dockEl);
    }
    if (interactive === false) return;
    var grip = document.createElement('button');
    grip.type = 'button';
    grip.className = 'dock-grip' + (side ? ' dock-grip-side' : '') + (hidden ? ' is-hidden' : '');
    grip.title = hidden ? '展开 Dock' : '收起 Dock';
    grip.setAttribute('aria-label', grip.title);
    grip.innerHTML = '<span class="grip-tab"><svg viewBox="0 0 8 12" aria-hidden="true"><path d="M1.5 1.5l5 4.5-5 4.5"/></svg></span>';
    if (side) {
      grip.style.left = (hidden ? 0 : RAIL_W - 18) + 'px';
      // 隐藏态避开垂直居中的分屏拉出手柄，防止握把命中区挡住卡片拉出
      grip.style.top = hidden ? '24%' : '50%';
    } else {
      grip.style.left = '50%';
      grip.style.top = ((crop ? newH : fullH - dockH) - 14) + 'px';
    }
    stage.appendChild(grip);
    bindDockGrip(grip, side, hidden);
  }

  function setDockHidden(v) {
    var cur = false;
    try { cur = SYS.prefs.get('dock.hidden', '0') === '1'; } catch (e) { }
    if (cur === !!v) return;
    try { SYS.prefs.put('dock.hidden', v ? '1' : '0'); } catch (e) { }
    if (window.Launcher && window.Launcher.rebuild) window.Launcher.rebuild(true);
  }

  function bindDockGrip(grip, side, hidden) {
    var drag = null, suppress = false;
    grip.addEventListener('pointerdown', function (e) {
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
      suppress = false;
      try { grip.setPointerCapture(e.pointerId); } catch (err) { }
    });
    grip.addEventListener('pointermove', function (e) {
      // 隐藏态只允许点击拉回：边缘拖拽与车机 ROM 的系统返回手势热区冲突，应用层无法覆盖
      if (hidden) return;
      if (!drag || e.pointerId !== drag.id) return;
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      var outward = side ? -dx : dy;
      var transverse = side ? dy : dx;
      if (Math.abs(outward) >= 24 && Math.abs(outward) > Math.abs(transverse)) {
        suppress = true;
        drag = null;
        setDockHidden(outward > 0);
      }
    });
    function clearDrag(e) { if (drag && e.pointerId === drag.id) drag = null; }
    grip.addEventListener('pointerup', clearDrag);
    grip.addEventListener('pointercancel', clearDrag);
    grip.addEventListener('lostpointercapture', clearDrag);
    grip.addEventListener('click', function (e) {
      e.stopPropagation();
      if (suppress) { suppress = false; return; }
      setDockHidden(!hidden);
    });
  }

  function backdrop(layout) {
    var has = false;
    (layout.layers || []).forEach(function (L) {
      (L.children || []).forEach(function (n) {
        if (n.componentId === 'scene-color-background' || n.componentId === 'wallpaper-card' ||
            n.componentId === 'scene-music-background') has = true;
      });
    });
    var gid = 'bdg-' + (++backdropSeq);
    var d = document.createElement('div');
    d.className = 'backdrop';
    d.title = '点按车模查看车况';
    d.innerHTML =
      '<div class="bd-glow"></div><div class="bd-floor"></div>' +
      '<svg class="bd-car" viewBox="0 0 1200 420" preserveAspectRatio="xMidYMax meet">' +
      '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="rgba(160,200,255,.18)"/><stop offset="1" stop-color="rgba(120,170,255,.04)"/>' +
      '</linearGradient></defs>' +
      '<ellipse cx="600" cy="348" rx="430" ry="22" fill="rgba(0,0,0,.45)"/>' +
      '<path fill="url(#' + gid + ')" d="M88 300c0-36 24-56 58-62l98-16c46-44 106-64 178-66h214c74 2 132 22 178 66l104 18c34 6 58 26 58 60v22H88z"/>' +
      '<path fill="rgba(10,16,30,.55)" d="M330 218c34-30 78-44 132-46h120v46H330zm300 0v-46h112c54 2 96 16 130 46H630z"/>' +
      '<circle cx="336" cy="318" r="54" fill="rgba(255,255,255,.10)"/><circle cx="336" cy="318" r="24" fill="rgba(6,10,20,.92)"/>' +
      '<circle cx="892" cy="318" r="54" fill="rgba(255,255,255,.10)"/><circle cx="892" cy="318" r="24" fill="rgba(6,10,20,.92)"/>' +
      '</svg>' +
      (has ? '' : '<div class="bd-hint">点按车模查看车况</div>');
    d.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('.node')) return;
      if (window.VehiclePanel) window.VehiclePanel.toggle();
    });
    return d;
  }

  function findDockItems(layout) {
    var out = null;
    ((layout && layout.layers) || []).forEach(function (L) {
      (L.children || []).forEach(function walk(n) {
        if (n.componentId === DOCK_ID && n.instanceData && n.instanceData.layout) out = n.instanceData.layout.items;
        (n.children || []).forEach(walk);
      });
    });
    return out;
  }

  function setDockItems(layout, items) {
    ((layout && layout.layers) || []).forEach(function (L) {
      (L.children || []).forEach(function walk(n) {
        if (n.componentId === DOCK_ID) {
          n.instanceData = n.instanceData || {};
          n.instanceData.layout = n.instanceData.layout || {};
          n.instanceData.layout.items = items;
        }
        (n.children || []).forEach(walk);
      });
    });
  }

  function baseLayoutId() {
    var t = (window.FLYNN.themes || [])[0] || { hosts: {} };
    return ((t.hosts.RIGHT || t.hosts.BASE) || {}).layoutId;
  }

  /** 首次备份原始 Dock，后续支持无损恢复默认 */
  function applySavedDock(layout) {
    if (!defaultDockBackup) {
      var orig = findDockItems(layout);
      if (orig) defaultDockBackup = JSON.parse(JSON.stringify(orig));
    }
    var saved = SYS.prefs.get('dock.items', '');
    if (!saved) {
      if (defaultDockBackup) setDockItems(layout, JSON.parse(JSON.stringify(defaultDockBackup)));
      return;
    }
    var items;
    try { items = JSON.parse(saved); } catch (e) { return; }
    if (!items || !items.length) return;
    setDockItems(layout, items);
  }

  function savedDockItems() {
    var lay = window.FLYNN.layouts[baseLayoutId()];
    return findDockItems(lay) || [];
  }

  function build(preserveHost) {
    var theme = (window.FLYNN.themes || [])[0];
    if (!theme) { document.body.textContent = '没有可用的主题数据'; return; }
    var hosts = theme.hosts || {};
    var wantHost = preserveHost ? currentHost() : 'RIGHT';

    suppressDockClick = false;
    if (window.Widgets && window.Widgets.disposeWithin) window.Widgets.disposeWithin(pager);
    pager.innerHTML = '';
    dots.innerHTML = '';
    pages = [];

    HOST_ORDER.forEach(function (name) {
      var cfg = hosts[name];
      if (!cfg || !cfg.enabled) return;
      var layout = window.FLYNN.layouts[cfg.layoutId];
      if (!layout) return;

      var page = document.createElement('div');
      page.className = 'page';
      page.dataset.host = name;

      var stage = document.createElement('div');
      stage.className = 'stage';
      stage.dataset.w = layout.designSize.width;
      stage.dataset.h = layout.designSize.height;
      stage.style.width = layout.designSize.width + 'px';
      stage.style.height = layout.designSize.height + 'px';
      page.appendChild(backdrop(layout));
      page.appendChild(stage);

      if (name === 'RIGHT' || name === 'BASE') applySavedDock(layout);
      window.Engine.renderLayout(layout, stage, layout.designSize.width, layout.designSize.height, 0);
      pager.appendChild(page);
      railifyStage(stage);
      pages.push(page);

      dots.appendChild(document.createElement('i'));
    });

    var idx = pages.map(function (p) { return p.dataset.host; }).indexOf(wantHost);
    activeIndex = idx >= 0 ? idx : Math.max(0, pages.map(function (p) { return p.dataset.host; }).indexOf('BASE'));
    fitAll();
    requestAnimationFrame(function () {
      pager.scrollLeft = activeIndex * pageWidth();
      syncDots();
      if (mediaState && window.Widgets.paintMedia) window.Widgets.paintMedia(mediaState);
      if (lastWeatherObj) paintWeatherObj(lastWeatherObj);
      tickStatus(true);
      if (window.EmbeddedPane && window.EmbeddedPane.rebindTargets) window.EmbeddedPane.rebindTargets();
    });
  }

  function syncDots() {
    dots.style.display = pages.length > 1 ? '' : 'none';
    Array.prototype.forEach.call(dots.children, function (d, i) { d.className = i === activeIndex ? 'on' : ''; });
    pages.forEach(function (p, i) { p.classList.toggle('is-active', i === activeIndex); });
    if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
  }

  function currentHost() {
    var p = pages[activeIndex];
    return p ? p.dataset.host : 'BASE';
  }

  /* ───────── 3. 时钟 / 状态 / 媒体 轮询（支持后台暂停） ───────── */
  function tickClock() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-clock]'), function (el) {
      var mode = el.dataset.clock;
      if (mode === 'time') el.textContent = window.Widgets.timeText();
      else if (mode === 'date') el.textContent = window.Widgets.dateText();
      else el.textContent = window.Widgets.dateText() + ' ' + window.Widgets.timeText(true);
    });
  }

  var statusCache = {};
  function tickStatus(useCache) {
    if (!useCache || !statusCache || statusCache.battery === undefined) {
      statusCache = SYS.status();
    }
    var veh = null;
    try {
      var rawVeh = SYS.vehicle ? SYS.vehicle() : null;
      veh = (typeof rawVeh === 'string') ? JSON.parse(rawVeh) : rawVeh;
    } catch (e) { veh = null; }
    var hasRealVeh = !!(veh && (veh.source === 'car' || veh.source === 'vhal'));
    var sb = document.querySelectorAll('.sb-battery, .sb-wifi, .sb-bt, .sb-mem');
    Array.prototype.forEach.call(sb, function (el) {
      if (el.classList.contains('sb-battery')) {
        var lv = typeof statusCache.battery === 'number' ? statusCache.battery : -1;
        var fill = el.querySelector('.bf');
        var txt = el.querySelector('.sb-bat-txt');
        el.classList.toggle('charging', !!statusCache.charging);
        if (fill) fill.style.width = (lv >= 0 ? Math.max(4, Math.min(100, lv)) : 0) + '%';
        if (txt) txt.textContent = lv >= 0 ? ((statusCache.charging ? '⚡' : '') + Math.round(lv) + '%') : '--%';
      } else if (el.classList.contains('sb-wifi')) {
        el.style.opacity = statusCache.wifi ? '1' : '0.32';
      } else if (el.classList.contains('sb-bt')) {
        el.style.opacity = statusCache.bt ? '1' : '0.32';
      } else if (el.classList.contains('sb-mem')) {
        var val = el.querySelector('.val');
        var sub = el.querySelector('.dv-sub');
        el.classList.toggle('is-live', hasRealVeh && !veh.stale);
        el.classList.toggle('is-stale', hasRealVeh && !!veh.stale);
        if (hasRealVeh) {
          if (val) {
            if (typeof veh.battery === 'number') val.textContent = Math.round(veh.battery) + '%';
            else if (typeof veh.speed === 'number') val.textContent = Math.round(veh.speed) + 'km/h';
            else val.textContent = '--%';
          }
          if (sub) {
            if (veh.stale) sub.textContent = '中断';
            else if (typeof veh.range === 'number') sub.textContent = Math.round(veh.range) + 'km';
            else if (veh.gear && veh.gear !== '-') sub.textContent = veh.gear + '档';
            else sub.textContent = '实车';
          }
        } else {
          if (val && typeof statusCache.mem === 'number') val.textContent = statusCache.mem + '%';
          if (sub) sub.textContent = '车况';
        }
      }
    });
  }

  function safeCssUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    var s = raw.trim();
    if (!/^(data:image\/|https?:\/\/|file:\/\/|content:\/\/)/i.test(s)) return '';
    return 'url("' + s.replace(/["\\()\r\n]/g, '\\$&') + '")';
  }
  window.__safeCssUrl = safeCssUrl;

  var mediaState = null;
  function tickMedia() {
    var st = SYS.media.state();
    if (!st) return;
    mediaState = st;
    window.Widgets.media = st;
    try { if (window.Widgets.paintMedia) window.Widgets.paintMedia(st); } catch (e) { }
    var nodes = document.querySelectorAll('[data-widget-id="card.mini-music"]');
    Array.prototype.forEach.call(nodes, function (n) {
      var b = n.querySelector('.mtext b') || n.querySelector('b');
      var i = n.querySelector('.mtext i') || n.querySelector('i');
      if (b) b.textContent = st.title || '未在播放';
      if (i) {
        if (st.playing) i.textContent = (st.artist || st.sourceName || '') + ' · ' + fmt(st.pos);
        else if (st.title) i.textContent = '已暂停' + (st.pos ? ' · ' + fmt(st.pos) : '');
        else if (st.mediaAccess === false) i.textContent = '需开启通知权限同步音乐';
        else if (st.count === 0) i.textContent = '等待播放音乐';
        else i.textContent = '点按打开播放器';
      }
      var cover = n.querySelector('.cover');
      if (cover) {
        var sig = st.artKey || st.art || st.title || '';
        if (cover.dataset.artSig !== sig) {
          cover.dataset.artSig = sig;
          var artCss = safeCssUrl(st.art);
          if (artCss) cover.style.background = artCss + ' center/cover';
          else if (st.title) cover.style.background = 'linear-gradient(140deg,#2b3a63,#4a5b8c)';
          else cover.style.background = '';
        }
      }
      n.classList.toggle('is-playing', !!st.playing);
      var lCur = n.querySelector('.dml-cur');
      var lNext = n.querySelector('.dml-next');
      var lGhost = n.querySelector('.dml-ghost');
      if (lCur) {
        var nextDockTxt = '';
        if (st.lyric) nextDockTxt = st.lyric;
        else if (st.playing && st.title) nextDockTxt = '♪ ' + st.title + (st.artist ? (' - ' + st.artist) : '');
        else if (st.mediaAccess === false && !st.title) nextDockTxt = '点此开启通知权限以同步歌词';
        else if (st.title) nextDockTxt = '已暂停 · ' + st.title;
        else nextDockTxt = '等待播放音乐 · 自动同步逐句歌词';
        if (lCur.textContent !== nextDockTxt) {
          if (window.__setKineticLyric) window.__setKineticLyric(lCur, nextDockTxt);
          else lCur.textContent = nextDockTxt;
        }
        if (lGhost) {
          var gch = extractGhostChar(st.lyric || st.title || '');
          if (lGhost.textContent !== gch) {
            lGhost.textContent = gch;
            lGhost.classList.remove('is-enter');
            void lGhost.offsetWidth;
            lGhost.classList.add('is-enter');
          }
        }
      }
      if (lNext) {
        lNext.textContent = st.lyricNext || (st.lyric && st.artist ? (st.title + ' · ' + st.artist) : '');
      }
      var lProgFill = n.querySelector('.dml-prog i');
      if (lProgFill) {
        var dpct = (st.dur > 0) ? Math.max(0, Math.min(100, (st.pos / st.dur) * 100)) : 0;
        lProgFill.style.width = dpct.toFixed(1) + '%';
      }
    });
    syncAmbientPalette(st.art || '', st.artKey || st.art || st.title || '');
    if (window.LyricWall && window.LyricWall.update) window.LyricWall.update(st);
    if (window.MusicPage && window.MusicPage.onExternalState) window.MusicPage.onExternalState(st);
  }

  function extractGhostChar(txt) {
    if (!txt) return '';
    var s = String(txt).replace(/^[♪♫\s\[\(（《「【“"'·\-—:：,，.。!！?？]+/, '');
    return s ? s.charAt(0) : '';
  }

  // 逐字/逐词电影感柔焦浮现动效（减弱动效模式直接静态文本展示，绝不因动画禁用导致 opacity:0 隐身）
  window.__setKineticLyric = function (el, txt) {
    if (!el) return;
    var val = txt || '';
    if (document.body && document.body.classList.contains('reduce-motion')) {
      el.dataset.lrcRaw = val;
      if (el.textContent !== val) el.textContent = val;
      return;
    }
    if (el.dataset.lrcRaw === val) return;
    el.dataset.lrcRaw = val;
    el.textContent = '';
    if (!val) return;
    var hasCjk = /[\u4e00-\u9fff]/.test(val);
    var tokens = hasCjk ? val.split('') : val.split(/(\s+)/);
    var frag = document.createDocumentFragment();
    var step = Math.min(28, Math.max(14, Math.floor(260 / Math.max(1, tokens.length))));
    var idx = 0;
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (!tk) continue;
      if (/^\s+$/.test(tk)) {
        frag.appendChild(document.createTextNode(tk));
        continue;
      }
      var sp = document.createElement('span');
      sp.className = 'lrc-g';
      sp.textContent = tk;
      sp.style.animationDelay = Math.min(560, idx * step) + 'ms';
      frag.appendChild(sp);
      idx++;
    }
    el.appendChild(frag);
  };

  var lastAmbArtKey = '';
  function applyAmbientVars(r, g, b) {
    var maxC = Math.max(r, g, b, 1);
    var scale = maxC > 192 ? (192 / maxC) : (maxC < 118 ? (146 / maxC) : 1);
    var r1 = Math.min(208, Math.max(52, Math.round(r * scale)));
    var g1 = Math.min(180, Math.max(30, Math.round(g * scale)));
    var b1 = Math.min(192, Math.max(22, Math.round(b * scale)));
    var r2 = Math.round(r1 * 0.62), g2 = Math.round(g1 * 0.56), b2 = Math.round(b1 * 0.54);
    var r3 = Math.round(r1 * 0.28), g3 = Math.round(g1 * 0.24), b3 = Math.round(b1 * 0.22);
    var ds = document.documentElement.style;
    ds.setProperty('--amb-c1', 'rgb(' + r1 + ',' + g1 + ',' + b1 + ')');
    ds.setProperty('--amb-c2', 'rgb(' + r2 + ',' + g2 + ',' + b2 + ')');
    ds.setProperty('--amb-c3', 'rgb(' + r3 + ',' + g3 + ',' + b3 + ')');
    ds.setProperty('--amb-glow', 'rgba(' + Math.min(255, r1 + 55) + ',' + Math.min(255, g1 + 45) + ',' + Math.min(255, b1 + 35) + ',0.36)');
  }
  function syncAmbientPalette(artUrl, key) {
    var k = key || artUrl || 'default';
    if (lastAmbArtKey === k) return;
    lastAmbArtKey = k;
    if (!artUrl) { applyAmbientVars(198, 86, 38); return; }
    try {
      var reqKey = k;
      var img = new Image();
      img.onload = function () {
        if (lastAmbArtKey !== reqKey) return;
        try {
          var cv = document.createElement('canvas');
          cv.width = 12; cv.height = 12;
          var cx = cv.getContext('2d');
          cx.drawImage(img, 0, 0, 12, 12);
          var d = cx.getImageData(0, 0, 12, 12).data;
          var sr = 0, sg = 0, sb = 0, cnt = 0;
          for (var i = 0; i < d.length; i += 4) {
            var rr = d[i], gg = d[i + 1], bb = d[i + 2];
            var lum = rr * 0.299 + gg * 0.587 + bb * 0.114;
            if (lum < 22 || lum > 235) continue;
            sr += rr; sg += gg; sb += bb; cnt++;
          }
          if (cnt > 0) applyAmbientVars(sr / cnt, sg / cnt, sb / cnt);
          else applyAmbientVars(198, 86, 38);
        } catch (e) { applyAmbientVars(198, 86, 38); }
      };
      img.onerror = function () {
        if (lastAmbArtKey !== reqKey) return;
        applyAmbientVars(198, 86, 38);
      };
      img.src = artUrl;
    } catch (e) { applyAmbientVars(198, 86, 38); }
  }
  applyAmbientVars(198, 86, 38);
  try {
    if (SYS.prefs && SYS.prefs.get('music.ambientMode', '0') === '1') {
      document.documentElement.dataset.ambientLyric = '1';
    }
  } catch (e) { }

  function fmt(ms) {
    ms = Math.max(0, ms | 0);
    var s = Math.floor(ms / 1000);
    return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
  }

  var tClock = null, tStatus = null, tMedia = null, tWeather = null, tWeatherRetry = null;
  var weatherFresh = false;
  var lastWeatherObj = null;
  try {
    var bootWeatherRaw = SYS.prefs.get('weather.cache', '');
    if (bootWeatherRaw) lastWeatherObj = JSON.parse(bootWeatherRaw);
  } catch (e) { }
  if (!lastWeatherObj && !native) {
    lastWeatherObj = { temp: '20', desc: '少云', city: '本地预览', high: '23', low: '15', wind: '8' };
  }

  function paintWeatherObj(w, scope) {
    if (!w || w.temp === undefined || w.temp === '') return false;
    lastWeatherObj = w;
    var rootNode = (scope && scope.querySelectorAll) ? scope : document;
    var q = function (sel) { return rootNode.querySelectorAll(sel); };
    Array.prototype.forEach.call(q('[data-weather="temp"]'), function (el) {
      el.textContent = w.temp + '°';
    });
    Array.prototype.forEach.call(q('[data-weather="desc"]'), function (el) {
      el.textContent = w.desc || (w.city || '实时');
    });
    Array.prototype.forEach.call(q('[data-weather="full"]'), function (el) {
      el.textContent = (w.city ? (w.city + ' · ') : '') + w.temp + '° ' + (w.desc || '');
    });
    if (window.Widgets && window.Widgets.weatherSvg) {
      var svgHtml = window.Widgets.weatherSvg(w.desc || '');
      Array.prototype.forEach.call(q('[data-weather="icon"]'), function (el) {
        if (el.dataset.wdesc !== (w.desc || 'default')) {
          el.dataset.wdesc = w.desc || 'default';
          el.innerHTML = svgHtml;
        }
      });
    }
    var parts = [];
    if (w.city) parts.push(w.city);
    if (w.low !== undefined && w.high !== undefined && w.low !== '' && w.high !== '') {
      parts.push(w.low + '° ~ ' + w.high + '°');
    }
    if (w.wind) parts.push('风速 ' + w.wind + 'km/h');
    var metaText = parts.length ? parts.join(' · ') : '实时定位天气 · 轻触刷新';
    Array.prototype.forEach.call(q('[data-weather="meta"]'), function (el) {
      el.textContent = metaText;
    });
    return true;
  }

  function tickWeather(forceManual) {
    var gotFresh = false;
    if (native && typeof native.weather === 'function') {
      try {
        var raw = (forceManual && typeof native.refreshWeather === 'function')
          ? native.refreshWeather()
          : native.weather();
        if (raw) {
          var w = JSON.parse(raw);
          if (paintWeatherObj(w)) {
            gotFresh = true;
            weatherFresh = true;
            try { SYS.prefs.put('weather.cache', raw); } catch (e) { }
            if (tWeatherRetry && !forceManual) { clearInterval(tWeatherRetry); tWeatherRetry = null; }
          }
        }
      } catch (e) { }
    }
    if (!gotFresh && lastWeatherObj) {
      paintWeatherObj(lastWeatherObj);
    }
    return gotFresh;
  }
  window.onSystemBottomBar = function (visible) {
    document.body.classList.toggle('sys-bottom-bar', !!visible);
  };
  window.onSystemTopBar = function (insetDp, visible) {
    var px = Math.max(0, Number(insetDp) || 0);
    document.documentElement.style.setProperty('--sys-top-inset', px + 'px');
    document.body.classList.toggle('sys-top-bar-visible', !!visible && px > 0);
    if (window.refreshLauncherTopSpacing) window.refreshLauncherTopSpacing();
  };
  window.refreshLauncherTopSpacing = function () {
    var reserve = !window.SettingsPanel || window.SettingsPanel.get('topSpacing', 'reserve') !== 'none';
    document.body.classList.toggle('launcher-top-flush', !reserve);
    fitAll();
    if (window.MusicPage && window.MusicPage.layoutChanged) window.MusicPage.layoutChanged();
    if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
  };
  function startTimers() {
    stopTimers();
    tClock = setInterval(tickClock, 1000);
    tStatus = setInterval(function () { tickStatus(false); }, 3000);
    tMedia = setInterval(tickMedia, 400);
    weatherFresh = false;
    tickWeather();
    if (!weatherFresh) {
      var retryCount = 0;
      tWeatherRetry = setInterval(function () {
        retryCount++;
        tickWeather();
        if (weatherFresh || retryCount >= 18) {
          clearInterval(tWeatherRetry);
          tWeatherRetry = null;
        }
      }, 3500);
    }
    tWeather = setInterval(tickWeather, 600000);
  }
  function stopTimers() {
    if (tClock) { clearInterval(tClock); tClock = null; }
    if (tStatus) { clearInterval(tStatus); tStatus = null; }
    if (tMedia) { clearInterval(tMedia); tMedia = null; }
    if (tWeather) { clearInterval(tWeather); tWeather = null; }
    if (tWeatherRetry) { clearInterval(tWeatherRetry); tWeatherRetry = null; }
  }

  /* ───────── 4. 桌面编辑（加/删/恢复 Dock） ───────── */
  function addAppToDock(pkg, name) {
    var items = savedDockItems().slice();
    var id = 'app:' + pkg;
    for (var i = 0; i < items.length; i++) if (items[i].widgetId === id) { toast('已在 Dock 里'); return false; }
    var at = items.length;
    for (var j = 0; j < items.length; j++) {
      if (items[j].widgetId === 'settings-shortcut' || items[j].widgetId === 'home-action') { at = j; break; }
    }
    items.splice(at, 0, { widgetId: id, spanUnits: 2, mode: 'icon-label', config: { label: name || pkg, pkg: pkg } });
    SYS.prefs.put('dock.items', JSON.stringify(items));
    build(true);
    toast('已添加 ' + (name || pkg));
    return true;
  }

  function removeDockItem(id) {
    if (!id || id.indexOf('app:') !== 0) { toast('内置条目，长按只对添加的应用生效'); return; }
    var items = savedDockItems().slice();
    var next = items.filter(function (it) { return it.widgetId !== id; });
    if (next.length === items.length) { toast('内置条目，长按只对添加的应用生效'); return; }
    SYS.prefs.put('dock.items', JSON.stringify(next));
    build(true);
    toast('已从 Dock 移除');
  }

  function resetDock() {
    SYS.prefs.del('dock.items');
    build(true);
    toast('Dock 已恢复默认');
  }

  /* ───────── 5. 手势 / 返回键 / Home 键 ───────── */
  var pressTimer = null, pressStartX = 0, pressStartY = 0, suppressDockClick = false;
  pager.addEventListener('click', function (e) {
    if (suppressDockClick) {
      suppressDockClick = false;
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);
  pager.addEventListener('pointerdown', function (e) {
    suppressDockClick = false;
    var el = e.target.closest && e.target.closest('.dock-icon');
    if (el) {
      pressStartX = e.clientX || 0;
      pressStartY = e.clientY || 0;
      clearTimeout(pressTimer);
      pressTimer = setTimeout(function () {
        pressTimer = null;
        suppressDockClick = true;
        removeDockItem(el.dataset.widgetId);
      }, 650);
    }
  });
  pager.addEventListener('pointermove', function (e) {
    if (!pressTimer) return;
    var dx = (e.clientX || 0) - pressStartX;
    var dy = (e.clientY || 0) - pressStartY;
    if (dx * dx + dy * dy > 100) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  });
  ['pointerup', 'pointercancel'].forEach(function (ev) {
    pager.addEventListener(ev, function () { clearTimeout(pressTimer); pressTimer = null; });
  });

  function closeAllOverlays() {
    if (LyricWall.isOpen()) LyricWall.close();
    if (PaneZoom.isOpen()) PaneZoom.close();
    if (window.VehiclePanel && window.VehiclePanel.isOpen && window.VehiclePanel.isOpen()) window.VehiclePanel.close();
    if (window.MusicPage && window.MusicPage.isOpen && window.MusicPage.isOpen()) window.MusicPage.close();
    if (window.SettingsPanel && window.SettingsPanel.isOpen && window.SettingsPanel.isOpen()) window.SettingsPanel.close();
    if (window.AppDrawer && window.AppDrawer.isOpen && window.AppDrawer.isOpen()) window.AppDrawer.close();
    if (window.__closeCardPopups) window.__closeCardPopups();
  }

  window.onAndroidBack = function () {
    if (window.VehiclePanel && window.VehiclePanel.isOpen && window.VehiclePanel.isOpen()) { window.VehiclePanel.close(); return true; }
    if (window.SettingsPanel && window.SettingsPanel.isOpen && window.SettingsPanel.isOpen()) { window.SettingsPanel.close(); return true; }
    if (window.AppDrawer && window.AppDrawer.isOpen && window.AppDrawer.isOpen()) { window.AppDrawer.close(); return true; }
    if (window.MusicPage && window.MusicPage.isOpen && window.MusicPage.isOpen()) { window.MusicPage.close(); return true; }
    if (LyricWall.isOpen()) { LyricWall.close(); return true; }
    if (PaneZoom.isOpen()) { PaneZoom.close(); return true; }
    if (window.__closeCardPopups && window.__closeCardPopups()) return true;
    if (window.__splitReset) { window.__splitReset(); return true; }
    if (document.body.classList.contains('editing')) { document.body.classList.remove('editing'); return true; }
    if (pages.length > 1 && activeIndex !== 0) { goHost(pages[0].dataset.host); return true; }
    return false;
  };

  /* ───────── 全屏意境大字歌词墙（封面取色柔焦流体声波 + 呼吸水墨水印 + 逐字浮现衬线大字） ───────── */
  var LyricWall = (function () {
    var root = null;
    var hudTimer = 0;
    var closing = false;
    var closeTimer = 0;

    function showHudTemp() {
      if (!root) return;
      root.classList.add('hud-on');
      clearTimeout(hudTimer);
      hudTimer = setTimeout(function () {
        if (root) root.classList.remove('hud-on');
      }, 4200);
    }

    function update(st) {
      if (!root || !st) return;
      root.classList.toggle('is-playing', !!st.playing);
      syncAmbientPalette(st.art || '', st.artKey || st.art || st.title || '');
      var curEl = root.querySelector('.lw-cur');
      var nextEl = root.querySelector('.lw-next');
      var ghostEl = root.querySelector('.lw-ghost');
      var titleEl = root.querySelector('.lw-title');
      var subEl = root.querySelector('.lw-sub');
      var artEl = root.querySelector('.lw-art');
      var playBtn = root.querySelector('.lw-play');
      var progFill = root.querySelector('.lw-prog i');

      var mainTxt = st.lyric || (st.title ? ('♪ ' + st.title) : '等待播放音乐…');
      if (curEl) {
        if (window.__setKineticLyric) window.__setKineticLyric(curEl, mainTxt);
        else curEl.textContent = mainTxt;
      }
      if (ghostEl) {
        var gch = extractGhostChar(st.lyric || st.title || '');
        if (ghostEl.textContent !== gch) {
          ghostEl.textContent = gch;
          ghostEl.classList.remove('is-enter');
          void ghostEl.offsetWidth;
          ghostEl.classList.add('is-enter');
        }
      }
      if (nextEl) nextEl.textContent = st.lyricNext || '';
      if (titleEl) titleEl.textContent = st.title || '未在播放';
      if (subEl) subEl.textContent = (st.artist || '') + (st.sourceName ? (' · ' + st.sourceName) : '');
      if (artEl) {
        var sig = (st.artKey || '') + ':' + (st.art ? st.art.length : 0);
        if (artEl.dataset.artSig !== sig) {
          artEl.dataset.artSig = sig;
          var lwArt = safeCssUrl(st.art);
          if (lwArt) artEl.style.background = lwArt + ' center/cover';
          else artEl.style.background = 'linear-gradient(135deg,rgba(255,255,255,.18),rgba(0,0,0,.28))';
        }
      }
      if (playBtn && window.Widgets && window.Widgets.SVG) {
        var pl = st.playing ? '1' : '0';
        if (playBtn.dataset.playing !== pl) {
          playBtn.dataset.playing = pl;
          playBtn.innerHTML = st.playing ? window.Widgets.SVG.pause : window.Widgets.SVG.play;
        }
      }
      if (progFill) {
        var pct = st.dur > 0 ? Math.max(0, Math.min(100, (st.pos / st.dur) * 100)) : 0;
        progFill.style.width = pct.toFixed(1) + '%';
      }
    }

    function open() {
      if (root && closing) {
        clearTimeout(closeTimer); closeTimer = 0;
        closing = false;
        root.classList.add('on');
        if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
        showHudTemp();
        return true;
      }
      if (root) { showHudTemp(); return true; }
      var el = document.createElement('div');
      el.className = 'lw';
      var svg = (window.Widgets && window.Widgets.SVG) || { prev: '◀', play: '▶', pause: '⏸', next: '▶' };
      el.innerHTML =
        '<div class="lw-bg">'
        + '  <div class="lw-orb a"></div><div class="lw-orb b"></div>'
        + '  <div class="lw-waves left"><i></i><i></i><i></i></div>'
        + '  <div class="lw-waves right"><i></i><i></i><i></i></div>'
        + '</div>'
        + '<div class="lw-ghost"></div>'
        + '<div class="lw-stage">'
        + '  <div class="lw-cur"></div>'
        + '  <div class="lw-next"></div>'
        + '</div>'
        + '<div class="lw-hud">'
        + '  <div class="lw-meta"><div class="lw-art"></div><div class="lw-mtxt"><div class="lw-title"></div><div class="lw-sub"></div></div></div>'
        + '  <div class="lw-ctrls">'
        + '    <button type="button" class="lw-btn lw-prev" aria-label="上一首">' + svg.prev + '</button>'
        + '    <button type="button" class="lw-btn lw-play" aria-label="播放暂停">' + svg.play + '</button>'
        + '    <button type="button" class="lw-btn lw-next-btn" aria-label="下一首">' + svg.next + '</button>'
        + '  </div>'
        + '  <button type="button" class="lw-close">退出全屏</button>'
        + '</div>'
        + '<div class="lw-prog"><i></i></div>';
      el.addEventListener('click', function () {
        if (el.classList.contains('hud-on')) {
          el.classList.remove('hud-on');
          clearTimeout(hudTimer);
        } else {
          showHudTemp();
        }
      });
      var hud = el.querySelector('.lw-hud');
      hud.addEventListener('click', function (ev) { ev.stopPropagation(); showHudTemp(); });
      el.querySelector('.lw-prev').addEventListener('click', function (ev) { ev.stopPropagation(); try { SYS.media.prev(); } catch (e) { } showHudTemp(); });
      el.querySelector('.lw-play').addEventListener('click', function (ev) { ev.stopPropagation(); try { SYS.media.toggle(); } catch (e) { } showHudTemp(); });
      el.querySelector('.lw-next-btn').addEventListener('click', function (ev) { ev.stopPropagation(); try { SYS.media.next(); } catch (e) { } showHudTemp(); });
      el.querySelector('.lw-close').addEventListener('click', function (ev) { ev.stopPropagation(); close(); });

      document.body.appendChild(el);
      root = el;
      if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
      update(mediaState || { title: '未在播放', playing: false });
      requestAnimationFrame(function () {
        el.classList.add('on');
        if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
      });
      showHudTemp();
      return true;
    }

    function close() {
      if (!root || closing) return;
      closing = true;
      clearTimeout(hudTimer);
      var old = root;
      old.classList.remove('on');
      closeTimer = setTimeout(function () {
        closeTimer = 0;
        try { if (old.parentNode) old.parentNode.removeChild(old); } catch (e) { }
        if (root === old) root = null;
        closing = false;
        if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
      }, 220);
    }

    return { open: open, close: close, update: update, isOpen: function () { return !!(root || closing); } };
  })();
  window.LyricWall = LyricWall;

  /* ───────── 窗格放大 ───────── */
  var PaneZoom = (function () {
    var box = null;

    function findAppLayout() {
      var ids = Object.keys(window.FLYNN.layouts);
      for (var i = 0; i < ids.length; i++) {
        var l = window.FLYNN.layouts[ids[i]];
        if (l && l.name && l.name.indexOf('应用卡片') >= 0) return l;
      }
      return null;
    }

    function open(opt) {
      close();
      opt = opt || {};
      var layout = opt.layoutId ? window.FLYNN.layouts[opt.layoutId] : null;
      if (!layout && opt.preset === 'app') layout = findAppLayout();
      var root = document.createElement('div');
      root.className = 'pz';
      var stage = document.createElement('div');
      stage.className = 'pz-stage';
      var customEl = (opt.typeId && window.__buildStandaloneCard) ? window.__buildStandaloneCard(opt.typeId, opt) : null;
      if (customEl) {
        stage.style.width = '760px';
        stage.style.height = '920px';
        stage.appendChild(customEl);
      } else if (layout) {
        stage.style.width = layout.designSize.width + 'px';
        stage.style.height = layout.designSize.height + 'px';
        try {
          Engine.renderLayout(layout, stage, layout.designSize.width, layout.designSize.height, 0);
        } catch (e) {
          stage.textContent = '渲染失败：' + e.message;
        }
      } else {
        var empty = document.createElement('div');
        empty.className = 'pz-empty';
        empty.textContent = opt.title ? ('「' + opt.title + '」没有可展开的布局') : '没有可展开的布局';
        stage.appendChild(empty);
      }
      var bar = document.createElement('div');
      bar.className = 'pz-bar';
      var t = document.createElement('span');
      t.textContent = opt.title || (layout ? layout.name : '');
      var closeBtn = document.createElement('button');
      closeBtn.className = 'pz-close';
      closeBtn.textContent = '关闭';
      closeBtn.addEventListener('click', close);
      bar.appendChild(t);
      bar.appendChild(closeBtn);
      root.appendChild(stage);
      root.appendChild(bar);
      root.addEventListener('click', function (e) { if (e.target === root) close(); });
      document.body.appendChild(root);
      box = root;
      fit();
      railifyStage(stage, false);
      if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
      requestAnimationFrame(function () {
        root.classList.add('on');
        if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
      });
      window.addEventListener('resize', fit);
      try { if (mediaState) window.Widgets.paintMedia(mediaState); } catch (e) { }
      if (lastWeatherObj) paintWeatherObj(lastWeatherObj, root);
      return true;
    }

    function fit() {
      if (!box) return;
      var stage = box.querySelector('.pz-stage');
      if (!stage) return;
      var w = parseFloat(stage.style.width) || stage.offsetWidth || 1920;
      var h = parseFloat(stage.style.height) || stage.offsetHeight || 1080;
      var k = Math.min((window.innerWidth - 36) / w, (window.innerHeight - 96) / h);
      stage.style.transform = 'translate(-50%,-50%) scale(' + k + ')';
    }

    function close() {
      if (!box) return;
      if (window.__closeCardPopups) window.__closeCardPopups();
      try {
        var nodes = box.querySelectorAll('*');
        for (var i = 0; i < nodes.length; i++) {
          if (typeof nodes[i].__onUnmount === 'function') {
            try { nodes[i].__onUnmount(); } catch (err) { }
            nodes[i].__onUnmount = null;
          }
        }
      } catch (e) { }
      if (window.Widgets && window.Widgets.disposeWithin) window.Widgets.disposeWithin(box);
      try { box.parentNode.removeChild(box); } catch (e) { }
      box = null;
      window.removeEventListener('resize', fit);
      if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
    }

    return { open: open, close: close, isOpen: function () { return !!box; } };
  })();
  window.PaneZoom = PaneZoom;

  window.onAndroidPause = function () {
    stopTimers();
    if (window.VehiclePanel && window.VehiclePanel.onPause) window.VehiclePanel.onPause();
  };

  window.onAndroidResume = function () {
    startTimers();
    tickClock();
    tickStatus(false);
    tickMedia();
    if (window.VehiclePanel && window.VehiclePanel.onResume) window.VehiclePanel.onResume();
  };

  window.onAndroidMediaReady = function () {
    SYS.media.rescan();
    if (window.MusicPage && window.MusicPage.reload) window.MusicPage.reload();
  };

  window.onAndroidNewIntent = function () {
    closeAllOverlays();
    goHost(pages[0] ? pages[0].dataset.host : 'RIGHT');
  };

  window.onAppsUpdated = function () {
    // 后台扫描完成或新装/卸载 App 后，立即更新列表并重绘右侧应用卡片与应用抽屉（不打断运行中的虚拟屏卡片）
    cachedApps = null;
    var list = readApps(false);
    try { if (window.Widgets && window.Widgets.setApps) window.Widgets.setApps(list); } catch (e) { }
    try { if (window.AppDrawer && window.AppDrawer.refresh) window.AppDrawer.refresh(false); } catch (e) { }
  };

  window.onCloneUpdated = function (info) {
    info = info || {};
    var appName = info.pkg || '';
    try {
      var list = cachedApps || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].pkg === info.pkg) { appName = list[i].name || appName; break; }
      }
    } catch (e) { }
    if (info.action === 'create') {
      toast(info.ok ? ('分身已创建：' + appName) : ('创建分身失败：' + (info.msg || '未知错误')));
    } else if (info.action === 'remove') {
      toast(info.ok ? ('已删除分身：' + appName) : ('删除分身失败：' + (info.msg || '未知错误')));
    }
    try { if (window.Widgets && window.Widgets.refreshClones) window.Widgets.refreshClones(); } catch (e) { }
  };

  /* ───────── 6. 对外 API ───────── */
  var toastTimer;
  function toast(msg) {
    if (!toastEl) { SYS.toast(msg); return; }
    toastEl.textContent = msg;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('on'); }, 1600);
  }

  function goHost(name) {
    var i = pages.map(function (p) { return p.dataset.host; }).indexOf(name);
    if (i < 0) return;
    activeIndex = i;
    pager.scrollTo({ left: i * pageWidth(), behavior: 'smooth' });
    syncDots();
  }

  window.Launcher = {
    toast: toast,
    goHost: goHost,
    currentHost: currentHost,
    addAppToDock: addAppToDock,
    removeDockItem: removeDockItem,
    resetDock: resetDock,
    rebuild: function (preserve) { build(preserve !== false); },
    apps: function (force) { return SYS.apps(!!force); },
    status: function () { return statusCache; },
    tickClock: tickClock,
    paintWeather: function (scope) {
      if (lastWeatherObj) paintWeatherObj(lastWeatherObj, scope);
      else tickWeather(false);
    },
    refreshWeather: function (manual) {
      tickWeather(!!manual);
      if (manual) {
        setTimeout(function () {
          tickWeather(false);
          if (lastWeatherObj && lastWeatherObj.temp) {
            toast('实时天气：' + (lastWeatherObj.city ? (lastWeatherObj.city + ' · ') : '') + lastWeatherObj.temp + '° ' + (lastWeatherObj.desc || ''));
          } else {
            toast('正在同步实时天气…');
          }
        }, 1200);
      }
    },
    openSheet: function () { if (window.AppDrawer) window.AppDrawer.open(); },
    closeSheet: function () { if (window.AppDrawer) window.AppDrawer.close(); },
    nextHost: function () { goHost(pages[Math.min(pages.length - 1, activeIndex + 1)].dataset.host); },
    prevHost: function () { goHost(pages[Math.max(0, activeIndex - 1)].dataset.host); }
  };

  /* ───────── 7. 启动（只拉一次应用、只 build 一次） ───────── */
  function init() {
    // 确保 SettingsPanel 在 window.SYS 就绪后从原生 SharedPreferences 同步用户全部配置
    try { if (window.SettingsPanel && window.SettingsPanel.reload) window.SettingsPanel.reload(); } catch (e) { }
    try { if (window.refreshLauncherTopSpacing) window.refreshLauncherTopSpacing(); } catch (e) { }
    var appList = readApps(false);
    try { window.Widgets.setApps(appList); } catch (e) { }
    build(false);
    tickClock();
    tickStatus(false);
    tickMedia();
    startTimers();

    document.addEventListener('keydown', function (e) {
      var k = e.key || '';
      if (k === 'Escape' || k === 'Esc' || e.keyCode === 27) {
        if (LyricWall.isOpen()) { LyricWall.close(); e.preventDefault(); }
        else if (PaneZoom.isOpen()) { PaneZoom.close(); e.preventDefault(); }
      }
    });

    window.addEventListener('resize', debounce(function () {
      fitAll();
      pager.scrollLeft = activeIndex * pageWidth();
      if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
    }, 120));
    pager.addEventListener('scroll', debounce(function () {
      var pw = pageWidth();
      if (pw > 0) activeIndex = Math.round(pager.scrollLeft / pw);
      syncDots();
    }, 80), { passive: true });

    try { if (window.AppDrawer) window.AppDrawer.mount(document.getElementById('appsheet')); } catch (e) { }
    try { if (window.SettingsPanel) window.SettingsPanel.mount(document.getElementById('settings')); } catch (e) { }
    try { if (window.MusicPage) window.MusicPage.mount(document.getElementById('musicpage')); } catch (e) { }
    try { if (window.VehiclePanel) window.VehiclePanel.mount(document.getElementById('vehiclepanel')); } catch (e) { }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        stopTimers();
      } else {
        startTimers(); tickClock(); tickStatus(false); tickMedia();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
