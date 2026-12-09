package com.flynn.launcher;

import android.content.ComponentName;
import android.content.Context;
import android.content.ServiceConnection;
import android.os.Build;
import android.os.IBinder;
import android.os.SystemClock;

import org.json.JSONObject;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 车控数据（三级通道，全部严格只读）：
 * 1) 优先标准 android.car.Car -> CarPropertyManager（反射，兼容 Android 8/9 与 10+，支持断线自动重连）；
 * 2) 次选本机 ADB 只读 `dumpsys car_service --hal`（适配长安梧桐 C518 等 Android Automotive 车机，
 *    直接解析 VHAL `lastEvent: Property:...`，实测覆盖车速、选档/当前档、手刹、空调设定温度、转向灯、
 *    厂商四轮胎压 0x214134fa [×0.01373 bar]、电量 0x214036be [×0.1%] / 0x294034c1 [%]、续航 0x214034b4 [km]）；
 * 3) 完全拿不到任何实车信号时退化成“模拟数据”，并在 UI 显式标注。
 */
final class VehicleBridge {

    private final Object carLock = new Object();
    private final Context ctx;
    private Object car;
    private Object propMgr;
    private Method isConnectedMethod;
    private Method getFloatProp;
    private Method getIntProp;
    private Method getBoolProp;
    private Method getProperty;
    private long lastConnectAttemptMs;
    private volatile boolean binderBroken;
    private volatile boolean released = false;

    // 二级通道：本机 ADB 只读 dumpsys car_service --hal（车机侧 grep 仅回传 ~1KB 目标属性）
    private static final long VHAL_POLL_INTERVAL_MS = 3000L;
    private static final long VHAL_FAST_POLL_INTERVAL_MS = 200L;
    private static final long VHAL_RETAIN_STALE_MS = 600_000L;
    private static final long VHAL_SPEED_STALE_MS = 5_000L;
    // The C518 reports PERF_VEHICLE_SPEED in km/h despite the AOSP property contract being m/s.
    private static final double C518_SPEED_TO_KMH = 1.0;
    private static final double AOSP_SPEED_TO_KMH = 3.6;
    private volatile boolean fastMode = false;
    private static final String VHAL_DUMP_CMD =
            "dumpsys car_service --hal 2>/dev/null | grep -Ei "
                    + "'lastEvent: Property:(0x11600207|0x11400400|0x11400401|0x11200402|0x15600503|0x15400514|0x15400500|0x11400408|0x11400e10|0x11400e11|0x16400b00|0x214134fa|0x214034b4|0x214035cf|0x214036be|0x294034c1|0x21414189|0x214035c1),'";

    private static final Pattern PROP_ID_PATTERN = Pattern.compile("lastEvent:\\s*Property:(0x[0-9a-fA-F]+),");
    private static final Pattern ZONE_PATTERN = Pattern.compile("zone:\\s*(0x[0-9a-fA-F]+),");
    private static final Pattern TIMESTAMP_PATTERN = Pattern.compile("timestamp:\\s*(\\d+),");
    private static final Pattern FLOAT_VALS_PATTERN = Pattern.compile("floatValues:\\s*\\[([^\\]]*)\\]");
    private static final Pattern INT32_VALS_PATTERN = Pattern.compile("int32Values:\\s*\\[([^\\]]*)\\]");

    private static final double C518_TIRE_RAW_TO_BAR = 0.01373;
    private static final long TURN_SIGNAL_FRESH_NS = 5_000_000_000L;

    private volatile long lastVhalQueryElapsedMs;
    private volatile VhalSnap lastVhalSnap;
    // 0x16400b00 (DOOR_POS) 按 zone 维护四门最新开合状态（0x1=左前,0x4=右前,0x10=左后,0x40=右后）
    private boolean doorFlOpen, doorFrOpen, doorRlOpen, doorRrOpen;
    private boolean hasDoorSignal;

    private static final class VhalSnap {
        final long fetchedElapsedMs;
        final double speedKmh;
        final long speedTimestampNs;
        final Integer gearSelection;
        final Integer currentGear;
        final Boolean parkingBrake;
        final Boolean brakePressed;
        final Integer accelPedalPct;
        final Integer brakePedalPct;
        final Double hvacTemp;
        final Integer fanLevel;
        final Double batteryPct;
        final Integer rangeKm;
        final Integer turnRaw;
        final long turnTsNs;
        final Boolean lowBeamOn;
        final Boolean highBeamOn;
        final Boolean doorFl;
        final Boolean doorFr;
        final Boolean doorRl;
        final Boolean doorRr;
        final Double tireFlBar;
        final Double tireFrBar;
        final Double tireRlBar;
        final Double tireRrBar;

