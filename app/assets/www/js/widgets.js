/* widgets.js — 组件渲染器
   覆盖 data.js 全部 22 种 componentId；
   重点优化：
   1) 三分屏 split-pane 支持平滑拖拽挤压/还原与双击均分、自适应重排不裁切、PaneZoom 全屏展开；
   2) 应用卡片 appGrid 支持全部应用高速纵滑（60fps GPU 合成，不与横滑 pager 冲突）、分类筛选、列数自适应窗格宽度；
   3) 补齐 scene-bar:card.mini-weather、状态栏 WiFi/蓝牙/电量充电/真实内存、12h/显示秒时钟、进度条点击拖拽、Dock 标签与事件去重。 */

(function () {
  'use strict';

  /* ───────── 图标 ───────── */
  var SVG = {
    wifi: '<svg viewBox="0 0 24 24"><path d="M12 18.5a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4zm0-5.2c1.9 0 3.6.7 4.9 2l-1.6 1.7A5 5 0 0 0 12 15.6a5 5 0 0 0-3.3 1.4L7.1 15.3a7.2 7.2 0 0 1 4.9-2zm0-5.1c3.3 0 6.3 1.3 8.5 3.4l-1.6 1.7A10 10 0 0 0 12 10.4 10 10 0 0 0 3.1 13.3L1.5 11.6A12.2 12.2 0 0 1 12 8.2z"/></svg>',
    bluetooth: '<svg viewBox="0 0 24 24"><path d="M17.7 7.7 12 2h-1v7.6L6.4 5 5 6.4l4.9 4.9L5 16.2 6.4 17.6 11 13v7.4h1l5.7-5.7-3.6-3.9 3.6-4.1zM13 4.8l2 2-2 2v-4zm0 8.4 2 2-2 2v-4z"/></svg>',
    hotspot: '<svg viewBox="0 0 24 24"><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z"/><path d="M6.3 4.8 4.9 3.4A12 12 0 0 0 1 12c0 3.3 1.3 6.3 3.9 8.6l1.4-1.4A10 10 0 0 1 3 12c0-2.8 1.1-5.4 3.3-7.2zM17.7 4.8c2.2 1.8 3.3 4.4 3.3 7.2 0 2.7-1.2 5.3-3.3 7.2l1.4 1.4A12 12 0 0 0 23 12c0-3.3-1.5-6.3-3.9-8.6l-1.4 1.4z"/></svg>',
    signal: '<svg viewBox="0 0 24 24"><path d="M3 18h3v-5H3v5zm5 0h3V9H8v9zm5 0h3V5h-3v13zm5 0h3V2h-3v16z"/></svg>',
    memory: '<svg viewBox="0 0 24 24"><path d="M4 6h16v3H4V6zm0 5h16v3H4v-3zm0 5h16v3H4v-3z"/></svg>',
    weather: '<svg viewBox="0 0 24 24"><path d="M6.5 19a4.5 4.5 0 0 1-.4-9A6 6 0 0 1 17.7 9a4.5 4.5 0 0 1 .3 9H6.5z"/></svg>',
    home: '<svg viewBox="0 0 24 24"><path d="M12 3.2 3 10.6c-.4.3-.3.9.2.9H6v7.5c0 .8.7 1.5 1.5 1.5h3.2v-5.2h2.6v5.2h3.2c.8 0 1.5-.7 1.5-1.5v-7.5h2.8c.5 0 .6-.6.2-.9L12 3.2z"/></svg>',
    grid: '<svg viewBox="0 0 24 24"><rect x="3.5" y="3.5" width="7.2" height="7.2" rx="2.2"/><rect x="13.3" y="3.5" width="7.2" height="7.2" rx="2.2"/><rect x="3.5" y="13.3" width="7.2" height="7.2" rx="2.2"/><rect x="13.3" y="13.3" width="7.2" height="7.2" rx="2.2"/></svg>',
    settings: '<svg viewBox="0 0 24 24"><path fill-rule="evenodd" clip-rule="evenodd" d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>',
    prev: '<svg viewBox="0 0 24 24"><path d="M6 5h2v14H6zm12 0v14l-9-7z"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M16 5h2v14h-2zM6 5l9 7-9 7z"/></svg>',
    music: '<svg viewBox="0 0 24 24"><path d="M12 3v10.6A3.6 3.6 0 1 0 14 17V7h4V3h-6z"/></svg>',
    nav: '<svg viewBox="0 0 24 24"><path d="m21 3-9 18-2-7-7-2 18-9z"/></svg>',
    theme: '<svg viewBox="0 0 24 24"><path d="M12 3a9 9 0 1 0 9 9 7 7 0 0 1-9-9z"/></svg>',
    car: '<svg viewBox="0 0 24 24"><path d="M5 11l1.6-4.4A2 2 0 0 1 8.5 5h7a2 2 0 0 1 1.9 1.6L19 11h1a1 1 0 0 1 1 1v4h-3v-1H6v1H3v-4a1 1 0 0 1 1-1h1zm2.1 0h9.8l-1.2-3.4a.6.6 0 0 0-.6-.4h-6.2a.6.6 0 0 0-.6.4L7.1 11zM6.5 14.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm11 0a1 1 0 1 0 0-2 1 1 0 0 0 0 2z"/></svg>',
    phone: '<svg viewBox="0 0 24 24"><path d="M6.6 10.8a15 15 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11 11 0 0 0 3.5.55 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.2.2 2.4.55 3.5a1 1 0 0 1-.25 1l-2.2 2.3z"/></svg>',
    snow: '<svg viewBox="0 0 24 24"><path d="M11 2h2v6.2l2.3-2.3 1.4 1.4L13 11v1h1l3.7-3.7 1.4 1.4L16.8 12H23v2h-6.2l2.3 2.3-1.4 1.4L13 14v-1h-1l-3.7 3.7-1.4-1.4L9.2 14H3v-2h6.2L6.9 9.7l1.4-1.4L11 11v-1H9V8.6z"/></svg>',
    camera: '<svg viewBox="0 0 24 24"><path d="M9 3h6l1.5 2H21a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h4.5L9 3zm3 5.5A5 5 0 1 0 12 18.5 5 5 0 0 0 12 8.5zm0 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6z"/></svg>',
    album: '<svg viewBox="0 0 24 24"><path d="M3 5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5zm3 10h8l-2.6-3.4L9.7 14l-1.4-1.7L7 15zm9.5-6.2A1.4 1.4 0 1 0 15.5 6a1.4 1.4 0 0 0 0 2.8zM19 8h2v11a2 2 0 0 1-2 2H7v-2h12V8z"/></svg>',
    radio: '<svg viewBox="0 0 24 24"><path d="M3 8l14-4v2l-9 2.6V9h13a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1zm9 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zm6.5-4.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2z"/></svg>',
    store: '<svg viewBox="0 0 24 24"><path d="M4 4h16l1 5a3 3 0 0 1-2 2.8V20h-2v-6h-3v6H6v-8.2A3 3 0 0 1 4 9l1-5h-1z"/></svg>',
    video: '<svg viewBox="0 0 24 24"><path d="M4 6h12a1 1 0 0 1 1 1v3l4-2.5v11L17 16v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1z"/></svg>',
    bt: '<svg viewBox="0 0 24 24"><path d="M17.7 7.7 12 2h-1v7.6L6.4 5 5 6.4l4.9 4.9L5 16.2 6.4 17.6 11 13v7.4h1l5.7-5.7-3.6-3.9 3.6-4.1z"/></svg>',
    search: '<svg viewBox="0 0 24 24"><path d="M15.5 14h-.8l-.3-.3A6.5 6.5 0 1 0 14 15.5l.3.3v.8l5 5 1.5-1.5-5.3-6.1zM10 14a4 4 0 1 1 0-8 4 4 0 0 1 0 8z"/></svg>',
    expand: '<svg viewBox="0 0 24 24"><path d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z"/></svg>'
  };

  function safeCssUrl(raw) {
    if (window.__safeCssUrl) return window.__safeCssUrl(raw);
    if (!raw || typeof raw !== 'string') return '';
    var s = raw.trim();
    if (!/^(data:image\/|https?:\/\/|file:\/\/|content:\/\/)/i.test(s)) return '';
    return 'url("' + s.replace(/["\\()\r\n]/g, '\\$&') + '")';
  }

  var KNOWN_MUSIC_PKGS = [
    'com.tencent.qqmusic',
    'com.netease.cloudmusic',
    'com.kugou.android',
    'cn.kuwo.player',
    'com.luna.music',
    'com.apple.android.music',
    'com.spotify.music',
    'com.ximalaya.ting.android',
    'com.tencent.qqmusiccar',
    'com.netease.cloudmusic.iot'
  ];

  function listMusicApps() {
    var out = [];
    var seen = {};
    for (var i = 0; i < APPS.length; i++) {
      var a = APPS[i];
      if (!a || !a.pkg || seen[a.pkg]) continue;
      var nm = (a.name || '').toLowerCase();
      var pk = a.pkg.toLowerCase();
      if (KNOWN_MUSIC_PKGS.indexOf(a.pkg) >= 0 || nm.indexOf('音乐') >= 0 || nm.indexOf('music') >= 0 || pk.indexOf('music') >= 0 || pk.indexOf('kugou') >= 0 || pk.indexOf('kuwo') >= 0) {
        seen[a.pkg] = true;
        out.push(a);
      }
    }
    return out;
  }

  function getDefaultMusicPlayer() {
    var p = SYS().prefs;
    var pkg = p && p.get ? p.get('music.defaultPkg', '') : '';
    var name = p && p.get ? p.get('music.defaultName', '') : '';
    if (pkg) return { pkg: pkg, name: name || pkg };
    var cands = listMusicApps();
    if (cands.length > 0) return { pkg: cands[0].pkg, name: cands[0].name || cands[0].pkg };
    return null;
  }

  function setDefaultMusicPlayer(pkg, name) {
    var p = SYS().prefs;
    if (p && p.put) {
      p.put('music.defaultPkg', pkg || '');
      p.put('music.defaultName', name || '');
    }
    if (window.Widgets && window.Widgets.media && window.Widgets.paintMedia) {
      window.Widgets.paintMedia(window.Widgets.media);
    }
  }

  function openCurrentMusicApp() {
    var st = window.Widgets && window.Widgets.media;
    if (st && st.source === 'session' && st.sourcePkg) {
      launchApp(st.sourcePkg, st.sourceName || st.sourcePkg);
      return;
    }
    var def = getDefaultMusicPlayer();
    if (def && def.pkg) {
      launchApp(def.pkg, def.name);
      return;
    }
    if (window.MusicPage) window.MusicPage.open();
  }

  function icon(name, size, color, extraCls) {
    var d = document.createElement('div');
    d.className = 'sb-icon' + (extraCls ? ' ' + extraCls : '');
    d.style.width = (size || 22) + 'px';
    d.style.height = (size || 22) + 'px';
    d.style.color = color || 'currentColor';
    d.innerHTML = (SVG[name] || '').replace('<svg', '<svg style="fill:currentColor;width:100%;height:100%"');
    return d;
  }

  /* ───────── 时间格式（修 12h 显示与 showSeconds） ───────── */
  var WD = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
  function pad(n) { return n < 10 ? '0' + n : '' + n; }

  function S(k, d) {
    try {
      if (window.SettingsPanel && window.SettingsPanel.get) {
        var v = window.SettingsPanel.get(k, d);
        return (v === undefined || v === null) ? d : v;
      }
    } catch (e) { }
    return d;
  }

  function timeText(sec) {
    var t = new Date();
    var h = t.getHours();
    var show = (sec === undefined || sec === null) ? !!S('showSeconds', false) : !!sec;
    var tail = ':' + pad(t.getMinutes()) + (show ? ':' + pad(t.getSeconds()) : '');
    if (S('clock24h', true)) {
      return pad(h) + tail;
    }
    var ap = h < 12 ? 'AM' : 'PM';
    var h12 = h % 12;
    if (h12 === 0) h12 = 12;
    return h12 + tail + ' ' + ap;
  }

  function dateText() {
    var t = new Date();
    return (t.getMonth() + 1) + '月' + t.getDate() + '日' + (S('showWeekday', true) ? (' ' + WD[t.getDay()]) : '');
  }

  /* ───────── 应用列表（统一由 Launcher 注入，不重复同步拉取） ───────── */
  var appListListeners = [];

  function widgetEntryGone(entry) {
    if (!entry || !entry.el) return true;
    if (entry.el.isConnected) entry.mountedOnce = true;
    return !!entry.mountedOnce && !entry.el.isConnected;
  }

  function disposeWidgetTree(root) {
    if (!root) return;
    // 在宿主移除旧树前显式注销；尚未挂载的本轮卡片不参与旧树清理。
    [window.__cardPopupClosers, window.__photoCardListeners, window.__petMediaListeners,
      window.__petVisListeners, appListListeners].forEach(function (list) {
      if (!list) return;
      for (var i = list.length - 1; i >= 0; i--) {
        var entry = list[i];
        if (entry.el && (entry.el === root || (root.contains && root.contains(entry.el)))) {
          try { if (entry.dispose) entry.dispose(); else if (entry.cleanup) entry.cleanup(); } catch (e) { }
          list.splice(i, 1);
        }
      }
    });
  }
  var APPS = [
    { name: '高德地图', pkg: 'com.autonavi.amapauto', system: false, color: 'linear-gradient(150deg,#2f7ef8,#12b7f5)', icon: 'nav' },
    { name: 'QQ音乐', pkg: 'com.tencent.qqmusic', system: false, color: 'linear-gradient(150deg,#31c27c,#17b06b)', icon: 'music' },
    { name: '电话', pkg: 'com.android.dialer', system: true, color: 'linear-gradient(150deg,#3ad07a,#1aa85f)', icon: 'phone' },
    { name: '空调', pkg: 'com.zone.hmi.hvac', system: true, color: 'linear-gradient(150deg,#5bc8ff,#2b8fe0)', icon: 'snow' },
    { name: '车辆', pkg: 'com.mega.car', system: true, color: 'linear-gradient(150deg,#8f9bff,#5b63e8)', icon: 'car' },
    { name: '相机', pkg: 'com.android.camera', system: true, color: 'linear-gradient(150deg,#9aa4b2,#5b6472)', icon: 'camera' },
    { name: '相册', pkg: 'com.android.gallery3d', system: true, color: 'linear-gradient(150deg,#ffb36b,#f2825c)', icon: 'album' },
    { name: '收音机', pkg: 'com.flynn.radio', system: false, color: 'linear-gradient(150deg,#ff8a9b,#e4506a)', icon: 'radio' },
    { name: '蓝牙', pkg: 'com.android.bluetooth', system: true, color: 'linear-gradient(150deg,#5b7bff,#3a48c9)', icon: 'bt' },
    { name: '应用商店', pkg: 'com.flynn.store', system: false, color: 'linear-gradient(150deg,#7ad6ff,#2f9fe0)', icon: 'store' },
    { name: '设置', pkg: 'com.android.settings', system: true, color: 'linear-gradient(150deg,#8e97a6,#4c5563)', icon: 'settings' },
    { name: '视频', pkg: 'com.flynn.video', system: false, color: 'linear-gradient(150deg,#ff7b7b,#d63c3c)', icon: 'video' }
  ];

  function loadAppsFromSystem() {
    try {
      var raw = null;
      if (window.SYS && window.SYS.apps) raw = window.SYS.apps();
      else if (window.Android && window.Android.apps) raw = window.Android.apps();
      if (!raw) return APPS;
      var list = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (list && list.length) APPS = list;
    } catch (e) { }
    return APPS;
  }

  /* ───────── 基础构造 ───────── */
  function mk(cls, style) {
    var d = document.createElement('div');
    if (cls) d.className = cls;
    if (style) for (var k in style) d.style[k] = style[k];
    return d;
  }

  function hashHue(str) {
    var h = 5381;
    str = String(str || '');
    for (var i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) & 0x7fffffff;
    return h % 360;
  }

  function badge(app, sizePx, radius) {
    var bg = app.color;
    if (!bg) {
      var hue = hashHue(app.pkg || app.name);
      bg = 'linear-gradient(145deg,hsl(' + hue + ',68%,54%),hsl(' + ((hue + 38) % 360) + ',72%,38%))';
    }
    var b = mk('app-badge', {
      width: sizePx + 'px',
      height: sizePx + 'px',
      borderRadius: Math.round(radius || sizePx * 0.24) + 'px',
      fontSize: Math.round(sizePx * 0.44) + 'px',
      background: bg
    });
    if (app.icon && app.icon.indexOf('data:') === 0) {
      var img = document.createElement('img');
      img.src = app.icon;
      img.alt = '';
      img.draggable = false;
      img.decoding = 'async';
      img.loading = 'lazy';
      img.style.cssText = 'width:100%;height:100%;object-fit:contain;border-radius:inherit;display:block;';
      b.style.background = 'transparent';
      b.appendChild(img);
    } else if (app.icon && Object.prototype.hasOwnProperty.call(SVG, app.icon)) {
      b.innerHTML = SVG[app.icon].replace('<svg', '<svg style="fill:#fff;width:58%;height:58%"');
    } else {
      b.textContent = (app.icon && app.icon.length <= 2) ? app.icon : (app.name || '?').slice(0, 1);
    }
    return b;
  }

  /* ───────── 宠物互动短语 ───────── */
  var PET_MOODS = ['小猫陪伴中 🐱', '喵~ 今天也要平安出行', '摸摸头，开心呼噜噜 🐱', '前方路况不错喵 ✨', '随时陪着你 💙'];
  var petMoodIdx = 0;

  /* ───────── 顶层组件 ───────── */
  var renderers = {
    'scene-color-background': function (node, box, depth, inst) {
      var C = window.cssColor;
      var d = mk('scene-bg-layer', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0' });
      var dark = inst.mode !== 'light';
      var c1 = C(dark ? (inst.darkColor || '#FF080B10') : (inst.color || '#FF232D50'));
      var c2 = C(dark ? (inst.darkMiddleColor || '#FF101A33') : (inst.middleColor || '#FF3E4E7B'));
      var c3 = C(dark ? (inst.darkEndColor || '#FF080B10') : (inst.endColor || '#FF7A7F99'));
      var mid = (inst.middlePosition != null ? inst.middlePosition : 0.45) * 100;
      var dir = inst.direction === 'diagonalDown' ? '160deg' : (inst.direction === 'horizontal' ? '90deg' : '180deg');
      d.style.background = 'linear-gradient(' + dir + ',' + c1 + ' 0%,' + c2 + ' ' + mid + '%,' + c3 + ' 100%)';
      d.style.opacity = depth > 0 ? '0.96' : '0.90';
      return d;
    },

    'scene-music-background': function (node, box, depth, inst) {
      var d = mk('mc-bg', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', overflow: 'hidden' });
      d.style.background = 'linear-gradient(155deg,#1d2b53 0%,#2d3f70 50%,#4f4868 100%)';
      var glow = mk('', {
        position: 'absolute', left: '0', top: '0', right: '0', bottom: '0',
        background: 'radial-gradient(circle at 30% 22%,rgba(124,232,213,.24),rgba(124,232,213,0) 62%)',
        pointerEvents: 'none'
      });
      d.appendChild(glow);
      return d;
    },

    'scene-music-artwork': function (node, box, depth, inst) {
      var d = mk('mc-art-wrap', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', display: 'grid', placeItems: 'center', cursor: 'pointer' });
      var size = Math.max(96, Math.min(box.w, box.h) * 0.88);
      var art = mk('mc-art', {
        width: size + 'px',
        height: size + 'px',
        maxWidth: '88%',
        maxHeight: '88%',
        aspectRatio: '1',
        borderRadius: (inst.style === 'square' ? 24 : size / 2) + 'px'
      });
      art.setAttribute('data-media', 'art');
      art.appendChild(mk('disc'));
      art.appendChild(mk('shade'));
      if (inst.rotate) {
        art.classList.add('rotatable');
        art.style.animation = 'spin ' + (inst.rotationSeconds || 20) + 's linear infinite';
        art.style.animationPlayState = 'paused';
      }
      d.appendChild(art);
      d.addEventListener('click', function (e) {
        e.stopPropagation();
        openCurrentMusicApp();
      });
      return d;
    },

    'scene-music-info': function (node, box, depth, inst) {
      var d = mk('mc-info-wrap', {
        position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', padding: '0 20px', cursor: 'pointer',
        overflow: 'visible'
      });
      var titlePx = Math.max(16, Math.min(inst.fontSize || 30, box.h * 0.44));
      var artistPx = Math.max(12, Math.min(16, box.h * 0.28));
      var t = mk('mc-title', {
        fontSize: titlePx + 'px', fontWeight: '700', textAlign: 'center',
        maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', lineHeight: '1.22'
      });
      t.setAttribute('data-media', 'title');
      var a = mk('mc-artist', {
        marginTop: '3px', color: 'rgba(255,255,255,.68)', fontSize: artistPx + 'px',
        maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
        lineHeight: '1.3', paddingBottom: '2px'
      });
      a.setAttribute('data-media', 'artist');
      d.appendChild(t);
      d.appendChild(a);
      d.addEventListener('click', function (e) {
        e.stopPropagation();
        openCurrentMusicApp();
      });
      return d;
    },

    'scene-karaoke-lyrics': function (node, box, depth, inst) {
      var d = mk('mc-lyric', {
        position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: '4px', overflow: 'hidden', padding: '0 22px'
      });
      var ghost = mk('mc-lrc-ghost');
      ghost.setAttribute('data-media', 'lyric-ghost');
      d.appendChild(ghost);
      var fs = Math.max(15, Math.min(22, box.w * 0.048, box.h * 0.16));
      var lines = [
        { t: '', cur: false, key: 'lyric-prev' },
        { t: '', cur: true, key: 'lyric-cur' },
        { t: '', cur: false, key: 'lyric-next' }
      ];
      lines.forEach(function (l) {
        var e = mk(l.cur ? 'cur' : '', {
          fontSize: (l.cur ? fs : Math.max(13, fs - 2)) + 'px', lineHeight: '1.45', maxWidth: '100%', textAlign: 'center',
          whiteSpace: 'normal', wordBreak: 'break-word',
          display: '-webkit-box', webkitLineClamp: '2', webkitBoxOrient: 'vertical', overflow: 'hidden',
          color: l.cur ? (window.cssColor(inst.color) || '#7CE8D5') : 'rgba(255,255,255,.45)',
          cursor: l.cur ? 'pointer' : 'default'
        });
        e.setAttribute('data-media', l.key);
        e.textContent = l.t;
        if (l.cur) {
          e.addEventListener('click', function (ev) {
            ev.stopPropagation();
            var st = window.Widgets.media;
            if (st && st.mediaAccess === false && window.Android && window.Android.openMediaAccess) {
              window.Android.openMediaAccess();
            } else {
              openCurrentMusicApp();
            }
          });
        }
        d.appendChild(e);
      });
      return d;
    },

    'scene-music-visualizer': function (node, box, depth, inst) {
      var d = mk('', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', padding: '0 8px' });
      var bars = mk('mc-bars paused', { width: '100%', height: '100%' });
      bars.setAttribute('data-media', 'bars');
      var n = 20;
      for (var i = 0; i < n; i++) {
        var b = document.createElement('i');
        var hPct = 28 + ((i * 37 + 19) % 68);
        b.style.width = '4px';
        b.style.height = hPct + '%';
        b.style.background = window.cssColor(inst.color) || '#7CE8D5';
        b.style.animationDelay = (i * 0.08) + 's';
        bars.appendChild(b);
      }
      d.appendChild(bars);
      return d;
    },

    'scene-music-progress': function (node, box, depth, inst) {
      var d = mk('mc-prog', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', padding: '0 8px' });
      var fs = Math.max(13, Math.min(18, box.h * 0.48));
      var a = mk('', { fontSize: fs + 'px', fontVariantNumeric: 'tabular-nums' });
      a.setAttribute('data-media', 'cur');
      a.textContent = '00:00';
      var trackWrap = mk('mc-track-hit');
      var track = mk('mc-track');
      track.setAttribute('data-media', 'track');
      var fill = document.createElement('i');
      fill.style.width = '0%';
      var knob = document.createElement('b');
      knob.style.left = '0%';
      track.appendChild(fill);
      track.appendChild(knob);
      trackWrap.appendChild(track);
      trackWrap.addEventListener('click', function (e) {
        e.stopPropagation();
        var st = window.Widgets.media;
        if (!st || !st.dur) return;
        var rect = track.getBoundingClientRect();
        if (!rect.width) return;
        var pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        try { SYS().media.seek(Math.round(pct * st.dur)); } catch (err) { }
      });
      var b = mk('', { fontSize: fs + 'px', fontVariantNumeric: 'tabular-nums' });
      b.setAttribute('data-media', 'dur');
      b.textContent = '00:00';
      d.appendChild(a);
      d.appendChild(trackWrap);
      d.appendChild(b);
      return d;
    },

    'scene-music-controls': function (node, box, depth, inst) {
      var d = mk('mc-ctrl', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0' });
      var side = Math.max(30, Math.min(46, box.h * 0.56, box.w * 0.14));
      var main = Math.max(44, Math.min(64, box.h * 0.78, box.w * 0.22));
      var prev = mk('mc-cbtn', { width: side + 'px', height: side + 'px', cursor: 'pointer' });
      prev.innerHTML = SVG.prev.replace('<svg', '<svg style="fill:#fff;width:72%;height:72%"');
      var play = mk('play', { width: main + 'px', height: main + 'px', cursor: 'pointer' });
      play.setAttribute('data-media', 'playbtn');
      play.innerHTML = SVG.play.replace('<svg', '<svg style="fill:#12182a;width:48%;height:48%"');
      var next = mk('mc-cbtn', { width: side + 'px', height: side + 'px', cursor: 'pointer' });
      next.innerHTML = SVG.next.replace('<svg', '<svg style="fill:#fff;width:72%;height:72%"');
      prev.addEventListener('click', function (e) { e.stopPropagation(); try { SYS().media.prev(); } catch (err) { } });
      play.addEventListener('click', function (e) { e.stopPropagation(); try { SYS().media.toggle(); } catch (err) { } });
      next.addEventListener('click', function (e) { e.stopPropagation(); try { SYS().media.next(); } catch (err) { } });
      d.appendChild(prev);
      d.appendChild(play);
      d.appendChild(next);
      return d;
    },

    /* ── 状态栏（已隐藏内置状态栏，改由车机原生透明状态栏透出） ── */
    'status-bar': function () {
      return mk('sb-hidden', { display: 'none' });
    },

    /* ── 分屏三窗格（持续挤压时每卡不小于 1 格，最边上卡片平滑被挤出屏幕外，支持 threshold 吸附与边缘拉回） ── */
    'split-pane': function (node, box, depth, inst) {
      var d = mk('split', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0' });
      var ids = inst.cardIds || [];
      var two = ids.length === 3 && window.SettingsPanel && window.SettingsPanel.get('desktopLayout', 'three') === 'two';
      if (two) ids = ids.slice(0, 2);
      var stateKey = two ? 'split.state.two' : 'split.state';
      var paneCount = ids.length || 3;
      var defaultSpans = (!two && inst.spans && inst.spans.length === paneCount)
        ? inst.spans.map(function (v) { return Math.max(1, +v || 1); })
        : ids.map(function () { return 1; });

      var spans = defaultSpans.slice();
      var viewportOffset = Math.max(0, +inst.viewportOffset || 0);
      var threshold = typeof inst.threshold === 'number' ? inst.threshold : 0.45;
      var sensitivity = typeof inst.sensitivity === 'number' ? inst.sensitivity : 1;
      var durationMs = typeof inst.durationMillis === 'number' ? inst.durationMillis : 280;
      var snapEnabled = inst.snapEnabled !== false;

      var defaultTypes = ids.map(function (pid, idx) {
        var p = (inst.cardPresetIds || {})[pid];
        if (p === 'app') return 'app';
        var ent = inst.cardLayouts && inst.cardLayouts[pid] && inst.cardLayouts[pid].entries && inst.cardLayouts[pid].entries[0];
        if (ent && ent.id === 'pet') return 'pet';
        if (ent && ent.layoutId === 'layout-f1b8c4fb-b0b3-4a85-8bc8-4e9aadbd6e20') return 'music';
        return idx === 0 ? 'pet' : (idx === 1 ? 'music' : 'app');
      });
      var slotTypes = defaultTypes.slice();
      var paneIds = ids.slice();

      var CARD_TYPES = [
        { id: 'pet', icon: '🐱', name: '宠物卡片', layoutId: 'layout-85a07831-b5c2-4301-88db-aa08a99b0975' },
        { id: 'car', icon: '🚗', name: '车况 / SR' },
        { id: 'photo', icon: '🖼️', name: '照片卡片' },
        { id: 'music', icon: '🎵', name: '音乐歌词', layoutId: 'layout-f1b8c4fb-b0b3-4a85-8bc8-4e9aadbd6e20' },
        { id: 'app', icon: '📱', name: '应用窗口', preset: 'app' },
        { id: 'clock', icon: '🕒', name: '时钟天气' }
      ];

      try {
        var savedRaw = SYS().prefs && SYS().prefs.get(stateKey, '');
        if (two && !savedRaw && SYS().prefs) {
          var prior = JSON.parse(SYS().prefs.get('split.state', '') || '{}') || {};
          if (Array.isArray(prior.slotTypes) && prior.slotTypes.length === 3) slotTypes = prior.slotTypes.slice(0, 2);
          if (Array.isArray(prior.paneIds) && prior.paneIds.length === 3) paneIds = prior.paneIds.slice(0, 2);
        }
        if (savedRaw) {
          var parsed = JSON.parse(savedRaw);
          if (two && parsed && Array.isArray(parsed.spans) && parsed.spans.length === 2) {
            var restoredSpan = Number(parsed.spans[0]);
            setTwoRatio(snapTwoRatio(isFinite(restoredSpan) ? restoredSpan / 2 : 1 / 2));
          }
          if (!two && parsed && Array.isArray(parsed.spans) && parsed.spans.length === paneCount) {
            spans = parsed.spans.map(function (v) { return Math.max(1, Math.min(paneCount, +v || 1)); });
            viewportOffset = Math.max(0, Math.min(paneCount - 1, +parsed.viewportOffset || 0));
          }
          if (parsed && Array.isArray(parsed.slotTypes) && parsed.slotTypes.length === paneCount) {
            slotTypes = parsed.slotTypes.slice();
          }
          if (parsed && Array.isArray(parsed.paneIds) && parsed.paneIds.length === paneCount) {
            paneIds = parsed.paneIds.slice();
          }
        }
      } catch (e) { }

      var padX = 40, padTop = 8, padBottom = 14, gap = 16;
      var innerW = Math.max(300, box.w - padX * 2);
      var innerH = Math.max(200, box.h - padTop - padBottom);
      var unitW = (innerW - gap * Math.max(0, paneCount - 1)) / paneCount;
      var stepW = unitW + gap;

      // 节点盒可能被外部调整（如竖排 Dock 让位），尺寸以实时 DOM 盒为准
      var metricsCache = null;
      function refreshMetrics() {
        if (metricsCache) {
          innerW = metricsCache.iw; innerH = metricsCache.ih;
          unitW = metricsCache.uw; stepW = metricsCache.sw;
          return;
        }
        innerW = Math.max(300, (d.clientWidth || box.w) - padX * 2);
        innerH = Math.max(200, (d.clientHeight || box.h) - padTop - padBottom);
        unitW = (innerW - gap * Math.max(0, paneCount - 1)) / paneCount;
        stepW = unitW + gap;
        metricsCache = { iw: innerW, ih: innerH, uw: unitW, sw: stepW };
        viewport.style.width = innerW + 'px';
        viewport.style.height = innerH + 'px';
      }

      function spanToPx(s) {
        return s * unitW + (two ? 0 : Math.max(0, s - 1) * gap);
      }

      function clampTwoRatio(r) {
        return Math.max(0, Math.min(1, r));
      }
      function snapTwoRatio(r) {
        if (r < 1 / 6) return 0;
        if (r < 5 / 12) return 1 / 3;
        if (r <= 7 / 12) return 1 / 2;
        if (r <= 5 / 6) return 2 / 3;
        return 1;
      }
      function setTwoRatio(r) {
        spans = [2 * r, 2 * (1 - r)];
        viewportOffset = 0;
      }

      var viewport = mk('split-viewport', { width: innerW + 'px', height: innerH + 'px' });
      var track = mk('split-track');
      track.style.setProperty('--split-dur', durationMs + 'ms');
      viewport.appendChild(track);
      d.appendChild(viewport);

      // 左侧 / 右侧屏幕最外沿：透明 68px 宽触控热区，直接覆盖在露出的真实原卡片边缘上方；视觉仅保留真实缝隙中的单条 .split-pill，彻底避免双白条错位
      var leftEdge = mk('split-edge left');
      leftEdge.title = '点按或向右拖动拉回左侧卡片';
      var rightEdge = mk('split-edge right');
      rightEdge.title = '点按或向左拖动拉回右侧卡片';
      d.appendChild(leftEdge);
      d.appendChild(rightEdge);

      var paneEls = [];
      var paneMeta = [];
      var previewBaseW = null;
      var previewBaseLeft = null;
      var previewBaseHandleLeft = null;
      var handleEls = [];
      // 同一分屏的手柄共用一把遮罩锁，连续跨手柄拖动时不让旧动画恢复新窗口。
      var resizeGeneration = 0, resizeMaskHeld = false, resizeSettleRaf = 0, resizeSettleTimer = 0;
      var resizeWarmTimer = 0, resizeTransitionEnd = null, resizeDragCancel = null;

      function splitTransformMatches(transform, targetX) {
        if (!transform || transform === 'none') return Math.abs(targetX) < 0.05;
        var match = /^(matrix|matrix3d)\(([^)]+)\)$/.exec(transform);
        if (!match) return false;
        var values = match[2].split(',').map(Number);
        var expected = match[1] === 'matrix'
          ? [1, 0, 0, 1, targetX, 0]
          : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, targetX, 0, 0, 1];
        if (values.length !== expected.length) return false;
        for (var i = 0; i < values.length; i++) {
          var tolerance = i === (values.length === 6 ? 4 : 12) ? 0.05 : 0.00001;
          if (!isFinite(values[i]) || Math.abs(values[i] - expected[i]) > tolerance) return false;
        }
        return true;
      }

      function resizeGeometrySettled() {
        if (d.classList.contains('is-resizing')) return false;
        for (var i = 0; i < paneEls.length; i++) {
          var cs = getComputedStyle(paneEls[i]);
          var targetWidth = spanToPx(spans[i]);
          // border-box 的内容宽度最低为零；设为 0px 后，边框和内边距仍占实际盒宽。
          if (cs.boxSizing === 'border-box') {
            var minimumWidth = (parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0)
              + (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
            targetWidth = Math.max(targetWidth, minimumWidth);
          }
          if (!splitTransformMatches(cs.transform, 0)
              || Math.abs(parseFloat(cs.width) - targetWidth) > 0.05
              || !isFinite(parseFloat(cs.width))) return false;
        }
        return splitTransformMatches(getComputedStyle(track).transform, -viewportOffset * stepW);
      }

      function cancelResizeSettle() {
        var pending = !!(resizeSettleRaf || resizeSettleTimer || resizeTransitionEnd);
        resizeGeneration++;
        if (resizeSettleRaf) { cancelAnimationFrame(resizeSettleRaf); resizeSettleRaf = 0; }
        if (resizeSettleTimer) { clearTimeout(resizeSettleTimer); resizeSettleTimer = 0; }
        if (resizeTransitionEnd) {
          track.removeEventListener('transitionend', resizeTransitionEnd);
          track.removeEventListener('transitioncancel', resizeTransitionEnd);
          resizeTransitionEnd = null;
        }
        return pending;
      }

      function releaseResizeMask() {
        if (!resizeMaskHeld) return;
        resizeMaskHeld = false;
        if (window.EmbeddedPane && window.EmbeddedPane.finishDragMask) {
          window.EmbeddedPane.finishDragMask();
        } else if (window.EmbeddedPane && window.EmbeddedPane.setDragMask) {
          window.EmbeddedPane.setDragMask(false, 0);
        }
      }

      function watchResizeSettle(waitMs) {
        cancelResizeSettle();
        var generation = resizeGeneration;
        function queueCheck() {
          if (resizeSettleRaf) return;
          resizeSettleRaf = requestAnimationFrame(function () {
            if (generation !== resizeGeneration) return;
            resizeSettleRaf = 0;
            check();
          });
        }
        function check() {
          if (generation !== resizeGeneration) return;
          if (!d.isConnected) {
            cancelResizeSettle();
            releaseResizeMask();
            return;
          }
          if (!resizeGeometrySettled()) { queueCheck(); return; }
          cancelResizeSettle();
          clearSnapPreview();
          applyLayout(true);
          releaseResizeMask();
        }
        resizeTransitionEnd = function (ev) {
          if ((ev.target === track || paneEls.indexOf(ev.target) >= 0)
              && (ev.propertyName === 'transform' || ev.propertyName === 'width')) check();
        };
        track.addEventListener('transitionend', resizeTransitionEnd);
        track.addEventListener('transitioncancel', resizeTransitionEnd);
        // 缺少过渡事件时仍逐帧核对；计时器只唤醒检查，绝不把未落定画面强制恢复。
        resizeSettleTimer = setTimeout(function () {
          if (generation !== resizeGeneration) return;
          resizeSettleTimer = 0;
          check();
        }, Math.max(0, waitMs) + 40);
        queueCheck();
      }

      function clearSnapPreview() {
        previewBaseW = null;
        previewBaseLeft = null;
        previewBaseHandleLeft = null;
        paneEls.forEach(function (p) {
          p.style.transform = ''; p.style.transition = ''; p.style.transformOrigin = '';
        });
        handleEls.forEach(function (h) {
          h.style.transform = ''; h.style.transition = ''; h.style.transformOrigin = '';
        });
      }

      function totalUnits() {
        var sum = 0;
        for (var i = 0; i < spans.length; i++) sum += spans[i];
        return sum;
      }

      function applyLayout(reflowCards) {
        refreshMetrics();
        var tot = totalUnits();
        var maxOff = Math.max(0, tot - paneCount);
        if (viewportOffset < 0) viewportOffset = 0;
        if (viewportOffset > maxOff) viewportOffset = maxOff;

        var offsetPx = viewportOffset * stepW;
        track.style.transform = 'translate3d(' + (-offsetPx).toFixed(2) + 'px,0,0)';

        var preview = previewBaseW && d.classList.contains('is-resizing');
        d.classList.toggle('is-two-at-edge', two && (spans[0] === 0 || spans[1] === 0));
        var cursorUnits = 0;
        var left = 0;
        for (var k = 0; k < paneEls.length; k++) {
          var s = spans[k];
          var pw = spanToPx(s);
          if (preview) {
            // 全合成器拖动：宽度冻结，pane 与把手只走 transform，零 layout 零重绘
            paneEls[k].style.transform = 'translateX(' + (left - previewBaseLeft[k]).toFixed(2) + 'px) scaleX(' + (previewBaseW[k] > 0 ? pw / previewBaseW[k] : 0).toFixed(4) + ')';
            if (handleEls[k]) {
              handleEls[k].style.transform = 'translateX(' + (left + pw - previewBaseHandleLeft[k]).toFixed(2) + 'px)';
            }
          } else {
            paneEls[k].style.width = pw.toFixed(2) + 'px';
            paneEls[k].style.transform = '';
            if (handleEls[k]) handleEls[k].style.transform = '';
            paneEls[k].classList.toggle('is-wide', s >= 1.5);
          }
          // 保持被推出屏幕的真实卡片边缘清晰可见（0.80 -> 1.0），拉回时与原卡片完全连贯
          var visStart = Math.max(cursorUnits, viewportOffset);
          var visEnd = Math.min(cursorUnits + s, viewportOffset + paneCount);
          var visFrac = Math.max(0, Math.min(1, (visEnd - visStart) / Math.max(0.01, s)));
          var op = (0.80 + 0.20 * visFrac).toFixed(3);
          if (paneEls[k].dataset.op !== op) {
            paneEls[k].dataset.op = op;
            paneEls[k].style.opacity = op;
          }
          var hidden = two ? s === 0 : visFrac <= 0;
          paneEls[k].classList.toggle('is-off', hidden);
          left += pw + gap;
          cursorUnits += s;
          if (!hidden && reflowCards && paneMeta[k].onResize) {
            paneMeta[k].onResize(pw, innerH);
          }
        }

        var hasLeftHidden = viewportOffset > 0.05;
        var hasRightHidden = (tot - viewportOffset - paneCount) > 0.05;
        leftEdge.classList.toggle('on', hasLeftHidden);
        rightEdge.classList.toggle('on', hasRightHidden);
        window.__splitReset = (hasLeftHidden || hasRightHidden) ? resetAll : null;
        if (window.EmbeddedPane && window.EmbeddedPane.isOpen && window.EmbeddedPane.isOpen()) {
          window.EmbeddedPane.syncBounds();
          if (reflowCards) setTimeout(function () { window.EmbeddedPane.syncBounds(); }, durationMs + 30);
        }
        if (window.CarSrCard && window.CarSrCard.syncNativeBounds) {
          window.CarSrCard.syncNativeBounds();
          if (reflowCards) setTimeout(function () { window.CarSrCard.syncNativeBounds(); }, durationMs + 30);
        }
      }

      function saveState() {
        try {
          if (SYS().prefs) {
            SYS().prefs.put(stateKey, JSON.stringify({
              spans: spans.map(function (v) { return +v.toFixed(3); }),
              viewportOffset: +viewportOffset.toFixed(3),
              slotTypes: slotTypes.slice(),
              paneIds: paneIds.slice()
            }));
          }
        } catch (e) { }
      }

      function resetAll() {
        spans = defaultSpans.slice();
        viewportOffset = 0;
        applyLayout(true);
        saveState();
        if (window.Launcher) window.Launcher.toast('分屏已恢复均分');
      }

      // 根据拖动增量 dUnits（右正左负）计算新 spans 与 viewportOffset，保证被挤卡片移出视口而非压扁
      function computeDrag(handleIdx, startS, startV, dUnits) {
        var ns = startS.slice();
        var nv = startV;
        var rem;

        if (handleIdx === 0) {
          // 手柄 0：pane-0 | pane-1
          if (dUnits > 0) {
            rem = dUnits;
            // 先把被挤出左侧的 pane-0 拉回来
            if (nv > 0 && ns[1] > 1) {
              var t1 = Math.min(rem, nv, ns[1] - 1);
              ns[1] -= t1;
              nv -= t1;
              rem -= t1;
            }
            if (rem > 0 && nv > 0 && ns[2] > 1) {
              var t2 = Math.min(rem, nv, ns[2] - 1);
              ns[2] -= t2;
              nv -= t2;
              rem -= t2;
            }
            // 中间/右侧占多格时先把多出的宽度平滑转给 pane-0（不压扁低于 1 格），与手柄 1 左拖对称，避免多格卡片被整体挤出裁切
            if (rem > 0 && ns[1] > 1 && ns[0] < paneCount) {
              var tr0 = Math.min(rem, ns[1] - 1, paneCount - ns[0]);
              ns[1] -= tr0;
              ns[0] += tr0;
              rem -= tr0;
            }
            if (rem > 0 && ns[2] > 1 && ns[0] < paneCount) {
              var tr2 = Math.min(rem, ns[2] - 1, paneCount - ns[0]);
              ns[2] -= tr2;
              ns[0] += tr2;
              rem -= tr2;
            }
            // 再向右扩张 pane-0，依次把 pane-2 / pane-1 挤出右侧屏幕
            if (rem > 0) {
              var t3 = Math.min(rem, paneCount - ns[0]);
              ns[0] += t3;
              rem -= t3;
            }
          } else if (dUnits < 0) {
            rem = -dUnits;
            // 先收回向右扩张过的 pane-0
            if (ns[0] > 1) {
              var r1 = Math.min(rem, ns[0] - 1);
              ns[0] -= r1;
              rem -= r1;
            }
            // 继续左拖：扩张 pane-1 并将 pane-0 挤出左侧屏幕
            if (rem > 0) {
              var maxLeftPush = Math.min(ns[0] - nv, paneCount - ns[1]);
              if (maxLeftPush > 0) {
                var r2 = Math.min(rem, maxLeftPush);
                ns[1] += r2;
                nv += r2;
                rem -= r2;
              }
            }
          }
        } else if (handleIdx === 1) {
          // 手柄 1：pane-1 | pane-2
          if (dUnits < 0) {
            rem = -dUnits;
            // 1) 若右侧有卡片被挤出（overflowRight > 0），先收回扩张的 pane-0 / pane-1 把 pane-2 拉回
            var overR = (ns[0] + ns[1] + ns[2]) - nv - paneCount;
            if (overR > 0 && ns[0] > 1) {
              var l1 = Math.min(rem, ns[0] - 1, overR);
              ns[0] -= l1;
              overR -= l1;
              rem -= l1;
            }
            if (rem > 0 && overR > 0 && ns[1] > 1) {
              var l2 = Math.min(rem, ns[1] - 1, overR);
              ns[1] -= l2;
              overR -= l2;
              rem -= l2;
            }
            // 2) 若 pane-1 当前占多格（如 [1,2,1], nv=1），左拖先将多出的宽度平滑转给 pane-2（不压扁 pane-1 低于 1 格）
            if (rem > 0 && ns[1] > 1 && ns[2] < paneCount) {
              var tr = Math.min(rem, ns[1] - 1, paneCount - ns[2]);
              ns[1] -= tr;
              ns[2] += tr;
              rem -= tr;
            }
            // 3) 继续左拖：扩张 pane-2，依次将最左边的 pane-0、再将 pane-1 平滑挤出屏幕左外侧
            if (rem > 0 && ns[2] < paneCount) {
              var l3 = Math.min(rem, paneCount - ns[2]);
              ns[2] += l3;
              nv += l3;
              rem -= l3;
            }
          } else if (dUnits > 0) {
            rem = dUnits;
            // 1) 若 pane-2 曾向左扩张把左侧卡片挤出，先收回 pane-2 并把左侧卡片拉回
            if (ns[2] > 1 && nv > 0) {
              var p1 = Math.min(rem, ns[2] - 1, nv);
              ns[2] -= p1;
              nv -= p1;
              rem -= p1;
            }
            // 2) 右侧占多格时先平滑转给 pane-1，与手柄 0 右拖对称
            if (rem > 0 && ns[2] > 1 && ns[1] < paneCount) {
              var trR = Math.min(rem, ns[2] - 1, paneCount - ns[1]);
              ns[2] -= trR;
              ns[1] += trR;
              rem -= trR;
            }
            // 3) 继续右拖：扩张 pane-1，把最右侧的 pane-2 平滑挤出屏幕右外侧
            if (rem > 0 && ns[1] < paneCount) {
              var maxRightSpace = Math.min(paneCount - ns[1], Math.max(0, paneCount - (ns[0] + ns[1] - nv)));
              if (maxRightSpace > 0) {
                var p2 = Math.min(rem, maxRightSpace);
                ns[1] += p2;
                rem -= p2;
              }
            }
          }
        }
        return { spans: ns, viewportOffset: nv };
      }

      // 吸附到整数档位（边缘拉回阈值更灵敏 0.22，分屏拖拽 0.32，车机单指滑动更轻松）
      function snapState(handleIdx, startS, startV, rawDelta, isEdge) {
        if (!snapEnabled) return computeDrag(handleIdx, startS, startV, rawDelta);
        var effThresh = isEdge ? Math.min(threshold, 0.22) : Math.min(threshold, 0.32);
        var targetDelta = 0;
        var absD = Math.abs(rawDelta);
        if (absD >= effThresh) {
          var whole = Math.floor(absD);
          var frac = absD - whole;
          var steps = frac >= effThresh ? (whole + 1) : Math.max(1, whole);
          targetDelta = rawDelta > 0 ? steps : -steps;
        }
        var res = computeDrag(handleIdx, startS, startV, targetDelta);
        res.spans = res.spans.map(function (v) { return Math.max(1, Math.min(paneCount, Math.round(v))); });
        res.viewportOffset = Math.max(0, Math.min(paneCount - 1, Math.round(res.viewportOffset)));
        return res;
      }

      function bindDragHandle(hEl, handleIdx, isEdge) {
        // 拖完松手后指针仍停在手柄上会残留 :hover 常亮；is-cool 遮罩到指针离开再恢复
        hEl.addEventListener('pointerleave', function () { hEl.classList.remove('is-cool'); });
        if (!isEdge) handleEls[handleIdx] = hEl;
        var blockTouch = function (e) { e.preventDefault(); };
        var dragging = false, activePointerId = null, moved = false, startX = 0, startS = null, startV = 0, stageScale = 1, raf = 0, lastD = 0, startR = 0, twoWidth = 0;

        // 彻底阻止底层 #pager 在 Android WebView 中抢占横滑手势
        hEl.addEventListener('touchstart', function (ev) { ev.stopPropagation(); }, { passive: true });
        hEl.addEventListener('touchmove', function (ev) { ev.stopPropagation(); if (dragging) ev.preventDefault(); }, { passive: false });

        hEl.addEventListener('pointerdown', function (ev) {
          if (ev.target && ev.target.closest && ev.target.closest('.split-swap-btn, .split-swap-action')) return;
          if (resizeDragCancel) resizeDragCancel(null);
          d.classList.add('is-resizing');
          if (cancelResizeSettle()) { clearSnapPreview(); applyLayout(true); }
          if (resizeWarmTimer) { clearTimeout(resizeWarmTimer); resizeWarmTimer = 0; }
          resizeDragCancel = finish;
          d.classList.add('is-warm');
          document.addEventListener('touchmove', blockTouch, { passive: false, capture: true });
          // 不 preventDefault：保留 click/dblclick 兼容事件（双击重置、⋯ 互换按钮依赖）
          ev.stopPropagation();
          dragging = true;
          activePointerId = ev.pointerId;
          moved = false;
          startX = ev.clientX;
          startS = spans.slice();
          startV = viewportOffset;
          lastD = 0;
          var baseWidths = paneEls.map(function (p) { return p.clientWidth; });
          // 双分屏从 0 宽折叠态拉回时跳过合成器宽度冻结预览，避免 scaleX(0) 全程空白直到松手才弹出
          var hasCollapsed = baseWidths.some(function (bw) { return bw <= 0; });
          if (hasCollapsed) {
            previewBaseW = null;
            previewBaseLeft = null;
            previewBaseHandleLeft = null;
          } else {
            previewBaseW = baseWidths;
            previewBaseLeft = paneEls.map(function (p) { return p.offsetLeft; });
            previewBaseHandleLeft = handleEls.map(function (h) { return h.offsetLeft; });
            paneEls.forEach(function (p) { p.style.transformOrigin = '0 50%'; });
            handleEls.forEach(function (h) { h.style.transformOrigin = '0 50%'; });
          }
          if (two) {
            startR = spans[0] / 2;
            twoWidth = viewport.getBoundingClientRect().width * (innerW - gap) / innerW;
          }
          var rect = viewport.getBoundingClientRect();
          stageScale = rect.width ? (innerW / rect.width) : 1;
          hEl.classList.remove('is-cool');
          hEl.classList.add('active');
          if (isEdge) {
            var lh = track.querySelectorAll('.split-handle')[handleIdx];
            if (lh) { lh.classList.remove('is-cool'); lh.classList.add('active'); }
          }
          if (!resizeMaskHeld && window.EmbeddedPane && window.EmbeddedPane.setDragMask) {
            resizeMaskHeld = true;
            window.EmbeddedPane.setDragMask(true);
          }
          var pagerEl = document.getElementById('pager');
          if (pagerEl) pagerEl.style.overflowX = 'hidden';
          try { hEl.setPointerCapture(ev.pointerId); } catch (e) { }
        });

        hEl.addEventListener('pointermove', function (ev) {
          if (!dragging || (activePointerId != null && ev.pointerId !== activePointerId)) return;
          ev.preventDefault();
          ev.stopPropagation();
          var dx = (ev.clientX - startX) * stageScale;
          if (Math.abs(dx) > 6) moved = true;
          if (two) {
            if (!(twoWidth > 0)) return;
            var r = clampTwoRatio(startR + (ev.clientX - startX) / twoWidth);
            spans = [2 * r, 2 * (1 - r)];
            viewportOffset = 0;
          } else {
            lastD = (dx / stepW) * sensitivity;
            var next = computeDrag(handleIdx, startS, startV, lastD);
            spans = next.spans;
            viewportOffset = next.viewportOffset;
          }
          if (!raf) {
            raf = requestAnimationFrame(function () {
              raf = 0;
              applyLayout(false);
            });
          }
        });

        function finish(ev) {
          if (!dragging) return;
          if (ev && activePointerId != null && ev.pointerId != null && ev.pointerId !== activePointerId) return;
          dragging = false;
          activePointerId = null;
          if (resizeDragCancel === finish) resizeDragCancel = null;
          document.removeEventListener('touchmove', blockTouch, { capture: true });
          if (raf) { cancelAnimationFrame(raf); raf = 0; }
          hEl.classList.remove('active');
          hEl.classList.add('is-cool');
          if (isEdge) {
            var lh2 = track.querySelectorAll('.split-handle')[handleIdx];
            if (lh2) { lh2.classList.remove('active'); lh2.classList.add('is-cool'); }
          }
          d.classList.remove('is-resizing');
          var pagerEl = document.getElementById('pager');
          if (pagerEl) pagerEl.style.overflowX = '';
          try { if (ev && ev.pointerId != null) hEl.releasePointerCapture(ev.pointerId); } catch (e) { }

          var dragSpans = spans.slice();
          var dragOffset = viewportOffset;
          // 仅在正常 pointerup 时读取 clientX；pointercancel / lostpointercapture 在 Chromium 常带 clientX=0，绝不可按 0 坐标重算误吸附
          var hasUpX = !!(ev && ev.type === 'pointerup' && typeof ev.clientX === 'number');
          if (two) {
            // 快拖可能丢尾部 pointermove：以松手事件坐标为准计算终态比例
            if (hasUpX && twoWidth > 0) {
              setTwoRatio(clampTwoRatio(startR + (ev.clientX - startX) / twoWidth));
            }
            setTwoRatio(snapTwoRatio(spans[0] / 2));
          } else if (isEdge && !moved) {
            // 轻点边缘拉回把手：直接拉回一格
            var stepDir = handleIdx === 0 ? 1 : -1;
            var stepped = snapState(handleIdx, startS, startV, stepDir, true);
            spans = stepped.spans;
            viewportOffset = stepped.viewportOffset;
          } else {
            if (hasUpX) {
              lastD = ((ev.clientX - startX) * stageScale / stepW) * sensitivity;
            }
            var snapped = snapState(handleIdx, startS, startV, lastD, isEdge);
            spans = snapped.spans;
            viewportOffset = snapped.viewportOffset;
          }
          // FLIP 提交：transition:none 写终态布局，transform 回到松手时视觉位置，再恢复过渡归零；卡盒与内容全程同步缩放
          var hadPreview = !!previewBaseW;
          var hasZeroTarget = spans.some(function (sp) { return sp <= 0; });
          var paneCS = paneEls.length ? getComputedStyle(paneEls[0]) : null;
          var durMs = paneCS ? Math.round(parseFloat(paneCS.transitionDuration) * 1000) || 0 : 0;
          if (hadPreview && durMs > 0 && !hasZeroTarget) {
            var vLeft = 0, fLeft = 0;
            for (var k2 = 0; k2 < paneEls.length; k2++) {
              var vw = spanToPx(dragSpans[k2]);
              var fw = spanToPx(spans[k2]);
              var p2 = paneEls[k2];
              p2.style.transition = 'none';
              p2.style.width = fw.toFixed(2) + 'px';
              p2.style.transform = 'translateX(' + (vLeft - fLeft).toFixed(2) + 'px) scaleX(' + (fw > 0 ? vw / fw : 0).toFixed(4) + ')';
              if (handleEls[k2]) {
                handleEls[k2].style.transition = 'none';
                handleEls[k2].style.transform = 'translateX(' + (vLeft + vw - fLeft - fw).toFixed(2) + 'px)';
              }
              vLeft += vw + gap;
              fLeft += fw + gap;
            }
            track.style.transition = 'none';
            track.style.transform = 'translate3d(' + (-dragOffset * stepW).toFixed(2) + 'px,0,0)';
            void track.offsetWidth;
            for (var k3 = 0; k3 < paneEls.length; k3++) {
              paneEls[k3].style.transition = '';
              paneEls[k3].style.transform = '';
              if (handleEls[k3]) {
                handleEls[k3].style.transition = '';
                handleEls[k3].style.transform = '';
              }
            }
            track.style.transition = '';
            track.style.transform = 'translate3d(' + (-viewportOffset * stepW).toFixed(2) + 'px,0,0)';
          } else {
            clearSnapPreview();
            applyLayout(true);
            try { if (window.CarSrCard) window.CarSrCard.syncAllBounds(); } catch (e) { }
          }
          watchResizeSettle(durMs);
          saveState();
          if (resizeWarmTimer) clearTimeout(resizeWarmTimer);
          resizeWarmTimer = setTimeout(function () {
            resizeWarmTimer = 0;
            d.classList.remove('is-warm');
          }, 1200);
        }

        hEl.addEventListener('pointerup', finish);
        hEl.addEventListener('pointercancel', finish);
        hEl.addEventListener('lostpointercapture', finish);
        // 快拖时 WebView 可能丢失 capture 或把 up 派发到别处：显式 removeEventListener 兼容 Chromium <90（不依赖 {signal}），且离树前必先释放滚动锁与遮罩
        function onWinEnd(ev) {
          if (!d.isConnected) {
            window.removeEventListener('pointerup', onWinEnd, true);
            window.removeEventListener('pointercancel', onWinEnd, true);
            document.removeEventListener('touchmove', blockTouch, { capture: true });
            var pg = document.getElementById('pager');
            if (pg) pg.style.overflowX = '';
            if (raf) { cancelAnimationFrame(raf); raf = 0; }
            cancelResizeSettle();
            if (resizeWarmTimer) { clearTimeout(resizeWarmTimer); resizeWarmTimer = 0; }
            dragging = false;
            activePointerId = null;
            resizeDragCancel = null;
            releaseResizeMask();
            return;
          }
          finish(ev);
        }
        window.addEventListener('pointerup', onWinEnd, true);
        window.addEventListener('pointercancel', onWinEnd, true);
        if (!d.__widgetDisposers) d.__widgetDisposers = [];
        d.__widgetDisposers.push(function () {
          window.removeEventListener('pointerup', onWinEnd, true);
          window.removeEventListener('pointercancel', onWinEnd, true);
          document.removeEventListener('touchmove', blockTouch, { capture: true });
          var pg = document.getElementById('pager');
          if (pg) pg.style.overflowX = '';
          if (raf) { cancelAnimationFrame(raf); raf = 0; }
          cancelResizeSettle();
          if (resizeWarmTimer) { clearTimeout(resizeWarmTimer); resizeWarmTimer = 0; }
          releaseResizeMask();
        });
        if (!isEdge) {
          hEl.addEventListener('dblclick', function (ev) {
            if (ev.target && ev.target.closest && ev.target.closest('.split-swap-btn, .split-swap-action')) return;
            ev.stopPropagation();
            resetAll();
          });
        }
      }

      var openMenuEl = null;
      var openMenuSlot = -1;
      function closeCardMenu() {
        var wasOpen = !!openMenuEl;
        if (openMenuEl && openMenuEl.parentNode) openMenuEl.parentNode.removeChild(openMenuEl);
        if (openMenuEl) {
          openMenuEl = null;
          openMenuSlot = -1;
        }
        if (wasOpen && window.EmbeddedPane && window.EmbeddedPane.setMenuMask) {
          window.EmbeddedPane.setMenuMask(false);
        }
      }
      function onDocPointerDown(ev) {
        if (!d.isConnected) {
          disposeSplit();
          return;
        }
        if (openMenuEl && !openMenuEl.contains(ev.target) && !(ev.target && ev.target.closest && ev.target.closest('.pane-dots-btn'))) {
          closeCardMenu();
        }
      }
      document.addEventListener('pointerdown', onDocPointerDown);
      var splitDisposed = false;
      var splitResizeObserver = null;
      function disposeSplit() {
        if (splitDisposed) return;
        splitDisposed = true;
        closeCardMenu();
        document.removeEventListener('pointerdown', onDocPointerDown);
        (d.__widgetDisposers || []).forEach(function (dispose) { dispose(); });
        d.__widgetDisposers = [];
        if (splitResizeObserver) splitResizeObserver.disconnect();
        if (window.__splitReset === resetAll) window.__splitReset = null;
        if (window.__buildStandaloneCard === d.__standaloneCardBuilder) window.__buildStandaloneCard = null;
        if (window.__toggleAmbientMusic === d.__ambientMusicToggle) window.__toggleAmbientMusic = null;
        if (d.__nativeCardDrag) d.__nativeCardDrag('cancel', '', 0);
        if (window.onNativeCardDrag === d.__nativeCardDrag) window.onNativeCardDrag = null;
        var list = window.__cardPopupClosers || [];
        for (var i = list.length - 1; i >= 0; i--) if (list[i].el === d) list.splice(i, 1);
      }
      if (!window.__cardPopupClosers) {
        window.__cardPopupClosers = [];
        window.__closeCardPopups = function () {
          var had = !!document.querySelector('.pane-menu, .ac-mode-mask');
          var list = window.__cardPopupClosers;
          for (var ci = list.length - 1; ci >= 0; ci--) {
            if (widgetEntryGone(list[ci])) { try { (list[ci].dispose || list[ci].fn)(); } catch (e) { } if (list[ci] && widgetEntryGone(list[ci])) list.splice(ci, 1); }
            else { try { list[ci].fn(); } catch (e) { } }
          }
          return had;
        };
      }
      window.__cardPopupClosers.push({ el: d, fn: closeCardMenu, dispose: disposeSplit });

      function buildPhotoCard() {
        var wrap = mk('photo-card');
        var frame = mk('photo-frame');
        var hint = mk('photo-hint');

        function paintPhoto(url) {
          frame.textContent = '';
          if (url && /^(data:image\/|https?:\/\/|file:\/\/|content:\/\/)/i.test(String(url))) {
            frame.classList.add('has-img');
            var img = document.createElement('img');
            img.alt = '';
            img.draggable = false;
            img.src = url;
            frame.appendChild(img);
            hint.textContent = '轻触更换照片 · 长按清空';
          } else {
            frame.classList.remove('has-img');
            var ico = document.createElement('div');
            ico.style.cssText = 'font-size:48px;opacity:.75';
            ico.textContent = '🖼️';
            var tip = document.createElement('div');
            tip.style.cssText = 'font-size:17px;color:rgba(255,255,255,.82);font-weight:600';
            tip.textContent = '点击上传自定义照片';
            frame.appendChild(ico);
            frame.appendChild(tip);
            hint.textContent = '支持相册选图 · 自动保存不丢失';
          }
        }

        try {
          if (window.Android && typeof window.Android.getCardPhoto === 'function') {
            paintPhoto(window.Android.getCardPhoto());
          } else {
            paintPhoto('');
          }
        } catch (e) { paintPhoto(''); }

        if (!window.__photoCardListeners) {
          window.__photoCardListeners = [];
          window.onCardPhotoUpdated = function (dataUrl) {
            var list = window.__photoCardListeners;
            for (var li = list.length - 1; li >= 0; li--) {
              if (widgetEntryGone(list[li])) {
                list.splice(li, 1);
              } else {
                try { list[li].fn(dataUrl); } catch (e) { }
              }
            }
            if (window.Launcher) window.Launcher.toast('照片卡片已更新');
          };
        }
        for (var pi = window.__photoCardListeners.length - 1; pi >= 0; pi--) {
          if (widgetEntryGone(window.__photoCardListeners[pi])) {
            window.__photoCardListeners.splice(pi, 1);
          }
        }
        window.__photoCardListeners.push({ el: wrap, fn: paintPhoto });

        var pTimer = 0, isLong = false, pStartX = 0, pStartY = 0;
        wrap.addEventListener('pointerdown', function (ev) {
          isLong = false;
          pStartX = ev.clientX || 0;
          pStartY = ev.clientY || 0;
          clearTimeout(pTimer);
          pTimer = setTimeout(function () {
            isLong = true;
            if (window.Android && window.Android.clearCardPhoto) window.Android.clearCardPhoto();
            paintPhoto('');
            if (window.Launcher) window.Launcher.toast('已清空自定义照片');
          }, 700);
        });
        wrap.addEventListener('pointermove', function (ev) {
          if (!pTimer) return;
          var dx = (ev.clientX || 0) - pStartX;
          var dy = (ev.clientY || 0) - pStartY;
          if (dx * dx + dy * dy > 100) {
            clearTimeout(pTimer);
            pTimer = 0;
          }
        });
        wrap.addEventListener('pointerup', function () { clearTimeout(pTimer); pTimer = 0; });
        wrap.addEventListener('pointercancel', function () { clearTimeout(pTimer); pTimer = 0; });
        wrap.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (isLong) return;
          if (window.Android && typeof window.Android.pickCardPhoto === 'function') {
            window.Android.pickCardPhoto();
          } else if (window.Launcher) {
            window.Launcher.toast('请在车机/安卓端选择照片');
          }
        });

        wrap.appendChild(frame);
        wrap.appendChild(hint);
        return wrap;
      }

      function buildFlynnPetCard() {
        var wrap = mk('flynn-pet');

        // 上半部：方形刻度 + 超大数字 + 叠加模拟时针/分针/流畅扫秒针 + 日期
        var clockArea = mk('flynn-clock-area');
        var dial = mk('flynn-dial');

        var svgNS = 'http://www.w3.org/2000/svg';
        var dialSvg = document.createElementNS(svgNS, 'svg');
        dialSvg.setAttribute('viewBox', '0 0 280 240');
        dialSvg.setAttribute('class', 'flynn-dial-svg');
        var ticks = '';
        var i, x, y, major;
        for (i = 0; i <= 14; i++) {
          x = 18 + i * (244 / 14);
          major = (i === 7);
          ticks += '<line x1="' + x.toFixed(1) + '" y1="10" x2="' + x.toFixed(1) + '" y2="' + (major ? 22 : 16) +
            '" stroke="' + (major ? 'rgba(92,98,128,.55)' : 'rgba(130,136,168,.32)') + '" stroke-width="' + (major ? 2 : 1.3) + '" stroke-linecap="round"/>';
          ticks += '<line x1="' + x.toFixed(1) + '" y1="230" x2="' + x.toFixed(1) + '" y2="' + (major ? 218 : 224) +
            '" stroke="' + (major ? 'rgba(92,98,128,.55)' : 'rgba(130,136,168,.32)') + '" stroke-width="' + (major ? 2 : 1.3) + '" stroke-linecap="round"/>';
        }
        for (i = 1; i < 12; i++) {
          y = 14 + i * (212 / 12);
          major = (i === 6);
          ticks += '<line x1="10" y1="' + y.toFixed(1) + '" x2="' + (major ? 22 : 16) + '" y2="' + y.toFixed(1) +
            '" stroke="' + (major ? 'rgba(92,98,128,.55)' : 'rgba(130,136,168,.32)') + '" stroke-width="' + (major ? 2 : 1.3) + '" stroke-linecap="round"/>';
          ticks += '<line x1="270" y1="' + y.toFixed(1) + '" x2="' + (major ? 258 : 264) + '" y2="' + y.toFixed(1) +
            '" stroke="' + (major ? 'rgba(92,98,128,.55)' : 'rgba(130,136,168,.32)') + '" stroke-width="' + (major ? 2 : 1.3) + '" stroke-linecap="round"/>';
        }
        ticks +=
          '<text x="140" y="38" text-anchor="middle" font-size="13" font-weight="600" fill="rgba(100,106,136,.65)">12</text>' +
          '<text x="140" y="211" text-anchor="middle" font-size="13" font-weight="600" fill="rgba(100,106,136,.65)">6</text>' +
          '<text x="30" y="125" text-anchor="middle" font-size="13" font-weight="600" fill="rgba(100,106,136,.65)">9</text>' +
          '<text x="250" y="125" text-anchor="middle" font-size="13" font-weight="600" fill="rgba(100,106,136,.65)">3</text>';
        dialSvg.innerHTML = ticks;
        dial.appendChild(dialSvg);

        var digits = mk('flynn-digits');
        var hhEl = document.createElement('span');
        var mmEl = document.createElement('span');
        digits.appendChild(hhEl);
        digits.appendChild(mmEl);
        dial.appendChild(digits);

        var hands = mk('flynn-hands');
        var hrHand = mk('flynn-hand hr');
        var mnHand = mk('flynn-hand mn');
        var scHand = mk('flynn-hand sc');
        var dot = mk('flynn-hand-dot');
        hands.appendChild(hrHand);
        hands.appendChild(mnHand);
        hands.appendChild(scHand);
        hands.appendChild(dot);
        dial.appendChild(hands);

        var dtEl = mk('flynn-date');
        clockArea.appendChild(dial);
        clockArea.appendChild(dtEl);
        wrap.appendChild(clockArea);

        // 下半部： 默认内置 3 合 1 去水印 H.264 动态橘猫循环视频（摇尾眨眼 + 抬爪洗脸 + 好奇歪头）
        var stage = mk('flynn-cat-stage');
        wrap.appendChild(stage);

        var DEFAULT_PET_VIDEO = 'video/flynn_cat_loop.mp4';
        var activeVideo = null;
        var activeRaf = 0;
        var activeVisTimer = 0;

        function isPetOccluded() {
          if (document.hidden) return true;
          if (window.AppDrawer && window.AppDrawer.isOpen && window.AppDrawer.isOpen()) return true;
          if (window.SettingsPanel && window.SettingsPanel.isOpen && window.SettingsPanel.isOpen()) return true;
          if (window.MusicPage && window.MusicPage.isOpen && window.MusicPage.isOpen()) return true;
          if (window.VehiclePanel && window.VehiclePanel.isOpen && window.VehiclePanel.isOpen()) return true;
          if (window.LyricWall && window.LyricWall.isOpen && window.LyricWall.isOpen()) return true;
          if (window.PaneZoom && window.PaneZoom.isOpen && window.PaneZoom.isOpen() && !(wrap.closest && wrap.closest('.pz'))) return true;
          return false;
        }

        function shouldPausePetVideo() {
          if (isPetOccluded()) return true;
          var r = wrap.getBoundingClientRect();
          if (r.width < 20 || r.height < 20 || r.right <= 10 || r.left >= window.innerWidth - 10) return true;
          return false;
        }

        function stopActiveVideo() {
          if (activeRaf) { cancelAnimationFrame(activeRaf); activeRaf = 0; }
          if (activeVisTimer) { clearInterval(activeVisTimer); activeVisTimer = 0; }
          if (activeVideo) {
            var v = activeVideo;
            activeVideo = null;
            try {
              v.pause();
              v.removeAttribute('src');
              v.load();
            } catch (e) { }
            if (v.parentNode) v.parentNode.removeChild(v);
          }
        }

        function renderPetMedia(info) {
          stopActiveVideo();
          stage.innerHTML = '';
          var useImage = !!(info && info.url && info.kind === 'image');
          if (useImage) {
            var img = document.createElement('img');
            img.className = 'flynn-pet-media is-custom';
            img.src = info.url;
            img.alt = '';
            img.draggable = false;
            stage.appendChild(img);
            return;
          }
          var srcUrl = (info && info.url) ? info.url : DEFAULT_PET_VIDEO;
          var isCustom = !!(info && info.url);
          var plat = {};
          try { plat = (window.SYS && window.SYS.platform) ? window.SYS.platform() : {}; } catch (e) { }
          var sdk = Number(plat && plat.sdk) || 0;
          var isEmulator = !!(plat && plat.isEmulator);

          // PC x86 模拟器（如雷电 14）的 EGL_emulation 存在 WebView 持续高帧率合成 HostConnection 报错隐患，
          // 模拟器下改用无持续动画的静态橘猫图；实车原生 ARM64 保持完整 H.264 动态循环视频。
          if (isEmulator && !isCustom) {
            var emuImg = document.createElement('img');
            emuImg.className = 'flynn-pet-media';
            emuImg.src = 'img/flynn_cat_idle.jpg';
            emuImg.alt = '';
            emuImg.draggable = false;
            emuImg.style.cssText = 'object-fit:cover;object-position:center 72%;';
            stage.appendChild(emuImg);
            return;
          }

          // 仅 Android 9 (SDK <= 28) 旧 WebView 才需要离屏 video -> canvas 桥接规避紫块/残影；
          // Android 10+ 实车直接渲染硬件 <video>，避免每帧 drawImage(video) 额外开销。
          var useCanvasBridge = (sdk > 0 && sdk <= 28);

          var vid = document.createElement('video');
          vid.src = srcUrl;
          vid.autoplay = true;
          vid.loop = true;
          vid.muted = true;
          vid.playsInline = true;
          vid.setAttribute('autoplay', '');
          vid.setAttribute('loop', '');
          vid.setAttribute('muted', '');
          vid.setAttribute('playsinline', '');
          vid.setAttribute('webkit-playsinline', '');
          activeVideo = vid;

          vid.addEventListener('canplay', function () {
            if (!wrap.isConnected || activeVideo !== vid) return;
            try { if (!shouldPausePetVideo()) vid.play(); } catch (e) { }
          });
          vid.addEventListener('error', function () {
            // 仅对当前仍挂载且仍处于活跃态的视频处理错误，防止 stopActiveVideo / 换新视频时旧元素异步报错自毁新视频
            if (!wrap.isConnected || activeVideo !== vid) return;
            if (srcUrl !== DEFAULT_PET_VIDEO) {
              if (window.Launcher) window.Launcher.toast('该视频编码不兼容（需 H.264），已自动回退内置动态猫');
              renderPetMedia(null);
            }
          });

          if (!useCanvasBridge) {
            vid.className = 'flynn-pet-media' + (isCustom ? ' is-custom' : '');
            if (!isCustom) vid.poster = 'img/flynn_cat_idle.jpg';
            stage.appendChild(vid);
            try { vid.play(); } catch (e) { }
            var directPausedByVis = false;
            activeVisTimer = setInterval(function () {
              if (!wrap.isConnected || activeVideo !== vid) {
                stopActiveVideo();
                return;
              }
              var wantPause = shouldPausePetVideo();
              if (wantPause && !directPausedByVis) {
                directPausedByVis = true;
                try { if (!vid.paused) vid.pause(); } catch (e) { }
              } else if (!wantPause && (directPausedByVis || vid.paused)) {
                // 兼容拖拽换位(DocumentFragment 移动)导致浏览器自动暂停视频后的自动续播
                directPausedByVis = false;
                try { if (vid.paused) vid.play(); } catch (e) { }
              }
            }, 400);
            return;
          }

          // Android 9 兜底：离屏 <video> 解码 + <canvas> 绘制
          var cvs = document.createElement('canvas');
          var CW = 540, CH = 540;
          cvs.width = CW;
          cvs.height = CH;
          cvs.className = 'flynn-pet-media' + (isCustom ? ' is-custom' : '');
          var ctx = cvs.getContext('2d');
          stage.appendChild(cvs);

          var posterImg = new Image();
          posterImg.onload = function () {
            if (activeVideo && activeVideo.readyState < 2) {
              ctx.drawImage(posterImg, 0, posterImg.naturalHeight * 0.22, posterImg.naturalWidth, posterImg.naturalHeight * 0.78, 0, 0, CW, CH);
            }
          };
          posterImg.src = 'img/flynn_cat_idle.jpg';

          vid.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0.001;z-index:-1;pointer-events:none;';
          document.body.appendChild(vid);
          try { vid.play(); } catch (e) { }

          var lastDraw = 0;
          var lastVisCheck = 0;
          var petPausedByVis = false;
          var hasDrawnOnce = false;
          function pump(ts) {
            if (!wrap.isConnected || activeVideo !== vid) {
              stopActiveVideo();
              return;
            }
            activeRaf = requestAnimationFrame(pump);
            if (hasDrawnOnce && ts - lastVisCheck >= 260) {
              lastVisCheck = ts;
              var wantPause = shouldPausePetVideo();
              if (wantPause && !petPausedByVis) {
                petPausedByVis = true;
                try { if (!vid.paused) vid.pause(); } catch (e) { }
              } else if (!wantPause && petPausedByVis) {
                petPausedByVis = false;
                try { if (vid.paused) vid.play(); } catch (e) { }
              }
            }
            if (petPausedByVis || vid.paused) return;
            var embedActive = !!(window.EmbeddedPane && window.EmbeddedPane.isOpen && window.EmbeddedPane.isOpen());
            var minInterval = embedActive ? 55 : 38;
            if (ts - lastDraw < minInterval) return;
            if (wrap.closest && wrap.closest('.is-resizing, .is-card-dragging')) return;
            lastDraw = ts;
            if (vid.readyState >= 2 && vid.videoWidth > 0 && vid.videoHeight > 0) {
              ctx.clearRect(0, 0, CW, CH);
              var vw = vid.videoWidth, vh = vid.videoHeight;
              var sc = isCustom ? Math.max(CW / vw, CH / vh) : Math.min(CW / vw, CH / vh);
              var dw = vw * sc, dh = vh * sc;
              var dx = (CW - dw) * 0.5, dy = CH - dh;
              ctx.drawImage(vid, dx, dy, dw, dh);
              hasDrawnOnce = true;
            }
          }
          activeRaf = requestAnimationFrame(pump);
        }

        // 支持轻触宠物卡片立即切换到下一段动作（摇尾眨眼 -> 抬爪洗脸 -> 歪头好奇），不点时依然自动循环播放
        var CLIP_OFFSETS = [0.05, 4.85, 9.55];
        wrap.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var v = activeVideo;
          if (!v || !isFinite(v.duration) || v.duration < 6) return;
          var ct = v.currentTime || 0;
          var nextIdx = 0;
          if (ct < 4.5) nextIdx = 1;
          else if (ct < 9.2) nextIdx = 2;
          else nextIdx = 0;
          try {
            v.currentTime = Math.min(v.duration - 0.5, CLIP_OFFSETS[nextIdx]);
            v.play();
          } catch (e) { }
        });

        function loadSavedPetMedia() {
          try {
            if (window.Android && typeof window.Android.getPetMedia === 'function') {
              var raw = window.Android.getPetMedia();
              if (raw) {
                var parsed = JSON.parse(raw);
                if (parsed && parsed.url) { renderPetMedia(parsed); return; }
              }
            }
          } catch (e) { }
          renderPetMedia(null);
        }
        loadSavedPetMedia();

        if (!window.__petMediaListeners) {
          window.__petMediaListeners = [];
          window.onPetMediaUpdated = function (info) {
            var list = window.__petMediaListeners;
            for (var li = list.length - 1; li >= 0; li--) {
              if (widgetEntryGone(list[li])) {
                list.splice(li, 1);
              } else {
                try { list[li].fn(info); } catch (e) { }
              }
            }
            if (window.Launcher) window.Launcher.toast('宠物动态视频已更新');
          };
        }
        for (var pmi = window.__petMediaListeners.length - 1; pmi >= 0; pmi--) {
          if (widgetEntryGone(window.__petMediaListeners[pmi])) {
            window.__petMediaListeners.splice(pmi, 1);
          }
        }
        window.__petMediaListeners.push({ el: wrap, fn: renderPetMedia });

        if (!window.__petVisListeners) {
          window.__petVisListeners = [];
          document.addEventListener('visibilitychange', function () {
            var list = window.__petVisListeners;
            for (var vi = list.length - 1; vi >= 0; vi--) {
              if (widgetEntryGone(list[vi])) {
                try { list[vi].cleanup(); } catch (e) { }
                list.splice(vi, 1);
              } else {
                try { list[vi].fn(); } catch (e) { }
              }
            }
          });
        }
        for (var pvi = window.__petVisListeners.length - 1; pvi >= 0; pvi--) {
          if (widgetEntryGone(window.__petVisListeners[pvi])) {
            try { window.__petVisListeners[pvi].cleanup(); } catch (e) { }
            window.__petVisListeners.splice(pvi, 1);
          }
        }
        window.__petVisListeners.push({
          el: wrap,
          cleanup: stopActiveVideo,
          fn: function () {
            if (!activeVideo) return;
            try {
              if (shouldPausePetVideo()) activeVideo.pause();
              else activeVideo.play();
            } catch (e) { }
          }
        });

        // 时钟指针循环：实车保持 60ms 平滑扫秒（遮挡/后台自动跳过绘制）；PC x86 模拟器改为 1s 跳秒
        var isEmuClock = false;
        try { isEmuClock = !!(window.SYS && window.SYS.platform && window.SYS.platform().isEmulator); } catch (e) { }
        var lastMinuteKey = '';
        var lastClkMs = 0;
        function paintClockHands(smooth) {
          var now = new Date();
          var h = now.getHours(), m = now.getMinutes(), sec = now.getSeconds(), ms = smooth ? now.getMilliseconds() : 0;
          var is24 = !!S('clock24h', true);
          var mKey = h + ':' + m + ':' + (is24 ? '1' : '0');
          if (mKey !== lastMinuteKey) {
            lastMinuteKey = mKey;
            hhEl.textContent = is24 ? pad(h) : pad((h % 12) || 12);
            mmEl.textContent = pad(m);
            dtEl.textContent = dateText();
          }
          var sSmooth = sec + ms / 1000;
          hrHand.style.transform = 'rotate(' + (((h % 12) * 30 + m * 0.5)).toFixed(2) + 'deg)';
          mnHand.style.transform = 'rotate(' + ((m * 6 + sSmooth * 0.1)).toFixed(2) + 'deg)';
          scHand.style.transform = 'rotate(' + ((sSmooth * 6)).toFixed(1) + 'deg)';
        }
        if (isEmuClock) {
          paintClockHands(false);
          var emuClkTimer = setInterval(function () {
            if (!wrap.isConnected) { clearInterval(emuClkTimer); return; }
            if (isPetOccluded()) return;
            if (wrap.closest && wrap.closest('.is-resizing, .is-card-dragging')) return;
            paintClockHands(false);
          }, 1000);
        } else {
          function tickClockHands(ts) {
            if (!wrap.isConnected) return;
            requestAnimationFrame(tickClockHands);
            if (ts - lastClkMs < 60) return;
            if (isPetOccluded()) return;
            if (wrap.closest && wrap.closest('.is-resizing, .is-card-dragging')) return;
            lastClkMs = ts;
            paintClockHands(true);
          }
          requestAnimationFrame(tickClockHands);
        }

        return wrap;
      }

      function buildClockCard() {
        var el = mk('cw-card');
        el.title = '轻触刷新实时天气';

        var clockWrap = mk('cw-clock');
        var t = mk('cw-time');
        t.setAttribute('data-clock', 'time');
        t.textContent = timeText(false);
        var dt = mk('cw-date');
        dt.setAttribute('data-clock', 'date');
        dt.textContent = dateText();
        clockWrap.appendChild(t);
        clockWrap.appendChild(dt);

        var sep = mk('cw-sep');

        var weatherWrap = mk('cw-weather');
        weatherWrap.setAttribute('data-weather-card', '1');
        var ico = mk('cw-ico');
        ico.setAttribute('data-weather', 'icon');
        ico.innerHTML = weatherSvg('少云');

        var main = mk('cw-main');
        var tempRow = mk('cw-temp-row');
        var tempEl = mk('cw-temp');
        tempEl.setAttribute('data-weather', 'temp');
        tempEl.textContent = '--°';
        var condEl = mk('cw-cond');
        condEl.setAttribute('data-weather', 'desc');
        condEl.textContent = '获取中';
        tempRow.appendChild(tempEl);
        tempRow.appendChild(condEl);

        var metaEl = mk('cw-meta');
        metaEl.setAttribute('data-weather', 'meta');
        metaEl.textContent = '正在同步实时天气…';

        main.appendChild(tempRow);
        main.appendChild(metaEl);
        weatherWrap.appendChild(ico);
        weatherWrap.appendChild(main);

        el.appendChild(clockWrap);
        el.appendChild(sep);
        el.appendChild(weatherWrap);

        el.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (window.Launcher && window.Launcher.refreshWeather) {
            window.Launcher.refreshWeather(true);
          }
        });

        // 挂载即刻用缓存或当前天气填充，绝不出现空白未加载态
        if (window.Launcher && window.Launcher.paintWeather) {
          window.Launcher.paintWeather(el);
        }
        return el;
      }

      function buildCarCard() {
        var v = SYS().vehicle ? SYS().vehicle() : {};
        var el = mk('xcard');
        el.style.cursor = 'pointer';
        var title = mk('xcard-title');
        title.textContent = '实时车况';
        var spd = mk('xcard-big');
        spd.textContent = !v.speedStale && !v.stale && typeof v.speed === 'number' && isFinite(v.speed) ? String(Math.round(v.speed)) : '--';
        var unit = mk('xcard-sub');
        unit.textContent = 'km/h · 挡位 ' + (v.gear || 'P');
        var grid = mk('xcard-grid');
        var cells = [
          ['电量', v.battery != null && v.battery >= 0 ? Math.round(v.battery) + '%' : '--'],
          ['续航', v.range != null && v.range >= 0 ? Math.round(v.range) + ' km' : '--'],
          ['空调', v.hvacTemp != null ? v.hvacTemp + '°C' : '--'],
          ['状态', v.parkingBrake ? '驻车' : '行驶']
        ];
        cells.forEach(function (c) {
          var cell = mk('xcard-cell');
          cell.innerHTML = '<span>' + c[0] + '</span><b>' + c[1] + '</b>';
          grid.appendChild(cell);
        });
        el.appendChild(title);
        el.appendChild(spd);
        el.appendChild(unit);
        el.appendChild(grid);
        el.addEventListener('click', function () {
          if (window.VehiclePanel && window.VehiclePanel.open) window.VehiclePanel.open();
        });
        return el;
      }

      // 暴露单卡构造器供右上角放大预览 PaneZoom 直接渲染
      window.__buildStandaloneCard = function (typeId, opt) {
        if (typeId === 'pet') return buildFlynnPetCard();
        if (typeId === 'car' && window.CarSrCard) {
          var api = window.CarSrCard.create({ standalone: true, slotId: opt && opt.slotId });
          api.el.__onUnmount = api.destroy;
          return api.el;
        }
        if (typeId === 'photo') return buildPhotoCard();
        if (typeId === 'clock') return buildClockCard();
        return null;
      };
      d.__standaloneCardBuilder = window.__buildStandaloneCard;

      function findCardType(typeId) {
        for (var c = 0; c < CARD_TYPES.length; c++) {
          if (CARD_TYPES[c].id === typeId) return CARD_TYPES[c];
        }
        return CARD_TYPES[0];
      }

      function isAmbientMusicMode() {
        try {
          return !!(SYS().prefs && SYS().prefs.get('music.ambientMode', '0') === '1');
        } catch (e) { return false; }
      }
      function setAmbientMusicMode(on) {
        try { if (SYS().prefs && SYS().prefs.put) SYS().prefs.put('music.ambientMode', on ? '1' : '0'); } catch (e) { }
        if (on) document.documentElement.dataset.ambientLyric = '1';
        else delete document.documentElement.dataset.ambientLyric;
        for (var si = 0; si < slotTypes.length; si++) {
          if (slotTypes[si] === 'music') renderSlotContent(si, spanToPx(spans[si]));
        }
        try { if (window.Widgets && window.Widgets.media) paintMedia(window.Widgets.media); } catch (e) { }
      }
      window.__toggleAmbientMusic = function () {
        var next = !isAmbientMusicMode();
        setAmbientMusicMode(next);
        if (window.Launcher) window.Launcher.toast(next ? '已切换为：意境大字歌词' : '已切换为：标准封面歌词');
      };
      d.__ambientMusicToggle = window.__toggleAmbientMusic;

      function buildAmbientMusicCard() {
        var card = mk('amb-card');
        card.innerHTML =
          '<div class="amb-bg"><div class="lw-waves left"><i></i><i></i><i></i></div><div class="lw-waves right"><i></i><i></i><i></i></div></div>'
          + '<div class="amb-ghost" data-media="lyric-ghost"></div>'
          + '<div class="amb-stage">'
          + '  <div class="amb-cur" data-media="lyric-cur"></div>'
          + '  <div class="amb-next" data-media="lyric-next"></div>'
          + '</div>'
          + '<div class="amb-foot">'
          + '  <div class="amb-art" data-media="art"><div class="disc">♪</div><div class="shade"></div></div>'
          + '  <div class="amb-meta"><div class="amb-title" data-media="title">未在播放</div><div class="amb-sub" data-media="artist"></div></div>'
          + '  <div class="amb-ctrls">'
          + '    <button type="button" class="amb-btn amb-prev">' + SVG.prev + '</button>'
          + '    <button type="button" class="amb-btn amb-play" data-media="dock-playbtn">' + SVG.play + '</button>'
          + '    <button type="button" class="amb-btn amb-next-btn">' + SVG.next + '</button>'
          + '  </div>'
          + '</div>'
          + '<div class="amb-prog" data-media="track"><i></i></div>';
        card.querySelector('.amb-stage').addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (window.LyricWall && window.LyricWall.open) window.LyricWall.open();
        });
        card.querySelector('.amb-art').addEventListener('click', function (ev) { ev.stopPropagation(); openCurrentMusicApp(); });
        card.querySelector('.amb-prev').addEventListener('click', function (ev) { ev.stopPropagation(); try { SYS().media.prev(); } catch (e) { } });
        card.querySelector('.amb-play').addEventListener('click', function (ev) { ev.stopPropagation(); try { SYS().media.toggle(); } catch (e) { } });
        card.querySelector('.amb-next-btn').addEventListener('click', function (ev) { ev.stopPropagation(); try { SYS().media.next(); } catch (e) { } });
        return card;
      }

      function renderSlotContent(slotIdx, paneW) {
        var pane = paneEls[slotIdx];
        var inner = paneMeta[slotIdx].inner;
        var typeId = slotTypes[slotIdx] || 'pet';
        var ct = findCardType(typeId);
        // 如果该卡片正在承载虚拟化应用且切换成非应用卡片，仅关闭这一张卡片的虚拟化应用
        if (typeId !== 'app' && window.EmbeddedPane && window.EmbeddedPane.closePane) {
          window.EmbeddedPane.closePane(pane);
        }
        if (paneMeta[slotIdx].onUnmount) {
          try { paneMeta[slotIdx].onUnmount(); } catch (e) { }
          paneMeta[slotIdx].onUnmount = null;
        }
        disposeWidgetTree(inner);
        inner.innerHTML = '';
        paneMeta[slotIdx].onResize = null;
        paneMeta[slotIdx].typeId = typeId;
        paneMeta[slotIdx].layoutId = ct.layoutId || null;
        paneMeta[slotIdx].preset = ct.preset || null;
        paneMeta[slotIdx].title = ct.name;

        pane.classList.toggle('is-ambient-pane', typeId === 'music' && isAmbientMusicMode());
        pane.classList.remove('is-sr-pane');
        pane.classList.remove('is-csr-hud-hidden');
        pane.classList.remove('is-native-gl-pane');
        pane.classList.remove('is-native-gl-masked');
        if (typeId === 'app') {
          var pid = ids[slotIdx];
          var gridApi = buildAppCard(paneW, innerH, inst.cardApps && inst.cardApps[pid]);
          inner.appendChild(gridApi.el);
          paneMeta[slotIdx].onResize = gridApi.reflow;
        } else if (typeId === 'pet') {
          inner.appendChild(buildFlynnPetCard());
        } else if (typeId === 'photo') {
          inner.appendChild(buildPhotoCard());
        } else if (typeId === 'clock') {
          inner.appendChild(buildClockCard());
        } else if (typeId === 'car') {
          if (window.CarSrCard && window.CarSrCard.create) {
            var carSlotId = paneIds[slotIdx] || ids[slotIdx] || ('slot' + slotIdx);
            var carApi = window.CarSrCard.create({ pane: pane, slotId: carSlotId });
            inner.appendChild(carApi.el);
            if (carApi.syncPaneClass) carApi.syncPaneClass();
            paneMeta[slotIdx].onResize = carApi.onResize || null;
            paneMeta[slotIdx].onUnmount = carApi.destroy || null;
          } else {
            inner.appendChild(buildCarCard());
          }
        } else if (typeId === 'music' && isAmbientMusicMode()) {
          inner.appendChild(buildAmbientMusicCard());
          try { if (window.Widgets && window.Widgets.media) paintMedia(window.Widgets.media); } catch (e) { }
        } else {
          var layout = ct.layoutId && window.FLYNN.layouts[ct.layoutId];
          if (layout && depth < 5) {
            window.Engine.renderLayout(layout, inner, paneW, innerH, depth + 1);
            // 确保背景层与根节点始终 100% 高度铺满，拖拽扩张卡片宽度时绝不裁切底部
            Array.prototype.forEach.call(inner.children, function (ch) {
              if (ch.style) ch.style.height = '100%';
            });
          } else {
            inner.appendChild(mk('', {
              position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', display: 'grid', placeItems: 'center',
              color: 'rgba(255,255,255,.35)', fontSize: '18px'
            })).textContent = ct.name;
          }
          if (window.Widgets && window.Widgets.media && window.Widgets.paintMedia) {
            window.Widgets.paintMedia(window.Widgets.media);
          }
        }
      }

      function openCardMenu(slotIdx) {
        if (openMenuSlot === slotIdx && openMenuEl) {
          closeCardMenu();
          return;
        }
        closeCardMenu();
        var pane = paneEls[slotIdx];
        var curType = slotTypes[slotIdx];
        var menu = mk('pane-menu');
        CARD_TYPES.forEach(function (ct) {
          var item = document.createElement('button');
          item.type = 'button';
          item.className = 'pane-menu-item' + (ct.id === curType ? ' cur' : '');
          item.innerHTML = '<span>' + ct.icon + '</span><span>' + ct.name + '</span>' +
            (ct.id === curType ? '<span class="pm-chk">✓</span>' : '');
          item.addEventListener('click', function (ev) {
            ev.stopPropagation();
            closeCardMenu();
            if (slotTypes[slotIdx] !== ct.id) {
              slotTypes[slotIdx] = ct.id;
              renderSlotContent(slotIdx, spanToPx(spans[slotIdx]));
              saveState();
              if (window.Launcher) window.Launcher.toast('已切换为 ' + ct.name);
            }
          });
          menu.appendChild(item);
        });
        // 当卡片为音乐歌词卡时，在顶部「···」菜单提供「意境大字歌词 / 标准封面歌词」一键切换（同步作用于中间卡片与底部状态栏）
        if (curType === 'music') {
          menu.appendChild(mk('pane-menu-sep'));
          var ambOn = isAmbientMusicMode();
          var ambBtn = document.createElement('button');
          ambBtn.type = 'button';
          ambBtn.className = 'pane-menu-item' + (ambOn ? ' cur' : '');
          ambBtn.innerHTML = '<span>✨</span><span>' + (ambOn ? '切换标准封面样式' : '切换意境大字样式') + '</span>';
          ambBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            closeCardMenu();
            if (window.__toggleAmbientMusic) window.__toggleAmbientMusic();
          });
          menu.appendChild(ambBtn);
        }
        // 当卡片为宠物卡片时，在顶部「···」菜单底部提供导入本地 MP4/GIF 动态宠物与恢复默认入口（保持卡片本身零按钮极简）
        if (curType === 'pet') {
          var sep = mk('pane-menu-sep');
          menu.appendChild(sep);
          var pickBtn = document.createElement('button');
          pickBtn.type = 'button';
          pickBtn.className = 'pane-menu-item';
          pickBtn.innerHTML = '<span>🎬</span><span>导入宠物视频/动图</span>';
          pickBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            closeCardMenu();
            if (window.Android && typeof window.Android.pickPetMedia === 'function') {
              window.Android.pickPetMedia();
            } else if (window.Launcher) {
              window.Launcher.toast('请在车机/安卓端导入 MP4 或 GIF');
            }
          });
          menu.appendChild(pickBtn);

          var resetBtn = document.createElement('button');
          resetBtn.type = 'button';
          resetBtn.className = 'pane-menu-item';
          resetBtn.innerHTML = '<span>🔄</span><span>恢复默认猫咪</span>';
          resetBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            closeCardMenu();
            if (window.Android && typeof window.Android.clearPetMedia === 'function') {
              window.Android.clearPetMedia();
            }
            if (window.onPetMediaUpdated) window.onPetMediaUpdated(null);
            if (window.Launcher) window.Launcher.toast('已恢复默认猫咪');
          });
          menu.appendChild(resetBtn);
        } else if (curType === 'music') {
          var mSep = mk('pane-menu-sep');
          menu.appendChild(mSep);
          var mSub = mk('pane-menu-sub');
          mSub.textContent = '默认播放器（点击播放启动）';
          menu.appendChild(mSub);
          var defM = getDefaultMusicPlayer();
          var mApps = listMusicApps().slice(0, 8);
          if (!mApps.length) {
            // 若未识别到常见音乐 App，展示所有第三方应用供自选
            mApps = APPS.filter(function (a) { return a && !a.system; }).slice(0, 6);
          }
          mApps.forEach(function (app) {
            var isCur = defM && defM.pkg === app.pkg;
            var mb = document.createElement('button');
            mb.type = 'button';
            mb.className = 'pane-menu-item' + (isCur ? ' cur' : '');
            var icoSp = document.createElement('span'); icoSp.textContent = '🎧';
            var nmSp = document.createElement('span'); nmSp.textContent = app.name || app.pkg;
            mb.appendChild(icoSp);
            mb.appendChild(nmSp);
            if (isCur) {
              var ckSp = document.createElement('span'); ckSp.className = 'pm-chk'; ckSp.textContent = '✓';
              mb.appendChild(ckSp);
            }
            mb.addEventListener('click', function (ev) {
              ev.stopPropagation();
              closeCardMenu();
              setDefaultMusicPlayer(app.pkg, app.name || app.pkg);
              if (window.Launcher) window.Launcher.toast('默认播放器已设为：' + (app.name || app.pkg));
            });
            menu.appendChild(mb);
          });
        } else if (curType === 'app') {
          var aSep = mk('pane-menu-sep');
          menu.appendChild(aSep);
          var MODES = [
            ['auto', '智能自动'],
            ['adb', '本机 ADB'],
            ['sandbox', '虚拟沙箱'],
            ['fullscreen', '系统全屏']
          ];
          var curM = S('splitAppMode', 'auto');
          if (curM === 'embedded') curM = 'auto';
          var curLabel = '智能自动';
          for (var mi = 0; mi < MODES.length; mi++) if (MODES[mi][0] === curM) curLabel = MODES[mi][1];
          var modeBtn = document.createElement('button');
          modeBtn.type = 'button';
          modeBtn.className = 'pane-menu-item';
          modeBtn.textContent = '⚡ 启动方式：' + curLabel;
          modeBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            closeCardMenu();
            var idx = 0;
            for (var k = 0; k < MODES.length; k++) if (MODES[k][0] === curM) { idx = (k + 1) % MODES.length; break; }
            var next = MODES[idx];
            if (window.SettingsPanel && window.SettingsPanel.set) window.SettingsPanel.set('splitAppMode', next[0]);
            if (window.Launcher) window.Launcher.toast('启动方式已切换为：' + next[1]);
          });
          menu.appendChild(modeBtn);
          if (window.EmbeddedPane && window.EmbeddedPane.isPaneLive && window.EmbeddedPane.isPaneLive(pane)) {
            var refitBtn = document.createElement('button');
            refitBtn.type = 'button';
            refitBtn.className = 'pane-menu-item';
            refitBtn.innerHTML = '<span>📐</span><span>重新适配画面尺寸</span>';
            refitBtn.addEventListener('click', function (ev) {
              ev.stopPropagation();
              closeCardMenu();
              if (window.EmbeddedPane && window.EmbeddedPane.refitPane && window.EmbeddedPane.refitPane(pane)) {
                if (window.Launcher) window.Launcher.toast('已重新适配应用画面尺寸');
              }
            });
            menu.appendChild(refitBtn);
          }
        }
        pane.appendChild(menu);
        openMenuEl = menu;
        openMenuSlot = slotIdx;
        if (window.EmbeddedPane && window.EmbeddedPane.setMenuMask) {
          window.EmbeddedPane.setMenuMask(true);
        }
      }

      function swapSlots(a, b) {
        if (a === b || a < 0 || b < 0 || a >= paneCount || b >= paneCount) return;

        var tmpType = slotTypes[a];
        slotTypes[a] = slotTypes[b];
        slotTypes[b] = tmpType;

        // 同步交换 dataset.paneId 与 paneIds，确保 EmbeddedPane 的 slots[id] ↔ data-pane-id 永不失步
        var tmpPid = paneIds[a];
        paneIds[a] = paneIds[b];
        paneIds[b] = tmpPid;
        paneEls[a].dataset.paneId = paneIds[a];
        paneEls[b].dataset.paneId = paneIds[b];

        // 直接交换 inner 节点内容与 meta，保持两张应用卡片运行状态均不丢
        var innerA = paneMeta[a].inner;
        var innerB = paneMeta[b].inner;
        var fragA = document.createDocumentFragment();
        var fragB = document.createDocumentFragment();
        while (innerA.firstChild) fragA.appendChild(innerA.firstChild);
        while (innerB.firstChild) fragB.appendChild(innerB.firstChild);
        innerA.appendChild(fragB);
        innerB.appendChild(fragA);

        var fields = ['onResize', 'onUnmount', 'typeId', 'layoutId', 'preset', 'title'];
        fields.forEach(function (f) {
          var tv = paneMeta[a][f];
          paneMeta[a][f] = paneMeta[b][f];
          paneMeta[b][f] = tv;
        });

        var ambOn = isAmbientMusicMode();
        paneEls[a].classList.toggle('is-ambient-pane', slotTypes[a] === 'music' && ambOn);
        paneEls[b].classList.toggle('is-ambient-pane', slotTypes[b] === 'music' && ambOn);
        var srA = paneEls[a].classList.contains('is-sr-pane');
        var srB = paneEls[b].classList.contains('is-sr-pane');
        paneEls[a].classList.toggle('is-sr-pane', srB);
        paneEls[b].classList.toggle('is-sr-pane', srA);
        var hudA = paneEls[a].classList.contains('is-csr-hud-hidden');
        var hudB = paneEls[b].classList.contains('is-csr-hud-hidden');
        paneEls[a].classList.toggle('is-csr-hud-hidden', hudB);
        paneEls[b].classList.toggle('is-csr-hud-hidden', hudA);
        var nglA = paneEls[a].classList.contains('is-native-gl-pane');
        var nglB = paneEls[b].classList.contains('is-native-gl-pane');
        paneEls[a].classList.toggle('is-native-gl-pane', nglB);
        paneEls[b].classList.toggle('is-native-gl-pane', nglA);
        var mskA = paneEls[a].classList.contains('is-native-gl-masked');
        var mskB = paneEls[b].classList.contains('is-native-gl-masked');
        paneEls[a].classList.toggle('is-native-gl-masked', mskB);
        paneEls[b].classList.toggle('is-native-gl-masked', mskA);

        if (window.EmbeddedPane && window.EmbeddedPane.swapTargets) {
          window.EmbeddedPane.swapTargets(paneEls[a], paneEls[b]);
        }
        applyLayout(true);
        saveState();
      }

      function computePanePositions() {
        var pos = [];
        var x = 0;
        for (var k = 0; k < paneEls.length; k++) {
          var w = spanToPx(spans[k]);
          pos.push({ left: x, width: w, center: x + w / 2 });
          x += w + gap;
        }
        return pos;
      }

      function clearAllDragTransforms() {
        for (var k = 0; k < paneEls.length; k++) {
          paneEls[k].classList.remove('is-card-dragging');
          paneEls[k].classList.remove('is-drop-target');
          paneEls[k].style.transition = '';
          paneEls[k].style.transform = '';
        }
      }

      function applyDragPreview(slotIdx, dxDesign, pos, prevTarget) {
        paneEls[slotIdx].style.transform = 'translate3d(' + dxDesign.toFixed(1) + 'px,0,0) scale(0.97)';
        var dragCenter = pos[slotIdx].center + dxDesign;
        var best = slotIdx;
        var bestDist = Infinity;
        for (var k = 0; k < pos.length; k++) {
          var dist = Math.abs(dragCenter - pos[k].center);
          if (dist < bestDist) {
            bestDist = dist;
            best = k;
          }
        }
        if (best !== prevTarget) {
          for (var m = 0; m < paneEls.length; m++) {
            if (m === slotIdx) continue;
            paneEls[m].classList.toggle('is-drop-target', m === best);
            if (m === best) {
              var shiftPx = pos[slotIdx].left - pos[m].left;
              paneEls[m].style.transform = 'translate3d(' + shiftPx.toFixed(1) + 'px,0,0)';
            } else {
              paneEls[m].style.transform = '';
            }
          }
        }
        return best;
      }

      function bindDotsHandle(dotsBtn, slotIdx) {
        var down = false, activePointerId = null, maskHeld = false, dragged = false, startX = 0, stageScale = 1, targetIdx = slotIdx, pos = [], wasSameMenuOpen = false;
        dotsBtn.addEventListener('touchstart', function (ev) { ev.stopPropagation(); }, { passive: true });
        dotsBtn.addEventListener('touchmove', function (ev) { ev.stopPropagation(); if (down) ev.preventDefault(); }, { passive: false });

        dotsBtn.addEventListener('pointerdown', function (ev) {
          if (down) return;
          ev.preventDefault();
          ev.stopPropagation();
          wasSameMenuOpen = (openMenuSlot === slotIdx && !!openMenuEl);
          closeCardMenu();
          clearAllDragTransforms();
          down = true;
          activePointerId = ev.pointerId;
          dragged = false;
          startX = ev.clientX;
          targetIdx = slotIdx;
          var vr = viewport.getBoundingClientRect();
          stageScale = vr.width ? (innerW / vr.width) : 1;
          pos = computePanePositions();
          dotsBtn.classList.add('active');
          try { dotsBtn.setPointerCapture(ev.pointerId); } catch (e) { }
        });

        dotsBtn.addEventListener('pointermove', function (ev) {
          if (!down || (activePointerId != null && ev.pointerId !== activePointerId)) return;
          ev.preventDefault();
          ev.stopPropagation();
          var dxDesign = (ev.clientX - startX) * stageScale;
          if (!dragged && Math.abs(dxDesign) >= 14) {
            dragged = true;
            paneEls[slotIdx].classList.add('is-card-dragging');
            for (var j = 0; j < paneEls.length; j++) {
              if (j !== slotIdx) paneEls[j].style.transition = 'transform 220ms cubic-bezier(.22,.61,.36,1)';
            }
            if (!maskHeld && window.EmbeddedPane && window.EmbeddedPane.setDragMask) {
              maskHeld = true;
              window.EmbeddedPane.setDragMask(true);
            }
          }
          if (!dragged) return;
          targetIdx = applyDragPreview(slotIdx, dxDesign, pos, targetIdx);
        });

        function finishDots(ev) {
          if (!down) return;
          if (ev && activePointerId != null && ev.pointerId != null && ev.pointerId !== activePointerId) return;
          down = false;
          activePointerId = null;
          dotsBtn.classList.remove('active');
          try { if (ev && ev.pointerId != null) dotsBtn.releasePointerCapture(ev.pointerId); } catch (e) { }
          clearAllDragTransforms();
          if (!dragged) {
            if (maskHeld) {
              maskHeld = false;
              if (window.EmbeddedPane && window.EmbeddedPane.setDragMask) window.EmbeddedPane.setDragMask(false, 80);
            }
            if ((!ev || ev.type !== 'pointercancel') && !wasSameMenuOpen) openCardMenu(slotIdx);
            return;
          }
          if (targetIdx !== slotIdx && (!ev || ev.type !== 'pointercancel')) {
            swapSlots(slotIdx, targetIdx);
          }
          if (maskHeld) {
            maskHeld = false;
            if (window.EmbeddedPane && window.EmbeddedPane.setDragMask) {
              window.EmbeddedPane.setDragMask(false, 80);
            }
          }
        }

        dotsBtn.addEventListener('pointerup', finishDots);
        dotsBtn.addEventListener('pointercancel', finishDots);
        if (!d.__widgetDisposers) d.__widgetDisposers = [];
        d.__widgetDisposers.push(function () {
          down = false;
          activePointerId = null;
          if (maskHeld) {
            maskHeld = false;
            if (window.EmbeddedPane && window.EmbeddedPane.finishDragMask) window.EmbeddedPane.finishDragMask();
            else if (window.EmbeddedPane && window.EmbeddedPane.setDragMask) window.EmbeddedPane.setDragMask(false, 0);
          }
        });
      }

      ids.forEach(function (pid, i) {
        var paneW = spanToPx(spans[i]);
        var pane = mk('pane', { width: paneW + 'px', height: '100%' });
        pane.dataset.paneId = paneIds[i] || pid;

        var inner = mk('pane-inner');
        pane.appendChild(inner);

        var meta = { inner: inner, onResize: null, typeId: slotTypes[i], layoutId: null, preset: null, title: '' };
        paneEls.push(pane);
        paneMeta.push(meta);

        renderSlotContent(i, paneW);

        // 顶部居中「三个点 ···」：点按切换卡片类型，按住左右拖动互换卡片位置
        var dotsBtn = document.createElement('button');
        dotsBtn.type = 'button';
        dotsBtn.className = 'pane-dots-btn';
        dotsBtn.title = '点按切换卡片类型，拖动可调整卡片顺序';
        dotsBtn.innerHTML = '<i></i><i></i><i></i>';
        bindDotsHandle(dotsBtn, i);
        pane.appendChild(dotsBtn);

        var zBtn = document.createElement('button');
        zBtn.type = 'button';
        zBtn.className = 'pane-zoom-btn';
        zBtn.title = '展开卡片';
        zBtn.innerHTML = SVG.expand;
        zBtn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          if (paneMeta[i].typeId === 'music' && window.LyricWall && window.LyricWall.open) {
            window.LyricWall.open();
            return;
          }
          if (window.PaneZoom) {
            window.PaneZoom.open({
              typeId: paneMeta[i].typeId,
              slotId: paneIds[i] || ids[i] || ('slot' + i),
              layoutId: paneMeta[i].layoutId,
              preset: paneMeta[i].preset,
              title: paneMeta[i].title || '卡片预览'
            });
          }
        });
        pane.appendChild(zBtn);

        track.appendChild(pane);

        if (i < paneCount - 1) {
          var handle = mk('split-handle');
          handle.title = '左右持续拖动可扩张卡片并将边缘卡片挤出屏幕，双击恢复均分';
          handle.appendChild(mk('split-pill'));
          bindDragHandle(handle, i, false);
          if (two) {
            handle.removeAttribute('title');
            var swapBtn = document.createElement('button');
            var swapAction = document.createElement('button');
            swapBtn.type = swapAction.type = 'button';
            swapBtn.className = 'split-swap-btn';
            swapBtn.textContent = '⋯';
            swapBtn.setAttribute('aria-label', '双分屏操作');
            swapBtn.setAttribute('aria-expanded', 'false');
            swapAction.className = 'split-swap-action';
            swapAction.textContent = '⇄ 互换左右内容';
            swapAction.hidden = true;
            var showSwap = function (open) {
              swapAction.hidden = !open;
              swapBtn.setAttribute('aria-expanded', String(open));
              if (window.EmbeddedPane && window.EmbeddedPane.syncBounds) window.EmbeddedPane.syncBounds();
            };
            swapBtn.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
            swapBtn.addEventListener('dblclick', function (e) { e.stopPropagation(); });
            swapAction.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
            swapAction.addEventListener('dblclick', function (e) { e.stopPropagation(); });
            swapBtn.addEventListener('click', function (e) {
              e.stopPropagation();
              if (typeof closeCardMenu === 'function') closeCardMenu();
              showSwap(swapAction.hidden);
            });
            swapAction.addEventListener('click', function (e) {
              e.stopPropagation();
              showSwap(false);
              swapBtn.focus();
              swapSlots(0, 1);
            });
            d.addEventListener('pointerdown', function (e) {
              if (!swapAction.hidden && !handle.contains(e.target)) showSwap(false);
            });
            handle.appendChild(swapBtn);
            handle.appendChild(swapAction);
          }
          track.appendChild(handle);
        }
      });

      // 绑定左右边缘拉回把手（左边缘对应拉回左屏=手柄0右拉，右边缘对应拉回右屏=手柄1左拉）；双分屏靠单手柄拉回
      if (!two) {
        bindDragHandle(leftEdge, 0, true);
        bindDragHandle(rightEdge, 1, true);
      }

      // 接收原生应用卡片顶部「···」的横拖事件，复用同一套设计坐标计算与实时让位交换预览
      var nativeDrag = { active: false, maskHeld: false, slotIdx: -1, startX: 0, stageScale: 1, targetIdx: -1, pos: [] };
      window.onNativeCardDrag = function (phase, slotId, normX) {
        var clientX = (normX || 0) * window.innerWidth;
        if (phase === 'start') {
          if (nativeDrag.active) return;
          var idx = -1;
          var actualTarget = (window.EmbeddedPane && window.EmbeddedPane.getTargetPane)
            ? window.EmbeddedPane.getTargetPane(slotId)
            : null;
          if (actualTarget) {
            idx = paneEls.indexOf(actualTarget);
          }
          if (idx < 0) {
            for (var i = 0; i < paneEls.length; i++) {
              if (paneEls[i].dataset.paneId === slotId) { idx = i; break; }
            }
          }
          if (idx < 0) return;
          closeCardMenu();
          clearAllDragTransforms();
          var vr = viewport.getBoundingClientRect();
          nativeDrag.active = true;
          nativeDrag.slotIdx = idx;
          nativeDrag.targetIdx = idx;
          nativeDrag.startX = clientX;
          nativeDrag.stageScale = vr.width ? (innerW / vr.width) : 1;
          nativeDrag.pos = computePanePositions();
          paneEls[idx].classList.add('is-card-dragging');
          for (var j = 0; j < paneEls.length; j++) {
            if (j !== idx) paneEls[j].style.transition = 'transform 220ms cubic-bezier(.22,.61,.36,1)';
          }
          if (!nativeDrag.maskHeld && window.EmbeddedPane && window.EmbeddedPane.setDragMask) {
            nativeDrag.maskHeld = true;
            window.EmbeddedPane.setDragMask(true);
          }
        } else if (phase === 'move' && nativeDrag.active) {
          var dxDesign = (clientX - nativeDrag.startX) * nativeDrag.stageScale;
          nativeDrag.targetIdx = applyDragPreview(nativeDrag.slotIdx, dxDesign, nativeDrag.pos, nativeDrag.targetIdx);
        } else if ((phase === 'end' || phase === 'cancel') && nativeDrag.active) {
          var fromIdx = nativeDrag.slotIdx;
          var toIdx = nativeDrag.targetIdx;
          nativeDrag.active = false;
          clearAllDragTransforms();
          if (phase === 'end' && toIdx !== fromIdx && fromIdx >= 0 && toIdx >= 0) {
            swapSlots(fromIdx, toIdx);
          }
          if (nativeDrag.maskHeld) {
            nativeDrag.maskHeld = false;
            if (window.EmbeddedPane && window.EmbeddedPane.setDragMask) {
              window.EmbeddedPane.setDragMask(false, 80);
            }
          }
        }
      };
      d.__nativeCardDrag = window.onNativeCardDrag;

      if (window.ResizeObserver) {
        splitResizeObserver = new ResizeObserver(function () { metricsCache = null; applyLayout(true); });
        splitResizeObserver.observe(d);
      }
      applyLayout(true);
      return d;
    },

    /* ── Dock（车机控制栏风格：左侧紧凑应用快捷组 + 右侧带切歌键的迷你音乐胶囊与状态胶囊） ── */
    'dock-bar': function (node, box, depth, inst) {
      var L = inst.layout || {};
      var rail = box.h > box.w * 1.5;
      var d = mk('dock flynn-dock' + (rail ? ' rail' : ''), { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0' });
      d.__dockNode = node;
      d.__dockInst = inst;
      var leftGroup = mk('dock-group dock-left');
      var rightGroup = mk('dock-group dock-right');

      var rawItems = (L.items || []).filter(function (it) {
        return it.widgetId !== 'app.personal' && it.widgetId !== 'home-action' && it.widgetId !== 'divider';
      });
      // 确保主题切换快捷按钮存在，方便一键切换浅色/深色
      var hasThemeBtn = rawItems.some(function (it) { return it.widgetId === 'theme-mode-toggle'; });
      if (!hasThemeBtn) {
        var stIdx = -1;
        for (var k = 0; k < rawItems.length; k++) {
          if (rawItems[k].widgetId === 'settings-shortcut') { stIdx = k; break; }
        }
        var thItem = { widgetId: 'theme-mode-toggle', spanUnits: 1 };
        if (stIdx >= 0) rawItems.splice(stIdx, 0, thItem);
        else rawItems.push(thItem);
      }

      rawItems.forEach(function (it) {
        var id = it.widgetId;
        var isRight = (id === 'card.mini-music' || id === 'card.mini-weather' || id === 'system.memory');
        var child = dockItem(it, box.w, box.h);
        if (!child) return;
        var cell = mk('dock-item' + (id === 'card.mini-music' ? ' dock-music-cell' : ''));
        cell.appendChild(child);
        if (isRight) rightGroup.appendChild(cell);
        else leftGroup.appendChild(cell);
      });

      var soundCell = mk('dock-item');
      var soundToggle = document.createElement('button');
      soundToggle.type = 'button';
      soundToggle.className = 'dock-hit mini dock-sound-toggle';
      var soundOn = !!(window.EngineSound && window.EngineSound.isEnabled && window.EngineSound.isEnabled());
      soundToggle.setAttribute('aria-label', soundOn ? '关闭声浪模拟' : '开启声浪模拟');
      soundToggle.setAttribute('aria-pressed', soundOn ? 'true' : 'false');
      soundToggle.title = soundOn ? '关闭声浪模拟' : '开启声浪模拟';
      if (soundOn) soundToggle.classList.add('is-on');
      soundToggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3.2 13.6a8.8 8.8 0 0 1 17.6 0h-2.7a6.1 6.1 0 0 0-12.2 0zM13.1 12.5l4.5-4.3 1.9 2-4.5 4.2zM12 16a2.3 2.3 0 1 1 0-4.6 2.3 2.3 0 0 1 0 4.6zM2 17.7h5.4v1.9H2zM4.4 20.7h6.2v1.9H4.4z"/></svg><span>声浪模拟</span>';
      var soundPressTimer = 0, soundLongPressed = false, soundDownX = 0, soundDownY = 0;
      function cancelSoundPress() {
        if (soundPressTimer) { clearTimeout(soundPressTimer); soundPressTimer = 0; }
      }
      soundToggle.addEventListener('pointerdown', function (ev) {
        if (ev.button != null && ev.button !== 0) return;
        ev.stopPropagation();
        cancelSoundPress();
        soundLongPressed = false;
        soundDownX = ev.clientX;
        soundDownY = ev.clientY;
        try { soundToggle.setPointerCapture(ev.pointerId); } catch (e) { }
        soundPressTimer = setTimeout(function () {
          soundPressTimer = 0;
          soundLongPressed = true;
          if (window.EngineSound && window.EngineSound.openSettings) window.EngineSound.openSettings();
        }, 500);
      });
      soundToggle.addEventListener('pointermove', function (ev) {
        ev.stopPropagation();
        if (Math.abs(ev.clientX - soundDownX) > 12 || Math.abs(ev.clientY - soundDownY) > 12) cancelSoundPress();
      });
      soundToggle.addEventListener('pointerup', function (ev) { ev.stopPropagation(); cancelSoundPress(); });
      soundToggle.addEventListener('pointercancel', function () {
        cancelSoundPress();
        soundLongPressed = false;
      });
      soundToggle.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (soundLongPressed) {
          ev.preventDefault();
          soundLongPressed = false;
          return;
        }
        if (window.EngineSound && window.EngineSound.toggle) window.EngineSound.toggle();
      });
      soundToggle.addEventListener('contextmenu', function (ev) {
        ev.preventDefault();
        cancelSoundPress();
        soundLongPressed = true;
        if (window.EngineSound && window.EngineSound.openSettings) window.EngineSound.openSettings();
        setTimeout(function () { soundLongPressed = false; }, 700);
      });
      soundCell.appendChild(soundToggle);
      leftGroup.appendChild(soundCell);

      d.appendChild(leftGroup);
      d.appendChild(rightGroup);
      return d;
    },

    /* ── 时钟卡 ── */
    'time-card': function (node, box, depth, inst) {
      var d = mk('tc', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0' });
      if (inst._appearance && inst._appearance.showBackground) {
        d.style.background = 'linear-gradient(155deg,rgba(255,255,255,.12),rgba(255,255,255,.04))';
        d.style.border = '1px solid rgba(255,255,255,.10)';
      }
      var t = mk('tc-time', {
        fontSize: Math.min(box.h * 0.52, box.w * 0.34) + 'px',
        color: window.cssColor(inst.lightTextColor) || '#fff'
      });
      t.setAttribute('data-clock', 'time');
      t.textContent = timeText();
      d.appendChild(t);
      if (inst.showDate !== false) {
        var s = mk('tc-sub', { fontSize: Math.min(box.h * 0.12, 26) + 'px' });
        s.setAttribute('data-clock', 'date');
        s.textContent = dateText();
        d.appendChild(s);
      }
      return d;
    },

    'hybrid-clock': function (node, box, depth, inst) {
      var d = mk('hc-wrap', {
        position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center'
      });
      var t = mk('hc-time', {
        fontSize: Math.max(48, Math.min(box.h * 0.44, box.w * 0.25)) + 'px',
        fontWeight: '700', letterSpacing: '2px',
        color: window.cssColor(inst.digitColor) || '#fff'
      });
      t.setAttribute('data-clock', 'time');
      t.textContent = timeText();
      d.appendChild(t);
      var ring = mk('', {
        marginTop: '8px', width: Math.min(box.w * 0.42, 110) + 'px', height: '3px',
        borderRadius: '2px', background: 'linear-gradient(90deg,rgba(255,255,255,0),#7CE8D5,rgba(255,255,255,0))'
      });
      d.appendChild(ring);
      return d;
    },

    'scene-bar:system.date': function (node, box, depth, inst) {
      var d = mk('sb-sys-date', {
        position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', display: 'flex', alignItems: 'center', justifyContent: 'center',
        color: 'var(--text-2)', fontSize: Math.max(16, Math.min(box.h * 0.55, 24)) + 'px'
      });
      d.setAttribute('data-clock', 'date');
      d.textContent = dateText();
      return d;
    },

    /* 补齐 data.js 缺失组件 */
    'scene-bar:card.mini-weather': function (node, box, depth, inst) {
      var d = mk('sb-weather', {
        position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px'
      });
      d.appendChild(icon('weather', Math.min(26, box.h * 0.55), '#fff'));
      var s = document.createElement('span');
      s.setAttribute('data-weather', 'full');
      s.textContent = '--°';
      s.style.fontSize = Math.max(15, Math.min(22, box.h * 0.48)) + 'px';
      d.appendChild(s);
      return d;
    },

    'scene-pet-animation': function (node, box, depth, inst) {
      var d = mk('pet-stage', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', cursor: 'pointer' });
      var orbSize = Math.max(168, Math.min(box.w * 0.54, box.h * 0.54, 240));
      var orb = mk('pet-orb', {
        width: orbSize + 'px', height: orbSize + 'px',
        display: 'flex', alignItems: 'center', justifyContent: 'center'
      });

      // 16×16 像素橘猫帧图序列引擎（轻量低耗，逐帧轮播，零重滤镜卡顿）
      var canvas = document.createElement('canvas');
      canvas.width = 16;
      canvas.height = 16;
      canvas.style.cssText = 'width:100%;height:100%;image-rendering:pixelated;image-rendering:crisp-edges;display:block;';
      var ctx = canvas.getContext('2d');
      orb.appendChild(canvas);
      d.appendChild(orb);

      var PAL = {
        'O': '#f59e42', // 橘毛主色
        'D': '#c86d23', // 虎斑深橘
        'L': '#ffcf96', // 浅橘高光
        'W': '#fff7eb', // 白肚皮/爪子
        'P': '#ff9ebb', // 粉耳/腮红/鼻
        'K': '#231c18', // 眼/轮廓
        'B': '#38bdf8', // 耳机蓝
        'C': '#bae6fd', // 耳机高光
        'H': '#ff5c8d', // 爱心红
        'Y': '#fde047', // 星星黄
        'Z': '#93c5fd', // Zzz蓝
        'N': '#5eead4', // 音符青
        'S': 'rgba(0,0,0,0.32)' // 阴影
      };

      // 5 组像素动作帧序列（每帧 16 行 × 16 列）
      var FRAMES = {
        idle: [
          [
            '................',
            '................',
            '...O........O...',
            '...OO......OO...',
            '..OPOOODDOOOPO..',
            '..OOOOOOOOOOOO..',
            '..OOOKOOOOOKOO..',
            '..OOPOOPPOOPOO..',
            '...OOOWWWWOOW...',
            '....OOWWWWOO..O.',
            '....OOWWWWO..OO.',
            '....OOWWWWOO.O..',
            '....WWOOOOOW....',
            '....WW....WW....',
            '...SSSSSSSSSS...',
            '................'
          ],
          [
            '................',
            '................',
            '...O........O...',
            '...OO......OO...',
            '..OPOOODDOOOPO..',
            '..OOOOOOOOOOOO..',
            '..OOOKOOOOOKOO..',
            '..OOPOOPPOOPOO..',
            '...OOOWWWWOOW...',
            '....OOWWWWOO....',
            '....OOWWWWO..OO.',
            '....OOWWWWOOO...',
            '....WWOOOOOW....',
            '....WW....WW....',
            '...SSSSSSSSSS...',
            '................'
          ],
          [
            '................',
            '................',
            '................',
            '...O........O...',
            '..OPOOODDOOOPO..',
            '..OOOOOOOOOOOO..',
            '..OOKKOOOOKKOO..',
            '..OOPOOPPOOPOO..',
            '...OOOWWWWOOW...',
            '....OOWWWWOO..O.',
            '....OOWWWWO..OO.',
            '....OOWWWWOO.O..',
            '....WWOOOOOW....',
            '....WW....WW....',
            '...SSSSSSSSSS...',
            '................'
          ]
        ],
        walk: [
          [
            '................',
            '................',
            '...O........O...',
            '...OO......OO...',
            '..OPOOODDOOOPO..',
            '..OOOOOOOOOOOO..',
            '..OOOKOOOOOKOO..',
            '..OOPOOPPOOPOO..',
            '...OOOWWWWOOW...',
            '....OOWWWWOO..O.',
            '....OOWWWWO..OO.',
            '...WWOOOOOOW.O..',
            '...WW.....WW....',
            '..........WW....',
            '...SSSSSSSSSS...',
            '................'
          ],
          [
            '................',
            '...O........O...',
            '...OO......OO...',
            '..OPOOODDOOOPO..',
            '..OOOOOOOOOOOO..',
            '..OOOKOOOOOKOO..',
            '..OOPOOPPOOPOO..',
            '...OOOWWWWOOW...',
            '....OOWWWWOO....',
            '....OOWWWWO..OO.',
            '....OOWWWWOOO...',
            '....WWOOOOOW....',
            '....WW....WW....',
            '................',
            '...SSSSSSSSSS...',
            '................'
          ],
          [
            '................',
            '................',
            '...O........O...',
            '...OO......OO...',
            '..OPOOODDOOOPO..',
            '..OOOOOOOOOOOO..',
            '..OOOKOOOOOKOO..',
            '..OOPOOPPOOPOO..',
            '...OOOWWWWOOW...',
            '....OOWWWWOO..O.',
            '....OOWWWWO..OO.',
            '....WOOOOOWW.O..',
            '....WW....WW....',
            '...WW...........',
            '...SSSSSSSSSS...',
            '................'
          ]
        ],
        happy: [
          [
            '..H..........H..',
            '.HHH........HHH.',
            '..H.O......O.H..',
            '...OO......OO...',
            '..OPOOODDOOOPO..',
            '..OOOOOOOOOOOO..',
            '..OOKKOOOOKKOO..',
            '..OOPOOPPOOPOO..',
            '...OOOWWWWOOW...',
            '....OOWWWWOO..O.',
            '....OOWWWWO..OO.',
            '....WWOOOOOW.O..',
            '....WW....WW....',
            '................',
            '...SSSSSSSSSS...',
            '................'
          ],
          [
            '................',
            '...H........H...',
            '...O........O...',
            '..OPOOODDOOOPO..',
            '..OOOOOOOOOOOO..',
            '..OOKKOOOOKKOO..',
            '..OOPOOPPOOPOO..',
            '...OOOWWWWOOW...',
            '....OOWWWWOO....',
            '....OOWWWWO..OO.',
            '...WWOOOOOOWO...',
            '...WW.....WW....',
            '................',
            '................',
            '....SSSSSSSS....',
            '................'
          ]
        ],
        music: [
          [
            '.N....BBBB....N.',
            '....BBCCCCBB....',
            '...BO......OB...',
            '..BBO......OBB..',
            '..BBPOODDOOPBB..',
            '..BBOOOOOOOOBB..',
            '..BBOOKOOOKOBB..',
            '...BPOOPPOOPB...',
            '...OOOWWWWOOW...',
            '....OOWWWWOO..O.',
            '....OOWWWWO..OO.',
            '....WWOOOOOW.O..',
            '....WW....WW....',
            '................',
            '...SSSSSSSSSS...',
            '................'
          ],
          [
            '......BBBB...N..',
            '..N.BBCCCCBB....',
            '...BO......OB...',
            '..BBO......OBB..',
            '..BBPOODDOOPBB..',
            '..BBOOOOOOOOBB..',
            '..BBOKKOOOKKBB..',
            '...BPOOPPOOPB...',
            '...OOOWWWWOOW...',
            '....OOWWWWOO....',
            '....OOWWWWO..OO.',
            '....OOWWWWOOO...',
            '....WW....WW....',
            '................',
            '...SSSSSSSSSS...',
            '................'
          ]
        ],
        sleep: [
          [
            '...........ZZ...',
            '............Z...',
            '...........ZZ...',
            '................',
            '................',
            '...O........O...',
            '..OPOOODDOOOPO..',
            '..OOOOOOOOOOOO..',
            '..OOKKOOOOKKOO..',
            '..OOPOOPPOOPOO..',
            '..OOOOWWWWOOOO..',
            '..OOWWWWWWWWOO..',
            '...WWOOOOOOWW...',
            '...SSSSSSSSSS...',
            '................',
            '................'
          ],
          [
            '............Z...',
            '...........ZZ...',
            '................',
            '................',
            '................',
            '................',
            '...O........O...',
            '..OPOOODDOOOPO..',
            '..OOOOOOOOOOOO..',
            '..OOKKOOOOKKOO..',
            '..OOPOOPPOOPOO..',
            '..OOWWWWWWWWOO..',
            '...WWOOOOOOWW...',
            '...SSSSSSSSSS...',
            '................',
            '................'
          ]
        ]
      };

      var ACTIONS = [
        { id: 'idle', label: '待机', fps: 360, cap: '像素橘猫待机中 · 点我互动 🐱' },
        { id: 'walk', label: '散步', fps: 220, cap: '哒哒哒… 像素小猫巡航中 🐾' },
        { id: 'happy', label: '撒娇', fps: 260, cap: '喵~ 摸摸头开心呼噜噜 ♥' },
        { id: 'music', label: '听歌', fps: 240, cap: '戴上像素耳机一起摇摆 ♪' },
        { id: 'sleep', label: '打盹', fps: 520, cap: '呼噜呼噜… 小憩一下 Zzz' }
      ];

      var cap = mk('pet-cap');
      d.appendChild(cap);

      var bar = mk('pet-actions');
      var curActIdx = 0;
      var curFrame = 0;
      var frameTimer = 0;
      var btns = [];

      function drawFrame(grid) {
        ctx.clearRect(0, 0, 16, 16);
        for (var y = 0; y < grid.length; y++) {
          var row = grid[y];
          for (var x = 0; x < row.length; x++) {
            var ch = row.charAt(x);
            if (ch === '.') continue;
            var col = PAL[ch];
            if (!col) continue;
            ctx.fillStyle = col;
            ctx.fillRect(x, y, 1, 1);
          }
        }
      }

      function setAction(idx) {
        curActIdx = ((idx % ACTIONS.length) + ACTIONS.length) % ACTIONS.length;
        curFrame = 0;
        var a = ACTIONS[curActIdx];
        var seq = FRAMES[a.id] || FRAMES.idle;
        cap.textContent = a.cap;
        for (var i = 0; i < btns.length; i++) {
          btns[i].classList.toggle('on', i === curActIdx);
        }
        drawFrame(seq[0]);
        if (frameTimer) { clearInterval(frameTimer); frameTimer = 0; }
        frameTimer = setInterval(function () {
          if (!d.isConnected) { clearInterval(frameTimer); frameTimer = 0; return; }
          curFrame = (curFrame + 1) % seq.length;
          drawFrame(seq[curFrame]);
        }, a.fps);
      }

      ACTIONS.forEach(function (a, i) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'pet-act-btn';
        b.textContent = a.label;
        b.addEventListener('click', function (ev) {
          ev.stopPropagation();
          setAction(i);
        });
        bar.appendChild(b);
        btns.push(b);
      });
      d.appendChild(bar);
      setAction(0);

      d.addEventListener('click', function (e) {
        e.stopPropagation();
        setAction(curActIdx + 1);
      });

      // 自动生动联动：音乐播放时自动戴上耳机摇摆，待机时偶尔散步
      var autoTimer = setInterval(function () {
        if (!d.isConnected) { clearInterval(autoTimer); return; }
        var st = window.Widgets && window.Widgets.media;
        if (st && st.playing && curActIdx === 0) {
          setAction(3); // music
        } else if (curActIdx === 0) {
          setAction(1); // walk
          setTimeout(function () { if (d.isConnected && curActIdx === 1) setAction(0); }, 4200);
        }
      }, 14000);
      return d;
    },

    /* ── 应用宫格 / 应用卡片 ── */
    'app-card': function (node, box, depth, inst) {
      return buildAppCard(box.w, box.h, { embeddedPackage: inst.embeddedPackage }).el;
    },

    'scene-embedded-app-list': function (node, box, depth, inst) {
      return buildAppCard(box.w, box.h, {}).el;
    },

    'navigation-card': function (node, box, depth, inst) {
      var d = mk('', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', overflow: 'hidden', borderRadius: '24px', cursor: 'pointer' });
      d.style.background = 'linear-gradient(160deg,#1b2a3f,#25405c 60%,#12324a)';
      var road = mk('', {
        position: 'absolute', left: '10%', top: '38%', width: '80%', height: '8px',
        borderRadius: '6px', background: 'linear-gradient(90deg,#7CE8D5,#2f9fe0)',
        transform: 'rotate(-12deg)'
      });
      d.appendChild(road);
      var t = mk('', { position: 'absolute', left: '26px', top: '22px', fontSize: '26px', fontWeight: '600' });
      t.textContent = '导航 · 快捷出发';
      d.appendChild(t);
      var s = mk('', { position: 'absolute', left: '26px', top: '62px', color: 'rgba(255,255,255,.65)', fontSize: '18px' });
      s.textContent = '点按启动高德地图';
      d.appendChild(s);
      d.addEventListener('click', function (e) {
        e.stopPropagation();
        launchApp('com.autonavi.amapauto', '高德地图');
      });
      return d;
    },

    'music-card': function (node, box, depth, inst) {
      var d = mk('', {
        position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', display: 'flex', flexDirection: 'column',
        alignItems: 'center', justifyContent: 'center', gap: '12px', cursor: 'pointer'
      });
      var size = Math.min(box.w * 0.62, box.h * 0.62);
      var art = mk('mc-art', { width: size + 'px', height: size + 'px' });
      art.setAttribute('data-media', 'art');
      art.appendChild(mk('shade'));
      d.appendChild(art);
      var t = mk('', {
        fontSize: Math.min(26, box.h * 0.08) + 'px', fontWeight: '600',
        maxWidth: '92%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
      });
      t.setAttribute('data-media', 'title');
      var a = mk('', {
        fontSize: Math.min(18, box.h * 0.055) + 'px', color: 'rgba(255,255,255,.6)',
        maxWidth: '92%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
      });
      a.setAttribute('data-media', 'artist');
      d.appendChild(t);
      d.appendChild(a);
      d.addEventListener('click', function (e) {
        e.stopPropagation();
        openCurrentMusicApp();
      });
      return d;
    },

    'wallpaper-card': function (node, box, depth, inst) {
      var d = mk('', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0' });
      d.style.background = 'radial-gradient(120% 90% at 20% 10%,#2a3b6b,#0d1120 65%)';
      return d;
    },

    'scene-card-app-store': function (node, box, depth, inst) {
      var d = mk('', { position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', padding: '26px', display: 'flex', flexDirection: 'column', gap: '14px' });
      var t = mk('', { fontSize: '30px', fontWeight: '700' }); t.textContent = '应用商店';
      var s = mk('', { fontSize: '18px', color: 'rgba(255,255,255,.6)' }); s.textContent = '发现更多车机应用';
      d.appendChild(t); d.appendChild(s);
      var row = mk('', { display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: '12px', marginTop: 'auto' });
      APPS.slice(0, 6).forEach(function (app) {
        var c = mk('', { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px', cursor: 'pointer' });
        c.appendChild(badge(app, 54));
        var n = mk('', { fontSize: '14px', color: 'rgba(255,255,255,.7)' }); n.textContent = app.name;
        c.appendChild(n);
        c.addEventListener('click', function (e) { e.stopPropagation(); if (app.pkg) launchApp(app.pkg, app.name); });
        row.appendChild(c);
      });
      d.appendChild(row);
      return d;
    }
  };

  /* ───────── 高性能可滚动应用卡片（替代旧静态 12 格，解决滑动卡顿与挤压裁切） ───────── */
  function buildAppCard(w, h, cfg) {
    var wrap = mk('app-card-shell');
    var filter = 'all'; // all | clone | third | system

    // 顶部轻巧分类栏 + 搜索入口
    var topBar = mk('app-card-top');
    var tabs = mk('app-card-tabs');
    [['all', '全部'], ['clone', '分身'], ['third', '第三方'], ['system', '系统']].forEach(function (pair) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'app-card-tab' + (pair[0] === filter ? ' on' : '');
      b.textContent = pair[1];
      b.dataset.f = pair[0];
      b.addEventListener('click', function (ev) {
        ev.stopPropagation();
        filter = pair[0];
        Array.prototype.forEach.call(tabs.children, function (x) {
          x.classList.toggle('on', x.dataset.f === filter);
        });
        paintList();
      });
      tabs.appendChild(b);
    });
    topBar.appendChild(tabs);

    var searchBtn = document.createElement('button');
    searchBtn.type = 'button';
    searchBtn.className = 'app-card-search';
    searchBtn.title = '搜索全部应用';
    searchBtn.innerHTML = SVG.search;
    searchBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      if (window.AppDrawer) window.AppDrawer.open();
    });
    topBar.appendChild(searchBtn);
    wrap.appendChild(topBar);

    var scroller = mk('app-card-scroll');
    var grid = mk('grid app-card-grid');
    scroller.appendChild(grid);
    wrap.appendChild(scroller);

    // 阻止纵向滑动时的触摸冒泡干扰外层 pager（但保留明确的横向大滑动）
    var tsX = 0, tsY = 0;
    scroller.addEventListener('touchstart', function (e) {
      if (e.touches && e.touches.length) {
        tsX = e.touches[0].clientX;
        tsY = e.touches[0].clientY;
      }
    }, { passive: true });
    scroller.addEventListener('touchmove', function (e) {
      if (!e.touches || !e.touches.length) return;
      var dx = Math.abs(e.touches[0].clientX - tsX);
      var dy = Math.abs(e.touches[0].clientY - tsY);
      if (dy > dx) e.stopPropagation();
    }, { passive: true });

    var curW = w;
    var curIconPx = 60;
    function applyCols(paneW) {
      curW = paneW || curW || 580;
      var maxPref = Math.max(2, Math.min(8, (cfg && cfg.cols) || S('gridCols', 4)));
      var fitCols = Math.max(2, Math.min(maxPref, Math.floor((curW - 24) / 118)));
      var scale = S('iconScale', 1);
      var maxCellIcon = Math.max(40, Math.floor((curW - 36 - (fitCols - 1) * 10) / fitCols * 0.78));
      curIconPx = Math.min(maxCellIcon, Math.round(Math.max(44, Math.min(72, (curW - 36 - (fitCols - 1) * 10) / fitCols * 0.56)) * scale));
      grid.style.setProperty('--ac-cols', String(fitCols));
      grid.style.setProperty('--ac-icon', curIconPx + 'px');
      grid.style.gridTemplateColumns = 'repeat(' + fitCols + ', minmax(0, 1fr))';
      Array.prototype.forEach.call(grid.querySelectorAll('.app-badge'), function (b) {
        b.style.width = curIconPx + 'px';
        b.style.height = curIconPx + 'px';
        b.style.borderRadius = Math.round(curIconPx * 0.25) + 'px';
        b.style.fontSize = Math.round(curIconPx * 0.44) + 'px';
      });
    }

      var APP_MODE_LABELS = { adb: 'ADB', fullscreen: '全屏' };
      function getClonedSet() {
        var map = {};
        try {
          var arr = (SYS().clones && SYS().clones.list) ? SYS().clones.list() : [];
          if (Array.isArray(arr)) {
            for (var ci = 0; ci < arr.length; ci++) {
              if (arr[ci]) map[arr[ci]] = true;
            }
          }
        } catch (e) { }
        return map;
      }
      function getAppMode(pkg) {
        if (!pkg) return 'global';
        try {
          if (SYS().prefs && SYS().prefs.get) {
            var v = SYS().prefs.get('app.mode.' + pkg, '');
            if (v === 'adb' || v === 'fullscreen') return v;
          }
        } catch (e) { }
        return 'global';
      }
      function setAppMode(pkg, mode) {
        if (!pkg) return;
        var val = (mode === 'adb' || mode === 'fullscreen') ? mode : 'global';
        try {
          if (SYS().prefs && SYS().prefs.put) SYS().prefs.put('app.mode.' + pkg, val === 'global' ? '' : val);
        } catch (e) { }
      }

      var modePopEl = null;
      function closeAppModePop() {
        var wasOpen = !!modePopEl;
        if (modePopEl && modePopEl.parentNode) modePopEl.parentNode.removeChild(modePopEl);
        modePopEl = null;
        if (wasOpen && window.EmbeddedPane && window.EmbeddedPane.setMenuMask) {
          window.EmbeddedPane.setMenuMask(false);
        }
      }
      function openAppModePop(app) {
        closeAppModePop();
        if (!app || !app.pkg) return;
        var clonedMap = getClonedSet();
        var hasClone = !!clonedMap[app.pkg];
        var mask = mk('ac-mode-mask');
        var pop = mk('ac-mode-pop');
        var hd = mk('ac-mode-hd');
        hd.appendChild(badge(app, 36, 10));
        var htxt = mk('ac-mode-htxt');
        var nm = mk('ac-mode-name'); nm.textContent = (app.name || app.pkg) + (app.isClone ? ' (分身)' : '');
        var sub = mk('ac-mode-sub');
        sub.textContent = app.isClone ? '独立虚拟沙箱分身 · 点击图标直接启动' : '原版应用启动方式与分身管理';
        htxt.appendChild(nm); htxt.appendChild(sub);
        hd.appendChild(htxt);
        pop.appendChild(hd);

        if (app.isClone) {
          var launchBtn = document.createElement('button');
          launchBtn.type = 'button';
          launchBtn.className = 'ac-mode-opt cur';
          launchBtn.innerHTML = '<div class="ac-mode-ow"><div class="ac-mode-ot">🚀 在卡片中启动分身</div><div class="ac-mode-od">独立虚拟沙箱运行，不与原版应用冲突</div></div>';
          launchBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            closeAppModePop();
            openCardApp(app);
          });
          pop.appendChild(launchBtn);

          var delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'ac-mode-act is-danger';
          delBtn.textContent = '🗑️ 删除该分身（释放存储空间）';
          delBtn.addEventListener('click', function (ev) {
            ev.stopPropagation();
            closeAppModePop();
            if (window.Launcher && window.Launcher.toast) window.Launcher.toast('正在删除分身：' + (app.name || app.pkg) + '…');
            if (SYS().clones && SYS().clones.remove) SYS().clones.remove(app.pkg);
          });
          pop.appendChild(delBtn);
        } else {
          var cur = getAppMode(app.pkg);
          var opts = [
            { id: 'global', title: '跟随全局设置', desc: '按「设置 → 三分屏应用启动方式」执行' },
            { id: 'adb', title: '本机 ADB 直连', desc: '直接运行原车真实 App，登录与数据互通' },
            { id: 'fullscreen', title: '系统全屏', desc: '直接以系统全屏方式启动' }
          ];
          for (var i = 0; i < opts.length; i++) {
            (function (o) {
              var btn = document.createElement('button');
              btn.type = 'button';
              btn.className = 'ac-mode-opt' + (cur === o.id ? ' cur' : '');
              var t = mk('ac-mode-ot'); t.textContent = o.title;
              var dsc = mk('ac-mode-od'); dsc.textContent = o.desc;
              var txtWrap = mk('ac-mode-ow'); txtWrap.appendChild(t); txtWrap.appendChild(dsc);
              btn.appendChild(txtWrap);
              if (cur === o.id) {
                var ck = mk('ac-mode-chk'); ck.textContent = '✓';
                btn.appendChild(ck);
              }
              btn.addEventListener('click', function (ev) {
                ev.stopPropagation();
                setAppMode(app.pkg, o.id);
                closeAppModePop();
                paintList();
                if (window.Launcher && window.Launcher.toast) {
                  window.Launcher.toast((app.name || app.pkg) + ' 已设为：' + o.title);
                }
              });
              pop.appendChild(btn);
            })(opts[i]);
          }

          pop.appendChild(mk('ac-mode-sep'));
          var actRow = mk('ac-mode-acts');
          if (!hasClone) {
            var createBtn = document.createElement('button');
            createBtn.type = 'button';
            createBtn.className = 'ac-mode-act is-primary';
            createBtn.textContent = '✨ 创建分身（在卡片新增独立分身图标）';
            createBtn.addEventListener('click', function (ev) {
              ev.stopPropagation();
              closeAppModePop();
              if (window.Launcher && window.Launcher.toast) {
                window.Launcher.toast('正在创建分身：' + (app.name || app.pkg) + '，请稍候…');
              }
              if (SYS().clones && SYS().clones.create) SYS().clones.create(app.pkg);
            });
            actRow.appendChild(createBtn);
          } else {
            var openCloneBtn = document.createElement('button');
            openCloneBtn.type = 'button';
            openCloneBtn.className = 'ac-mode-act is-primary';
            openCloneBtn.textContent = '🚀 打开分身';
            openCloneBtn.addEventListener('click', function (ev) {
              ev.stopPropagation();
              closeAppModePop();
              openCardApp({ pkg: app.pkg, name: app.name, icon: app.icon, isClone: true });
            });
            var rmCloneBtn = document.createElement('button');
            rmCloneBtn.type = 'button';
            rmCloneBtn.className = 'ac-mode-act is-danger';
            rmCloneBtn.textContent = '🗑️ 删除分身';
            rmCloneBtn.addEventListener('click', function (ev) {
              ev.stopPropagation();
              closeAppModePop();
              if (window.Launcher && window.Launcher.toast) window.Launcher.toast('正在删除分身：' + (app.name || app.pkg) + '…');
              if (SYS().clones && SYS().clones.remove) SYS().clones.remove(app.pkg);
            });
            actRow.appendChild(openCloneBtn);
            actRow.appendChild(rmCloneBtn);
          }
          pop.appendChild(actRow);
        }

        mask.addEventListener('click', function (ev) {
          ev.stopPropagation();
          closeAppModePop();
        });
        pop.addEventListener('click', function (ev) { ev.stopPropagation(); });
        mask.appendChild(pop);
        wrap.appendChild(mask);
        modePopEl = mask;
        if (window.__cardPopupClosers) window.__cardPopupClosers.push({ el: mask, fn: closeAppModePop });
        if (window.EmbeddedPane && window.EmbeddedPane.setMenuMask) {
          window.EmbeddedPane.setMenuMask(true);
        }
      }

      function openCardApp(app) {
        if (!app || !app.pkg) {
          if (window.AppDrawer) window.AppDrawer.open();
          return;
        }
        var inZoom = !!(wrap.closest && wrap.closest('.pz'));
        var paneTarget = wrap.closest ? wrap.closest('.pane') : null;
        if (inZoom) {
          if (window.PaneZoom && window.PaneZoom.close) window.PaneZoom.close();
          var homeShell = document.querySelector('#pager .pane:not(.is-embedded-live) .app-card-shell') || document.querySelector('#pager .pane .app-card-shell');
          paneTarget = homeShell && homeShell.closest ? homeShell.closest('.pane') : null;
        }
        var meta = { name: (app.name || app.pkg) + (app.isClone ? ' (分身)' : ''), icon: app.icon || '' };
        // 分身图标：直接以虚拟沙箱模式秒开
        if (app.isClone) {
          if (paneTarget && window.EmbeddedPane && window.EmbeddedPane.open) {
            window.EmbeddedPane.open(app.pkg, paneTarget, meta, 'sandbox');
          } else {
            launchApp(app.pkg, app.name);
          }
          return;
        }
        var perApp = getAppMode(app.pkg);
        var mode = (perApp && perApp !== 'global') ? perApp : S('splitAppMode', 'auto'); // auto | adb | sandbox | fullscreen
        if (mode === 'embedded') mode = 'auto';
        if (mode === 'fullscreen') {
          launchApp(app.pkg, app.name);
          return;
        }
        if (paneTarget && window.EmbeddedPane && window.EmbeddedPane.open) {
          window.EmbeddedPane.open(app.pkg, paneTarget, meta, mode);
        } else {
          launchApp(app.pkg, app.name);
        }
      }

    function paintList() {
      var clonedMap = getClonedSet();
      var list = [];
      if (filter === 'clone') {
        for (var k = 0; k < APPS.length; k++) {
          var ca = APPS[k];
          if (ca && ca.pkg && clonedMap[ca.pkg]) {
            list.push({ pkg: ca.pkg, name: ca.name, icon: ca.icon, color: ca.color, system: ca.system, isClone: true });
          }
        }
      } else {
        for (var j = 0; j < APPS.length; j++) {
          var a = APPS[j];
          if (filter === 'third' && a.system) continue;
          if (filter === 'system' && !a.system) continue;
          list.push(a);
          // 「全部」视图中，已创建的分身紧挨原应用显示为独立图标，一键直达
          if (filter === 'all' && a && a.pkg && clonedMap[a.pkg]) {
            list.push({ pkg: a.pkg, name: a.name, icon: a.icon, color: a.color, system: a.system, isClone: true });
          }
        }
      }
      var frag = document.createDocumentFragment();
      if (!list.length) {
        var emp = mk('app-card-empty');
        emp.textContent = filter === 'clone' ? '暂无分身应用 · 长按任意应用图标可创建分身' : '该分类暂无应用';
        frag.appendChild(emp);
      } else {
        var px = curIconPx || Math.round(60 * S('iconScale', 1));
        for (var i = 0; i < list.length; i++) {
          (function (app) {
            var c = mk('cell' + (app.isClone ? ' is-clone' : ''));
            var bEl = badge(app, px, Math.round(px * 0.25));
            if (app.isClone) {
              bEl.classList.add('is-clone-badge');
              var ctag = mk('ac-mode-tag is-sandbox');
              ctag.textContent = '分身';
              bEl.appendChild(ctag);
            } else {
              var customMode = getAppMode(app.pkg);
              if (customMode !== 'global' && APP_MODE_LABELS[customMode]) {
                var tag = mk('ac-mode-tag is-' + customMode);
                tag.textContent = APP_MODE_LABELS[customMode];
                bEl.appendChild(tag);
              }
            }
            c.appendChild(bEl);
            var n = document.createElement('span');
            n.textContent = app.name;
            c.appendChild(n);
            var lpTimer = 0;
            var longPressed = false;
            var sx = 0, sy = 0;
            c.addEventListener('pointerdown', function (ev) {
              if (ev.button === 2) return;
              longPressed = false;
              sx = ev.clientX; sy = ev.clientY;
              clearTimeout(lpTimer);
              lpTimer = setTimeout(function () {
                longPressed = true;
                openAppModePop(app);
              }, 460);
            });
            c.addEventListener('pointermove', function (ev) {
              if (lpTimer && (Math.abs(ev.clientX - sx) > 10 || Math.abs(ev.clientY - sy) > 10)) {
                clearTimeout(lpTimer); lpTimer = 0;
              }
            });
            c.addEventListener('pointerup', function () { clearTimeout(lpTimer); lpTimer = 0; });
            c.addEventListener('pointercancel', function () { clearTimeout(lpTimer); lpTimer = 0; });
            c.addEventListener('contextmenu', function (ev) {
              ev.preventDefault();
              ev.stopPropagation();
              clearTimeout(lpTimer); lpTimer = 0;
              openAppModePop(app);
            });
            c.addEventListener('click', function (ev) {
              ev.stopPropagation();
              if (longPressed) { longPressed = false; return; }
              openCardApp(app);
            });
            frag.appendChild(c);
          })(list[i]);
        }
      }
      grid.textContent = '';
      grid.appendChild(frag);
      scroller.scrollTop = 0;
    }
    for (var ali = appListListeners.length - 1; ali >= 0; ali--) {
      if (widgetEntryGone(appListListeners[ali])) {
        appListListeners.splice(ali, 1);
      }
    }
    var listenerFn = function () {
      if (widgetEntryGone(listenerFn)) return false;
      paintList();
      return true;
    };
    listenerFn.el = wrap;
    listenerFn.dispose = closeAppModePop;
    appListListeners.push(listenerFn);

    applyCols(w);
    paintList();

    return {
      el: wrap,
      reflow: function (newW) { applyCols(newW); }
    };
  }

  function launchApp(pkg, name) {
    var ok = false;
    try {
      if (window.SYS && window.SYS.launch) ok = window.SYS.launch(pkg);
      else if (window.Android && window.Android.launch) ok = window.Android.launch(pkg);
    } catch (e) { ok = false; }
    if (!ok && window.Launcher && window.Launcher.toast) {
      window.Launcher.toast(name ? ('无法启动：' + name) : '无法启动');
    }
    return ok;
  }

  /* ───────── 媒体状态 → DOM ───────── */
  function fmtTime(ms) {
    ms = Math.max(0, Math.round(ms || 0));
    var s = Math.floor(ms / 1000);
    return (s < 600 ? '0' + Math.floor(s / 60) : '' + Math.floor(s / 60)) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
  }

  var lastArtSig = '';
  function paintMedia(st) {
    var q = function (k) { return document.querySelectorAll('[data-media="' + k + '"]'); };
    var playing = !!(st && st.playing);
    var title = (st && st.title) || '未在播放';
    var needAccess = !!(st && st.mediaAccess === false && !st.title);
    var sub = '';
    if (st && st.artist) {
      sub = st.artist + (st.source === 'session' && st.sourceName ? (' · ' + st.sourceName) : '');
    } else if (st && st.source === 'session' && st.sourceName) {
      sub = st.sourceName;
    } else if (needAccess) {
      sub = '未开启音乐同步权限';
    } else if (st && st.count === 0) {
      var defP = getDefaultMusicPlayer();
      sub = defP ? ('默认：' + defP.name) : '点按播放启动音乐';
    } else {
      sub = '点按打开播放器';
    }
    Array.prototype.forEach.call(q('title'), function (e) { e.textContent = title; });
    Array.prototype.forEach.call(q('artist'), function (e) { e.textContent = sub; });

    var artStr = (st && st.art) || '';
    var artKey = ((st && st.artKey) || artStr || title) + (artStr ? ':img' : ':no');
    Array.prototype.forEach.call(q('art'), function (e) {
      var disc = e.querySelector('.disc'), shade = e.querySelector('.shade');
      if (e.dataset.artSig !== artKey) {
        e.dataset.artSig = artKey;
        var safeArt = safeCssUrl(artStr);
        if (safeArt) {
          e.style.backgroundImage = safeArt;
          e.style.backgroundSize = 'cover';
          e.style.backgroundPosition = 'center';
          if (disc) disc.style.display = 'none';
          if (shade) shade.style.display = 'block';
        } else {
          e.style.backgroundImage = 'linear-gradient(150deg,#2b3a63,#4a5b8c 55%,#6f6890)';
          if (disc) { disc.style.display = 'grid'; disc.textContent = st && st.title ? st.title.charAt(0) : '♪'; }
          if (shade) shade.style.display = 'none';
        }
      }
      if (e.classList.contains('rotatable')) {
        e.style.animationPlayState = playing ? 'running' : 'paused';
      }
    });
    lastArtSig = artKey;

    Array.prototype.forEach.call(q('cur'), function (e) { e.textContent = fmtTime(st && st.pos); });
    Array.prototype.forEach.call(q('dur'), function (e) { e.textContent = fmtTime(st && st.dur); });
    var pct = (st && st.dur) ? Math.max(0, Math.min(100, (st.pos / st.dur) * 100)) : 0;
    Array.prototype.forEach.call(q('track'), function (e) {
      var f = e.querySelector('i');
      var k = e.querySelector('b');
      if (f) f.style.width = pct + '%';
      if (k) k.style.left = pct + '%';
    });
    Array.prototype.forEach.call(q('playbtn'), function (e) {
      var want = playing ? '1' : '0';
      if (e.dataset.playing !== want) {
        e.dataset.playing = want;
        e.innerHTML = (playing ? SVG.pause : SVG.play).replace('<svg', '<svg style="fill:#12182a;width:48%;height:48%"');
      }
    });
    Array.prototype.forEach.call(q('dock-playbtn'), function (e) {
      var want2 = playing ? '1' : '0';
      if (e.dataset.playing !== want2) {
        e.dataset.playing = want2;
        e.innerHTML = playing ? SVG.pause : SVG.play;
      }
    });
    Array.prototype.forEach.call(q('bars'), function (e) {
      e.classList.toggle('paused', !playing);
      e.style.opacity = playing ? '1' : '.32';
    });
    Array.prototype.forEach.call(q('lyric-prev'), function (e) {
      e.textContent = (st && st.lyricPrev) ? st.lyricPrev : '';
    });
    Array.prototype.forEach.call(q('lyric-next'), function (e) {
      e.textContent = (st && st.lyricNext) ? st.lyricNext : '';
    });
    Array.prototype.forEach.call(q('lyric-cur'), function (e) {
      var nextTxt = '';
      if (st && st.lyric) {
        nextTxt = st.lyric;
      } else if (playing) {
        nextTxt = '♪ ' + title + (st && st.sourceName ? (' · ' + st.sourceName) : '');
      } else if (needAccess) {
        nextTxt = '点此授权同步 QQ音乐 / 网易云';
      } else if (st && st.title) {
        nextTxt = '已暂停 · 轻触播放';
      } else if (st && st.count === 0) {
        var defP2 = getDefaultMusicPlayer();
        nextTxt = defP2 ? ('点按播放按钮启动 ' + defP2.name) : '等待播放音乐（支持 QQ音乐/网易云）';
      } else {
        nextTxt = '轻触封面打开播放器';
      }
      if (e.parentElement && e.parentElement.classList) {
        e.parentElement.classList.toggle('is-paused', !playing);
      }
      var ambHost = e.closest && e.closest('.amb-card');
      if (ambHost) ambHost.classList.toggle('is-playing', playing);
      if (window.__setKineticLyric) {
        window.__setKineticLyric(e, nextTxt);
      } else if (e.textContent !== nextTxt) {
        e.textContent = nextTxt;
      }
    });
    var ghostRaw = (st && (st.lyric || st.title)) ? String(st.lyric || st.title).replace(/^[♪♫\s\[\(（《「【“"'·\-—:：,，.。!！?？]+/, '') : '';
    var ghostChar = ghostRaw ? ghostRaw.charAt(0) : '';
    Array.prototype.forEach.call(q('lyric-ghost'), function (g) {
      if (g.textContent !== ghostChar) {
        g.textContent = ghostChar;
        g.classList.remove('is-enter');
        void g.offsetWidth;
        g.classList.add('is-enter');
      }
    });
  }

  function SYS() { return window.SYS || {}; }

  /* ───────── 状态栏条目（补齐 .sb-wifi / .sb-bt / .sb-mem 与点击快捷面板） ───────── */
  function barItem(it) {
    var id = it.widgetId;
    var el;
    if (id === 'system.time') {
      el = mk('sb-time'); el.setAttribute('data-clock', 'time'); el.textContent = timeText();
      return el;
    }
    if (id === 'system.date') {
      el = mk('sb-date'); el.setAttribute('data-clock', 'date'); el.textContent = dateText();
      return el;
    }
    if (id === 'system.time-date') {
      el = mk('sb-date'); el.setAttribute('data-clock', 'datetime');
      el.textContent = dateText() + ' ' + timeText(true);
      return el;
    }
    if (id === 'card.mini-weather') {
      el = mk('sb-weather');
      el.appendChild(icon('weather', 22));
      var s = document.createElement('span'); s.setAttribute('data-weather', 'full'); s.textContent = '--°';
      el.appendChild(s);
      return el;
    }
    if (id === 'system.wifi') {
      el = icon('wifi', 22, null, 'sb-wifi sb-clickable');
      el.addEventListener('click', function (e) { e.stopPropagation(); if (SYS().openPanel) SYS().openPanel('wifi'); });
      return el;
    }
    if (id === 'system.bluetooth') {
      el = icon('bluetooth', 22, null, 'sb-bt sb-clickable');
      el.addEventListener('click', function (e) { e.stopPropagation(); if (SYS().openPanel) SYS().openPanel('bt'); });
      return el;
    }
    if (id === 'system.hotspot') return icon('hotspot', 22);
    if (id === 'system.network-signal') return icon('signal', 22);
    if (id === 'system.memory') {
      el = mk('mini sb-mem sb-clickable');
      el.title = '点按查看车况';
      el.appendChild(icon('car', 20));
      var v = mk('val', { fontSize: '18px' }); v.textContent = '--%';
      el.appendChild(v);
      el.addEventListener('click', function (e) {
        e.stopPropagation();
        if (window.VehiclePanel && window.VehiclePanel.toggle) window.VehiclePanel.toggle();
      });
      return el;
    }
    if (id === 'card.mini-music') {
      var st2 = window.Widgets.media || {};
      el = mk('mini');
      el.dataset.widgetId = 'card.mini-music';
      var cv = mk('cover', { width: '38px', height: '38px' });
      var barArt = safeCssUrl(st2.art);
      if (barArt) cv.style.background = barArt + ' center/cover';
      el.appendChild(cv);
      var box2 = mk('mtext');
      var b = document.createElement('b'); b.textContent = st2.title || '未在播放';
      var i2 = document.createElement('i'); i2.textContent = st2.artist || '';
      box2.appendChild(b); box2.appendChild(i2);
      el.appendChild(box2);
      el.addEventListener('click', function (e) { e.stopPropagation(); openCurrentMusicApp(); });
      return el;
    }
    return null;
  }

  var weatherSvgSeq = 0;
  function weatherSvg(desc) {
    var s = String(desc || '');
    var uid = 'ws' + (++weatherSvgSeq) + '_';
    if (s.indexOf('雷') >= 0) {
      return '<svg viewBox="0 0 96 96">' +
        '<defs><linearGradient id="' + uid + 'c1" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#94A3B8"/><stop offset="1" stop-color="#64748B"/></linearGradient></defs>' +
        '<path fill="url(#' + uid + 'c1)" d="M26 62h44a15 15 0 0 0 1.5-29.9A21 21 0 0 0 31 28a17 17 0 0 0-5 34z"/>' +
        '<polygon fill="#FACC15" points="49,54 39,72 48,72 44,88 60,67 50,67"/>' +
        '</svg>';
    }
    if (s.indexOf('雪') >= 0) {
      return '<svg viewBox="0 0 96 96">' +
        '<defs><linearGradient id="' + uid + 'c2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E2E8F0"/><stop offset="1" stop-color="#94A3B8"/></linearGradient></defs>' +
        '<path fill="url(#' + uid + 'c2)" d="M25 60h45a15 15 0 0 0 1.5-29.9A21 21 0 0 0 30 26a17 17 0 0 0-5 34z"/>' +
        '<circle cx="35" cy="73" r="3.2" fill="#60A5FA"/><circle cx="49" cy="78" r="3.2" fill="#60A5FA"/><circle cx="63" cy="73" r="3.2" fill="#60A5FA"/>' +
        '</svg>';
    }
    if (s.indexOf('雨') >= 0) {
      return '<svg viewBox="0 0 96 96">' +
        '<defs><linearGradient id="' + uid + 'c3" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#CBD5E1"/><stop offset="1" stop-color="#64748B"/></linearGradient></defs>' +
        '<path fill="url(#' + uid + 'c3)" d="M25 58h45a15 15 0 0 0 1.5-29.9A21 21 0 0 0 30 24a17 17 0 0 0-5 34z"/>' +
        '<line x1="35" y1="66" x2="31" y2="79" stroke="#3B82F6" stroke-width="4" stroke-linecap="round"/>' +
        '<line x1="49" y1="68" x2="45" y2="83" stroke="#3B82F6" stroke-width="4" stroke-linecap="round"/>' +
        '<line x1="63" y1="66" x2="59" y2="79" stroke="#3B82F6" stroke-width="4" stroke-linecap="round"/>' +
        '</svg>';
    }
    if (s.indexOf('晴') >= 0 && s.indexOf('云') < 0) {
      return '<svg viewBox="0 0 96 96">' +
        '<defs><radialGradient id="' + uid + 'sun" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#FDE047"/><stop offset="70%" stop-color="#F59E0B"/><stop offset="100%" stop-color="#F97316"/></radialGradient></defs>' +
        '<circle cx="48" cy="48" r="34" fill="rgba(251,191,36,.18)"/>' +
        '<circle cx="48" cy="48" r="21" fill="url(#' + uid + 'sun)"/>' +
        '<g stroke="#F59E0B" stroke-width="4" stroke-linecap="round">' +
        '<line x1="48" y1="10" x2="48" y2="18"/><line x1="48" y1="78" x2="48" y2="86"/>' +
        '<line x1="10" y1="48" x2="18" y2="48"/><line x1="78" y1="48" x2="86" y2="48"/>' +
        '<line x1="21" y1="21" x2="27" y2="27"/><line x1="69" y1="69" x2="75" y2="75"/>' +
        '<line x1="75" y1="21" x2="69" y2="27"/><line x1="27" y1="69" x2="21" y2="75"/>' +
        '</g></svg>';
    }
    if (s.indexOf('阴') >= 0 || s.indexOf('雾') >= 0 || s.indexOf('霾') >= 0) {
      return '<svg viewBox="0 0 96 96">' +
        '<defs><linearGradient id="' + uid + 'c4" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#E2E8F0"/><stop offset="1" stop-color="#94A3B8"/></linearGradient></defs>' +
        '<path fill="rgba(148,163,184,.45)" d="M36 50h36a12 12 0 0 0 0-24 16 16 0 0 0-30-4 13 13 0 0 0-6 28z"/>' +
        '<path fill="url(#' + uid + 'c4)" d="M22 68h46a15 15 0 0 0 1.5-29.9A20 20 0 0 0 28 34a16 16 0 0 0-6 34z"/>' +
        '</svg>';
    }
    // 默认：少云 / 多云（暖阳 + 柔白云朵）
    return '<svg viewBox="0 0 96 96">' +
      '<defs>' +
      '<radialGradient id="' + uid + 'sun2" cx="50%" cy="50%" r="50%"><stop offset="0%" stop-color="#FDE047"/><stop offset="100%" stop-color="#F59E0B"/></radialGradient>' +
      '<linearGradient id="' + uid + 'c5" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#CBD5E1"/></linearGradient>' +
      '</defs>' +
      '<circle cx="36" cy="36" r="17" fill="url(#' + uid + 'sun2)"/>' +
      '<path fill="url(#' + uid + 'c5)" stroke="rgba(148,163,184,.32)" stroke-width="1.2" d="M28 70h44a15 15 0 0 0 1.4-29.9A20 20 0 0 0 34 36a16 16 0 0 0-6 34z"/>' +
      '</svg>';
  }

  /* ───────── Dock 条目（统一 .lbl 类名、支持底栏音乐胶囊拖动缩放并展示歌词） ───────── */
  function dockItem(it, w, h) {
    var id = it.widgetId;
    var d;
    var out = function (e) { if (e) e.dataset.widgetId = id; return e; };

    if (id === 'card.mini-music') {
      var st = window.Widgets.media || {};
      if (w < 200) {
        d = mk('mini dock-music-pill rail-pill');
        var grip = mk('dock-music-grip');
        grip.title = '上下拖动调整音乐栏高度（拉高展示实时歌词），双击切换紧凑/歌词';
        grip.innerHTML = '<span class="dmg-bar"></span>';
        d.appendChild(grip);

        var vInfo = mk('dock-music-info');
        var vCover = mk('cover', { width: '72px', height: '72px' });
        var vArt = safeCssUrl(st.art);
        if (vArt) vCover.style.background = vArt + ' center/cover';
        vInfo.appendChild(vCover);
        var vText = mk('mtext');
        var vb = document.createElement('b'); vb.textContent = st.title || '未在播放';
        var vi = document.createElement('i');
        vi.textContent = st.playing
          ? (st.artist || '') + ' · ' + fmtMs(st.pos)
          : (st.artist ? st.artist : '点按打开播放器');
        vText.appendChild(vb); vText.appendChild(vi);
        vInfo.appendChild(vText);
        vInfo.addEventListener('click', function (e) {
          e.stopPropagation();
          openCurrentMusicApp();
        });
        d.appendChild(vInfo);

        var lyricBox = mk('dock-mlyric');
        var lGhost = mk('dml-ghost');
        var lRow = mk('dml-row');
        var lEqL = mk('dml-eq left');
        lEqL.innerHTML = '<i></i><i></i><i></i><i></i>';
        var lCur = mk('dml-cur');
        lCur.textContent = st.lyric || (st.title ? ('♪ ' + st.title) : '拉高可同步显示实时歌词');
        var lEqR = mk('dml-eq right');
        lEqR.innerHTML = '<i></i><i></i><i></i><i></i>';
        lRow.appendChild(lEqL);
        lRow.appendChild(lCur);
        lRow.appendChild(lEqR);
        var lNext = mk('dml-next');
        lNext.textContent = st.lyricNext || '';
        var lProg = mk('dml-prog');
        lProg.appendChild(document.createElement('i'));
        lyricBox.appendChild(lGhost);
        lyricBox.appendChild(lRow);
        lyricBox.appendChild(lNext);
        lyricBox.appendChild(lProg);
        var dmlLp = 0, dmlHeld = false, dmlSx = 0, dmlSy = 0;
        lyricBox.addEventListener('pointerdown', function (ev) {
          dmlHeld = false;
          dmlSx = ev.clientX; dmlSy = ev.clientY;
          clearTimeout(dmlLp);
          dmlLp = setTimeout(function () {
            dmlHeld = true;
            if (window.__toggleAmbientMusic) window.__toggleAmbientMusic();
          }, 520);
        });
        lyricBox.addEventListener('pointermove', function (ev) {
          if (dmlLp && (Math.abs(ev.clientX - dmlSx) > 10 || Math.abs(ev.clientY - dmlSy) > 10)) {
            clearTimeout(dmlLp); dmlLp = 0;
          }
        });
        lyricBox.addEventListener('pointerup', function () { clearTimeout(dmlLp); dmlLp = 0; });
        lyricBox.addEventListener('pointercancel', function () { clearTimeout(dmlLp); dmlLp = 0; });
        lyricBox.addEventListener('click', function (e) {
          e.stopPropagation();
          if (dmlHeld) { dmlHeld = false; return; }
          var curSt = window.Widgets.media;
          if (curSt && curSt.mediaAccess === false && window.Android && window.Android.openMediaAccess) {
            window.Android.openMediaAccess();
          } else if (window.LyricWall && window.LyricWall.open) {
            window.LyricWall.open();
          } else {
            openCurrentMusicApp();
          }
        });
        d.appendChild(lyricBox);

        var vCtrls = mk('dock-mctrl');
        var vp = document.createElement('button');
        vp.type = 'button'; vp.className = 'dock-mbtn'; vp.innerHTML = SVG.prev;
        vp.addEventListener('click', function (e) { e.stopPropagation(); try { SYS().media.prev(); } catch (err) { } });
        var vt = document.createElement('button');
        vt.type = 'button'; vt.className = 'dock-mbtn play'; vt.setAttribute('data-media', 'dock-playbtn');
        vt.innerHTML = st.playing ? SVG.pause : SVG.play;
        vt.addEventListener('click', function (e) { e.stopPropagation(); try { SYS().media.toggle(); } catch (err) { } });
        var vn = document.createElement('button');
        vn.type = 'button'; vn.className = 'dock-mbtn'; vn.innerHTML = SVG.next;
        vn.addEventListener('click', function (e) { e.stopPropagation(); try { SYS().media.next(); } catch (err) { } });
        vCtrls.appendChild(vp); vCtrls.appendChild(vt); vCtrls.appendChild(vn);
        d.appendChild(vCtrls);
        if (st.playing) d.classList.add('is-playing');

        var MIN_PILL_H = 176, MAX_PILL_H = 520, curPillH = MIN_PILL_H;
        try {
          var savedH = parseFloat(SYS().prefs && SYS().prefs.get('dock.musicHeight', ''));
          if (isFinite(savedH) && savedH >= MIN_PILL_H) curPillH = Math.min(MAX_PILL_H, Math.round(savedH));
        } catch (e) { }

        function calcMaxAllowedH() {
          var dockEl = d.closest && d.closest('.dock');
          if (!dockEl) return MAX_PILL_H;
          var stageEl = d.closest('.stage');
          var sc = 1;
          if (stageEl) {
            var sr = stageEl.getBoundingClientRect();
            var sh = parseFloat(stageEl.dataset.h) || 961;
            if (sr.height > 0) sc = sh / sr.height;
          }
          var dockH = dockEl.getBoundingClientRect().height * sc;
          var leftEl = dockEl.querySelector('.dock-left');
          var leftH = leftEl ? leftEl.getBoundingClientRect().height * sc : 300;
          var rightEl = dockEl.querySelector('.dock-right');
          var othersH = 0;
          if (rightEl) {
            Array.prototype.forEach.call(rightEl.children, function (ch) {
              if (!ch.classList.contains('dock-music-cell')) othersH += ch.getBoundingClientRect().height * sc + 12;
            });
          }
          return Math.max(MIN_PILL_H, Math.min(MAX_PILL_H, Math.floor(dockH - leftH - othersH - 48)));
        }

        function applyPillH(px, limitOverride) {
          var limit = limitOverride != null ? limitOverride : calcMaxAllowedH();
          curPillH = Math.max(MIN_PILL_H, Math.min(limit, Math.round(px)));
          d.style.height = curPillH + 'px';
          d.style.maxHeight = curPillH + 'px';
          d.classList.toggle('show-lyric', curPillH >= 260);
        }

        applyPillH(curPillH);
        requestAnimationFrame(function () { applyPillH(curPillH); });

        var resizing = false, startClientY = 0, startH = 0, stageScale = 1, cachedLimit = MAX_PILL_H, pillRaf = 0, pendingH = 0;
        grip.addEventListener('touchstart', function (ev) { ev.stopPropagation(); }, { passive: true });
        grip.addEventListener('touchmove', function (ev) { ev.stopPropagation(); if (resizing) ev.preventDefault(); }, { passive: false });
        grip.addEventListener('pointerdown', function (ev) {
          if (resizing) return;
          ev.preventDefault();
          ev.stopPropagation();
          resizing = true;
          startClientY = ev.clientY;
          startH = curPillH;
          cachedLimit = calcMaxAllowedH();
          var stageEl = d.closest && d.closest('.stage');
          if (stageEl) {
            var sr = stageEl.getBoundingClientRect();
            var sh = parseFloat(stageEl.dataset.h) || 961;
            stageScale = sr.height > 0 ? (sh / sr.height) : 1;
          } else {
            stageScale = 1;
          }
          grip.classList.add('active');
          d.classList.add('is-dragging');
          try { grip.setPointerCapture(ev.pointerId); } catch (e) { }
        });
        grip.addEventListener('pointermove', function (ev) {
          if (!resizing) return;
          ev.preventDefault();
          ev.stopPropagation();
          pendingH = startH - (ev.clientY - startClientY) * stageScale;
          if (!pillRaf) {
            pillRaf = requestAnimationFrame(function () {
              pillRaf = 0;
              applyPillH(pendingH, cachedLimit);
            });
          }
        });
        function endPillResize(ev) {
          if (!resizing) return;
          resizing = false;
          if (pillRaf) {
            cancelAnimationFrame(pillRaf);
            pillRaf = 0;
            applyPillH(pendingH, cachedLimit);
          }
          grip.classList.remove('active');
          d.classList.remove('is-dragging');
          try { if (ev && ev.pointerId != null) grip.releasePointerCapture(ev.pointerId); } catch (e) { }
          try { if (SYS().prefs) SYS().prefs.put('dock.musicHeight', String(curPillH)); } catch (e) { }
        }
        grip.addEventListener('pointerup', endPillResize);
        grip.addEventListener('pointercancel', endPillResize);
        grip.addEventListener('click', function (ev) { ev.stopPropagation(); });
        grip.addEventListener('dblclick', function (ev) {
          ev.stopPropagation();
          applyPillH(curPillH >= 260 ? MIN_PILL_H : 320);
          try { if (SYS().prefs) SYS().prefs.put('dock.musicHeight', String(curPillH)); } catch (e) { }
        });

        return out(d);
      }
      d = mk('mini dock-music-pill');

      // 左侧无级缩放手柄：向左拉宽自动展开单行/双行实时歌词，双击快速切换紧凑/歌词模式
      var grip = mk('dock-music-grip');
      grip.title = '左右拖动调整音乐栏宽度（拉宽展示实时歌词），双击切换宽窄';
      grip.innerHTML = '<span class="dmg-bar"></span>';
      d.appendChild(grip);

      var hitInfo = mk('dock-music-info');
      var cover = mk('cover', { width: '40px', height: '40px' });
      var dockArt = safeCssUrl(st.art);
      if (dockArt) cover.style.background = dockArt + ' center/cover';
      hitInfo.appendChild(cover);
      var box = mk('mtext');
      var b = document.createElement('b'); b.textContent = st.title || '未在播放';
      var i = document.createElement('i');
      i.textContent = st.playing
        ? (st.artist || '') + ' · ' + fmtMs(st.pos)
        : (st.artist ? st.artist : '点按打开播放器');
      box.appendChild(b); box.appendChild(i);
      hitInfo.appendChild(box);
      hitInfo.addEventListener('click', function (e) {
        e.stopPropagation();
        openCurrentMusicApp();
      });
      d.appendChild(hitInfo);

      // 宽度自适应实时歌词区（首字水墨水印 + 居中 22px 衬线流光大字 + 双侧对称 4 柱律动音条 + 底部极光进度光条）
      var lyricBox = mk('dock-mlyric');
      var lGhost = mk('dml-ghost');
      var lRow = mk('dml-row');
      var lEqL = mk('dml-eq left');
      lEqL.innerHTML = '<i></i><i></i><i></i><i></i>';
      var lCur = mk('dml-cur');
      lCur.textContent = st.lyric || (st.title ? ('♪ ' + st.title) : '拉开宽度可同步显示实时歌词');
      var lEqR = mk('dml-eq right');
      lEqR.innerHTML = '<i></i><i></i><i></i><i></i>';
      lRow.appendChild(lEqL);
      lRow.appendChild(lCur);
      lRow.appendChild(lEqR);
      var lNext = mk('dml-next');
      lNext.textContent = st.lyricNext || '';
      var lProg = mk('dml-prog');
      lProg.appendChild(document.createElement('i'));
      lyricBox.appendChild(lGhost);
      lyricBox.appendChild(lRow);
      lyricBox.appendChild(lNext);
      lyricBox.appendChild(lProg);
      if (st.playing) d.classList.add('is-playing');
      var dmlLp = 0, dmlHeld = false, dmlSx = 0, dmlSy = 0;
      lyricBox.addEventListener('pointerdown', function (ev) {
        dmlHeld = false;
        dmlSx = ev.clientX; dmlSy = ev.clientY;
        clearTimeout(dmlLp);
        dmlLp = setTimeout(function () {
          dmlHeld = true;
          if (window.__toggleAmbientMusic) window.__toggleAmbientMusic();
        }, 520);
      });
      lyricBox.addEventListener('pointermove', function (ev) {
        if (dmlLp && (Math.abs(ev.clientX - dmlSx) > 10 || Math.abs(ev.clientY - dmlSy) > 10)) {
          clearTimeout(dmlLp); dmlLp = 0;
        }
      });
      lyricBox.addEventListener('pointerup', function () { clearTimeout(dmlLp); dmlLp = 0; });
      lyricBox.addEventListener('pointercancel', function () { clearTimeout(dmlLp); dmlLp = 0; });
      lyricBox.addEventListener('click', function (e) {
        e.stopPropagation();
        if (dmlHeld) { dmlHeld = false; return; }
        var curSt = window.Widgets.media;
        if (curSt && curSt.mediaAccess === false && window.Android && window.Android.openMediaAccess) {
          window.Android.openMediaAccess();
        } else if (window.LyricWall && window.LyricWall.open) {
          window.LyricWall.open();
        } else {
          openCurrentMusicApp();
        }
      });
      d.appendChild(lyricBox);

      // 内联播控按钮（上一首 / 播放暂停 / 下一首）
      var ctrls = mk('dock-mctrl');
      var pBtn = document.createElement('button');
      pBtn.type = 'button'; pBtn.className = 'dock-mbtn'; pBtn.innerHTML = SVG.prev;
      pBtn.addEventListener('click', function (e) { e.stopPropagation(); try { SYS().media.prev(); } catch (err) { } });
      var tBtn = document.createElement('button');
      tBtn.type = 'button'; tBtn.className = 'dock-mbtn play'; tBtn.setAttribute('data-media', 'dock-playbtn');
      tBtn.innerHTML = st.playing ? SVG.pause : SVG.play;
      tBtn.addEventListener('click', function (e) { e.stopPropagation(); try { SYS().media.toggle(); } catch (err) { } });
      var nBtn = document.createElement('button');
      nBtn.type = 'button'; nBtn.className = 'dock-mbtn'; nBtn.innerHTML = SVG.next;
      nBtn.addEventListener('click', function (e) { e.stopPropagation(); try { SYS().media.next(); } catch (err) { } });
      ctrls.appendChild(pBtn);
      ctrls.appendChild(tBtn);
      ctrls.appendChild(nBtn);
      d.appendChild(ctrls);

      var MIN_PILL_W = 285;
      var MAX_PILL_W = 1240;
      var curPillW = 310;
      try {
        var savedW = parseFloat(SYS().prefs && SYS().prefs.get('dock.musicWidth', ''));
        if (isFinite(savedW) && savedW >= MIN_PILL_W) curPillW = Math.min(MAX_PILL_W, Math.round(savedW));
      } catch (e) { }

      function calcMaxAllowedW() {
        var dockEl = d.closest && d.closest('.dock');
        if (!dockEl) return MAX_PILL_W;
        var stageEl = d.closest('.stage');
        var sc = 1;
        if (stageEl) {
          var sr = stageEl.getBoundingClientRect();
          var sw = parseFloat(stageEl.dataset.w) || 1920;
          if (sr.width > 0) sc = sw / sr.width;
        }
        var dockW = dockEl.getBoundingClientRect().width * sc;
        var leftEl = dockEl.querySelector('.dock-left');
        var leftW = leftEl ? leftEl.getBoundingClientRect().width * sc : 260;
        var rightEl = dockEl.querySelector('.dock-right');
        var othersW = 0;
        if (rightEl) {
          Array.prototype.forEach.call(rightEl.children, function (ch) {
            if (!ch.classList.contains('dock-music-cell')) {
              othersW += ch.getBoundingClientRect().width * sc + 14;
            }
          });
        }
        return Math.max(MIN_PILL_W, Math.min(MAX_PILL_W, Math.floor(dockW - leftW - othersW - 76)));
      }

      function applyPillW(px, limitOverride) {
        var limit = limitOverride != null ? limitOverride : calcMaxAllowedW();
        curPillW = Math.max(MIN_PILL_W, Math.min(limit, Math.round(px)));
        d.style.width = curPillW + 'px';
        d.style.maxWidth = curPillW + 'px';
        d.classList.toggle('show-lyric', curPillW >= 420);
        d.classList.toggle('show-lyric-2', curPillW >= 640);
      }

      applyPillW(curPillW);
      requestAnimationFrame(function () { applyPillW(curPillW); });

      var resizing = false, startClientX = 0, startW = 0, stageScale = 1, cachedLimit = MAX_PILL_W, pillRaf = 0, pendingPillW = 0;
      grip.addEventListener('touchstart', function (ev) { ev.stopPropagation(); }, { passive: true });
      grip.addEventListener('touchmove', function (ev) { ev.stopPropagation(); if (resizing) ev.preventDefault(); }, { passive: false });
      grip.addEventListener('pointerdown', function (ev) {
        if (resizing) return;
        ev.preventDefault();
        ev.stopPropagation();
        resizing = true;
        startClientX = ev.clientX;
        startW = curPillW;
        cachedLimit = calcMaxAllowedW();
        var stageEl = d.closest && d.closest('.stage');
        if (stageEl) {
          var sr = stageEl.getBoundingClientRect();
          var sw = parseFloat(stageEl.dataset.w) || 1920;
          stageScale = sr.width > 0 ? (sw / sr.width) : 1;
        } else {
          stageScale = 1;
        }
        grip.classList.add('active');
        d.classList.add('is-dragging');
        try { grip.setPointerCapture(ev.pointerId); } catch (e) { }
      });
      grip.addEventListener('pointermove', function (ev) {
        if (!resizing) return;
        ev.preventDefault();
        ev.stopPropagation();
        var deltaLeft = (startClientX - ev.clientX) * stageScale;
        pendingPillW = startW + deltaLeft;
        if (!pillRaf) {
          pillRaf = requestAnimationFrame(function () {
            pillRaf = 0;
            applyPillW(pendingPillW, cachedLimit);
          });
        }
      });
      function endPillResize(ev) {
        if (!resizing) return;
        resizing = false;
        if (pillRaf) {
          cancelAnimationFrame(pillRaf);
          pillRaf = 0;
          applyPillW(pendingPillW, cachedLimit);
        }
        grip.classList.remove('active');
        d.classList.remove('is-dragging');
        try { if (ev && ev.pointerId != null) grip.releasePointerCapture(ev.pointerId); } catch (e) { }
        try { if (SYS().prefs) SYS().prefs.put('dock.musicWidth', String(curPillW)); } catch (e) { }
      }
      grip.addEventListener('pointerup', endPillResize);
      grip.addEventListener('pointercancel', endPillResize);
      grip.addEventListener('click', function (ev) { ev.stopPropagation(); });
      grip.addEventListener('dblclick', function (ev) {
        ev.stopPropagation();
        applyPillW(curPillW >= 480 ? 310 : 680);
        try { if (SYS().prefs) SYS().prefs.put('dock.musicWidth', String(curPillW)); } catch (e) { }
      });

      return out(d);
    }
    if (id === 'card.mini-weather') {
      d = mk('mini dock-hit');
      d.title = '点按刷新实时天气';
      d.appendChild(icon('weather', 24));
      var v = mk('', { display: 'flex', flexDirection: 'column', lineHeight: '1.1' });
      var t = document.createElement('b'); t.style.fontSize = '18px'; t.setAttribute('data-weather', 'temp'); t.textContent = '--°';
      var s = document.createElement('i'); s.style.fontStyle = 'normal'; s.style.fontSize = '12px';
      s.style.opacity = '.6'; s.setAttribute('data-weather', 'desc'); s.textContent = '获取中';
      v.appendChild(t); v.appendChild(s);
      d.appendChild(v);
      d.addEventListener('click', function (e) {
        e.stopPropagation();
        if (window.Launcher && window.Launcher.refreshWeather) window.Launcher.refreshWeather(true);
      });
      return out(d);
    }
    if (id === 'system.memory') {
      d = mk('mini dock-hit sb-mem dock-vehicle');
      d.title = '点按查看车况';
      var vic = icon('car', 22, null, 'dv-ico');
      d.appendChild(vic);
      var vwrap = mk('', { display: 'flex', flexDirection: 'column', lineHeight: '1.1' });
      var v2 = document.createElement('b');
      v2.className = 'val';
      v2.style.fontSize = '17px';
      v2.textContent = '--%';
      var vs = document.createElement('i');
      vs.className = 'dv-sub';
      vs.style.fontStyle = 'normal';
      vs.style.fontSize = '11px';
      vs.style.opacity = '.62';
      vs.textContent = '车况';
      vwrap.appendChild(v2);
      vwrap.appendChild(vs);
      d.appendChild(vwrap);
      d.addEventListener('click', function (e) {
        e.stopPropagation();
        if (window.VehiclePanel && window.VehiclePanel.toggle) window.VehiclePanel.toggle();
      });
      return out(d);
    }
    if (id.indexOf('app:') === 0) {
      var pkg = id.slice(4);
      var found = null;
      for (var ai = 0; ai < APPS.length; ai++) if (APPS[ai].pkg === pkg) { found = APPS[ai]; break; }
      var nm = (it.config && it.config.label) || (found ? found.name : pkg);
      d = mk('dock-icon dock-hit');
      d.appendChild(badge(found || { name: nm, icon: nm.slice(0, 1) }, Math.min(48, h * 0.44), 13));
      var s3 = document.createElement('span');
      s3.className = 'lbl';
      s3.textContent = (it.config && it.config.shortLabel) || nm;
      d.appendChild(s3);
      d.addEventListener('click', function (e) {
        e.stopPropagation();
        launchApp(pkg, nm);
      });
      d.addEventListener('contextmenu', function (e) {
        e.preventDefault();
        if (window.Launcher && window.Launcher.removeDockItem) window.Launcher.removeDockItem(id);
      });
      return out(d);
    }

    var map = {
      'original-home-shortcut': { n: '车机桌面', i: 'home', c: 'linear-gradient(145deg,#3b82f6,#2563eb)' },
      'app-list-widget': { n: '全部应用', i: 'grid', c: 'linear-gradient(145deg,#6366f1,#4f46e5)' },
      'app.personal': { n: '车况', i: 'car', c: 'linear-gradient(145deg,#7f77ff,#4b3fd0)' },
      'settings-shortcut': { n: '设置', i: 'settings', c: 'linear-gradient(145deg,#64748b,#334155)' },
      'home-action': { n: '回首页', i: 'home', c: 'linear-gradient(145deg,#31c27c,#178f58)' },
      'theme-mode-toggle': { n: '深浅主题', i: 'theme', c: 'linear-gradient(145deg,#8b5cf6,#6d28d9)' }
    };
    var m = map[id] || { n: id, i: id.slice(0, 1).toUpperCase(), c: 'linear-gradient(150deg,#5b7bff,#2f3fa8)' };
    d = mk('dock-icon dock-hit');
    d.appendChild(badge({ name: m.n, icon: m.i, color: m.c }, Math.min(48, h * 0.56), 14));
    var s2 = document.createElement('span');
    s2.className = 'lbl';
    s2.textContent = m.n;
    d.appendChild(s2);
    d.addEventListener('click', function (e) {
      e.stopPropagation();
      act(id);
    });
    d.addEventListener('contextmenu', function (e) {
      e.preventDefault();
      if (window.Launcher && window.Launcher.removeDockItem) window.Launcher.removeDockItem(id);
    });
    return out(d);
  }

  function act(id) {
    if (id === 'app-list-widget') {
      if (window.AppDrawer) window.AppDrawer.toggle();
      return;
    }
    if (id === 'app.personal') {
      if (window.VehiclePanel) window.VehiclePanel.toggle();
      return;
    }
    if (id === 'settings-shortcut') {
      if (window.SettingsPanel) window.SettingsPanel.toggle();
      return;
    }
    if (id === 'card.mini-music') {
      openCurrentMusicApp();
      return;
    }
    if (id === 'original-home-shortcut' || id === 'home-action') {
      if (window.Android && typeof window.Android.goSystemHome === 'function') {
        window.Android.goSystemHome();
      } else if (window.Launcher) {
        window.Launcher.toast('返回车机系统桌面');
      }
      return;
    }
    if (id === 'theme-mode-toggle') {
      var cur = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      if (window.SettingsPanel && window.SettingsPanel.set) window.SettingsPanel.set('theme', cur);
      else document.documentElement.setAttribute('data-theme', cur);
      return;
    }
    if (window.Launcher) window.Launcher.toast(id);
  }

  function fmtMs(ms) {
    ms = Math.max(0, ms | 0);
    var s = Math.floor(ms / 1000);
    return Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
  }

  /* ───────── 兜底 ───────── */
  function fallback(id) {
    var d = mk('', {
      position: 'absolute', top: '0', right: '0', bottom: '0', left: '0', display: 'grid', placeItems: 'center',
      color: 'rgba(255,255,255,.22)', fontSize: '14px', borderRadius: '18px',
      border: window.FLYNN_DEBUG ? '1px dashed rgba(255,255,255,.18)' : '0'
    });
    if (window.FLYNN_DEBUG) d.textContent = id || 'empty';
    return d;
  }

  window.Widgets = {
    disposeWithin: disposeWidgetTree,
    renderers: renderers,
    fallback: fallback,
    SVG: SVG,
    icon: icon,
    timeText: timeText,
    dateText: dateText,
    weatherSvg: weatherSvg,
    paintMedia: paintMedia,
    launchApp: launchApp,
    fmtTime: fmtTime,
    getDefaultMusicPlayer: getDefaultMusicPlayer,
    setDefaultMusicPlayer: setDefaultMusicPlayer,
    openCurrentMusicApp: openCurrentMusicApp,
    get apps() { return APPS; },
    get APPS() { return APPS; },
    setApps: function (list) {
      if (list && list.length) {
        APPS = list;
        for (var i = appListListeners.length - 1; i >= 0; i--) {
          try {
            if (appListListeners[i]() === false) appListListeners.splice(i, 1);
          } catch (e) { }
        }
      }
    },
    refreshClones: function () {
      for (var i = appListListeners.length - 1; i >= 0; i--) {
        try {
          if (appListListeners[i]() === false) appListListeners.splice(i, 1);
        } catch (e) { }
      }
    },
    media: null,
    refreshApps: function () { return loadAppsFromSystem(); }
  };
})();
