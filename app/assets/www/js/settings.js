/* settings.js — 设置面板（自绘，无框架）
   修复：
   1) 补齐 toast 函数，修复「复制诊断」ReferenceError；
   2) 修复亮度/音量同步（仅在用户拖动时写入原生 0~100 百分比，不再用错误的 *2.55 或打开页面覆盖系统音量）；
   3) 网格列/行/图标缩放修改时立即重建桌面并通知 AppDrawer；
   4) 补齐「三分屏应用打开方式」（智能降级 / 仅原生窗格 / 全屏启动）与版本号同步；
   5) 删除死代码 seg()/CONF/NATIVE，避免与 launcher.js 重复挂载。 */

(function () {
  'use strict';
  if (window.SettingsPanel && window.SettingsPanel.__v) return;

  var DEFAULTS = {
    theme: 'auto',
    accent: '#1176FC',
    wallpaper: 'gradient',
    gridCols: 4,
    iconScale: 1,
    showLabels: true,
    dockLabels: false,
    desktopLayout: 'three',
    dockPosition: 'left',
    topSpacing: 'reserve',
    clock24h: true,
    showSeconds: false,
    reduceMotion: false,
    splitAppMode: 'auto',
    brightness: 70,
    volume: 60
  };
  var ACCENTS = ['#1176FC', '#2DD4BF', '#F97316', '#A855F7', '#22C55E', '#EF4444'];

  var state = null;
  var root = null, drawer = null, body = null;
  var listeners = [];

  function S() { return window.SYS || {}; }

  function toast(msg) {
    if (window.Launcher && window.Launcher.toast) window.Launcher.toast(msg);
    else if (S().toast) S().toast(msg);
  }

  function prefsGet(k, d) {
    var p = S().prefs;
    if (p && p.get) { try { var v = p.get(k, d); return v === undefined || v === null || v === '' ? d : v; } catch (e) { } }
    if (window.Android && typeof window.Android.prefs === 'function') {
      try {
        var av = window.Android.prefs('get', k, d == null ? '' : String(d));
        return av === undefined || av === null || av === '' ? d : av;
      } catch (e) { }
    }
    try { var lv = localStorage.getItem('flynn.' + k); return lv == null ? d : lv; } catch (e) { return d; }
  }

  function prefsPut(k, v) {
    var p = S().prefs;
    if (p && p.put) { try { p.put(k, v); return; } catch (e) { } }
    if (window.Android && typeof window.Android.prefs === 'function') {
      try { window.Android.prefs('put', k, String(v)); return; } catch (e) { }
    }
    try { localStorage.setItem('flynn.' + k, String(v)); } catch (e) { }
  }

  var systemDarkCache = null;

  function detectSystemDark() {
    try {
      if (window.Android && typeof window.Android.isSystemDark === 'function') {
        var live = !!window.Android.isSystemDark();
        systemDarkCache = live;
        return live;
      }
    } catch (e) { }
    if (systemDarkCache !== null) return systemDarkCache;
    try {
      if (window.matchMedia) return !!window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch (e) { }
    return false;
  }

  function effectiveTheme() {
    if (!state) load();
    if (state.theme === 'dark') return 'dark';
    if (state.theme === 'light') return 'light';
    return detectSystemDark() ? 'dark' : 'light';
  }

  function load() {
    state = {};
    // 升级后默认切一次为「跟随系统」日夜同步，后续完全尊重用户手动切换
    if (!prefsGet('set.theme.autov2', '')) {
      prefsPut('set.theme', 'auto');
      prefsPut('set.theme.autov2', '1');
    }
    for (var k in DEFAULTS) {
      var d = DEFAULTS[k];
      var raw = prefsGet('set.' + k, null);
      if (raw === null) { state[k] = d; continue; }
      if (typeof d === 'number') {
        var n = parseFloat(raw);
        state[k] = isFinite(n) ? n : d;
      } else if (typeof d === 'boolean') {
        state[k] = String(raw) === 'true';
      } else {
        state[k] = String(raw);
      }
    }
  }

  function get(k, def) { if (!state) load(); return state[k] === undefined ? def : state[k]; }

  function set(k, v) {
    if (!state) load();
    var changed = state[k] !== v;
    state[k] = v;
    prefsPut('set.' + k, v);
    if (isOpen()) sync();
    else apply();

    // 仅在显式调节亮度/音量时写原生（避免改主题时把系统音量覆盖掉）
    if (k === 'brightness' && S().brightness) S().brightness(v);
    if (k === 'volume' && S().volume) S().volume(v);

    // 桌面布局类选项即时生效
    if (changed && k === 'topSpacing' && window.refreshLauncherTopSpacing) window.refreshLauncherTopSpacing();
    if (changed && (k === 'desktopLayout' || k === 'dockPosition') && window.Launcher && window.Launcher.rebuild) window.Launcher.rebuild(true);
    if (changed && (k === 'gridCols' || k === 'iconScale')) {
      if (window.Launcher && window.Launcher.rebuild) window.Launcher.rebuild(true);
      if (window.AppDrawer && window.AppDrawer.applyLayout) window.AppDrawer.applyLayout();
    }
    if (changed && (k === 'clock24h' || k === 'showSeconds')) {
      if (window.Launcher && window.Launcher.tickClock) window.Launcher.tickClock();
    }

    for (var i = 0; i < listeners.length; i++) { try { listeners[i](k, v, state); } catch (e) { } }
    try { document.dispatchEvent(new CustomEvent('flynn:setting', { detail: { key: k, value: v } })); } catch (e) { }
  }

  function apply() {
    var h = document.documentElement;
    var eff = effectiveTheme();
    h.setAttribute('data-theme', eff);
    if (window.Android && typeof window.Android.setBackdropStyle === 'function') h.classList.add('native-bg');
    h.style.setProperty('--accent', state.accent);
    h.style.setProperty('--accent-2', state.accent);
    h.style.setProperty('--icon-scale', String(state.iconScale));
    var b = document.body;
    if (b) {
      b.classList.toggle('reduce-motion', !!state.reduceMotion);
      b.classList.toggle('no-app-labels', !state.showLabels);
      b.classList.toggle('show-dock-labels', !!state.dockLabels);
      b.setAttribute('data-wallpaper', state.wallpaper);
    }
    try {
      if (window.Android && typeof window.Android.setStatusBarAppearance === 'function') {
        window.Android.setStatusBarAppearance(eff === 'light');
      }
      if (window.Android && typeof window.Android.setBackdropStyle === 'function') {
        window.Android.setBackdropStyle(eff, state.wallpaper || 'gradient');
      }
    } catch (e) { }
  }

  window.onSystemThemeChanged = function (isDark) {
    systemDarkCache = !!isDark;
    if (!state) load();
    if (state.theme === 'auto') apply();
  };
  try {
    if (window.matchMedia) {
      var mq = window.matchMedia('(prefers-color-scheme: dark)');
      var onMq = function (ev) {
        if (window.Android && typeof window.Android.isSystemDark === 'function') return;
        systemDarkCache = !!(ev && ev.matches);
        if (state && state.theme === 'auto') apply();
      };
      if (mq.addEventListener) mq.addEventListener('change', onMq);
      else if (mq.addListener) mq.addListener(onMq);
    }
  } catch (e) { }

  /* ───────── DOM ───────── */
  function el(tag, cls, text) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text != null) d.textContent = text;
    return d;
  }

  function row(label, control, hint) {
    var r = el('div', 'st-row');
    var left = el('div', 'st-left');
    left.appendChild(el('div', 'st-label', label));
    if (hint) left.appendChild(el('div', 'st-hint', hint));
    r.appendChild(left);
    r.appendChild(control);
    return r;
  }

  function segControl(key, pairs) {
    var wrap = el('div', 'st-seg');
    wrap.dataset.key = key;
    pairs.forEach(function (p) {
      var b = el('button', 'st-seg-btn', p[1]);
      b.type = 'button';
      b.dataset.v = p[0];
      b.addEventListener('click', function () { set(key, p[0]); sync(); });
      wrap.appendChild(b);
    });
    return wrap;
  }

  function dots() {
    var wrap = el('div', 'st-dots');
    ACCENTS.forEach(function (c) {
      var b = el('button', 'st-dot');
      b.type = 'button';
      b.style.background = c;
      b.dataset.v = c;
      b.addEventListener('click', function () { set('accent', c); sync(); });
      wrap.appendChild(b);
    });
    return wrap;
  }

  function switchCtl(key) {
    var b = el('button', 'st-switch');
    b.type = 'button';
    b.dataset.key = key;
    b.setAttribute('role', 'switch');
    b.appendChild(el('i', 'st-knob'));
    b.addEventListener('click', function () { set(key, !get(key)); sync(); });
    return b;
  }

  function stepper(key, min, max, step) {
    var wrap = el('div', 'st-step');
    wrap.dataset.key = key;
    var minus = el('button', 'st-step-btn', '−');
    var val = el('span', 'st-step-val', String(get(key)));
    var plus = el('button', 'st-step-btn', '+');
    minus.type = plus.type = 'button';
    minus.addEventListener('click', function () { set(key, Math.max(min, get(key) - step)); sync(); });
    plus.addEventListener('click', function () { set(key, Math.min(max, get(key) + step)); sync(); });
    wrap.appendChild(minus); wrap.appendChild(val); wrap.appendChild(plus);
    return wrap;
  }

  function slider(key, min, max, step, onInput) {
    var wrap = el('div', 'st-slider');
    wrap.dataset.key = key;
    var input = document.createElement('input');
    input.type = 'range';
    input.min = min; input.max = max; input.step = step || 1;
    input.value = get(key);
    var out = el('span', 'st-slider-val', String(get(key)));
    input.addEventListener('input', function () {
      out.textContent = input.value;
      if (onInput) onInput(parseFloat(input.value));
    });
    input.addEventListener('change', function () { set(key, parseFloat(input.value)); });
    wrap.appendChild(input); wrap.appendChild(out);
    return wrap;
  }

  function section(title) {
    var s = el('div', 'st-sec');
    s.appendChild(el('div', 'st-sec-title', title));
    return s;
  }

  function buildBody() {
    body.textContent = '';

    var s1 = section('外观');
    s1.appendChild(row('桌面顶部留白', segControl('topSpacing', [['reserve', '留白'], ['none', '不留白']]), '系统状态栏显示时为桌面预留空间；不改变状态栏显示设置。'));
    s1.appendChild(row('主题风格', segControl('theme', [['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']])));
    s1.appendChild(row('强调色', dots()));
    var wall = el('div', 'st-btns');
    [['gradient', '渐变'], ['color', '纯色'], ['pick', '系统壁纸']].forEach(function (p) {
      var b = el('button', 'st-btn', p[1]);
      b.type = 'button';
      if (p[0] === 'pick') {
        b.addEventListener('click', function () {
          var A = window.Android;
          if (A && A.wallpaper) A.wallpaper(true); else if (S().openPanel) S().openPanel('display');
        });
      } else {
        b.dataset.v = p[0];
        b.addEventListener('click', function () { set('wallpaper', p[0]); sync(); });
      }
      wall.appendChild(b);
    });
    s1.appendChild(row('壁纸', wall));
    body.appendChild(s1);

    var s2 = section('桌面与分屏');
    s2.appendChild(row('桌面布局', segControl('desktopLayout', [['three', '三分屏'], ['two', '双分屏']]), '双分屏保留左、中两栏；拖动停靠位 0/⅓/½/⅔/1。'));
    s2.appendChild(row('Dock 栏位置', segControl('dockPosition', [['left', '放侧栏'], ['bottom', '放底栏']]), '侧栏为左侧竖排并让出底部行高；底栏为经典横排，卡片按完整舞台高度缩放。'));
    s2.appendChild(row('三分屏应用启动方式', segControl('splitAppMode', [
      ['auto', '智能自动'], ['adb', '本机 ADB'], ['sandbox', '虚拟沙箱'], ['fullscreen', '系统全屏']
    ]), '智能自动：优先本机 ADB 直连真实 App → 失败试沙箱 → 兜底全屏；选择单项则严格按该方式执行不静默降级'));

    var adbWrap = el('div', 'st-btns');
    adbWrap.style.alignItems = 'center';
    adbWrap.style.flexWrap = 'nowrap';
    var adbInfo = el('span', '', '检测中...');
    adbInfo.style.cssText = 'font-size:14px;font-weight:600;white-space:nowrap;margin-right:10px;';
    function paintAdbStatus(raw) {
      try {
        var st = typeof raw === 'object' && raw ? raw : (raw ? JSON.parse(raw) : null);
        if (st && st.connected) {
          adbInfo.textContent = '已连接 · Shell就绪 (127.0.0.1:' + st.port + ')';
          adbInfo.style.color = '#16A34A';
        } else if (st && st.authState === 'auth_failed') {
          adbInfo.textContent = 'Shell 密码被拒绝（端口 ' + (st.port > 0 ? st.port : '?') + '）';
          adbInfo.style.color = '#EF4444';
        } else if (st && st.authState === 'need_password') {
          adbInfo.textContent = '需要填写车机 ADB 密码（端口 ' + (st.port > 0 ? st.port : '?') + '）';
          adbInfo.style.color = '#F59E0B';
        } else {
          adbInfo.textContent = '未连接（请开无线调试/OTG-ADB）';
          adbInfo.style.color = '#EF4444';
        }
      } catch (e) {
        adbInfo.textContent = '浏览器预览';
      }
    }
    try {
      if (window.Android && typeof window.Android.adbStatus === 'function') {
        paintAdbStatus(window.Android.adbStatus());
      } else {
        adbInfo.textContent = '浏览器预览';
      }
    } catch (e) { adbInfo.textContent = '未知'; }
    var adbPendingToast = false;
    window.onAdbStatusUpdated = function (rawObj) {
      var raw = typeof rawObj === 'string' ? rawObj : JSON.stringify(rawObj || {});
      paintAdbStatus(raw);
      if (adbPendingToast) {
        adbPendingToast = false;
        try {
          var st = typeof rawObj === 'object' && rawObj ? rawObj : JSON.parse(raw || '{}');
          if (st.connected) toast('本机 ADB 已连接且 Shell 就绪：端口 ' + st.port);
          else if (st.authState === 'auth_failed') toast('车机 ADB 密码被拒绝，请检查下方密码是否正确');
          else if (st.authState === 'need_password') toast('车机要求输入 ADB 密码，请在下方填写后点击保存并连接');
          else toast('未检测到本机 ADB，请先开启车机无线调试或 OTG-ADB');
        } catch (e) { }
      }
    };
    var adbBtn = el('button', 'st-btn', '重新探测');
    adbBtn.type = 'button';
    adbBtn.addEventListener('click', function () {
      if (!window.Android || typeof window.Android.adbReconnect !== 'function') {
        toast('仅车机/安卓端支持本机 ADB 探测');
        return;
      }
      adbInfo.textContent = '正在探测与验证...';
      adbInfo.style.color = '#64748B';
      adbPendingToast = true;
      try {
        window.Android.adbReconnect();
      } catch (e) {
        adbPendingToast = false;
        adbInfo.textContent = '探测失败';
      }
    });
    adbWrap.appendChild(adbInfo);
    adbWrap.appendChild(adbBtn);
    s2.appendChild(row('本机 ADB 状态', adbWrap, 'Android 10~14 免 Shizuku 卡片内嵌真实 App 的通道状态'));

    var pwdWrap = el('div', 'st-btns');
    pwdWrap.style.alignItems = 'center';
    pwdWrap.style.flexWrap = 'nowrap';
    var pwdInput = document.createElement('input');
    pwdInput.type = 'text';
    pwdInput.className = 'st-input';
    pwdInput.placeholder = '留空则无密码（梧桐默认 adb36987）';
    pwdInput.autocomplete = 'off';
    pwdInput.spellcheck = false;
    try {
      if (window.Android && typeof window.Android.getAdbPassword === 'function') {
        pwdInput.value = window.Android.getAdbPassword() || '';
      } else {
        pwdInput.value = 'adb36987';
      }
    } catch (e) { pwdInput.value = 'adb36987'; }
    var pwdSave = el('button', 'st-btn', '保存并连接');
    pwdSave.type = 'button';
    pwdSave.addEventListener('click', function () {
      if (!window.Android || typeof window.Android.setAdbPassword !== 'function') {
        toast('仅车机/安卓端支持设置本机 ADB 密码');
        return;
      }
      window.Android.setAdbPassword(pwdInput.value.trim());
      adbInfo.textContent = '正在校验密码...';
      adbInfo.style.color = '#64748B';
      adbPendingToast = true;
      if (typeof window.Android.adbReconnect === 'function') {
        window.Android.adbReconnect();
      }
    });
    pwdWrap.appendChild(pwdInput);
    pwdWrap.appendChild(pwdSave);
    s2.appendChild(row('车机 ADB 密码', pwdWrap, '长安梧桐/vecentek 车机 Shell 首屏校验密码（默认 adb36987，普通安卓自动跳过）'));
    s2.appendChild(row('网格列数', stepper('gridCols', 3, 8, 1), '影响应用卡片与应用抽屉'));
    s2.appendChild(row('图标大小', slider('iconScale', 0.8, 1.4, 0.05)));
    s2.appendChild(row('显示应用名称', switchCtl('showLabels')));
    s2.appendChild(row('Dock 显示名称', switchCtl('dockLabels')));
    var resetWrap = el('div', 'st-btns');
    var rb = el('button', 'st-btn st-danger', '恢复默认 Dock');
    rb.type = 'button';
    rb.addEventListener('click', function () { if (window.Launcher && window.Launcher.resetDock) window.Launcher.resetDock(); });
    var rs = el('button', 'st-btn', '重置分屏比例');
    rs.type = 'button';
    rs.addEventListener('click', function () {
      function resetSplitKey(key, defN) {
        try {
          if (!S().prefs) return;
          var raw = S().prefs.get(key, '');
          if (!raw) return;
          var parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            var n = Array.isArray(parsed.slotTypes) ? parsed.slotTypes.length : defN;
            var eq = [];
            for (var qi = 0; qi < n; qi++) eq.push(1);
            parsed.spans = eq;
            parsed.viewportOffset = 0;
            S().prefs.put(key, JSON.stringify(parsed));
          } else {
            S().prefs.del(key);
          }
        } catch (e) {
          if (S().prefs) S().prefs.del(key);
        }
      }
      if (S().prefs) S().prefs.del('split.spans');
      resetSplitKey('split.state', 3);
      resetSplitKey('split.state.two', 2);
      if (window.Launcher && window.Launcher.rebuild) window.Launcher.rebuild(true);
      toast('分屏比例已重置（保留已配置的卡片类型）');
    });
    resetWrap.appendChild(rb);
    resetWrap.appendChild(rs);
    s2.appendChild(row('桌面布局', resetWrap, '恢复 Dock 默认项或三分屏 1:1:1 比例'));
    body.appendChild(s2);

    var s3 = section('时间');
    s3.appendChild(row('24 小时制', switchCtl('clock24h')));
    s3.appendChild(row('显示秒', switchCtl('showSeconds')));
    body.appendChild(s3);

    var s4 = section('声音与显示');
    var hasMa = false;
    try { hasMa = !!(window.Android && window.Android.hasMediaAccess && window.Android.hasMediaAccess()); } catch (e) { }
    var maWrap = el('div', 'st-btns');
    var maBtn = el('button', 'st-btn' + (hasMa ? ' is-on' : ''), hasMa ? '已开启' : '去开启通知权限');
    maBtn.type = 'button';
    maBtn.addEventListener('click', function () {
      if (window.Android && window.Android.openMediaAccess) window.Android.openMediaAccess();
      else toast('仅真机/模拟器支持系统通知权限设置');
    });
    maWrap.appendChild(maBtn);
    s4.appendChild(row('第三方音乐同步', maWrap, '开启通知读取权限以识别 QQ音乐 / 网易云等正在播放的歌曲'));
    s4.appendChild(row('亮度', slider('brightness', 5, 100, 1, function (v) {
      if (S().brightness) S().brightness(v);
    })));
    s4.appendChild(row('音量', slider('volume', 0, 100, 1, function (v) {
      if (S().volume) S().volume(v);
    })));
    body.appendChild(s4);

    var s5 = section('性能');
    s5.appendChild(row('减弱动效', switchCtl('reduceMotion'), '老车机性能较弱时建议开启'));
    body.appendChild(s5);

    var s6 = section('关于与诊断');
    var info = el('div', 'st-about');
    var p = {};
    try {
      p = (S().platform) ? S().platform() : { model: '浏览器预览', sdk: '-', display: window.innerWidth + 'x' + window.innerHeight, isCar: false, version: '4.17' };
    } catch (e) { p = { model: '浏览器预览', version: '4.17' }; }
    [
      ['设备', (p.model || '未知') + (p.brand ? ' / ' + p.brand : '')],
      ['系统', 'Android ' + (p.sdk === '-' ? '—' : p.sdk) + (p.isCar ? '（车机）' : '')],
      ['分辨率', p.display || '—'],
      ['版本', 'flynn桌面 ' + (p.version || '4.17')],
      ['说明', '无账号 · 无激活 · 无联网校验']
    ].forEach(function (kv) {
      var line = el('div', 'st-about-line');
      line.appendChild(el('span', 'k', kv[0]));
      line.appendChild(el('span', 'v', String(kv[1])));
      info.appendChild(line);
    });
    s6.appendChild(info);

    var dg = el('div', 'st-about st-diag');
    var d = null;
    try {
      if (window.Android && window.Android.diag) d = JSON.parse(window.Android.diag());
      else if (S().diag) d = S().diag();
    } catch (e) { d = { error: String(e) }; }
    window.__diag = d;
    [
      ['应用列表', d && d.apps != null ? d.apps + ' 个' : '浏览器预览'],
      ['本地音乐', d && d.tracks != null ? d.tracks + ' 首' : '—'],
      ['音频权限', d && d.readMediaAudio === 0 ? '已授予' : (d && d.readStorage === 0 ? '已授予(存储)' : (d && d.readMediaAudio === -1 ? '未授予' : '—'))],
      ['存储状态', d && d.externalStorage ? d.externalStorage : '—'],
      ['车控数据源', d && d.vehicle && d.vehicle.indexOf('"vhal"') >= 0 ? 'car_service (VHAL)' : (d && d.vehicle && d.vehicle.indexOf('"car"') >= 0 ? 'android.car' : '模拟值')],
      ['包名/系统', d ? (d.package || '-') + ' / SDK ' + d.sdk : '浏览器预览']
    ].forEach(function (kv) {
      var line = el('div', 'st-about-line');
      line.appendChild(el('span', 'k', kv[0]));
      line.appendChild(el('span', 'v', String(kv[1])));
      dg.appendChild(line);
    });
    var cp = el('button', 'st-btn', '复制诊断');
    cp.type = 'button';
    cp.addEventListener('click', function () {
      var txt = JSON.stringify(window.__diag || {}, null, 2);
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(txt).then(function () { toast('诊断已复制'); }, function () { fallbackCopy(txt); });
        } else {
          fallbackCopy(txt);
        }
      } catch (e) { fallbackCopy(txt); }
    });
    var cw = el('div', 'st-btns');
    cw.style.marginTop = '10px';
    cw.appendChild(cp);
    dg.appendChild(cw);
    s6.appendChild(dg);
    body.appendChild(s6);
  }

  function fallbackCopy(txt) {
    try {
      var ta = document.createElement('textarea');
      ta.value = txt;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      toast('诊断已复制');
    } catch (e) {
      toast('复制失败：' + txt.slice(0, 60));
    }
  }

  function sync() {
    if (!root) return;
    Array.prototype.forEach.call(root.querySelectorAll('.st-seg[data-key]'), function (seg) {
      var k = seg.dataset.key;
      var cur = get(k);
      Array.prototype.forEach.call(seg.querySelectorAll('.st-seg-btn'), function (b) {
        b.classList.toggle('is-on', b.dataset.v === cur);
      });
    });
    Array.prototype.forEach.call(root.querySelectorAll('.st-dot'), function (b) {
      b.classList.toggle('is-on', b.dataset.v === get('accent'));
    });
    Array.prototype.forEach.call(root.querySelectorAll('.st-switch[data-key]'), function (b) {
      var on = !!get(b.dataset.key);
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    Array.prototype.forEach.call(root.querySelectorAll('.st-step[data-key]'), function (st) {
      var v = st.querySelector('.st-step-val');
      if (v) v.textContent = String(get(st.dataset.key));
    });
    Array.prototype.forEach.call(root.querySelectorAll('.st-btn[data-v]'), function (b) {
      b.classList.toggle('is-on', b.dataset.v === get('wallpaper'));
    });
    Array.prototype.forEach.call(root.querySelectorAll('.st-slider[data-key]'), function (sl) {
      var k = sl.dataset.key;
      var inp = sl.querySelector('input');
      var out = sl.querySelector('.st-slider-val');
      if (inp) inp.value = get(k);
      if (out) out.textContent = String(get(k));
    });
    apply();
  }

  /* ───────── 生命周期 ───────── */
  function mount(host) {
    if (root) return;
    root = el('div', 'st-root');
    root.id = 'stRoot';
    root.setAttribute('aria-hidden', 'true');
    var mask = el('div', 'st-mask');
    mask.addEventListener('click', close);
    drawer = el('div', 'st-drawer');
    var head = el('div', 'st-head');
    head.appendChild(el('div', 'st-title', '设置'));
    var closeBtn = el('button', 'st-close', '×');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', close);
    head.appendChild(closeBtn);
    body = el('div', 'st-body');
    drawer.appendChild(head);
    drawer.appendChild(body);
    root.appendChild(mask);
    root.appendChild(drawer);
    (host || document.getElementById('settings') || document.body).appendChild(root);

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && isOpen()) close();
    });
  }

  function isOpen() { return !!(root && root.classList.contains('on')); }

  function open() {
    if (!root) mount(null);
    // 打开时同步真实系统音量与亮度并按需构建诊断（避免冷启动时就触发 Android.diag()）
    try {
      var st = S().status ? S().status() : null;
      if (st) {
        if (typeof st.brightness === 'number' && st.brightness >= 5) state.brightness = st.brightness;
        if (typeof st.volume === 'number' && st.volume >= 0) state.volume = st.volume;
      }
    } catch (e) { }
    try { buildBody(); } catch (err) {
      body.textContent = '';
      body.appendChild(el('div', 'st-hint', '设置面板构建失败：' + (err && err.message ? err.message : err)));
    }
    root.classList.add('on');
    root.setAttribute('aria-hidden', 'false');
    sync();
  }

  function close() {
    if (root) {
      root.classList.remove('on');
      root.setAttribute('aria-hidden', 'true');
    }
  }

  function toggle() { isOpen() ? close() : open(); }

  function reload() {
    load();
    apply();
    if (root) sync();
  }

  window.SettingsPanel = {
    __v: '2.0',
    mount: mount,
    open: open,
    close: close,
    toggle: toggle,
    isOpen: isOpen,
    reload: reload,
    get: get,
    set: set,
    all: function () { if (!state) load(); return state; },
    onChange: function (fn) { if (typeof fn === 'function') listeners.push(fn); }
  };

  load();
  apply();
})();