        VhalSnap(long fetchedElapsedMs,
                 double speedKmh, long speedTimestampNs, Integer gearSelection, Integer currentGear,
                 Boolean parkingBrake, Boolean brakePressed, Integer accelPedalPct, Integer brakePedalPct,
                 Double hvacTemp, Integer fanLevel, Double batteryPct, Integer rangeKm,
                 Integer turnRaw, long turnTsNs, Boolean lowBeamOn, Boolean highBeamOn,
                 Boolean doorFl, Boolean doorFr, Boolean doorRl, Boolean doorRr,
                 Double tireFlBar, Double tireFrBar, Double tireRlBar, Double tireRrBar) {
            this.fetchedElapsedMs = fetchedElapsedMs;
            this.speedKmh = speedKmh;
            this.speedTimestampNs = speedTimestampNs;
            this.gearSelection = gearSelection;
            this.currentGear = currentGear;
            this.parkingBrake = parkingBrake;
            this.brakePressed = brakePressed;
            this.accelPedalPct = accelPedalPct;
            this.brakePedalPct = brakePedalPct;
            this.hvacTemp = hvacTemp;
            this.fanLevel = fanLevel;
            this.batteryPct = batteryPct;
            this.rangeKm = rangeKm;
            this.turnRaw = turnRaw;
            this.turnTsNs = turnTsNs;
            this.lowBeamOn = lowBeamOn;
            this.highBeamOn = highBeamOn;
            this.doorFl = doorFl;
            this.doorFr = doorFr;
            this.doorRl = doorRl;
            this.doorRr = doorRr;
            this.tireFlBar = tireFlBar;
            this.tireFrBar = tireFrBar;
            this.tireRlBar = tireRlBar;
            this.tireRrBar = tireRrBar;
        }
    }

    // 标准 AOSP android.car.VehiclePropertyIds 常量
    private static final int PERF_VEHICLE_SPEED   = 0x11600207; // float (m/s), area 0
    private static final int GEAR_SELECTION       = 0x11400400; // int, area 0
    private static final int PARKING_BRAKE_ON     = 0x11200402; // boolean, area 0
    private static final String TURN_SIGNAL_STATE_ID = "0x11400408";
    private static final int EV_BATTERY_LEVEL     = 0x11600309; // float (Wh), area 0
    private static final int INFO_EV_BATTERY_CAP  = 0x11600106; // float (Wh), area 0
    private static final int RANGE_REMAINING      = 0x11600308; // float (m), area 0
    private static final int HVAC_TEMP_SET        = 0x15600503; // float (°C), seat area
    private static final int HVAC_FAN_SPEED       = 0x15400500; // int, seat area
    private static final int FUEL_LEVEL           = 0x11600307; // float (mL), area 0
    private static final int INFO_FUEL_CAP        = 0x11600104; // float (mL), area 0

    // 常见 HVAC areaId（ROW_1_LEFT=1, ROW_1_RIGHT=4, ROW_1=49, GLOBAL=0）
    private static final int[] HVAC_AREAS = {1, 49, 4, 0};

    VehicleBridge(Context ctx) {
        this.ctx = ctx.getApplicationContext();
    }

    private static boolean isC518Device() {
        return "C518".equalsIgnoreCase(Build.MODEL)
                || "vext_wt_car".equalsIgnoreCase(Build.PRODUCT)
                || "auto8678p1_64_bsp_vm_uos".equalsIgnoreCase(Build.DEVICE);
    }

    private static double speedToKmh(double rawSpeed) {
        if (!Double.isFinite(rawSpeed)) return Double.NaN;
        double factor = isC518Device() ? C518_SPEED_TO_KMH : AOSP_SPEED_TO_KMH;
        return Math.abs(rawSpeed) * factor;
    }

    private boolean isCarConnected() {
        if (car == null || propMgr == null || binderBroken) return false;
        if (isConnectedMethod != null) {
            try {
                Object ok = isConnectedMethod.invoke(car);
                if (ok instanceof Boolean && !((Boolean) ok)) {
                    return false;
                }
            } catch (Throwable t) {
                return false;
            }
        }
        return true;
    }

    private boolean connect() {
        if (released) return false;
        if (isCarConnected()) return true;
        if (car != null || propMgr != null) {
            disconnectQuietly();
        }
        long now = SystemClock.elapsedRealtime();
        // 避免冷启动 CarService 未就绪或无车机服务时高频重试：间隔 15s 重试
        if (lastConnectAttemptMs != 0 && now - lastConnectAttemptMs < 15000L) return false;
        lastConnectAttemptMs = now;
        try {
            Class<?> carCls = Class.forName("android.car.Car");
            Object created = null;
            try {
                // Android 10+ (API 29+)
                Method create1 = carCls.getMethod("createCar", Context.class);
                created = create1.invoke(null, ctx);
            } catch (NoSuchMethodException e) {
                // Android 8/9 (API 26–28) 兼容路径
                created = connectLegacyCar(carCls);
            }
            if (created == null) return false;
            car = created;
            try {
                isConnectedMethod = carCls.getMethod("isConnected");
            } catch (Throwable ignored) {
                isConnectedMethod = null;
            }
            if (isConnectedMethod != null) {
                Object ok = isConnectedMethod.invoke(car);
                if (!(ok instanceof Boolean) || !((Boolean) ok)) {
                    disconnectQuietly();
                    return false;
                }
            }
            Method getMgr = carCls.getMethod("getCarManager", String.class);
            propMgr = getMgr.invoke(car, "property");
            if (propMgr == null) {
                disconnectQuietly();
                return false;
            }
            Class<?> pmCls = propMgr.getClass();
            try { getFloatProp = pmCls.getMethod("getFloatProperty", int.class, int.class); } catch (Throwable ignored) {}
            try { getIntProp = pmCls.getMethod("getIntProperty", int.class, int.class); } catch (Throwable ignored) {}
            try { getBoolProp = pmCls.getMethod("getBooleanProperty", int.class, int.class); } catch (Throwable ignored) {}
            try { getProperty = pmCls.getMethod("getProperty", Class.class, int.class, int.class); } catch (Throwable ignored) {}
            if (getFloatProp == null && getIntProp == null && getBoolProp == null && getProperty == null) {
                disconnectQuietly();
                return false;
            }
            binderBroken = false;
            return true;
        } catch (Throwable t) {
            disconnectQuietly();
            return false;
        }
    }

