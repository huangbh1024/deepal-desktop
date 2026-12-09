/* music.js — 车机桌面「音乐」全屏页
   纯 ES5 / 无框架 / 无构建。宿主是 WebView，原生能力走 window.Android（返回 JSON 字符串）；
   浏览器里没有 Android 时自动落回内置 mock：8 首中文歌、假进度随 performance.now() 自增，不真播。
   对外只暴露 window.MusicPage = { mount, open, close, toggle, state, onState }。
   所有歌名/艺人一律 textContent 写入，不拼进 innerHTML。 */

(function () {
  'use strict';

  if (window.MusicPage && window.MusicPage.__musicPage) return;

  var DESIGN_W = 1920;
  var DESIGN_H = 1080;
  var POLL_MS = 500;
  var STYLE_ID = 'mp-style';
  var ROOT_ID = 'mpRoot';

  /* ───────────────────────── 基础工具 ───────────────────────── */

  function now() {
    return (window.performance && window.performance.now) ? window.performance.now() : Date.now();
  }

  function num(v, d) {
    return (typeof v === 'number' && isFinite(v)) ? v : d;
  }

  function clamp(v, a, b) {
    if (v < a) return a;
    if (v > b) return b;
    return v;
  }

  function pad2(n) {
    n = Math.floor(n);
    return n < 10 ? '0' + n : String(n);
  }

  /* ms → mm:ss */
  function fmt(ms) {
    var t = Math.floor((+ms || 0) / 1000);
    if (t < 0) t = 0;
    var m = Math.floor(t / 60);
    var s = t % 60;
    return pad2(m) + ':' + pad2(s);
  }

  function parseJSON(raw) {
    if (raw == null) return null;
    if (typeof raw === 'object') return raw;
    if (typeof raw !== 'string' || raw === '') return null;
    try {
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function el(tag, cls) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    return n;
  }

  function mark(node, cls, on) {
    if (!node) return;
    if (on) node.classList.add(cls);
    else node.classList.remove(cls);
  }

  /* ───────────────────────── 内置 mock ─────────────────────────
     只在没有可用的 window.Android 时接管。所有接口仍返回 JSON 字符串，
     与原生契约一致，保证同一条解析路径被走到。 */

  var MOCK_TRACKS = [
    { id: 1, title: '晴天', artist: '周杰伦', album: '叶惠美', dur: 269000, art: '' },
    { id: 2, title: '稻香', artist: '周杰伦', album: '魔杰座', dur: 223000, art: '' },
    { id: 3, title: '小幸运', artist: '田馥甄', album: '我的少女时代', dur: 265000, art: '' },
    { id: 4, title: '起风了', artist: '买辣椒也用券', album: '起风了', dur: 325000, art: '' },
    { id: 5, title: '海阔天空', artist: 'Beyond', album: '乐与怒', dur: 326000, art: '' },
    { id: 6, title: '夜空中最亮的星', artist: '逃跑计划', album: '世界', dur: 252000, art: '' },
    { id: 7, title: '平凡之路', artist: '朴树', album: '猎户星座', dur: 302000, art: '' },
    { id: 8, title: '成都', artist: '赵雷', album: '无法长大', dur: 328000, art: '' }
  ];

  var mock = {
    index: 0,
    playing: false,
    base: 0,      /* 锚点时的毫秒位置 */
    anchor: 0,    /* 锚点时间戳（performance.now） */
    volume: 70,
    loop: 0       /* 0 顺序 / 1 单曲 / 2 随机 */
  };

  function mockDur(i) {
    var t = MOCK_TRACKS[i];
    return t ? (+t.dur || 0) : 0;
  }

  function mockRand(i) {
    if (MOCK_TRACKS.length < 2) return 0;
    var n = i;
    while (n === i) n = Math.floor(Math.random() * MOCK_TRACKS.length);
    return n;
  }

  /* 假进度：播放中按真实时间线性自增，到尾自动切歌（不真播任何音频） */
  function mockPos() {
    var d = mockDur(mock.index);
    if (!mock.playing) return clamp(mock.base, 0, d || 0);

    var p = mock.base + (now() - mock.anchor);
    if (d > 0 && p >= d) {
      if (mock.loop === 1) {
        p = p % d;
        mock.base = p;
        mock.anchor = now();
      } else {
        mock.index = mock.loop === 2 ? mockRand(mock.index) : (mock.index + 1) % MOCK_TRACKS.length;
        mock.base = 0;
        mock.anchor = now();
        p = 0;
      }
    }
    return clamp(p, 0, mockDur(mock.index) || 0);
  }

  function mockState() {
    var t = MOCK_TRACKS[mock.index] || {};
    return {
      playing: !!mock.playing,
      index: mock.index,
      title: t.title || '',
      artist: t.artist || '',
      pos: Math.round(mockPos()),
      dur: t.dur || 0,
      art: t.art || ''
    };
  }

  function mockCall(name, arg) {
    var p;
    switch (name) {
      case 'tracks':
        return JSON.stringify(MOCK_TRACKS);
      case 'playIndex':
        mock.index = clamp(Math.round(num(arg, 0)), 0, MOCK_TRACKS.length - 1);
        mock.base = 0;
        mock.anchor = now();
        mock.playing = true;
        return '1';
      case 'toggle':
        p = mockPos();
        mock.playing = !mock.playing;
        mock.base = p;
        mock.anchor = now();
        return mock.playing ? '1' : '0';
      case 'next':
        mock.index = (mock.index + 1) % MOCK_TRACKS.length;
        mock.base = 0;
        mock.anchor = now();
        mock.playing = true;
        return '1';
      case 'prev':
        mock.index = (mock.index - 1 + MOCK_TRACKS.length) % MOCK_TRACKS.length;
        mock.base = 0;
        mock.anchor = now();
        mock.playing = true;
        return '1';
      case 'seek':
        mock.base = clamp(num(arg, 0), 0, mockDur(mock.index));
        mock.anchor = now();
        return '1';
      case 'mediaState':
        return JSON.stringify(mockState());
      case 'setVolume':
        mock.volume = clamp(Math.round(num(arg, 70)), 0, 100);
        return '1';
      case 'setLoopMode':
        mock.loop = clamp(Math.round(num(arg, 0)), 0, 2);
        return '1';
      case 'toast':
        if (window.console && console.log) console.log('[music]', arg);
        return '1';
      default:
        return null;
    }
  }

  /* ───────────────────────── 原生桥接 ───────────────────────── */

  function useMock() {
    var A = window.Android;
    return !(A && typeof A.tracks === 'function' && typeof A.mediaState === 'function');
  }

  function invoke(name) {
    if (useMock()) return mockCall(name);
    try {
      return typeof window.Android[name] === 'function' ? window.Android[name]() : null;
    } catch (e) {
      return null;
    }
  }

  function invokeArg(name, arg) {
    if (useMock()) return mockCall(name, arg);
    try {
      return typeof window.Android[name] === 'function' ? window.Android[name](arg) : null;
    } catch (e) {
      return null;
    }
  }

  /* ───────────────────────── 状态 ───────────────────────── */

  var state = {
    tracks: [],
    source: '',
    index: 0,
    title: '',
    artist: '',
    album: '',
    dur: 0,
    pos: 0,
    art: '',
    playing: false,
    loop: 0,
    volume: 70,
    loaded: false
  };

  var LOOP_LABEL = ['顺序', '单曲', '随机'];

  var listeners = [];
  var built = false;
  var isOpen = false;
  var timer = null;
  var syncTimer = null;
  var scale = 1;
  var listSig = '';
  var badArt = '';
  var lastArt = '';
  var dragging = false;
  var dragPos = 0;
  var dragPointerId = null;
  var dom = {};
  var scanRequest = 0;
  var scanCompleted = 0;
  var scanTimer = null;
  var scanBusy = false;

  function updateScanUi() {
    if (!dom.rescan) return;
    dom.rescan.disabled = scanBusy;
    dom.rescan.textContent = scanBusy ? '扫描中…' : '重新扫描';
  }

  function applyScanState(value) {
    var scan = parseJSON(value);
    if (!scan) return;
    var completed = Number(scan.completedGeneration) || 0;
    if (completed < scanCompleted) return;
    scanBusy = !!scan.scanning || (scanRequest > 0 && completed < scanRequest);
    updateScanUi();
    if (completed <= scanCompleted || (scanRequest > 0 && completed < scanRequest)) return;
    scanCompleted = completed;
    if (scanRequest > 0 && completed >= scanRequest) {
      scanRequest = 0;
      scanBusy = !!scan.scanning;
      if (scanTimer) { clearInterval(scanTimer); scanTimer = null; }
      loadTracks();
      poll();
      if (window.Launcher && window.Launcher.toast) {
        window.Launcher.toast(scan.error ? '音乐扫描失败：' + scan.error
          : state.tracks.length ? '扫描到 ' + state.tracks.length + ' 首本地音乐' : '未扫描到音频文件');
      }
    } else {
      loadTracks();
      poll();
    }
    updateScanUi();
  }

  function requestMediaScan() {
    if (scanBusy && scanRequest) return scanRequest;
    scanBusy = true;
    updateScanUi();
    if (useMock()) {
      scanRequest = scanCompleted + 1;
      applyScanState({ generation: scanRequest, completedGeneration: scanRequest, scanning: false });
      return scanCompleted;
    }
    var generation = Number(invoke('rescanMedia'));
    if (!(generation > 0)) {
      scanBusy = false;
      updateScanUi();
      if (window.Launcher && window.Launcher.toast) window.Launcher.toast('未能启动音乐扫描');
      return 0;
    }
    scanRequest = generation;
    if (scanTimer) clearInterval(scanTimer);
    scanTimer = setInterval(function () { applyScanState(invoke('mediaScanState')); }, 500);
    applyScanState(invoke('mediaScanState'));
    return generation;
  }

  var previousScanListener = window.onMediaScanStateChanged;
  window.onMediaScanStateChanged = function (scan) {
    if (previousScanListener) try { previousScanListener(scan); } catch (e) { }
    applyScanState(scan);
  };

  /* ───────────────────────── 图标（静态常量） ───────────────────────── */

  var ICONS = {
    prev: '<svg viewBox="0 0 24 24"><path d="M6 6h2.4v12H6zm3.9 6L19 18V6z"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M15.6 6H18v12h-2.4zM5 6v12l9.1-6z"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.2v13.6L19.4 12z"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><path d="M7 5h3.4v14H7zm7.6 0H18v14h-3.4z"/></svg>',
    note: '<svg viewBox="0 0 24 24"><path d="M12 3v10.55A4 4 0 1 0 14 17V7h4V3z"/></svg>'
  };

  /* ───────────────────────── 静态骨架 ───────────────────────── */

  var HTML =
    '<div class="mp-stage">' +
      '<div class="mp-head">' +
        '<div class="mp-h-title">音乐</div>' +
        '<button class="mp-close" type="button" aria-label="关闭">' +
          '<span class="mp-close-x">&#215;</span><span>关闭</span>' +
        '</button>' +
      '</div>' +
      '<div class="mp-body">' +
        '<section class="mp-player">' +
          '<div class="mp-cover" data-tone="0">' +
            '<img class="mp-art" alt="" draggable="false">' +
            '<div class="mp-fallback">' + ICONS.note + '</div>' +
            '<div class="mp-gloss"></div>' +
          '</div>' +
          '<div class="mp-meta">' +
            '<div class="mp-title">未在播放</div>' +
            '<div class="mp-artist">&#8212;</div>' +
          '</div>' +
          '<div class="mp-progress">' +
            '<div class="mp-prog"><div class="mp-bar">' +
              '<i class="mp-fill"></i><b class="mp-knob"></b>' +
            '</div></div>' +
            '<div class="mp-time">' +
              '<span class="mp-t-cur">00:00</span>' +
              '<span class="mp-t-sep">/</span>' +
              '<span class="mp-t-dur">00:00</span>' +
            '</div>' +
          '</div>' +
          '<div class="mp-ctrl">' +
            '<div class="mp-ctrl-l"></div>' +
            '<div class="mp-ctrl-c">' +
              '<button class="mp-btn mp-prev" type="button" aria-label="上一首">' + ICONS.prev + '</button>' +
              '<button class="mp-btn mp-play" type="button" aria-label="播放/暂停">' +
                '<span class="mp-ico-play">' + ICONS.play + '</span>' +
                '<span class="mp-ico-pause">' + ICONS.pause + '</span>' +
              '</button>' +
              '<button class="mp-btn mp-next" type="button" aria-label="下一首">' + ICONS.next + '</button>' +
            '</div>' +
            '<div class="mp-ctrl-r">' +
              '<button class="mp-chip mp-loop" type="button">顺序</button>' +
              '<div class="mp-vol">' +
                '<button class="mp-chip mp-volbtn" type="button">音量</button>' +
                '<div class="mp-volpop">' +
                  '<input class="mp-volrange" type="range" min="0" max="100" step="1" value="70">' +
                  '<span class="mp-volval">70</span>' +
                '</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="mp-empty">' +
            '<div class="mp-empty-ico">' + ICONS.note + '</div>' +
            '<div class="mp-empty-t">没有找到本地音乐</div>' +
            '<div class="mp-empty-d">把音频文件放到设备存储的 Music 目录，授权后点下方重新扫描</div>' +
            '<button class="mp-chip mp-rescan" type="button" style="margin-top:24px">重新扫描本地音频</button>' +
          '</div>' +
        '</section>' +
        '<aside class="mp-list-wrap">' +
          '<div class="mp-list-head"><span>播放列表</span><span class="mp-count">0 首</span></div>' +
          '<div class="mp-list"></div>' +
        '</aside>' +
      '</div>' +
    '</div>';

  /* ───────────────────────── 样式（自带，不改 app.css） ───────────────────────── */

  var CSS = [
    'body.sys-top-bar-visible #mpRoot{top:var(--sys-top-inset);bottom:auto;height:calc(100% - var(--sys-top-inset));}',
    '#mpRoot{position:fixed;top:0;right:0;bottom:0;left:0;z-index:10000;display:flex;align-items:center;justify-content:center;' +
      '--text:#fff;--text-2:rgba(255,255,255,.72);--text-3:rgba(255,255,255,.48);' +
      'background:rgba(10,14,24,.97);color:#fff;' +
      'font-family:var(--font,"HarmonyOS Sans SC","PingFang SC","Noto Sans CJK SC","Microsoft YaHei",sans-serif);' +
      'opacity:0;visibility:hidden;pointer-events:none;transform:translateY(100%);' +
      'transition:transform .34s cubic-bezier(.22,.86,.24,1),opacity .26s ease,visibility 0s linear .34s;}',
    '#mpRoot.on{opacity:1;visibility:visible;pointer-events:auto;transform:translateY(0);' +
      'transition:transform .34s cubic-bezier(.22,.86,.24,1),opacity .26s ease,visibility 0s;}',
    '#mpRoot button{font-family:inherit;outline:none;}',
    '.mp-stage{position:absolute;left:50%;top:50%;width:1920px;height:1080px;transform-origin:50% 50%;' +
      'display:flex;flex-direction:column;padding:46px 64px 50px;will-change:transform;}',

    /* 顶栏 */
    '.mp-head{flex:0 0 auto;height:64px;display:flex;align-items:center;justify-content:space-between;}',
    '.mp-h-title{font-size:34px;font-weight:700;letter-spacing:3px;color:var(--text,#fff);}',
    '.mp-close{display:flex;align-items:center;gap:8px;height:46px;padding:0 20px 0 16px;border-radius:23px;' +
      'border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.08);color:#fff;font-size:18px;' +
      'cursor:pointer;transition:background .18s,transform .18s;}',
    '.mp-close-x{font-size:24px;line-height:1;margin-top:-2px;opacity:.85;}',
    '.mp-close:active{transform:scale(.95);background:rgba(255,255,255,.16);}',

    /* 主体 */
    '.mp-body{flex:1 1 auto;min-height:0;display:flex;gap:44px;margin-top:26px;}',
    '.mp-player{position:relative;flex:1 1 auto;min-width:0;display:flex;flex-direction:column;' +
      'align-items:center;justify-content:center;}',
    '.mp-player::before{content:"";position:absolute;left:50%;top:36%;width:820px;height:560px;' +
      'transform:translate(-50%,-50%);pointer-events:none;filter:blur(6px);' +
      'background:radial-gradient(ellipse at 50% 50%,rgba(17,118,252,.18),rgba(17,118,252,0) 70%);}',

    /* 封面 */
    '.mp-cover{position:relative;flex:0 0 380px;width:380px;height:380px;border-radius:28px;overflow:hidden;' +
      'box-shadow:0 30px 70px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.09);' +
      'transition:box-shadow .4s ease;}',
    '.mp-cover.playing{box-shadow:0 30px 70px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.12),' +
      '0 0 70px rgba(17,118,252,.22);}',
    '.mp-art{position:absolute;top:0;right:0;bottom:0;left:0;width:100%;height:100%;object-fit:cover;display:none;}',
    '.mp-cover.has-art .mp-art{display:block;}',
    '.mp-fallback{position:absolute;top:0;right:0;bottom:0;left:0;display:grid;place-items:center;' +
      'background-image:linear-gradient(140deg,#24407a,#5b7bd5 55%,#8fb3ff);}',
    '.mp-cover[data-tone="1"] .mp-fallback{background-image:linear-gradient(140deg,#123b3a,#1f7a6f 55%,#5fe0c0);}',
    '.mp-cover[data-tone="2"] .mp-fallback{background-image:linear-gradient(140deg,#3a2350,#7a3fa8 55%,#c68bff);}',
    '.mp-cover[data-tone="3"] .mp-fallback{background-image:linear-gradient(140deg,#4a2b1e,#b26a3c 55%,#ffb27a);}',
    '.mp-fallback svg{width:96px;height:96px;fill:rgba(255,255,255,.82);filter:drop-shadow(0 8px 18px rgba(0,0,0,.35));}',
    '.mp-cover.has-art .mp-fallback{display:none;}',
    '.mp-gloss{position:absolute;top:0;right:0;bottom:0;left:0;pointer-events:none;border-radius:inherit;' +
      'background:linear-gradient(155deg,rgba(255,255,255,.18),rgba(255,255,255,0) 42%,rgba(0,0,0,.28));}',

    /* 曲目信息 */
    '.mp-meta{margin-top:34px;text-align:center;max-width:1000px;}',
    '.mp-title{font-size:42px;font-weight:700;letter-spacing:1px;line-height:1.2;color:#fff;' +
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:1000px;}',
    '.mp-artist{margin-top:10px;font-size:22px;color:var(--text-2,rgba(255,255,255,.7));' +
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',

    /* 进度条 */
    '.mp-progress{margin-top:38px;width:760px;max-width:100%;}',
    '.mp-prog{padding:16px 0;cursor:pointer;touch-action:none;}',
    '.mp-bar{position:relative;height:8px;border-radius:4px;background:rgba(255,255,255,.16);' +
      'transition:height .16s ease;}',
    '.mp-prog:hover .mp-bar,.mp-prog.on .mp-bar{height:10px;}',
    '.mp-fill{position:absolute;left:0;top:0;bottom:0;width:0;border-radius:5px;' +
      'background:linear-gradient(90deg,var(--accent,#1176FC),var(--accent-2,#2DD4BF));}',
    '.mp-knob{position:absolute;top:50%;left:0;width:18px;height:18px;margin:0;border-radius:50%;' +
      'background:#fff;transform:translate(-50%,-50%);box-shadow:0 2px 10px rgba(0,0,0,.5);' +
      'transition:transform .14s ease,opacity .14s ease;}',
    '.mp-prog.on .mp-knob{transform:translate(-50%,-50%) scale(1.3);}',
    '.mp-time{margin-top:12px;display:flex;align-items:center;justify-content:center;gap:8px;' +
      'font-size:20px;letter-spacing:.5px;font-variant-numeric:tabular-nums;color:rgba(255,255,255,.88);}',
    '.mp-t-cur.preview{color:var(--accent-2,#2DD4BF);font-weight:600;}',
    '.mp-t-sep,.mp-t-dur{color:rgba(255,255,255,.45);}',

    /* 控制条 */
    '.mp-ctrl{margin-top:34px;width:100%;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;}',
    '.mp-ctrl-c{justify-self:center;display:flex;align-items:center;gap:40px;}',
    '.mp-btn{border:0;margin:0;padding:0;border-radius:50%;display:grid;place-items:center;cursor:pointer;' +
      'background:rgba(255,255,255,.09);color:#fff;transition:transform .16s ease,background .16s ease;}',
    '.mp-btn:active{transform:scale(.93);}',
    '.mp-btn svg{width:24px;height:24px;fill:currentColor;}',
    '.mp-prev,.mp-next{width:48px;height:48px;}',
    '.mp-play{width:72px;height:72px;background:var(--accent,#1176FC);color:#fff;' +
      'box-shadow:0 14px 30px rgba(17,118,252,.45);}',
    '.mp-play svg{width:30px;height:30px;}',
    '.mp-ico-pause{display:none;}',
    '.mp-play.on .mp-ico-play{display:none;}',
    '.mp-play.on .mp-ico-pause{display:block;}',

    /* 右侧小按钮 */
    '.mp-ctrl-r{justify-self:end;display:flex;align-items:center;gap:12px;}',
    '.mp-chip{border:1px solid rgba(255,255,255,.10);background:rgba(255,255,255,.06);' +
      'color:var(--text-2,rgba(255,255,255,.7));font-size:18px;padding:10px 18px;border-radius:12px;' +
      'cursor:pointer;transition:background .18s,color .18s,border-color .18s;}',
    '.mp-chip:active{transform:scale(.97);}',
    '.mp-chip.on{color:#fff;background:rgba(17,118,252,.24);border-color:rgba(17,118,252,.5);}',
    '.mp-vol{position:relative;}',
    '.mp-volpop{position:absolute;right:0;bottom:calc(100% + 14px);width:250px;height:58px;padding:0 16px;' +
      'display:none;align-items:center;gap:14px;border-radius:16px;background:rgba(16,22,36,.96);' +
      'border:1px solid rgba(255,255,255,.12);box-shadow:0 20px 44px rgba(0,0,0,.55);' +
      '-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);}',
    '.mp-volpop.on{display:flex;}',
    '.mp-volrange{-webkit-appearance:none;appearance:none;flex:1 1 auto;height:6px;border-radius:3px;' +
      'background:rgba(255,255,255,.20);outline:none;margin:0;}',
    '.mp-volrange::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;border-radius:50%;' +
      'background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.55);cursor:pointer;}',
    '.mp-volval{flex:0 0 36px;text-align:right;font-size:16px;color:rgba(255,255,255,.7);' +
      'font-variant-numeric:tabular-nums;}',

    /* 播放列表 */
    '.mp-list-wrap{flex:0 0 520px;width:520px;min-height:0;display:flex;flex-direction:column;' +
      'border-radius:var(--r-card,24.65px);background:rgba(255,255,255,.06);' +
      'border:1px solid rgba(255,255,255,.10);padding:22px 10px 10px;' +
      'box-shadow:0 20px 44px rgba(0,0,0,.28);}',
    '.mp-list-head{flex:0 0 auto;display:flex;align-items:baseline;justify-content:space-between;' +
      'padding:0 14px 14px;}',
    '.mp-list-head span:first-child{font-size:22px;font-weight:600;letter-spacing:1px;}',
    '.mp-count{font-size:16px;color:rgba(255,255,255,.45);}',
    '.mp-list{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;padding:2px 2px 6px;' +
      'scrollbar-width:none;-webkit-overflow-scrolling:touch;contain:strict;}',
    '.mp-list::-webkit-scrollbar{width:0;height:0;}',
    '.mp-row{display:flex;align-items:center;gap:12px;height:72px;padding:0 12px;border-radius:16px;' +
      'cursor:pointer;contain:layout style paint;content-visibility:auto;contain-intrinsic-size:500px 72px;}',
    '.mp-row:hover{background:rgba(255,255,255,.05);}',
    '.mp-row.on{background:rgba(17,118,252,.18);}',
    '.mp-idx{flex:0 0 34px;width:34px;text-align:center;font-size:17px;letter-spacing:.5px;' +
      'color:rgba(255,255,255,.42);font-variant-numeric:tabular-nums;}',
    '.mp-bars{display:none;flex:0 0 34px;width:34px;height:22px;align-items:flex-end;' +
      'justify-content:center;gap:3px;}',
    '.mp-row.on .mp-idx{display:none;}',
    '.mp-row.on .mp-bars{display:flex;}',
    '.mp-bars i{display:block;width:4px;border-radius:2px;background:var(--accent-2,#2DD4BF);' +
      'transform-origin:50% 100%;animation:mpBar .95s ease-in-out infinite;}',
    '.mp-bars i:nth-child(1){height:13px;}',
    '.mp-bars i:nth-child(2){height:21px;animation-delay:.16s;}',
    '.mp-bars i:nth-child(3){height:9px;animation-delay:.32s;}',
    '.mp-row.paused .mp-bars i{animation-play-state:paused;opacity:.5;}',
    '@keyframes mpBar{0%,100%{transform:scaleY(.35);}50%{transform:scaleY(1);}}',
    '.mp-row-t{flex:1 1 auto;min-width:0;font-size:19px;font-weight:500;color:rgba(255,255,255,.92);' +
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.mp-row.on .mp-row-t{color:#fff;font-weight:600;}',
    '.mp-row-d{flex:0 0 58px;width:58px;text-align:right;font-size:16px;' +
      'color:rgba(255,255,255,.5);font-variant-numeric:tabular-nums;}',
    '.mp-row-a{flex:0 0 150px;width:150px;text-align:right;font-size:15px;color:rgba(255,255,255,.45);' +
      'white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',

    /* 空态 */
    '.mp-empty{display:none;flex-direction:column;align-items:center;text-align:center;}',
    '.mp-player.empty .mp-empty{display:flex;}',
    '.mp-player.empty .mp-cover,.mp-player.empty .mp-meta,' +
      '.mp-player.empty .mp-progress,.mp-player.empty .mp-ctrl{display:none;}',
    '.mp-empty-ico{width:132px;height:132px;border-radius:50%;display:grid;place-items:center;' +
      'background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.10);}',
    '.mp-empty-ico svg{width:56px;height:56px;fill:rgba(255,255,255,.55);}',
    '.mp-empty-t{margin-top:30px;font-size:30px;font-weight:600;color:rgba(255,255,255,.88);}',
    '.mp-empty-d{margin-top:14px;font-size:19px;color:rgba(255,255,255,.5);}'
  ].join('\n');

  /* ───────────────────────── 构建 ───────────────────────── */

  function build(hostEl) {
    if (built) return;
    built = true;

    var style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = CSS;
    (document.head || document.documentElement).appendChild(style);

    var root = document.createElement('div');
    root.id = ROOT_ID;
    root.innerHTML = HTML;
    (hostEl || document.body || document.documentElement).appendChild(root);

    dom.root = root;
    dom.stage = root.querySelector('.mp-stage');
    dom.player = root.querySelector('.mp-player');
    dom.cover = root.querySelector('.mp-cover');
    dom.art = root.querySelector('.mp-art');
    dom.title = root.querySelector('.mp-title');
    dom.artist = root.querySelector('.mp-artist');
    dom.prog = root.querySelector('.mp-prog');
    dom.bar = root.querySelector('.mp-bar');
    dom.fill = root.querySelector('.mp-fill');
    dom.knob = root.querySelector('.mp-knob');
    dom.cur = root.querySelector('.mp-t-cur');
    dom.dur = root.querySelector('.mp-t-dur');
    dom.prev = root.querySelector('.mp-prev');
    dom.next = root.querySelector('.mp-next');
    dom.play = root.querySelector('.mp-play');
    dom.list = root.querySelector('.mp-list');
    dom.count = root.querySelector('.mp-count');
    dom.loop = root.querySelector('.mp-loop');
    dom.vol = root.querySelector('.mp-vol');
    dom.volBtn = root.querySelector('.mp-volbtn');
    dom.volPop = root.querySelector('.mp-volpop');
    dom.volRange = root.querySelector('.mp-volrange');
    dom.volVal = root.querySelector('.mp-volval');

    wire();
  }

  function wire() {
    dom.root.querySelector('.mp-close').addEventListener('click', close, false);

    dom.prev.addEventListener('click', function () {
      invoke('prev');
      state.pos = 0;
      syncSoon();
    }, false);

    dom.next.addEventListener('click', function () {
      invoke('next');
      state.pos = 0;
      syncSoon();
    }, false);

    dom.play.addEventListener('click', togglePlay, false);

    var rescanBtn = dom.root.querySelector('.mp-rescan');
    if (rescanBtn) {
      dom.rescan = rescanBtn;
      rescanBtn.addEventListener('click', requestMediaScan, false);
      updateScanUi();
    }

    /* 列表行点击在 renderList 里绑定（重建时重建） */

    dom.loop.addEventListener('click', cycleLoop, false);

    dom.volBtn.addEventListener('click', function () {
      mark(dom.volPop, 'on', !dom.volPop.classList.contains('on'));
    }, false);

    dom.volRange.addEventListener('input', function () {
      setVolume(+dom.volRange.value);
    }, false);

    dom.root.addEventListener('click', function (e) {
      if (!dom.volPop.classList.contains('on')) return;
      var n = e.target;
      while (n) {
        if (n === dom.vol) return;
        n = n.parentNode;
      }
      mark(dom.volPop, 'on', false);
    }, false);

    dom.art.addEventListener('error', function () {
      badArt = dom.art.getAttribute('src') || '';
      mark(dom.cover, 'has-art', false);
    }, false);

    bindDrag();
    window.addEventListener('resize', fit, false);
  }

  /* ───────────────────────── 尺寸自适应 ───────────────────────── */

  function fit() {
    if (!dom.stage) return;
    var w = (dom.root && dom.root.clientWidth) || window.innerWidth || DESIGN_W;
    var h = (dom.root && dom.root.clientHeight) || window.innerHeight || DESIGN_H;
    var s = Math.min(w / DESIGN_W, h / DESIGN_H);
    if (!isFinite(s) || s <= 0) s = 1;
    scale = s;
    dom.stage.style.transform = 'translate(-50%,-50%) scale(' + s + ')';
  }

  /* ───────────────────────── 渲染 ───────────────────────── */

  function current() {
    return state.source === 'local' ? state.tracks[state.index] || null : null;
  }

  function render() {
    if (!built) return;
    renderMeta();
    renderList();
    renderProgress();
    renderLoop();
    renderVolume();
    emit();
  }

  function renderMeta() {
    var t = current();
    var title = state.title || (t && t.title) || '';
    var artist = state.artist || (t && t.artist) || '';
    var art = state.art || (t && t.art) || '';

    dom.title.textContent = title || '未在播放';
    dom.artist.textContent = artist || '\u2014';

    if (art && art !== badArt) {
      if (art !== lastArt) {
        lastArt = art;
        dom.art.src = art;
      }
      mark(dom.cover, 'has-art', true);
    } else {
      if (lastArt) {
        lastArt = '';
        dom.art.removeAttribute('src');
      }
      mark(dom.cover, 'has-art', false);
    }

    dom.cover.setAttribute('data-tone', String((state.index || 0) % 4));
    mark(dom.cover, 'playing', !!state.playing);
    mark(dom.play, 'on', !!state.playing);

    mark(dom.player, 'empty', state.tracks.length === 0 && !state.title);
  }

  function renderList() {
    var sig = state.tracks.length + '|';
    var i;
    for (i = 0; i < state.tracks.length; i++) {
      sig += JSON.stringify([state.tracks[i].id, state.tracks[i].title, state.tracks[i].artist, state.tracks[i].dur]) + ',';
    }

    if (sig !== listSig) {
      listSig = sig;
      dom.list.textContent = '';
      var frag = document.createDocumentFragment();
      for (i = 0; i < state.tracks.length; i++) {
        frag.appendChild(buildRow(i));
      }
      dom.list.appendChild(frag);
    }

    var rows = dom.list.children;
    for (i = 0; i < rows.length; i++) {
      var on = state.source === 'local' && i === state.index;
      mark(rows[i], 'on', on);
      mark(rows[i], 'paused', on && !state.playing);
    }

    dom.count.textContent = state.tracks.length + ' 首';
  }

  function buildRow(i) {
    var t = state.tracks[i] || {};
    var row = el('div', 'mp-row');
    row.setAttribute('data-i', String(i));

    var idx = el('span', 'mp-idx');
    idx.textContent = (i + 1) < 10 ? '0' + (i + 1) : String(i + 1);

    var bars = el('span', 'mp-bars');
    bars.appendChild(el('i'));
    bars.appendChild(el('i'));
    bars.appendChild(el('i'));

    var name = el('span', 'mp-row-t');
    name.textContent = t.title || '未知曲目';

    var dur = el('span', 'mp-row-d');
    dur.textContent = fmt(t.dur);

    var av = el('span', 'mp-row-a');
    av.textContent = t.artist || '未知艺人';

    row.appendChild(idx);
    row.appendChild(bars);
    row.appendChild(name);
    row.appendChild(dur);
    row.appendChild(av);

    row.addEventListener('click', function () { playAt(i); }, false);
    return row;
  }

  function renderProgress() {
    var dur = state.dur || 0;
    var pos = dragging ? dragPos : state.pos;
    var pct = dur > 0 ? clamp(pos / dur, 0, 1) : 0;
    var pctText = (pct * 100).toFixed(2) + '%';

    dom.fill.style.width = pctText;
    dom.knob.style.left = pctText;
    dom.cur.textContent = fmt(pos);
    dom.dur.textContent = fmt(dur);
    mark(dom.cur, 'preview', !!dragging);
  }

  function renderLoop() {
    dom.loop.textContent = LOOP_LABEL[state.loop] || LOOP_LABEL[0];
    mark(dom.loop, 'on', state.loop !== 0);
  }

  function renderVolume() {
    dom.volRange.value = String(state.volume);
    dom.volVal.textContent = String(state.volume);
    dom.volBtn.textContent = state.volume === 0 ? '静音' : '音量';
  }

  function emit() {
    if (!listeners.length) return;
    var snap = api.state();
    for (var i = 0; i < listeners.length; i++) {
      try {
        listeners[i](snap);
      } catch (e) { /* 监听器异常不影响主流程 */ }
    }
  }

  /* ───────────────────────── 数据 ───────────────────────── */

  function loadTracks() {
    var arr = parseJSON(invoke('tracks'));
    var list = [];
    if (arr && arr.length) {
      for (var i = 0; i < arr.length && i < 200; i++) {
        var t = arr[i] || {};
        list.push({
          id: t.id != null ? t.id : i,
          title: t.title ? String(t.title) : '',
          artist: t.artist ? String(t.artist) : '',
          album: t.album ? String(t.album) : '',
          dur: num(t.dur, 0),
          art: t.art ? String(t.art) : ''
        });
      }
    }

    state.tracks = list;
    state.loaded = true;

    if (state.source === 'local' && state.index >= list.length) state.index = 0;
    if (current()) {
      state.title = current().title;
      state.artist = current().artist;
      state.album = current().album;
      state.dur = current().dur || state.dur;
    }
    if (!list.length && !state.title) {
      state.index = 0;
      state.title = '';
      state.artist = '';
      state.album = '';
      state.dur = 0;
      state.pos = 0;
      state.art = '';
      state.playing = false;
    }
    render();
  }

  function applyMedia(st) {
    if (!st) return;

    if (st.source === 'local' || st.source === 'session') state.source = st.source;
    else if (useMock()) state.source = 'local';
    if (state.source === 'session') state.index = -1;
    else if (typeof st.index === 'number' && st.index >= 0) state.index = st.index;
    if (typeof st.playing === 'boolean') state.playing = st.playing;
    if (typeof st.pos === 'number' && isFinite(st.pos)) state.pos = st.pos;
    if (typeof st.dur === 'number' && isFinite(st.dur) && st.dur >= 0) state.dur = st.dur;
    if (typeof st.loop === 'number' && st.loop >= 0 && st.loop <= 2) state.loop = st.loop;
    if (st.title != null) state.title = String(st.title);
    if (st.artist != null) state.artist = String(st.artist);
    if (st.album != null) state.album = String(st.album);
    if (st.art != null) state.art = String(st.art);

    render();
  }

  /* ───────────────────────── 轮询 ───────────────────────── */

  function poll() {
    if (!isOpen) return;
    applyMedia(parseJSON(invoke('mediaState')));
    if (scanBusy) applyScanState(invoke('mediaScanState'));
  }

  /* 操作后的一次性对齐（不进入常驻定时器，关闭后自动失效） */
  function syncSoon() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(function () {
      syncTimer = null;
      if (isOpen) poll();
    }, 140);
  }

  function startTimer() {
    stopTimer();
    timer = setInterval(poll, POLL_MS);
  }

  function stopTimer() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (syncTimer) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
  }

  /* ───────────────────────── 进度拖动 ───────────────────────── */

  function pointX(e) {
    if (e.touches && e.touches.length) return e.touches[0].clientX;
    if (e.changedTouches && e.changedTouches.length) return e.changedTouches[0].clientX;
    return e.clientX;
  }

  function pctFrom(e) {
    var r = dom.bar.getBoundingClientRect();
    if (!r || !r.width) return 0;
    return clamp((pointX(e) - r.left) / r.width, 0, 1);
  }

  function onDown(e) {
    if (!state.dur || dragging) return;
    if (typeof e.button === 'number' && e.button !== 0) return;
    dragging = true;
    dragPointerId = e.pointerId == null ? null : e.pointerId;
    dragPos = pctFrom(e) * state.dur;
    mark(dom.prog, 'on', true);
    renderProgress();
    if (e.preventDefault) e.preventDefault();
  }

  function onMove(e) {
    if (!dragging) return;
    if (dragPointerId !== null && e.pointerId !== dragPointerId) return;
    dragPos = pctFrom(e) * state.dur;
    renderProgress();
    if (e.preventDefault) e.preventDefault();
  }

  function onUp(e) {
    if (!dragging) return;
    if (dragPointerId !== null && e && e.pointerId !== dragPointerId) return;
    endDrag(!!(e && (e.type === 'pointercancel' || e.type === 'touchcancel')));
    if (e && e.preventDefault) e.preventDefault();
  }

  function endDrag(cancel) {
    if (!dragging) return;
    var target = Math.round(dragPos);
    dragging = false;
    dragPointerId = null;
    mark(dom.prog, 'on', false);
    if (!cancel) {
      state.pos = target;
      invokeArg('seek', target);
    }
    renderProgress();
  }

  function bindDrag() {
    if (window.PointerEvent) {
      dom.prog.addEventListener('pointerdown', onDown, false);
      window.addEventListener('pointermove', onMove, false);
      window.addEventListener('pointerup', onUp, false);
      window.addEventListener('pointercancel', onUp, false);
    } else {
      dom.prog.addEventListener('mousedown', onDown, false);
      window.addEventListener('mousemove', onMove, false);
      window.addEventListener('mouseup', onUp, false);
      dom.prog.addEventListener('touchstart', onDown, false);
      window.addEventListener('touchmove', onMove, false);
      window.addEventListener('touchend', onUp, false);
      window.addEventListener('touchcancel', onUp, false);
    }
  }

  /* ───────────────────────── 交互 ───────────────────────── */

  function playAt(i) {
    if (!Number.isInteger(i) || i < 0 || i >= state.tracks.length) return;
    if (state.source === 'local' && i === state.index) {
      togglePlay();
      return;
    }
    var t = state.tracks[i];
    invokeArg('playIndex', i);
    state.source = 'local';
    state.index = i;
    state.pos = 0;
    state.playing = true;
    if (t) {
      state.title = t.title || '';
      state.artist = t.artist || '';
      state.album = t.album || '';
      state.dur = t.dur || 0;
      state.art = t.art || '';
    }
    render();
    syncSoon();
  }

  function togglePlay() {
    if (!state.tracks.length && !state.title) {
      loadTracks();
      if (!state.tracks.length && !state.title) { open(); return; }
    }
    var next = !state.playing;
    invoke('toggle');
    state.playing = next;
    if (built) {
      mark(dom.play, 'on', next);
      mark(dom.cover, 'playing', next);
      renderList();
    }
    emit();
    syncSoon();
  }

  function toggle() {
    if (isOpen) close();
    else open();
  }

  function cycleLoop() {
    state.loop = (state.loop + 1) % 3;
    invokeArg('setLoopMode', state.loop);
    renderLoop();
    emit();
  }

  function setVolume(v) {
    v = clamp(Math.round(num(v, state.volume)), 0, 100);
    state.volume = v;
    renderVolume();
    invokeArg('setVolume', v);
    emit();
  }

  function onKey(e) {
    var k = e.key || '';
    if (k === 'Escape' || k === 'Esc' || e.keyCode === 27) {
      close();
      if (e.preventDefault) e.preventDefault();
    }
  }

  function open() {
    if (!built) build();
    if (isOpen) {
      poll();
      return;
    }

    isOpen = true;
    fit();
    dom.root.classList.add('on');
    document.addEventListener('keydown', onKey, false);

    /* 同步当前系统音量，并按需刷新曲库 */
    try {
      if (window.SYS && window.SYS.status) {
        var s = window.SYS.status();
        if (s && typeof s.volume === 'number') state.volume = clamp(Math.round(s.volume), 0, 100);
      }
    } catch (e) { }
    loadTracks();
    poll();
    render();
    if (useMock()) startTimer();
  }

  function close() {
    if (!isOpen) return;
    isOpen = false;

    stopTimer();
    endDrag(true);
    mark(dom.volPop, 'on', false);
    dom.root.classList.remove('on');
    document.removeEventListener('keydown', onKey, false);
    emit();
  }

  /* ───────────────────────── 对外接口 ───────────────────────── */

  var api = {
    __musicPage: true,

    mount: function (hostEl) {
      if (!built) build(hostEl || document.body || document.documentElement);
      else if (hostEl && dom.root.parentNode !== hostEl) hostEl.appendChild(dom.root);
      fit();
      return api;
    },

    open: function () {
      open();
      return api;
    },

    close: function () {
      close();
      return api;
    },

    isOpen: function () { return isOpen; },

    layoutChanged: fit,

    toggle: toggle,

    togglePlay: togglePlay,

    next: function () { invoke('next'); state.pos = 0; syncSoon(); },

    prev: function () { invoke('prev'); state.pos = 0; syncSoon(); },

    seek: function (ms) { state.pos = Math.max(0, ms | 0); invokeArg('seek', state.pos); if (built) renderProgress(); },

    playAt: playAt,

    reload: function () { loadTracks(); if (isOpen) poll(); },
    rescan: requestMediaScan,

    onExternalState: function (st) {
      if (!isOpen || dragging) return;
      applyMedia(st);
    },

    state: function () {
      return {
        open: isOpen,
        playing: !!state.playing,
        source: state.source,
        index: state.index,
        title: state.title || (current() ? current().title : ''),
        artist: state.artist || (current() ? current().artist : ''),
        album: state.album || (current() ? current().album : ''),
        pos: Math.round(state.pos),
        dur: state.dur || (current() ? current().dur : 0),
        art: state.art || (current() ? current().art : ''),
        loop: state.loop,
        volume: state.volume,
        mock: useMock(),
        tracks: state.tracks.slice(0)
      };
    },

    onState: function (fn) {
      if (typeof fn !== 'function') return function () {};
      listeners.push(fn);
      return function () {
        var i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    }
  };

  window.MusicPage = api;

  /* DOM 就绪即建好骨架（不打开、不轮询），方便外部 mount() */
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      if (!built) build();
      fit();
    }, false);
  } else {
    build();
    fit();
  }
})();
