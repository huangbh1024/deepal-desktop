/* 车况面板 —— 对接 VehicleBridge（本机 ADB 只读 car_service VHAL / android.car 反射 / 模拟降级）
 * 特性：
 * 1) 完整适配 C518 dumpsys car_service --hal：车速、选档/当前档、刹车开关、油门/刹车开合度、
 *    近/远光灯、转向灯、空调设定温度与风量、电量（0.1% 精度）、纯电续航、四轮胎压（bar）与四门开合；
 * 2) 本机 ADB 断连或超 30s 未刷新时显式提示「连接中断」，不拿旧缓存冒充实时数据；
 * 3) 对未上报的车门等字段如实说明，绝不伪造“四门全关”。 */
(function (global) {
  'use strict';

  var TICK = null, root = null, host = null, isOpen = false, last = null;
  var lastRaw = null, lastStructKey = '', refs = null;

  function S() { return global.SYS || {}; }

  function readRaw() {
    try {
      if (global.Android && global.Android.vehicle) {
        var r = global.Android.vehicle();
        if (typeof r === 'string') return { raw: r, obj: JSON.parse(r) };
        if (r && typeof r === 'object') return { raw: JSON.stringify(r), obj: r };
      }
      var s = S();
      if (s.vehicle) {
        var v = s.vehicle();
        if (typeof v === 'string') return { raw: v, obj: JSON.parse(v) };
        if (v && typeof v === 'object') return { raw: JSON.stringify(v), obj: v };
      }
    } catch (e) { }
    return { raw: null, obj: null };
  }

  function read() {
    return readRaw().obj;
  }

  function triggerNativeRefresh() {
    try {
      if (global.Android && typeof global.Android.refreshVehicle === 'function') {
        global.Android.refreshVehicle();
      }
    } catch (e) { }
  }

  function el(tag, cls, text) {
    var d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text != null) d.textContent = text;
    return d;
  }

  function tile(label, value, unit) {
    var w = el('div', 'vh-tile');
    w.appendChild(el('span', 'vh-k', label));
    var v = el('div', 'vh-v');
    var b = el('b', '', String(value));
    var u = el('i', '', unit || '');
    v.appendChild(b);
    v.appendChild(u);
    w.appendChild(v);
    return { el: w, b: b, u: u };
  }

  function tire(name, val, unit) {
    var valid = typeof val === 'number' && isFinite(val) && val > 0;
    var w = el('div', 'vh-tire');
    w.appendChild(el('span', 'vh-tn', name));
    var txt = '-';
    if (valid) {
      txt = (unit === 'bar') ? Number(val).toFixed(1) : String(Math.round(val));
    }
    var b = el('b', '', txt);
    var u = el('i', '', valid ? (unit || 'bar') : '');
    w.appendChild(b);
    w.appendChild(u);
    return { el: w, b: b, u: u };
  }

  function pedalItem(label, pct, cls) {
    var box = el('div', 'vh-pedal ' + cls);
    var top = el('div', 'vh-ptop');
    top.appendChild(el('span', '', label));
    var valid = typeof pct === 'number' && isFinite(pct) && pct >= 0;
    var val = valid ? Math.max(0, Math.min(100, Math.round(pct))) : 0;
    var b = el('b', '', valid ? (val + '%') : '-');
    top.appendChild(b);
    box.appendChild(top);
    var track = el('div', 'vh-ptrack');
    var fill = document.createElement('i');
    fill.style.width = val + '%';
    track.appendChild(fill);
    box.appendChild(track);
    return { el: box, b: b, fill: fill };
  }

  function fmtBattery(val) {
    if (typeof val !== 'number' || !isFinite(val) || val < 0) return '-';
    var r = Math.round(val * 10) / 10;
    return (Math.abs(r - Math.round(r)) < 0.05) ? String(Math.round(r)) : r.toFixed(1);
  }

  function ageText(v) {
    if (typeof v.ageSec !== 'number' || v.ageSec < 0) return '超过 30 秒';
    return v.ageSec === 0 ? '不到 1 秒' : (v.ageSec + ' 秒');
  }

  function staleText(v) {
    var age = ageText(v);
    if (v.stale) {
      return '车况数据连接中断（已 ' + age + ' 未收到 car_service 刷新），以下为最后一次有效缓存';
    }
    if (v.speedStale) {
      var speedAge = (typeof v.speedAgeSec === 'number' && v.speedAgeSec > 0)
        ? (v.speedAgeSec + ' 秒') : '超过 5 秒';
      return '车速信号已 ' + speedAge + ' 未刷新，车速暂不可用';
    }
    return '车况数据连接中断（已 ' + age + ' 未收到 car_service 刷新），以下为最后一次有效缓存';
  }

  function tireUnitOf(v) {
    if (v.tireUnit) return v.tireUnit;
    var t = v.tires || {};
    var keys = ['fl', 'fr', 'rl', 'rr'];
    for (var i = 0; i < keys.length; i++) if (typeof t[keys[i]] === 'number' && t[keys[i]] > 20) return 'kPa';
    return 'bar';
  }

  function structKeyOf(v) {
    if (!v) return 'empty';
    var d = v.doors && typeof v.doors === 'object' ? v.doors : null;
    var showHvac = (v.supportsHvac !== false) || v.hvacTemp != null || (typeof v.fanLevel === 'number' && v.fanLevel >= 0);
    var hasFan = typeof v.fanLevel === 'number' && v.fanLevel >= 0;
    var isElec = v.fuel == null || v.fuel < 0;
    var hasPedals = typeof v.accelPedal === 'number' || typeof v.brakePedal === 'number';
    return [
      v.source || '', !!v.stale, !!v.speedStale, v.gear == null ? '' : v.gear, v.currentGear || '',
      v.parkingBrake == null ? 'n' : (v.parkingBrake ? '1' : '0'),
      v.brakePressed === true ? '1' : '0',
      v.highBeam === true ? 'H' : (v.lowBeam === true ? 'L' : '0'),
      v.turnLeft ? 'L' : '', v.turnRight ? 'R' : '',
      showHvac ? '1' : '0', hasFan ? '1' : '0', isElec ? '1' : '0', hasPedals ? '1' : '0',
      d ? ((d.fl ? '1' : '0') + (d.fr ? '1' : '0') + (d.rl ? '1' : '0') + (d.rr ? '1' : '0')) : 'nd'
    ].join('|');
  }

  function patchInPlace(v) {
    if (!refs || !v) return false;
    if (refs.alert && (v.stale || v.speedStale)) {
      refs.alert.textContent = staleText(v);
    }
    if (refs.speed) refs.speed.textContent = v.speedStale || v.speed == null ? '-' : String(Math.round(v.speed));
    if (refs.batt) {
      var bt = fmtBattery(v.battery);
      refs.batt.b.textContent = bt;
      refs.batt.u.textContent = bt === '-' ? '' : '%';
    }
    if (refs.range) {
      var rOk = !(v.range == null || v.range < 0);
      refs.range.b.textContent = rOk ? String(Math.round(v.range)) : '-';
      refs.range.u.textContent = rOk ? 'km' : '';
    }
    if (refs.hvac) {
      refs.hvac.b.textContent = v.hvacTemp == null ? '-' : Number(v.hvacTemp).toFixed(1);
      refs.hvac.u.textContent = v.hvacTemp == null ? '' : '°C';
    }
    if (refs.fan && typeof v.fanLevel === 'number' && v.fanLevel >= 0) {
      refs.fan.b.textContent = String(v.fanLevel);
      refs.fan.u.textContent = '档';
    }
    if (refs.fuel && v.fuel != null && v.fuel >= 0) {
      refs.fuel.b.textContent = String(Math.round(v.fuel));
      refs.fuel.u.textContent = '%';
    }
    if (refs.accel) {
      var av = (typeof v.accelPedal === 'number' && isFinite(v.accelPedal) && v.accelPedal >= 0);
      var ap = av ? Math.max(0, Math.min(100, Math.round(v.accelPedal))) : 0;
      refs.accel.b.textContent = av ? (ap + '%') : '-';
      refs.accel.fill.style.width = ap + '%';
    }
    if (refs.brake) {
      var bv = (typeof v.brakePedal === 'number' && isFinite(v.brakePedal) && v.brakePedal >= 0);
      var bp = bv ? Math.max(0, Math.min(100, Math.round(v.brakePedal))) : 0;
      refs.brake.b.textContent = bv ? (bp + '%') : '-';
      refs.brake.fill.style.width = bp + '%';
    }
    var t = v.tires || {};
    var unit = tireUnitOf(v);
    var tKeys = ['fl', 'fr', 'rl', 'rr'];
    for (var i = 0; i < tKeys.length; i++) {
      var tr = refs.tires && refs.tires[tKeys[i]];
      if (!tr) continue;
      var tv = t[tKeys[i]];
      var ok = typeof tv === 'number' && isFinite(tv) && tv > 0;
      tr.b.textContent = ok ? ((unit === 'bar') ? Number(tv).toFixed(1) : String(Math.round(tv))) : '-';
      tr.u.textContent = ok ? (unit || 'bar') : '';
    }
    return true;
  }

  function render(v) {
    var sk = structKeyOf(v);
    if (refs && sk === lastStructKey && sk !== 'empty') {
      patchInPlace(v);
      return;
    }

    var body = root.querySelector('.vh-body');
    body.textContent = '';
    refs = null;
    lastStructKey = sk;
    if (!v) {
      body.appendChild(el('div', 'vh-empty', '读不到车辆数据（未检测到 android.car 或本机 ADB car_service）'));
      return;
    }

    var nextRefs = { tires: {} };
    var isVhal = v.source === 'vhal';
    var isCar = v.source === 'car';
    var isStale = !!v.stale;

    if (isStale || v.speedStale) {
      nextRefs.alert = el('div', 'vh-alert', staleText(v));
      body.appendChild(nextRefs.alert);
    }

    var head = el('div', 'vh-head');
    var sp = el('div', 'vh-speed');
    nextRefs.speed = el('b', '', v.speedStale || v.speed == null ? '-' : String(Math.round(v.speed)));
    sp.appendChild(nextRefs.speed);
    sp.appendChild(el('i', '', 'km/h'));
    head.appendChild(sp);

    var meta = el('div', 'vh-meta');
    meta.appendChild(el('span', 'vh-chip', '档位 ' + (v.gear == null || v.gear === '' ? '-' : v.gear)));
    if (v.currentGear && v.currentGear !== v.gear) {
      meta.appendChild(el('span', 'vh-chip', '当前档 ' + v.currentGear));
    }
    if (v.parkingBrake != null) {
      meta.appendChild(el('span', 'vh-chip' + (v.parkingBrake ? ' on' : ''), v.parkingBrake ? '手刹已拉' : '手刹释放'));
    }
    if (v.brakePressed === true) {
      meta.appendChild(el('span', 'vh-chip warn', '刹车踩下'));
    }
    if (v.highBeam === true) {
      meta.appendChild(el('span', 'vh-chip on', '远光灯'));
    } else if (v.lowBeam === true) {
      meta.appendChild(el('span', 'vh-chip on', '近光灯'));
    }
    if (v.turnLeft || v.turnRight) {
      var turnTxt = (v.turnLeft && v.turnRight) ? '双闪' : (v.turnLeft ? '左转向' : '右转向');
      meta.appendChild(el('span', 'vh-chip warn', turnTxt));
    }

    var srcCls = 'vh-chip vh-src';
    var srcTxt = '模拟数据 · 未连车机';
    if (isCar) {
      srcCls += ' on';
      srcTxt = '真车数据 · android.car';
    } else if (isVhal) {
      srcCls += isStale ? ' warn' : ' on';
      srcTxt = isStale ? '连接中断 · car_service' : '真车数据 · car_service';
    }
    meta.appendChild(el('span', srcCls, srcTxt));
    head.appendChild(meta);
    body.appendChild(head);

    var grid = el('div', 'vh-grid');
    var battTxt = fmtBattery(v.battery);
    nextRefs.batt = tile('电量', battTxt, battTxt === '-' ? '' : '%');
    grid.appendChild(nextRefs.batt.el);
    nextRefs.range = tile(isVhal ? '纯电续航' : '续航', (v.range == null || v.range < 0) ? '-' : Math.round(v.range), (v.range == null || v.range < 0) ? '' : 'km');
    grid.appendChild(nextRefs.range.el);

    var showHvac = (v.supportsHvac !== false) || v.hvacTemp != null || (typeof v.fanLevel === 'number' && v.fanLevel >= 0);
    if (showHvac) {
      nextRefs.hvac = tile('空调设定', v.hvacTemp == null ? '-' : Number(v.hvacTemp).toFixed(1), v.hvacTemp == null ? '' : '°C');
      grid.appendChild(nextRefs.hvac.el);
      if (typeof v.fanLevel === 'number' && v.fanLevel >= 0) {
        nextRefs.fan = tile('风量', v.fanLevel, '档');
        grid.appendChild(nextRefs.fan.el);
      } else if (!isVhal) {
        nextRefs.fan = tile('风量', '-', '');
        grid.appendChild(nextRefs.fan.el);
      }
    }

    if (v.fuel == null || v.fuel < 0) {
      grid.appendChild(tile('能源', '纯电', '').el);
    } else {
      nextRefs.fuel = tile('油量', Math.round(v.fuel), '%');
      grid.appendChild(nextRefs.fuel.el);
    }
    body.appendChild(grid);

    if (typeof v.accelPedal === 'number' || typeof v.brakePedal === 'number') {
      var pw = el('div', 'vh-pedals');
      pw.appendChild(el('div', 'vh-sub', '踏板开合度'));
      var prow = el('div', 'vh-prow');
      nextRefs.accel = pedalItem('油门', v.accelPedal, 'is-accel');
      nextRefs.brake = pedalItem('刹车', v.brakePedal, 'is-brake');
      prow.appendChild(nextRefs.accel.el);
      prow.appendChild(nextRefs.brake.el);
      pw.appendChild(prow);
      body.appendChild(pw);
    }

    var t = v.tires || {};
    var unit = tireUnitOf(v);
    var tw = el('div', 'vh-tires');
    tw.appendChild(el('div', 'vh-sub', '胎压'));
    var row = el('div', 'vh-trow');
    nextRefs.tires.fl = tire('左前', t.fl, unit);
    nextRefs.tires.fr = tire('右前', t.fr, unit);
    nextRefs.tires.rl = tire('左后', t.rl, unit);
    nextRefs.tires.rr = tire('右后', t.rr, unit);
    row.appendChild(nextRefs.tires.fl.el);
    row.appendChild(nextRefs.tires.fr.el);
    row.appendChild(nextRefs.tires.rl.el);
    row.appendChild(nextRefs.tires.rr.el);
    tw.appendChild(row);
    body.appendChild(tw);

    if (v.doors && typeof v.doors === 'object') {
      var d = v.doors;
      var dw = el('div', 'vh-doors');
      dw.appendChild(el('div', 'vh-sub', '车门'));
      var drow = el('div', 'vh-drow');
      ['fl', 'fr', 'rl', 'rr'].forEach(function (k, i) {
        var names = ['左前', '右前', '左后', '右后'];
        var b = el('span', 'vh-door' + (d[k] ? ' open' : ''), names[i] + (d[k] ? ' 开' : ' 关'));
        drow.appendChild(b);
      });
      dw.appendChild(drow);
      body.appendChild(dw);
    } else if (isVhal || isCar) {
      body.appendChild(el('div', 'vh-note', '当前只读通道暂未映射车门状态'));
    }
    refs = nextRefs;
  }

  function poll() {
    var res = readRaw();
    last = res.obj;
    if (isOpen && root) {
      if (res.raw !== lastRaw || (!refs && lastStructKey !== 'empty')) {
        lastRaw = res.raw;
        render(res.obj);
      }
    }
    return res.obj;
  }

  function forceRefresh() {
    triggerNativeRefresh();
    poll();
    setTimeout(function () {
      if (isOpen) poll();
    }, 400);
  }

  function build() {
    root = el('div', 'vh-root');
    var panel = el('div', 'vh-panel');
    var hd = el('div', 'vh-title');
    hd.appendChild(el('b', '', '车况'));
    hd.appendChild(el('span', '', '敏感数据仅本机只读读取，不上传'));
    var x = el('button', 'vh-x', '×');
    x.type = 'button';
    x.addEventListener('click', close);
    hd.appendChild(x);
    panel.appendChild(hd);
    panel.appendChild(el('div', 'vh-body'));
    var ft = el('div', 'vh-foot');
    ft.appendChild(el('span', '', '数据源：android.car / 本机 ADB 只读 car_service，无实车信号时用模拟值'));
    var rf = el('button', 'vh-btn', '刷新');
    rf.type = 'button';
    rf.addEventListener('click', function () { forceRefresh(); toast('已刷新'); });
    ft.appendChild(rf);
    panel.appendChild(ft);
    root.appendChild(panel);
    root.addEventListener('click', function (e) { if (e.target === root) close(); });
    return root;
  }

  function mount(h) {
    host = h || document.getElementById('vehiclepanel') || document.body;
    if (root && root.parentNode === host) return root;
    build();
    host.appendChild(root);
    return root;
  }

  function toast(m) {
    if (global.Launcher && global.Launcher.toast) global.Launcher.toast(m);
  }

  function setNativeFastMode(on) {
    try {
      if (global.Android && typeof global.Android.setVehicleFastMode === 'function') {
        global.Android.setVehicleFastMode(!!on);
      }
    } catch (e) { }
  }

  function startTick() {
    stopTick();
    if (isOpen && !document.hidden) {
      setNativeFastMode(true);
      TICK = setInterval(poll, 100);
    }
  }

  function stopTick() {
    if (TICK) { clearInterval(TICK); TICK = null; }
    setNativeFastMode(false);
  }

  function open() {
    if (!root) mount(null);
    isOpen = true;
    root.classList.add('on');
    poll();
    startTick();
    document.addEventListener('keydown', onKey);
  }

  function close() {
    isOpen = false;
    if (root) root.classList.remove('on');
    stopTick();
    document.removeEventListener('keydown', onKey);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopTick();
    else if (isOpen) { poll(); startTick(); }
  });

  function onKey(e) { if (e.key === 'Escape') close(); }

  function toggle() { isOpen ? close() : open(); }

  global.VehiclePanel = {
    mount: mount, open: open, close: close, toggle: toggle,
    onPause: stopTick,
    onResume: function () { if (isOpen) { poll(); startTick(); } },
    isOpen: function () { return isOpen; },
    snapshot: function () { return last || poll(); }
  };
})(window);