    private Object connectLegacyCar(Class<?> carCls) {
        try {
            final CountDownLatch latch = new CountDownLatch(1);
            final Object[] createdRef = new Object[1];
            ServiceConnection sc = new ServiceConnection() {
                @Override
                public void onServiceConnected(ComponentName name, IBinder service) {
                    latch.countDown();
                }

                @Override
                public void onServiceDisconnected(ComponentName name) {
                    if (createdRef[0] != null && car == createdRef[0]) {
                        binderBroken = true;
                    }
                }
            };
            Method create2 = carCls.getMethod("createCar", Context.class, ServiceConnection.class);
            Object legacy = create2.invoke(null, ctx, sc);
            if (legacy == null) return null;
            createdRef[0] = legacy;
            carCls.getMethod("connect").invoke(legacy);
            if (!latch.await(1500L, TimeUnit.MILLISECONDS)) {
                try { carCls.getMethod("disconnect").invoke(legacy); } catch (Throwable ignored) {}
                return null;
            }
            return legacy;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private void disconnectQuietly() {
        if (car != null) {
            try {
                car.getClass().getMethod("disconnect").invoke(car);
            } catch (Throwable ignored) {
            }
            car = null;
        }
        propMgr = null;
        isConnectedMethod = null;
        getFloatProp = null;
        getIntProp = null;
        getBoolProp = null;
        getProperty = null;
        binderBroken = false;
    }

    private void resetDoorState() {
        doorFlOpen = false;
        doorFrOpen = false;
        doorRlOpen = false;
        doorRrOpen = false;
        hasDoorSignal = false;
    }

    void release() {
        synchronized (carLock) {
            released = true;
            disconnectQuietly();
            lastVhalSnap = null;
            resetDoorState();
        }
    }

    private void handleInvokeThrowable(Throwable t) {
        Throwable cause = (t instanceof InvocationTargetException && t.getCause() != null) ? t.getCause() : t;
        if (cause instanceof android.os.DeadObjectException
                || (cause != null && cause.getClass().getName().contains("CarNotConnected"))) {
            binderBroken = true;
        }
    }

    private double readFloat(int propId, int areaId) {
        if (propMgr == null || getFloatProp == null || binderBroken) return Double.NaN;
        try {
            Object v = getFloatProp.invoke(propMgr, propId, areaId);
            if (v instanceof Number) {
                double d = ((Number) v).doubleValue();
                if (Double.isFinite(d)) return d;
            }
        } catch (Throwable t) {
            handleInvokeThrowable(t);
        }
        return Double.NaN;
    }

    private double readLiveCarSpeedKmh() {
        synchronized (carLock) {
            if (!connect() || getProperty == null) return Double.NaN;
            try {
                Object propertyValue = getProperty.invoke(propMgr, Float.class, PERF_VEHICLE_SPEED, 0);
                if (propertyValue == null) return Double.NaN;

                Class<?> valueClass = propertyValue.getClass();
                Object status = valueClass.getMethod("getStatus").invoke(propertyValue);
                Object timestamp = valueClass.getMethod("getTimestamp").invoke(propertyValue);
                Object rawSpeed = valueClass.getMethod("getValue").invoke(propertyValue);
                if (!(status instanceof Number) || ((Number) status).intValue() != 0
                        || !(timestamp instanceof Number) || !(rawSpeed instanceof Number)) {
                    return Double.NaN;
                }

                long timestampNs = ((Number) timestamp).longValue();
                if (timestampNs <= 0L) return Double.NaN;
                long ageNs = SystemClock.elapsedRealtimeNanos() - timestampNs;
                if (ageNs < 0L || ageNs > VHAL_SPEED_STALE_MS * 1_000_000L) return Double.NaN;
                double speedMs = ((Number) rawSpeed).doubleValue();
                if (!Double.isFinite(speedMs)) return Double.NaN;
                return speedToKmh(speedMs);
            } catch (Throwable t) {
                handleInvokeThrowable(t);
                if (binderBroken) disconnectQuietly();
                return Double.NaN;
            }
        }
    }

    private int readInt(int propId, int areaId, int def) {
        if (propMgr == null || getIntProp == null || binderBroken) return def;
        try {
            Object v = getIntProp.invoke(propMgr, propId, areaId);
            if (v instanceof Number) return ((Number) v).intValue();
        } catch (Throwable t) {
            handleInvokeThrowable(t);
        }
        return def;
    }

    private Boolean readBool(int propId, int areaId) {
        if (propMgr == null || getBoolProp == null || binderBroken) return null;
        try {
            Object v = getBoolProp.invoke(propMgr, propId, areaId);
            if (v instanceof Boolean) return (Boolean) v;
        } catch (Throwable t) {
            handleInvokeThrowable(t);
        }
        return null;
    }

    /* ───────── 二级通道：本机 ADB 只读 dumpsys car_service --hal ───────── */

    void setFastMode(boolean fast) {
        this.fastMode = fast;
        if (fast) {
            lastVhalQueryElapsedMs = 0L;
        }
    }

    private VhalSnap readVhalDump(boolean force) {
        if (released) return null;
        long nowElapsed = SystemClock.elapsedRealtime();
        long interval = fastMode ? VHAL_FAST_POLL_INTERVAL_MS : VHAL_POLL_INTERVAL_MS;
        long prevQuery = lastVhalQueryElapsedMs;
        boolean shouldQuery = force
                || prevQuery == 0L
                || (nowElapsed - prevQuery) >= interval;

        if (shouldQuery && LocalAdbShell.isConnected()) {
            // 节拍以查询发起时刻计，使 70ms dumpsys + 30ms fixedDelay 保持稳定 ~100ms (10Hz) 而不跳过 2/3 帧；
            // 且全程不持 carLock 执行阻塞 ADB I/O，彻底杜绝释放锁竞争 ANR
            lastVhalQueryElapsedMs = nowElapsed;
            String out = LocalAdbShell.execIfConnectedLowPriority(ctx, VHAL_DUMP_CMD, 2500L);
            if (released) return null;
            long afterElapsed = SystemClock.elapsedRealtime();
            if (out != null && !out.isEmpty()) {
                VhalSnap parsed = parseVhalDump(out, afterElapsed);
                if (released) return null;
                if (parsed != null) {
                    lastVhalSnap = parsed;
                } else {
                    lastVhalQueryElapsedMs = afterElapsed;
                }
            } else {
                lastVhalQueryElapsedMs = afterElapsed;
            }
        }

        if (released) return null;
        VhalSnap snap = lastVhalSnap;
        if (snap == null) return null;
        long ageMs = Math.max(0L, SystemClock.elapsedRealtime() - snap.fetchedElapsedMs);
        if (ageMs > VHAL_RETAIN_STALE_MS) {
            synchronized (carLock) {
                lastVhalSnap = null;
                resetDoorState();
            }
            return null;
        }
        return snap;
    }

    private VhalSnap parseVhalDump(String rawOut, long fetchedElapsed) {
        // 同属性多条记录按 timestamp 取最新（空调设定优先主驾区或最新事件），车门 0x16400b00 按 zone 独立保留避免多门互盖
        Map<String, String> lastLineByProp = new HashMap<String, String>();
        Map<String, Long> tsByProp = new HashMap<String, Long>();
        Map<Integer, String> doorLineByZone = new HashMap<Integer, String>();
        Map<Integer, Long> doorTsByZone = new HashMap<Integer, Long>();
        String[] lines = rawOut.split("\\r?\\n");
        for (int i = 0; i < lines.length; i++) {
            String ln = lines[i];
            if (ln == null || !ln.contains("lastEvent: Property:")) continue;
            Matcher m = PROP_ID_PATTERN.matcher(ln);
            if (!m.find()) continue;
            String propId = m.group(1).toLowerCase(java.util.Locale.US);
            long ts = extractTimestampNs(ln);
            if ("0x16400b00".equals(propId)) {
                Integer zone = extractZone(ln);
                if (zone != null) {
                    Long prevTs = doorTsByZone.get(zone);
                    if (prevTs == null || ts >= prevTs) {
                        doorTsByZone.put(zone, ts);
                        doorLineByZone.put(zone, ln);
                    }
                }
                continue;
            }
            Long prevTs = tsByProp.get(propId);
            if (prevTs == null || ts >= prevTs) {
                tsByProp.put(propId, ts);
                lastLineByProp.put(propId, ln);
            }
        }
        if (lastLineByProp.isEmpty() && doorLineByZone.isEmpty()) return null;

        double speedKmh = Double.NaN;
        double speedRaw = extractFirstDouble(lastLineByProp.get("0x11600207"), FLOAT_VALS_PATTERN);
        if (Double.isFinite(speedRaw)) speedKmh = speedToKmh(speedRaw);
        long speedTimestampNs = extractTimestampNs(lastLineByProp.get("0x11600207"));

        Integer gearSel = extractFirstInt(lastLineByProp.get("0x11400400"));
        Integer curGear = extractFirstInt(lastLineByProp.get("0x11400401"));

        // 0x11200402 按 AOSP 定义是驻车制动状态，不是脚刹状态。
        Integer parkingBrakeRaw = extractFirstInt(lastLineByProp.get("0x11200402"));
        Boolean parkingBrake = (parkingBrakeRaw == null) ? null : (parkingBrakeRaw != 0);

        // C518 实测验证：0x21414189[0] 为油门踏板开度（0~255 -> 0~100%）
        Integer accelPedalPct = null;
        int[] accelArr = extractIntArray(lastLineByProp.get("0x21414189"));
        if (accelArr != null && accelArr.length >= 1 && accelArr[0] >= 0 && accelArr[0] <= 255) {
            accelPedalPct = (int) Math.round(accelArr[0] * 100.0 / 255.0);
        }

        // C518 实测验证：0x214035c1 为刹车踏板连续开度（0~1000 -> 0~100%，过滤未踩时的 0~2 传感器底噪）
        Integer brakePedalPct = null;
        Integer brakePosRaw = extractFirstInt(lastLineByProp.get("0x214035c1"));
        Boolean brakePressed = null;
        if (brakePosRaw != null && brakePosRaw >= 0 && brakePosRaw <= 1000) {
            brakePressed = brakePosRaw > 2;
            brakePedalPct = (brakePosRaw <= 2) ? 0
                    : (int) Math.max(1L, Math.min(100L, Math.round(brakePosRaw / 10.0)));
        }

        Double hvacTemp = null;
        double hvacRaw = extractFirstDouble(lastLineByProp.get("0x15600503"), FLOAT_VALS_PATTERN);
        if (Double.isFinite(hvacRaw) && hvacRaw >= 10.0 && hvacRaw <= 40.0) {
            hvacTemp = Math.round(hvacRaw * 10.0) / 10.0;
        }

        // C518 实测验证：0x15400514 (HVAC_ACTUAL_FAN_SPEED_RPM) 为真实风量档位（0=关, 1=1档, 2=2档...），兜底 0x15400500
        Integer fanLevel = extractFirstInt(lastLineByProp.get("0x15400514"));
        if (fanLevel == null || fanLevel < 0 || fanLevel > 20) {
            fanLevel = extractFirstInt(lastLineByProp.get("0x15400500"));
        }
        if (fanLevel != null && (fanLevel < 0 || fanLevel > 20)) fanLevel = null;

        // C518 实测充电对比验证：0x214036be 为 0.1% 精度 SOC（843->852），0x294034c1 为整数 SOC（84->85）
        Double batteryPct = null;
        Integer socTenths = extractFirstInt(lastLineByProp.get("0x214036be"));
        if (socTenths != null && socTenths >= 0 && socTenths <= 1000) {
            batteryPct = socTenths / 10.0;
        } else {
            Integer socInt = extractFirstInt(lastLineByProp.get("0x294034c1"));
            if (socInt != null && socInt >= 0 && socInt <= 100) {
                batteryPct = (double) socInt;
            }
        }

        // C518 实测充电对比验证：0x214034b4 / 0x214035cf 为表显纯电续航 km（383->387）
        Integer rangeKm = extractFirstInt(lastLineByProp.get("0x214034b4"));
        if (rangeKm == null || rangeKm < 0 || rangeKm > 5000) {
            rangeKm = extractFirstInt(lastLineByProp.get("0x214035cf"));
        }
        if (rangeKm != null && (rangeKm < 0 || rangeKm > 5000)) rangeKm = null;

        // AOSP TURN_SIGNAL_STATE 为 0x11400408；值 1=右、2=左、3=双闪。
        String turnLine = lastLineByProp.get(TURN_SIGNAL_STATE_ID);
        Integer turnRaw = extractFirstInt(turnLine);
        long turnTsNs = extractTimestampNs(turnLine);

        // C518 实测验证：0x11400e10 近光灯 (0=关,1=开)，0x11400e11 远光灯 (0=关,1=开)
        Integer lowBeamRaw = extractFirstInt(lastLineByProp.get("0x11400e10"));
        Integer highBeamRaw = extractFirstInt(lastLineByProp.get("0x11400e11"));
        Boolean lowBeamOn = (lowBeamRaw == null) ? null : (lowBeamRaw == 1);
        Boolean highBeamOn = (highBeamRaw == null) ? null : (highBeamRaw == 1);

        // C518 实测验证：0x16400b00 (DOOR_POS) val=2 开 / val=1 关，遍历全部分区更新四门（忽略后备箱/机盖等非四门 zone）
        Boolean dFl, dFr, dRl, dRr;
        boolean dHas;
        synchronized (carLock) {
            for (Map.Entry<Integer, String> de : doorLineByZone.entrySet()) {
                int doorZone = de.getKey();
                if ((doorZone & (0x1 | 0x4 | 0x10 | 0x40)) == 0) continue;
                Integer doorVal = extractFirstInt(de.getValue());
                if (doorVal != null && (doorVal == 1 || doorVal == 2)) {
                    boolean isOpen = (doorVal == 2);
                    hasDoorSignal = true;
                    if ((doorZone & 0x1) != 0) doorFlOpen = isOpen;
                    if ((doorZone & 0x4) != 0) doorFrOpen = isOpen;
                    if ((doorZone & 0x10) != 0) doorRlOpen = isOpen;
                    if ((doorZone & 0x40) != 0) doorRrOpen = isOpen;
                }
            }
            dHas = hasDoorSignal;
            dFl = dHas ? doorFlOpen : null;
            dFr = dHas ? doorFrOpen : null;
            dRl = dHas ? doorRlOpen : null;
            dRr = dHas ? doorRrOpen : null;
        }

        // C518 实测四轮胎压数组 0x214134fa：[FL, FR, RL, RR]，raw * 0.01373 = bar
        Double tireFl = null, tireFr = null, tireRl = null, tireRr = null;
        int[] tireRaw = extractIntArray(lastLineByProp.get("0x214134fa"));
        if (tireRaw != null && tireRaw.length == 4) {
            tireFl = rawTireToBar(tireRaw[0]);
            tireFr = rawTireToBar(tireRaw[1]);
            tireRl = rawTireToBar(tireRaw[2]);
            tireRr = rawTireToBar(tireRaw[3]);
        }

        boolean hasAny = Double.isFinite(speedKmh)
                || gearSel != null
                || curGear != null
                || parkingBrake != null
                || brakePressed != null
                || accelPedalPct != null
                || brakePedalPct != null
                || hvacTemp != null
                || fanLevel != null
                || batteryPct != null
                || rangeKm != null
                || turnRaw != null
                || lowBeamOn != null
                || highBeamOn != null
                || dHas
                || tireFl != null || tireFr != null || tireRl != null || tireRr != null;
        if (!hasAny) return null;

        return new VhalSnap(
                fetchedElapsed, speedKmh, speedTimestampNs, gearSel, curGear,
                parkingBrake, brakePressed, accelPedalPct, brakePedalPct,
                hvacTemp, fanLevel, batteryPct, rangeKm,
                turnRaw, turnTsNs, lowBeamOn, highBeamOn,
                dFl, dFr, dRl, dRr,
                tireFl, tireFr, tireRl, tireRr
        );
    }

    private static Integer extractZone(String line) {
        if (line == null) return null;
        Matcher m = ZONE_PATTERN.matcher(line);
        if (!m.find()) return null;
        try {
            return Integer.decode(m.group(1));
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static long extractTimestampNs(String line) {
        if (line == null) return -1L;
        Matcher m = TIMESTAMP_PATTERN.matcher(line);
        if (!m.find()) return -1L;
        try {
            return Long.parseLong(m.group(1));
        } catch (Throwable ignored) {
            return -1L;
        }
    }

    private static Double rawTireToBar(int raw) {
        if (raw <= 0 || raw > 1000) return null;
        return Math.round(raw * C518_TIRE_RAW_TO_BAR * 10.0) / 10.0;
    }

    private static double extractFirstDouble(String line, Pattern p) {
        if (line == null) return Double.NaN;
        Matcher m = p.matcher(line);
        if (!m.find()) return Double.NaN;
        String body = m.group(1).trim();
        if (body.isEmpty()) return Double.NaN;
        int comma = body.indexOf(',');
        String first = (comma >= 0 ? body.substring(0, comma) : body).trim();
        try {
            double d = Double.parseDouble(first);
            return Double.isFinite(d) ? d : Double.NaN;
        } catch (Throwable ignored) {
            return Double.NaN;
        }
    }

    private static Integer extractFirstInt(String line) {
        int[] arr = extractIntArray(line);
        return (arr != null && arr.length > 0) ? arr[0] : null;
    }

    private static int[] extractIntArray(String line) {
        if (line == null) return null;
        Matcher m = INT32_VALS_PATTERN.matcher(line);
        if (!m.find()) return null;
        String body = m.group(1).trim();
        if (body.isEmpty()) return null;
        String[] parts = body.split(",");
        int[] out = new int[parts.length];
        for (int i = 0; i < parts.length; i++) {
            try {
                out[i] = Integer.parseInt(parts[i].trim());
            } catch (Throwable ignored) {
                return null;
            }
        }
        return out;
    }

    JSONObject snapshot() {
        return snapshot(false);
    }

    JSONObject snapshot(boolean forceRefresh) {
        if (released) return J.obj();
        long nowElapsed = SystemClock.elapsedRealtime();
        long t = nowElapsed / 1000L;

        // 1) 优先本机 ADB 只读 dumpsys car_service --hal 通道（避免普通 App 半残 android.car 抢占并遮蔽电量/胎压/踏板/车门）
        VhalSnap snap = readVhalDump(forceRefresh);
        if (released) return J.obj();
        if (snap != null) {
            long ageMs = Math.max(0L, SystemClock.elapsedRealtime() - snap.fetchedElapsedMs);
            long speedAgeNs = snap.speedTimestampNs > 0L
                    ? SystemClock.elapsedRealtimeNanos() - snap.speedTimestampNs : -1L;
            long speedAgeMs = speedAgeNs >= 0L ? speedAgeNs / 1_000_000L : Long.MAX_VALUE;
            Integer primaryGear = (snap.gearSelection != null) ? snap.gearSelection : snap.currentGear;
            double speedKmh = snap.speedKmh;
            boolean stale = !LocalAdbShell.isConnected() || ageMs > 30_000L;
            boolean parkedAtZero = Integer.valueOf(4).equals(primaryGear)
                    && Double.isFinite(speedKmh) && Math.abs(speedKmh) < 0.05
                    && snap.speedTimestampNs > 0L && speedAgeNs >= 0L && !stale;
            boolean speedStale = !Double.isFinite(speedKmh)
                    || stale || (speedAgeMs > VHAL_SPEED_STALE_MS && !parkedAtZero);
            if (speedStale) {
                double liveSpeedKmh = readLiveCarSpeedKmh();
                if (Double.isFinite(liveSpeedKmh)) {
                    speedKmh = liveSpeedKmh;
                    speedAgeMs = 0L;
                    speedStale = false;
                }
            }
            long turnAgeNs = SystemClock.elapsedRealtimeNanos() - snap.turnTsNs;
            boolean turnFresh = snap.turnRaw != null
                    && snap.turnRaw >= 0 && snap.turnRaw <= 3
                    && snap.turnTsNs > 0L
                    && turnAgeNs >= 0L && turnAgeNs < TURN_SIGNAL_FRESH_NS;
            Boolean turnRight = turnFresh ? ((snap.turnRaw & 1) != 0) : null;
            Boolean turnLeft = turnFresh ? ((snap.turnRaw & 2) != 0) : null;

            boolean isC518 = isC518Device();
            JSONObject o = J.obj();
            J.put(o, "source", "vhal");
            J.put(o, "stale", stale);
            J.put(o, "ageSec", (int) Math.min(86400L, ageMs / 1000L));
            J.put(o, "speed", speedStale || !Double.isFinite(speedKmh) ? null : Math.round(speedKmh));
            J.put(o, "speedStale", speedStale);
            J.put(o, "speedAgeSec", (int) Math.min(86400L, Math.max(0L, speedAgeMs / 1000L)));
            J.put(o, "gear", primaryGear == null ? "-" : (isC518 ? vhalGearText(primaryGear) : gearText(primaryGear)));
            J.put(o, "currentGear", snap.currentGear == null ? null : (isC518 ? vhalGearText(snap.currentGear) : gearText(snap.currentGear)));
            J.put(o, "parkingBrake", snap.parkingBrake);
            J.put(o, "brakePressed", snap.brakePressed);
            J.put(o, "accelPedal", snap.accelPedalPct);
            J.put(o, "brakePedal", snap.brakePedalPct);
            J.put(o, "turnLeft", turnLeft);
            J.put(o, "turnRight", turnRight);
            J.put(o, "lowBeam", snap.lowBeamOn);
            J.put(o, "highBeam", snap.highBeamOn);
            J.put(o, "battery", snap.batteryPct);
            J.put(o, "range", snap.rangeKm);
            J.put(o, "hvacTemp", snap.hvacTemp);
            J.put(o, "fanLevel", snap.fanLevel);
            J.put(o, "fuel", null);
            J.put(o, "tireUnit", "bar");
            boolean hasDoors = snap.doorFl != null;
            J.put(o, "supportsDoors", hasDoors);
            J.put(o, "supportsHvac", snap.hvacTemp != null || snap.fanLevel != null);

            JSONObject tires = J.obj();
            J.put(tires, "fl", snap.tireFlBar);
            J.put(tires, "fr", snap.tireFrBar);
            J.put(tires, "rl", snap.tireRlBar);
            J.put(tires, "rr", snap.tireRrBar);
            J.put(o, "tires", tires);
            if (hasDoors) {
                JSONObject doors = J.obj();
                J.put(doors, "fl", Boolean.TRUE.equals(snap.doorFl));
                J.put(doors, "fr", Boolean.TRUE.equals(snap.doorFr));
                J.put(doors, "rl", Boolean.TRUE.equals(snap.doorRl));
                J.put(doors, "rr", Boolean.TRUE.equals(snap.doorRr));
                J.put(o, "doors", doors);
            } else {
                J.put(o, "doors", null);
            }
            return o;
        }

        // 2) 回退标准 android.car 反射通道（未连本机 ADB 但设备开放 CarPropertyManager 权限时）
        double speed = Double.NaN;
        int gear = 0;
        Boolean brake = null;
        double battPct = Double.NaN;
        double rangeKm = Double.NaN;
        double hvac = Double.NaN;
        int fan = -1;
        double fuelPct = Double.NaN;

        synchronized (carLock) {
            boolean live = connect();
            if (live) {
                // 便捷 getter 在属性不可用时可能给默认零；车速必须同时验证属性状态和单调时间戳。
                speed = readLiveCarSpeedKmh();

                gear = readInt(GEAR_SELECTION, 0, 0);
                brake = readBool(PARKING_BRAKE_ON, 0);

                double evLevel = readFloat(EV_BATTERY_LEVEL, 0);
                double evCap = readFloat(INFO_EV_BATTERY_CAP, 0);
                if (Double.isFinite(evLevel) && Double.isFinite(evCap) && evCap > 0.0) {
                    battPct = (evLevel / evCap) * 100.0;
                }

                double rangeM = readFloat(RANGE_REMAINING, 0);
                if (Double.isFinite(rangeM) && rangeM >= 0.0) {
                    rangeKm = rangeM / 1000.0;
                }

                double fuelMl = readFloat(FUEL_LEVEL, 0);
                double fuelCap = readFloat(INFO_FUEL_CAP, 0);
                if (Double.isFinite(fuelMl) && Double.isFinite(fuelCap) && fuelCap > 0.0) {
                    fuelPct = (fuelMl / fuelCap) * 100.0;
                }

                for (int area : HVAC_AREAS) {
                    if (!Double.isFinite(hvac)) hvac = readFloat(HVAC_TEMP_SET, area);
                    if (fan < 0) fan = readInt(HVAC_FAN_SPEED, area, -1);
                    if (Double.isFinite(hvac) && fan >= 0) break;
                }
                if (binderBroken) {
                    disconnectQuietly();
                }
            }
        }

        boolean hasCarReal = Double.isFinite(speed)
                || gear != 0
                || brake != null
                || Double.isFinite(battPct)
                || Double.isFinite(rangeKm)
                || Double.isFinite(fuelPct)
                || Double.isFinite(hvac)
                || fan >= 0;

        if (hasCarReal) {
            JSONObject o = J.obj();
            J.put(o, "source", "car");
            J.put(o, "stale", false);
            J.put(o, "ageSec", 0);
            J.put(o, "speed", Double.isFinite(speed) ? Math.round(speed) : null);
            J.put(o, "speedStale", !Double.isFinite(speed));
            J.put(o, "speedAgeSec", Double.isFinite(speed) ? 0 : null);
            J.put(o, "gear", gearText(gear));
            J.put(o, "parkingBrake", brake);
            J.put(o, "battery", Double.isFinite(battPct) ? Math.max(0, Math.min(100, Math.round(battPct))) : null);
            J.put(o, "range", Double.isFinite(rangeKm) ? Math.max(0, Math.round(rangeKm)) : null);
            J.put(o, "hvacTemp", Double.isFinite(hvac) ? Math.round(hvac * 10) / 10.0 : null);
            J.put(o, "fanLevel", fan < 0 ? null : fan);
            J.put(o, "fuel", Double.isFinite(fuelPct) ? Math.max(0, Math.min(100, Math.round(fuelPct))) : null);
            J.put(o, "tireUnit", "kPa");
            J.put(o, "supportsDoors", false);
            J.put(o, "supportsHvac", Double.isFinite(hvac) || fan >= 0);

            JSONObject tires = J.obj();
            J.put(tires, "fl", null);
            J.put(tires, "fr", null);
            J.put(tires, "rl", null);
            J.put(tires, "rr", null);
            J.put(o, "tires", tires);
            J.put(o, "doors", null);
            return o;
        }

        // 3) 模拟数据兜底（无 CarService 且无实车 VHAL 时）
        speed = 46 + 26 * Math.sin(t / 13.0);
        gear = 8; // GEAR_DRIVE
        brake = Boolean.FALSE;
        battPct = 68 - (t % 3600) / 3600.0 * 6;
        rangeKm = battPct * 4.2;
        hvac = 22.5;
        fan = 3;

        JSONObject o = J.obj();
        J.put(o, "source", "sim");
        J.put(o, "stale", false);
        J.put(o, "ageSec", 0);
        J.put(o, "speed", Math.round(speed));
        J.put(o, "speedStale", false);
        J.put(o, "speedAgeSec", 0);
        J.put(o, "gear", gearText(gear));
        J.put(o, "parkingBrake", brake);
        J.put(o, "brakePressed", Boolean.FALSE);
        J.put(o, "accelPedal", (int) Math.max(5L, Math.min(45L, Math.round(speed * 0.45))));
        J.put(o, "brakePedal", 0);
        J.put(o, "battery", Math.max(0, Math.min(100, Math.round(battPct))));
        J.put(o, "range", Math.max(0, Math.round(rangeKm)));
        J.put(o, "hvacTemp", Math.round(hvac * 10) / 10.0);
        J.put(o, "fanLevel", fan);
        J.put(o, "fuel", null);
        J.put(o, "tireUnit", "bar");
        J.put(o, "supportsDoors", true);
        J.put(o, "supportsHvac", true);

        JSONObject tires = J.obj();
        J.put(tires, "fl", 2.4);
        J.put(tires, "fr", 2.4);
        J.put(tires, "rl", 2.5);
        J.put(tires, "rr", 2.5);
        J.put(o, "tires", tires);

        JSONObject doors = J.obj();
        J.put(doors, "fl", false);
        J.put(doors, "fr", false);
        J.put(doors, "rl", false);
        J.put(doors, "rr", false);
        J.put(o, "doors", doors);
        return o;
    }

    /** 标准 AOSP VehicleGear 位掩码 */
    private static String gearText(int g) {
        if ((g & 4) != 0) return "P";
        if ((g & 2) != 0) return "R";
        if ((g & 1) != 0) return "N";
        if ((g & 8) != 0) return "D";
        if ((g & 0x0010) != 0) return "1";
        if ((g & 0x0020) != 0) return "2";
        return "-";
    }

    /** C518 car_service GEAR_SELECTION / CURRENT_GEAR 实车映射（0=N, 1=R, 2=N, 4=P, 8=D, 16..512=1..6） */
    private static String vhalGearText(int g) {
        switch (g) {
            case 0: return "N";
            case 1: return "R";
            case 2: return "N";
            case 4: return "P";
            case 8: return "D";
            case 16: return "1";
            case 32: return "2";
            case 64: return "3";
            case 128: return "4";
            case 256: return "5";
            case 512: return "6";
            default: return "?(" + g + ")";
        }
    }
}
