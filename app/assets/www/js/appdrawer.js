/* appdrawer.js — 应用抽屉（车机桌面 WebView 模块）
 *
 * 纯 ES5 / 无框架 / 无构建。直接 <script> 引入即可。
 *
 * 依赖：
 *   window.Android  原生 Bridge（浏览器调试时不存在，本文件自带 mock 兜底）
 *   window.SYS      宿主适配层，可能整块未定义 —— 先兜底成空对象，调用前判断
 *
 * 对外接口：
 *   window.AppDrawer = { mount, open, close, toggle, isOpen, refresh }
 *
 * 用法：
 *   AppDrawer.mount(document.getElementById('appsheet'));
 *   AppDrawer.open();
 */
(function (global) {
  'use strict';

  /* 宿主适配层兜底：可能整块都没定义；真正调用时再取一次 global.SYS（宿主可能后注入） */
  var SYS = global.SYS || {};

  /* ── 可调参数 ───────────────────────────────────────────── */
  var PAGE_SIZE = 80;   /* 首屏渲染 80 条，滚动到底再追加 80 条 */
  var PRESS_MS = 500;   /* 长按阈值 */
  var MENU_GAP = 6;     /* 菜单相对指针的偏移 */
  var MENU_EDGE = 8;    /* 菜单与视口边缘的安全边距 */

  /* ── 浏览器 mock（没有 Android Bridge 时使用，12 个应用，icon 留空走色块兜底） ── */
  var MOCK_APPS = [
    { name: '高德地图', pkg: 'com.autonavi.amapauto', system: false, icon: '' },
    { name: 'QQ音乐', pkg: 'com.tencent.qqmusic', system: false, icon: '' },
    { name: '电话', pkg: 'com.android.dialer', system: true, icon: '' },
    { name: '空调', pkg: 'com.egogame.car.hvac', system: false, icon: '' },
    { name: '车辆', pkg: 'com.egogame.car.vehicle', system: false, icon: '' },
    { name: '相机', pkg: 'com.android.camera', system: true, icon: '' },
    { name: '相册', pkg: 'com.android.gallery3d', system: true, icon: '' },
    { name: '收音机', pkg: 'com.egogame.car.radio', system: false, icon: '' },
    { name: '蓝牙', pkg: 'com.android.bluetooth', system: true, icon: '' },
    { name: '应用商店', pkg: 'com.android.vending', system: true, icon: '' },
    { name: '设置', pkg: 'com.android.settings', system: true, icon: '' },
    { name: '视频', pkg: 'com.egogame.car.video', system: false, icon: '' }
  ];

  /* ── 状态 ───────────────────────────────────────────────── */
  var containerEl = null;
  var root = null;
  var mask = null;
  var panel = null;
  var searchWrap = null;
  var inputEl = null;
  var sortSel = null;
  var gridEl = null;
  var scrollEl = null;
  var emptyEl = null;
  var toastEl = null;
  var menuEl = null;

  var allApps = [];       /* 归一化后的全量应用 */
  var viewList = [];      /* 过滤 + 排序后的结果 */
  var rendered = 0;       /* 已插入 DOM 的条数（分页游标） */
  var query = '';
  var sortMode = 'name';  /* name | system | third */

  var opened = false;
  var mounted = false;

  var menuApp = null;
  var menuVisible = false;

  var pressTimer = null;
  var pressItem = null;
  var pressX = 0;
  var pressY = 0;
  var suppressClick = false;

  var scrollTimer = null;
  var toastTimer = null;
  var filterTimer = null;

  /* Pointer / Touch 兼容：车机 WebView 版本参差，优先 PointerEvent */
  var hasPointer = !!global.PointerEvent;
  var EV_DOWN = hasPointer ? 'pointerdown' : 'touchstart';
  var EV_MOVE = hasPointer ? 'pointermove' : 'touchmove';
  var EV_UP = hasPointer ? 'pointerup' : 'touchend';
  var EV_CANCEL = hasPointer ? 'pointercancel' : 'touchcancel';

  /* ── 小工具（ES5，不依赖 className 之外的新 API） ─────────── */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.appendChild(document.createTextNode(String(text)));
    return n;
  }

  function hasClass(n, c) {
    if (!n) return false;
    return (' ' + (n.className || '') + ' ').indexOf(' ' + c + ' ') > -1;
  }

  function addClass(n, c) {
    if (!n || hasClass(n, c)) return;
    n.className = n.className ? n.className + ' ' + c : c;
  }

  function removeClass(n, c) {
    if (!n) return;
    var out = ' ' + (n.className || '') + ' ';
    out = out.replace(' ' + c + ' ', ' ');
    n.className = out.replace(/^\s+|\s+$/g, '');
  }

  function closest(node, cls) {
    var n = node;
    while (n && n !== root && n.nodeType === 1) {
      if (hasClass(n, cls)) return n;
      n = n.parentNode;
    }
    return null;
  }

  function isArray(v) {
    return Object.prototype.toString.call(v) === '[object Array]';
  }

  function point(e) {
    if (e && e.touches && e.touches.length) {
      return { x: e.touches[0].clientX, y: e.touches[0].clientY };
    }
    if (e && e.changedTouches && e.changedTouches.length) {
      return { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY };
    }
    return { x: e ? (e.clientX || 0) : 0, y: e ? (e.clientY || 0) : 0 };
  }

  function viewportW() {
    return global.innerWidth || document.documentElement.clientWidth || 0;
  }

  function viewportH() {
    return global.innerHeight || document.documentElement.clientHeight || 0;
  }

  function str(v) {
    return v === undefined || v === null ? '' : String(v);
  }

  /* 稳定哈希：给没有 icon 的应用生成固定的渐变色 */
  function hash(str1) {
    var h = 5381;
    var i;
    for (i = 0; i < str1.length; i++) h = ((h << 5) + h + str1.charCodeAt(i)) & 0x7fffffff;
    return h;
  }

  function initial(name) {
    var s = str(name).replace(/^\s+|\s+$/g, '');
    return s ? s.charAt(0).toUpperCase() : '?';
  }

  /* ── Bridge 调用（全部 try/catch，Bridge 不存在时静默失败） ── */
  function bridgeCall(fn, arg) {
    var b = global.Android;
    var s = global.SYS || SYS;
    if (b && typeof b[fn] === 'function') {
      try {
        b[fn](arg);
        return true;
      } catch (e) { /* 原生失败再试适配层 */ }
    }
    if (s && typeof s[fn] === 'function') {
      try {
        s[fn](arg);
        return true;
      } catch (e2) { /* 静默 */ }
    }
    return false;
  }

  function bridgeApps() {
    var b = global.Android;
    var raw = null;
    if (!b || typeof b.apps !== 'function') return null;
    try {
      raw = b.apps();
    } catch (e) {
      return null;
    }
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch (e2) {
        return null;
      }
    }
    return isArray(raw) ? raw : null;
  }

  /* 归一化：任何脏数据都不让 UI 崩 */
  function normalize(raw) {
    var out = [];
    var i;
    for (i = 0; i < raw.length; i++) {
      var a = raw[i];
      if (!a || typeof a !== 'object') continue;
      var name = str(a.name);
      var pkg = str(a.pkg || a.package || a.packageName);
      if (!name && !pkg) continue;
      out.push({
        name: name || pkg,
        pkg: pkg,
        system: a.system === true || a.system === 'true' || a.system === 1,
        icon: str(a.icon),
        color: str(a.color),
        order: out.length
      });
    }
    return out;
  }

  /* 应用列表来源：优先复用 SYS.apps() 内存缓存，避免冷启动与每次打开重复全量编图标 */
  function readApps(force) {
    var s = global.SYS || SYS;
    if (s && typeof s.apps === 'function') {
      try {
        var viaSys = s.apps(!!force);
        if (typeof viaSys === 'string') viaSys = JSON.parse(viaSys);
        if (isArray(viaSys)) return normalize(viaSys);
      } catch (e) { }
    }
    var viaAndroid = bridgeApps();
    if (viaAndroid) return normalize(viaAndroid);
    return normalize(MOCK_APPS);
  }

  /* ── 提示条：抽屉可见时走面板内 toast，否则交给原生 ───────── */
  function toast(msg) {
    var m = str(msg);
    if (!m) return;
    /* 抽屉不可见时交给原生 toast；可见时用面板内 toast，避免双重提示 */
    if (!opened && bridgeCall('toast', m)) return;
    if (!toastEl) { bridgeCall('toast', m); return; }
    toastEl.textContent = m;
    addClass(toastEl, 'on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastTimer = null;
      removeClass(toastEl, 'on');
    }, 2000);
  }

  /* ── 样式注入（重复 mount 只注一次） ─────────────────────── */
  function injectStyle() {
    if (document.getElementById('appdrawer-style')) return;
    var st = document.createElement('style');
    st.id = 'appdrawer-style';
    st.type = 'text/css';
    st.appendChild(document.createTextNode(CSS));
    (document.head || document.documentElement).appendChild(st);
  }

  var CSS =
    '.ad-host{padding:0 !important;background:transparent !important;' +
      '-webkit-backdrop-filter:none !important;backdrop-filter:none !important;}\n' +
    'body.sys-top-bar-visible .ad-root{top:var(--sys-top-inset);height:calc(100% - var(--sys-top-inset));}\n' +
    '.ad-root{position:fixed;left:0;top:0;right:0;bottom:0;display:none;' +
      'align-items:center;justify-content:center;z-index:11000;color:#fff;' +
      'font-family:"HarmonyOS Sans SC","PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif;' +
      '-webkit-tap-highlight-color:transparent;-webkit-touch-callout:none;}\n' +
    '.ad-root.on{display:flex;}\n' +
    '.ad-mask{position:absolute;left:0;top:0;right:0;bottom:0;background:rgba(4,7,14,.52);}\n' +
    '.ad-panel{position:relative;display:flex;flex-direction:column;width:80%;max-width:1520px;height:84%;' +
      'border-radius:28px;background:rgba(13,18,31,.96);overflow:hidden;' +
      'border:1px solid rgba(255,255,255,.11);' +
      'box-shadow:0 34px 80px rgba(0,0,0,.62),inset 0 1px 0 rgba(255,255,255,.10);will-change:transform,opacity;}\n' +
    'html[data-theme="light"] .ad-panel{background:rgba(248,250,252,.98);color:#0F172A;border-color:rgba(15,23,42,.12);}\n' +
    'html[data-theme="light"] .ad-search,html[data-theme="light"] .ad-sort,html[data-theme="light"] .ad-close{background:rgba(15,23,42,.06);border-color:rgba(15,23,42,.12);color:#0F172A;}\n' +
    'html[data-theme="light"] .ad-input,html[data-theme="light"] .ad-sort select,html[data-theme="light"] .ad-name{color:#0F172A;}\n' +
    'html[data-theme="light"] .ad-menu{background:#fff;border-color:rgba(15,23,42,.14);}\n' +
    'html[data-theme="light"] .ad-mi{color:#0F172A;}\n' +
    '.ad-root.on .ad-panel{animation:adPanelIn .26s cubic-bezier(.22,.61,.36,1) both;}\n' +
    '@keyframes adPanelIn{from{opacity:0;transform:translateY(22px) scale(.985);}' +
      'to{opacity:1;transform:translateY(0) scale(1);}}\n' +
    '.ad-head{flex:0 0 auto;display:flex;align-items:center;padding:20px 24px 14px;}\n' +
    '.ad-title{flex:0 0 auto;font-size:calc(15px + .55vw);font-weight:700;letter-spacing:.5px;margin-right:16px;}\n' +
    '.ad-search{position:relative;flex:1 1 auto;display:flex;align-items:center;height:46px;min-width:0;' +
      'margin-right:14px;padding:0 14px 0 44px;border-radius:14px;' +
      'background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.10);' +
      'transition:border-color .18s,background .18s;}\n' +
    '.ad-search.focus{border-color:rgba(17,118,252,.75);background:rgba(17,118,252,.10);}\n' +
    '.ad-mag{position:absolute;left:14px;top:50%;margin-top:-9px;width:18px;height:18px;' +
      'color:rgba(255,255,255,.45);pointer-events:none;}\n' +
    '.ad-mag svg{display:block;width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:2;}\n' +
    '.ad-input{flex:1 1 auto;min-width:0;height:100%;margin:0;padding:0;border:0;outline:0;' +
      'background:transparent;color:#fff;font-family:inherit;font-size:calc(10px + .34vw);' +
      '-webkit-user-select:text;user-select:text;}\n' +
    '.ad-input::-webkit-input-placeholder{color:rgba(255,255,255,.38);}\n' +
    '.ad-sort{position:relative;flex:0 0 auto;display:flex;align-items:center;height:46px;' +
      'margin-right:14px;padding:0 34px 0 16px;border-radius:14px;' +
      'background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.10);}\n' +
    '.ad-sort select{-webkit-appearance:none;appearance:none;height:100%;margin:0;padding:0;border:0;' +
      'outline:0;background:transparent;color:#fff;font-family:inherit;' +
      'font-size:calc(9px + .30vw);cursor:pointer;}\n' +
    '.ad-sort option{background:#141a28;color:#fff;}\n' +
    '.ad-caret{position:absolute;right:13px;top:50%;margin-top:-3px;width:0;height:0;' +
      'border-left:5px solid transparent;border-right:5px solid transparent;' +
      'border-top:6px solid rgba(255,255,255,.6);pointer-events:none;}\n' +
    '.ad-close{flex:0 0 auto;display:flex;align-items:center;justify-content:center;width:44px;height:44px;' +
      'padding:0;border-radius:50%;border:1px solid rgba(255,255,255,.12);' +
      'background:rgba(255,255,255,.08);color:#fff;font-family:inherit;font-size:26px;line-height:1;' +
      'cursor:pointer;}\n' +
    '.ad-close:hover{background:rgba(255,255,255,.16);}\n' +
    '.ad-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;' +
      'padding:6px 24px 26px;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;contain:strict;}\n' +
    '.ad-scroll::-webkit-scrollbar{width:6px;}\n' +
    '.ad-scroll::-webkit-scrollbar-thumb{background:rgba(255,255,255,.14);border-radius:3px;}\n' +
    '.ad-grid{display:grid;grid-template-columns:repeat(var(--ad-cols,6),minmax(0,1fr));gap:12px;}\n' +
    '.ad-item{display:flex;flex-direction:column;align-items:center;min-width:0;padding:14px 8px 12px;' +
      'border-radius:18px;cursor:pointer;touch-action:pan-y;' +
      'contain:layout style paint;content-visibility:auto;contain-intrinsic-size:112px 116px;}\n' +
    '.ad-item:hover{background:rgba(255,255,255,.07);}\n' +
    '.ad-item:active{background:rgba(255,255,255,.12);}\n' +
    '.ad-item:focus{outline:2px solid rgba(17,118,252,.8);outline-offset:-2px;}\n' +
    '.ad-ico{display:flex;align-items:center;justify-content:center;' +
      'width:calc(56px * var(--icon-scale,1));height:calc(56px * var(--icon-scale,1));' +
      'flex:0 0 auto;margin-bottom:10px;border-radius:16px;overflow:hidden;}\n' +
    '.ad-ico img{display:block;width:100%;height:100%;object-fit:contain;}\n' +
    '.ad-ch{font-size:24px;font-weight:700;line-height:1;color:#fff;text-shadow:0 1px 2px rgba(0,0,0,.25);}\n' +
    '.ad-name{max-width:100%;font-size:calc(10px + .26vw);line-height:1.2;color:rgba(255,255,255,.90);' +
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}\n' +
    '.ad-empty{display:none;flex-direction:column;align-items:center;justify-content:center;' +
      'height:60%;color:rgba(255,255,255,.45);font-size:calc(11px + .32vw);letter-spacing:.5px;}\n' +
    '.ad-empty.on{display:flex;}\n' +
    '.ad-menu{position:absolute;display:none;min-width:190px;padding:8px;border-radius:16px;z-index:5;' +
      'background:rgba(18,24,38,.98);border:1px solid rgba(255,255,255,.12);' +
      'box-shadow:0 24px 60px rgba(0,0,0,.6);}\n' +
    '.ad-menu.on{display:block;}\n' +
    '.ad-mi{display:flex;align-items:center;height:42px;padding:0 14px;border-radius:10px;' +
      'font-size:calc(9px + .28vw);color:#fff;white-space:nowrap;cursor:pointer;}\n' +
    '.ad-mi:hover{background:rgba(255,255,255,.10);}\n' +
    '.ad-mi.danger{color:#FF6B6B;}\n' +
    '.ad-sep{height:1px;margin:6px 8px;background:rgba(255,255,255,.10);}\n' +
    '.ad-toast{position:absolute;left:50%;bottom:8%;transform:translate(-50%,12px);z-index:6;' +
      'max-width:70%;padding:12px 22px;border-radius:14px;text-align:center;color:#fff;' +
      'background:rgba(16,22,36,.96);border:1px solid rgba(255,255,255,.12);' +
      'font-size:calc(9px + .30vw);opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;}\n' +
    '.ad-toast.on{opacity:1;transform:translate(-50%,0);}\n';

  /* ── DOM 构建 ───────────────────────────────────────────── */
  function buildDom() {
    root = el('div', 'ad-root');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', '应用抽屉');
    root.setAttribute('aria-hidden', 'true');

    mask = el('div', 'ad-mask');
    root.appendChild(mask);

    panel = el('div', 'ad-panel');
    root.appendChild(panel);

    /* 顶栏 */
    var head = el('div', 'ad-head');
    head.appendChild(el('div', 'ad-title', '应用'));

    searchWrap = el('div', 'ad-search');
    var mag = el('span', 'ad-mag');
    /* 静态图标骨架，允许 innerHTML（不含任何外部数据） */
    mag.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<circle cx="11" cy="11" r="7"></circle>' +
      '<line x1="16.4" y1="16.4" x2="21" y2="21" stroke-linecap="round"></line></svg>';
    searchWrap.appendChild(mag);

    inputEl = document.createElement('input');
    inputEl.className = 'ad-input';
    inputEl.type = 'text';
    inputEl.setAttribute('placeholder', '搜索应用或包名');
    inputEl.setAttribute('autocomplete', 'off');
    inputEl.setAttribute('autocapitalize', 'off');
    inputEl.setAttribute('autocorrect', 'off');
    inputEl.setAttribute('spellcheck', 'false');
    searchWrap.appendChild(inputEl);
    head.appendChild(searchWrap);

    var sortWrap = el('div', 'ad-sort');
    sortSel = document.createElement('select');
    sortSel.setAttribute('aria-label', '排序');
    var opts = [
      { v: 'name', t: '名称' },
      { v: 'system', t: '系统优先' },
      { v: 'third', t: '第三方优先' }
    ];
    var i;
    for (i = 0; i < opts.length; i++) {
      var o = document.createElement('option');
      o.value = opts[i].v;
      o.appendChild(document.createTextNode(opts[i].t));
      sortSel.appendChild(o);
    }
    sortSel.value = sortMode;
    sortWrap.appendChild(sortSel);
    sortWrap.appendChild(el('span', 'ad-caret'));
    head.appendChild(sortWrap);

    var btnClose = el('button', 'ad-close');
    btnClose.type = 'button';
    btnClose.setAttribute('aria-label', '关闭');
    btnClose.appendChild(document.createTextNode('\u00D7'));
    head.appendChild(btnClose);

    panel.appendChild(head);

    /* 内容区 */
    scrollEl = el('div', 'ad-scroll');
    gridEl = el('div', 'ad-grid');
    scrollEl.appendChild(gridEl);

    emptyEl = el('div', 'ad-empty', '没有匹配的应用');
    scrollEl.appendChild(emptyEl);

    panel.appendChild(scrollEl);

    /* 上下文菜单：挂在 root 上而不是 panel 里，panel 的 overflow:hidden 会裁掉浮层 */
    menuEl = el('div', 'ad-menu');
    menuEl.setAttribute('role', 'menu');
    root.appendChild(menuEl);
    buildMenuItems();

    /* 面板内 toast */
    toastEl = el('div', 'ad-toast');
    toastEl.setAttribute('role', 'status');
    panel.appendChild(toastEl);

    /* 事件 */
    btnClose.addEventListener('click', function () {
      close();
    });
    mask.addEventListener('click', function () {
      close();
    });

    inputEl.addEventListener('focus', function () {
      addClass(searchWrap, 'focus');
    });
    inputEl.addEventListener('blur', function () {
      removeClass(searchWrap, 'focus');
    });
    inputEl.addEventListener('input', onFilterInput);
    inputEl.addEventListener('keydown', onSearchKey);
    /* 输入法在部分 WebView 里只触发 keyup，补一层 */
    inputEl.addEventListener('keyup', onFilterInput);

    sortSel.addEventListener('change', function () {
      sortMode = sortSel.value;
      render();
    });

    /* 列表交互：长按 / 右键 / 点击 / 键盘 */
    gridEl.addEventListener(EV_DOWN, onItemDown, false);
    gridEl.addEventListener(EV_MOVE, onItemMove, false);
    gridEl.addEventListener(EV_UP, onItemUp, false);
    gridEl.addEventListener(EV_CANCEL, onItemCancel, false);
    gridEl.addEventListener('contextmenu', onItemContextMenu, false);
    gridEl.addEventListener('click', onItemClick, false);
    gridEl.addEventListener('keydown', onItemKey, false);

    scrollEl.addEventListener('scroll', onScroll, false);

    document.addEventListener(EV_DOWN, onDocDown, true);
    document.addEventListener('keydown', onDocKey, false);
    global.addEventListener('resize', onResize, false);
  }

  /* ── 上下文菜单 ─────────────────────────────────────────── */
  function buildMenuItems() {
    var defs = [
      { k: 'open', t: '打开' },
      { k: 'dock', t: '添加到桌面' },
      { k: 'info', t: '应用详情' },
      { k: 'stop', t: '强制停止' },
      { k: 'sep' },
      { k: 'uninstall', t: '卸载', danger: true },
      { k: 'cancel', t: '取消' }
    ];
    var i;
    for (i = 0; i < defs.length; i++) {
      var d = defs[i];
      if (d.k === 'sep') {
        menuEl.appendChild(el('div', 'ad-sep'));
        continue;
      }
      var mi = el('div', 'ad-mi' + (d.danger ? ' danger' : ''), d.t);
      mi.setAttribute('role', 'menuitem');
      mi.setAttribute('data-act', d.k);
      mi.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        var act = this.getAttribute('data-act');
        runMenuAction(act);
      }, false);
      menuEl.appendChild(mi);
    }
  }

  function runMenuAction(act) {
    var app = menuApp;
    closeMenu();
    if (!app) return;
    if (act === 'cancel') return;
    if (act === 'open') { launch(app); return; }
    if (act === 'dock') { addToDock(app); return; }
    if (act === 'info') { openInfo(app); return; }
    if (act === 'stop') { stopApp(app); return; }
    if (act === 'uninstall') { uninstallApp(app); return; }
  }

  function openMenu(itemNode, x, y) {
    if (!menuEl || !itemNode || !itemNode._app) return;
    menuApp = itemNode._app;
    menuVisible = true;
    addClass(menuEl, 'on');
    menuEl.style.visibility = 'hidden';
    menuEl.style.left = '0px';
    menuEl.style.top = '0px';

    var w = menuEl.offsetWidth || 190;
    var h = menuEl.offsetHeight || 260;
    var vw = viewportW();
    var vh = viewportH();

    var left = x + MENU_GAP;
    var top = y + MENU_GAP;

    /* 右侧放不下 → 翻到左侧；上/下同理，最后做边缘夹取 */
    if (left + w > vw - MENU_EDGE) left = x - w - MENU_GAP;
    if (left < MENU_EDGE) left = MENU_EDGE;
    if (left + w > vw - MENU_EDGE) left = Math.max(MENU_EDGE, vw - MENU_EDGE - w);

    if (top + h > vh - MENU_EDGE) top = y - h - MENU_GAP;
    if (top < MENU_EDGE) top = MENU_EDGE;
    if (top + h > vh - MENU_EDGE) top = Math.max(MENU_EDGE, vh - MENU_EDGE - h);

    menuEl.style.left = left + 'px';
    menuEl.style.top = top + 'px';
    menuEl.style.visibility = '';
  }

  function closeMenu() {
    menuApp = null;
    if (!menuVisible) return;
    menuVisible = false;
    if (menuEl) {
      removeClass(menuEl, 'on');
      menuEl.style.visibility = '';
      menuEl.style.left = '';
      menuEl.style.top = '';
    }
  }

  /* ── 列表渲染（分页） ──────────────────────────────────── */
  function cmpName(a, b) {
    var x = a.name || '';
    var y = b.name || '';
    if (x !== y) {
      try {
        var r = x.localeCompare(y, 'zh-Hans-CN');
        if (r !== 0) return r;
      } catch (e) { /* 老引擎不支持 locale 参数，退回码位比较 */ }
      return x < y ? -1 : 1;
    }
    return a.order - b.order;
  }

  function computeList() {
    var q = str(query).replace(/^\s+|\s+$/g, '').toLowerCase();
    var out = [];
    var i;
    for (i = 0; i < allApps.length; i++) {
      var a = allApps[i];
      if (!q) { out.push(a); continue; }
      var hit = (a.name && a.name.toLowerCase().indexOf(q) > -1) ||
                (a.pkg && a.pkg.toLowerCase().indexOf(q) > -1);
      if (hit) out.push(a);
    }
    if (sortMode === 'system') {
      out.sort(function (a, b) {
        if (a.system !== b.system) return a.system ? -1 : 1;
        return cmpName(a, b);
      });
    } else if (sortMode === 'third') {
      out.sort(function (a, b) {
        if (a.system !== b.system) return a.system ? 1 : -1;
        return cmpName(a, b);
      });
    } else {
      out.sort(cmpName);
    }
    return out;
  }

  /* icon 字段可能是 data URI / http 链接 / 相对文件名；
     也可能只是 "nav" 这种图标名——后者不能直接塞给 <img>，走色块兜底 */
  function looksLikeImage(src) {
    var s = str(src).replace(/^\s+|\s+$/g, '');
    if (!s) return false;
    if (/^data:image\//i.test(s)) return true;
    if (/^https?:\/\//i.test(s)) return true;
    if (/^(file|content|blob):/i.test(s)) return true;
    if (/\.(png|jpe?g|webp|gif|svg|bmp)(\?|#|$)/i.test(s)) return true;
    return false;
  }

  function iconNode(app) {
    var ico = el('div', 'ad-ico');
    var c = str(app.color);

    if (c && /^(linear|radial)-gradient\(/i.test(c)) {
      ico.style.background = c;
    } else if (c && /^#[0-9a-fA-F]{3,8}$/.test(c)) {
      ico.style.background = c;
    } else {
      var h = hash(app.pkg || app.name || '');
      var hue = h % 360;
      ico.style.background = 'linear-gradient(140deg,hsl(' + hue + ',68%,56%),hsl(' +
        ((hue + 40) % 360) + ',72%,40%))';
    }

    function paintChar() {
      while (ico.firstChild) ico.removeChild(ico.firstChild);
      ico.appendChild(el('span', 'ad-ch', initial(app.name)));
    }

    if (looksLikeImage(app.icon)) {
      var fallbackBg = ico.style.background;
      var img = document.createElement('img');
      img.setAttribute('alt', '');
      img.setAttribute('draggable', 'false');
      img.setAttribute('loading', 'lazy');
      img.decoding = 'async';
      img.onerror = function () {
        img.onerror = null;
        ico.style.background = fallbackBg;
        paintChar();
      };
      img.src = app.icon;
      ico.style.background = 'transparent';
      ico.appendChild(img);
    } else {
      paintChar();
    }
    return ico;
  }

  function itemNode(app) {
    var it = el('div', 'ad-item');
    it.setAttribute('role', 'button');
    it.setAttribute('tabindex', '0');
    it.setAttribute('title', app.name);
    it._app = app;

    it.appendChild(iconNode(app));
    /* 名称一律走 createTextNode，应用名里带引号/尖括号也不会被解析 */
    it.appendChild(el('div', 'ad-name', app.name));
    return it;
  }

  function appendChunk() {
    if (!gridEl) return rendered;
    var end = Math.min(rendered + PAGE_SIZE, viewList.length);
    var frag = document.createDocumentFragment();
    var i;
    for (i = rendered; i < end; i++) frag.appendChild(itemNode(viewList[i]));
    gridEl.appendChild(frag);
    rendered = end;
    return rendered;
  }

  /* 首屏若未撑满滚动区（超大视口），继续追加直到出现滚动条 */
  function fillViewport() {
    if (!opened || !scrollEl) return;
    var guard = 0;
    while (rendered < viewList.length && guard < 12) {
      if (scrollEl.scrollHeight > scrollEl.clientHeight + 4) return;
      var before = rendered;
      appendChunk();
      if (rendered === before) return;
      guard++;
    }
  }

  function render() {
    if (!gridEl) return;
    viewList = computeList();
    rendered = 0;
    while (gridEl.firstChild) gridEl.removeChild(gridEl.firstChild);

    appendChunk();

    if (viewList.length === 0) addClass(emptyEl, 'on');
    else removeClass(emptyEl, 'on');

    if (scrollEl) scrollEl.scrollTop = 0;
    fillViewport();
  }

  function onScroll() {
    if (scrollTimer) return;
    scrollTimer = setTimeout(function () {
      scrollTimer = null;
      if (!scrollEl || rendered >= viewList.length) return;
      /* 距底部 240px 内即预取下一批 */
      if (scrollEl.scrollTop + scrollEl.clientHeight >= scrollEl.scrollHeight - 240) appendChunk();
    }, 90);
  }

  /* ── 交互 ───────────────────────────────────────────────── */
  function onFilterInput() {
    if (filterTimer) clearTimeout(filterTimer);
    filterTimer = setTimeout(function () {
      filterTimer = null;
      var v = inputEl ? inputEl.value : '';
      if (v === query) return;
      query = v;
      render();
    }, 120);
  }

  function onSearchKey(e) {
    var k = e.key || '';
    if (k === 'Enter' || e.keyCode === 13 || e.which === 13) {
      e.preventDefault();
      if (viewList.length) launch(viewList[0]);
    }
  }

  function onItemDown(e) {
    if (e && typeof e.button === 'number' && e.button > 0) return; /* 右键交给 contextmenu */
    var t = closest(e.target, 'ad-item');
    if (!t) return;
    var p = point(e);
    pressItem = t;
    pressX = p.x;
    pressY = p.y;
    suppressClick = false;
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = setTimeout(function () {
      pressTimer = null;
      if (!pressItem) return;
      suppressClick = true;
      openMenu(pressItem, pressX, pressY);
    }, PRESS_MS);
  }

  function onItemMove(e) {
    if (!pressTimer) return;
    var p = point(e);
    var dx = p.x - pressX;
    var dy = p.y - pressY;
    if (dx * dx + dy * dy > 100) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
  }

  function onItemUp() {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
    pressItem = null;
  }

  function onItemCancel() {
    if (pressTimer) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
    pressItem = null;
    pressX = 0;
    pressY = 0;
  }

  function onItemContextMenu(e) {
    e.preventDefault();
    var t = closest(e.target, 'ad-item');
    if (!t) { closeMenu(); return; }
    suppressClick = true;
    openMenu(t, e.clientX || 0, e.clientY || 0);
  }

  function onItemClick(e) {
    var t = closest(e.target, 'ad-item');
    if (!t) return;
    if (suppressClick) { suppressClick = false; return; }
    if (menuVisible) { closeMenu(); return; }
    launch(t._app);
  }

  function onItemKey(e) {
    var k = e.key || '';
    if (k === 'Enter' && e.target && hasClass(e.target, 'ad-item')) {
      e.preventDefault();
      launch(e.target._app);
    }
  }

  function onDocDown(e) {
    if (!menuVisible) return;
    if (menuEl && menuEl.contains && menuEl.contains(e.target)) return;
    if (closest(e.target, 'ad-item')) suppressClick = true;
    closeMenu();
  }

  function onDocKey(e) {
    var k = e.key || '';
    if (k === 'Escape' || k === 'Esc' || e.keyCode === 27) {
      if (!opened && !menuVisible) return;
      closeMenu();
      close();
    }
  }

  function onResize() {
    closeMenu();
  }

  /* ── 动作 ───────────────────────────────────────────────── */
  function launch(app) {
    if (!app) return;
    closeMenu();
    var b = global.Android;
    if (b && typeof b.launch === 'function') {
      try {
        var ok = b.launch(app.pkg);
        if (ok === false) {
          toast('无法启动：' + app.name);
          return;
        }
        close();
        return;
      } catch (e) {
        toast('启动失败：' + app.name);
        return;
      }
    }
    var s = global.SYS || SYS;
    if (s && typeof s.launch === 'function') {
      s.launch(app.pkg);
      close();
      return;
    }
    toast('调试模式：无法启动 ' + app.name);
  }

  function addToDock(app) {
    if (!app) return;
    var L = global.Launcher;
    if (L && typeof L.addAppToDock === 'function') {
      try {
        L.addAppToDock(app.pkg, app.name);
      } catch (e) {
        toast('添加到桌面失败');
      }
      return;
    }
    toast('宿主未提供 addAppToDock');
  }

  function openInfo(app) {
    if (!app) return;
    if (!bridgeCall('appInfo', app.pkg)) toast('调试模式：应用详情（无 Android Bridge）');
  }

  function stopApp(app) {
    if (!app) return;
    var b = global.Android;
    if (b && typeof b.stop === 'function') {
      try {
        var ok = b.stop(app.pkg);
        toast(ok === false ? ('无法停止：' + app.name) : ('已请求停止：' + app.name));
        return;
      } catch (e) {
        toast('停止失败：' + app.name);
        return;
      }
    }
    toast('调试模式：强制停止（无 Android Bridge）');
  }

  function uninstallApp(app) {
    if (!app) return;
    if (!bridgeCall('uninstall', app.pkg)) toast('调试模式：卸载（无 Android Bridge）');
  }

  /* ── 生命周期 ──────────────────────────────────────────── */
  function applyLayout() {
    if (!gridEl) return;
    var cols = 6;
    try {
      if (global.SettingsPanel && global.SettingsPanel.get) {
        cols = Math.max(3, Math.min(8, parseInt(global.SettingsPanel.get('gridCols', 6), 10) || 6));
      }
    } catch (e) { }
    gridEl.style.setProperty('--ad-cols', String(cols));
  }

  function mount(container) {
    if (!container || container.nodeType !== 1) return;
    injectStyle();

    /* 重复 mount 到同一容器：直接返回，样式与 DOM 都不重建 */
    if (mounted && root && containerEl === container) return;

    if (root && root.parentNode) root.parentNode.removeChild(root);

    containerEl = container;
    addClass(container, 'ad-host');
    buildDom();
    applyLayout();
    container.appendChild(root);

    mounted = true;
    opened = false;
  }

  var focusTimer = null;

  function open() {
    if (!mounted || !root) return;
    applyLayout();
    if (opened) {
      refresh(false);
      focusInput();
      return;
    }
    opened = true;
    addClass(root, 'on');
    if (containerEl) addClass(containerEl, 'on');
    root.setAttribute('aria-hidden', 'false');

    query = '';
    if (inputEl) inputEl.value = '';
    refresh(false);

    /* 等滑入动画结束再 focus，避免软键盘抖动；关闭时及时取消防隐藏聚焦 */
    if (focusTimer) clearTimeout(focusTimer);
    focusTimer = setTimeout(function () {
      focusTimer = null;
      focusInput();
    }, 260);
  }

  function focusInput() {
    if (!opened || !inputEl) return;
    try {
      inputEl.focus({ preventScroll: true });
    } catch (e) {
      try { inputEl.focus(); } catch (e2) { /* 忽略 */ }
    }
  }

  function close() {
    if (!mounted || !root) return;
    opened = false;
    if (focusTimer) { clearTimeout(focusTimer); focusTimer = null; }
    closeMenu();
    if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
    suppressClick = false;
    removeClass(root, 'on');
    if (containerEl) removeClass(containerEl, 'on');
    root.setAttribute('aria-hidden', 'true');
    if (inputEl) {
      try { inputEl.blur(); } catch (e) { /* 忽略 */ }
    }
  }

  function toggle() {
    if (opened) close();
    else open();
  }

  function isOpen() {
    return opened;
  }

  function refresh(force) {
    if (!mounted) return;
    allApps = readApps(!!force);
    render();
  }

  global.AppDrawer = {
    mount: mount,
    open: open,
    close: close,
    toggle: toggle,
    isOpen: isOpen,
    refresh: refresh,
    applyLayout: applyLayout
  };
}(window));
