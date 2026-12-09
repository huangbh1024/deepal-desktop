/* 浏览器调试桩：仅在 index.html?stub=1 时加载，模拟 Android Bridge（同步至 2.0 契约）。 */
(function () {
  if (!/[?&]stub=1/.test(location.search)) return;

  var APPS = [
    ['电话', 'com.android.dialer', '#22c55e', true], ['高德地图', 'com.autonavi.amapauto', '#0ea5e9', false],
    ['网易云音乐', 'com.netease.cloudmusic', '#ef4444', false], ['喜马拉雅', 'com.ximalaya.ting.android', '#f59e0b', false],
    ['腾讯视频', 'com.tencent.qqlive', '#8b5cf6', false], ['相册', 'com.coloros.gallery3d', '#ec4899', true],
    ['设置', 'com.android.settings', '#64748b', true], ['文件管理', 'com.android.documentsui', '#3b82f6', true],
    ['天气', 'com.coloros.weather2', '#06b6d4', true], ['录音机', 'com.coloros.soundrecorder', '#a855f7', true],
    ['日历', 'com.android.calendar', '#f43f5e', true], ['计算器', 'com.coloros.calculator', '#14b8a6', true],
    ['哔哩哔哩', 'tv.danmaku.bili', '#fb7299', false], ['QQ音乐', 'com.tencent.qqmusic', '#10b981', false],
    ['百度地图', 'com.baidu.BaiduMap', '#2563eb', false], ['微信车载', 'com.tencent.wecar', '#16a34a', false],
    ['酷狗车机', 'com.kugou.android.auto', '#0284c7', false], ['抖音车机', 'com.ss.android.ugc.aweme', '#1e293b', false],
    ['爱奇艺', 'com.qiyi.video', '#22c55e', false], ['行车记录仪', 'com.flynn.dvr', '#f97316', true],
    ['空调控制', 'com.zone.hmi.hvac', '#38bdf8', true], ['车辆设置', 'com.mega.car', '#6366f1', true],
    ['胎压监测', 'com.flynn.tpms', '#eab308', true], ['蓝牙电话', 'com.android.bluetooth', '#3b82f6', true]
  ];

  var media = {
    playing: false, index: 0, pos: 42000, dur: 0, count: 3, loop: 0,
    title: '夜曲', artist: '周杰伦', album: '十一月的萧邦', art: '', artKey: 'stub:0'
  };
  var tracks = [
    { i: 0, id: 1, title: '夜曲', artist: '周杰伦', album: '十一月的萧邦', dur: 226000, art: '' },
    { i: 1, id: 2, title: '富士山下', artist: '陈奕迅', album: 'What\'s Going On', dur: 262000, art: '' },
    { i: 2, id: 3, title: '平凡之路', artist: '朴树', album: '猎户星座', dur: 308000, art: '' }
  ];
  function sync() {
    var t = tracks[media.index] || tracks[0];
    media.title = t.title; media.artist = t.artist; media.album = t.album; media.dur = t.dur;
    media.artKey = 'stub:' + media.index;
  }
  sync();

  function appsJson() {
    return JSON.stringify(APPS.map(function (a) {
      return { name: a[0], pkg: a[1], system: a[3], color: a[2], icon: a[0].charAt(0) };
    }));
  }

  window.Android = {
    platform: function () {
      return JSON.stringify({ model: 'STUB-车机预览', brand: 'stub', sdk: 34, display: '1920x1080', isCar: true, version: '4.17' });
    },
    apps: appsJson,
    refreshApps: appsJson,
    icon: function () { return ''; },
    launch: function (pkg) { window.__lastLaunch = pkg; return true; },
    appInfo: function (pkg) { return JSON.stringify({ pkg: pkg, version: '1.0' }); },
    uninstall: function (pkg) { window.__lastUninstall = pkg; return true; },
    stop: function (pkg) { window.__lastStop = pkg; return true; },
    status: function () {
      return JSON.stringify({ battery: 61, charging: true, wifi: true, bt: false, mem: 42, net: 'WIFI', online: true, volume: 55, brightness: 70, time: Date.now() });
    },
    volume: function () { return 55; },
    setVolume: function (v) { window.__vol = v; },
    brightness: function () { return 70; },
    setBrightness: function (v) { window.__bright = v; },
    openPanel: function (what) { window.__panel = what; },
    wallpaper: function () { return true; },
    prefs: function (op, k, v) {
      var all = {};
      try { all = JSON.parse(localStorage.getItem('stubprefs') || '{}'); } catch (e) { all = {}; }
      if (op === 'get') return all[k] == null ? '' : String(all[k]);
      if (op === 'put') { all[k] = v; localStorage.setItem('stubprefs', JSON.stringify(all)); return String(v); }
      if (op === 'del') { delete all[k]; localStorage.setItem('stubprefs', JSON.stringify(all)); return ''; }
      return JSON.stringify(all);
    },
    tracks: function () { return JSON.stringify(tracks); },
    rescanMedia: function () { },
    playIndex: function (i) { media.index = i | 0; sync(); media.playing = true; media.pos = 0; },
    toggle: function () { media.playing = !media.playing; },
    next: function () { media.index = (media.index + 1) % tracks.length; sync(); media.playing = true; media.pos = 0; },
    prev: function () { media.index = (media.index - 1 + tracks.length) % tracks.length; sync(); media.playing = true; media.pos = 0; },
    seek: function (ms) { media.pos = Math.max(0, Math.min(media.dur, ms | 0)); },
    setLoopMode: function (m) { media.loop = m | 0; },
    mediaState: function () {
      if (media.playing) media.pos = Math.min(media.dur, media.pos + 1000);
      return JSON.stringify(media);
    },
    mediaStateDelta: function (lastKey) {
      if (media.playing) media.pos = Math.min(media.dur, media.pos + 1000);
      var copy = Object.assign({}, media);
      if (lastKey && lastKey === media.artKey) delete copy.art;
      return JSON.stringify(copy);
    },
    vehicle: function () {
      return JSON.stringify({
        source: 'sim', speed: 52, gear: 'D', parkingBrake: false, battery: 74, range: 311,
        hvacTemp: 22, fanLevel: 3, fuel: null,
        tireUnit: 'bar', tires: { fl: 2.4, fr: 2.4, rl: 2.5, rr: 2.5 },
        doors: { fl: false, fr: false, rl: false, rr: false }
      });
    },
    embeddedStatus: function () {
      return JSON.stringify({ state: 'idle', detail: '', root: 'missing', injectPermission: false, displayId: -1, sdk: 34, inputReady: false });
    },
    adbStatus: function () {
      return JSON.stringify({ connected: false, port: -1, reconnecting: false, authState: 'disconnected' });
    },
    adbReconnect: function () {
      var st = JSON.stringify({ connected: false, port: -1, reconnecting: false, authState: 'disconnected' });
      setTimeout(function () { if (window.onAdbStatusUpdated) window.onAdbStatusUpdated(JSON.parse(st)); }, 200);
      return st;
    },
    getAdbPassword: function () {
      try { return localStorage.getItem('stub.adbPwd') || 'adb36987'; } catch (e) { return 'adb36987'; }
    },
    setAdbPassword: function (p) {
      try { localStorage.setItem('stub.adbPwd', p == null ? '' : String(p)); } catch (e) { }
    },
    hasMediaAccess: function () { return true; },
    diag: function () {
      return JSON.stringify({
        package: 'com.flynn.launcher', version: '4.17', sdk: 34, model: 'STUB', manufacturer: 'stub',
        tracks: tracks.length, apps: APPS.length, readMediaAudio: 0, readStorage: 0,
        externalStorage: 'mounted', media: JSON.stringify(media), vehicle: '{"source":"sim"}'
      });
    },
    weather: function () {
      return JSON.stringify({ temp: '19', desc: '少云', city: '重庆', high: '22', low: '14', wind: '8' });
    },
    refreshWeather: function () {
      return JSON.stringify({ temp: '19', desc: '少云', city: '重庆', high: '22', low: '14', wind: '8' });
    },
    toast: function (m) { console.log('[native toast]', m); },
    exit: function () { window.__exit = true; }
  };
})();
