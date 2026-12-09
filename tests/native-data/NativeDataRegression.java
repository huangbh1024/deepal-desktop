package com.flynn.launcher;

import android.car.Car;
import android.content.Context;
import android.os.Build;
import android.os.SystemClock;
import android.util.LruCache;

import org.json.JSONObject;

import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** 直接调用当前生产类；网络、CarService、时钟只在外部依赖边界受控。 */
public final class NativeDataRegression {
    private static int checks;

    private static void check(boolean value, String message) {
        checks++;
        if (!value) throw new AssertionError(message);
    }

    private static Object get(Object object, String name) throws Exception {
        Field field = object.getClass().getDeclaredField(name);
        field.setAccessible(true);
        return field.get(object);
    }

    private static void set(Object object, String name, Object value) throws Exception {
        Field field = object.getClass().getDeclaredField(name);
        field.setAccessible(true);
        field.set(object, value);
    }

    public static final class PropertyValue {
        public int status;
        public long timestamp;
        public Float value;
        public int getStatus() { return status; }
        public long getTimestamp() { return timestamp; }
        public Float getValue() { return value; }
    }

    public static class BasicProperties {
        int speedConvenienceReads;
        public float getFloatProperty(int property, int area) {
            if (property == 0x11600207) { speedConvenienceReads++; return 0f; }
            if (property == 0x11600309) return 50f;
            if (property == 0x11600106) return 100f;
            return Float.NaN;
        }
        public int getIntProperty(int property, int area) {
            if (property == 0x11400400) return 4;
            throw new IllegalArgumentException("测试属性不可用");
        }
        public boolean getBooleanProperty(int property, int area) { return false; }
    }

    public static final class Properties extends BasicProperties {
        public PropertyValue speed = new PropertyValue();
        boolean throwSpeed;
        public PropertyValue getProperty(Class<?> type, int property, int area) {
            if (throwSpeed) throw new IllegalStateException("测试车速暂不可用");
            return speed;
        }
    }

    private static JSONObject carSnapshot(BasicProperties properties) {
        Car.manager = properties;
        VehicleBridge bridge = new VehicleBridge(new Context());
        try { return bridge.snapshot(); }
        finally { bridge.release(); }
    }

    private static void staleParkedSpeed() throws Exception {
        long previousClock = SystemClock.overrideMs;
        String previousModel = Build.MODEL;
        boolean previousConnection = LocalAdbShell.connected;
        Properties properties = new Properties();
        properties.speed.status = 1;
        Car.manager = properties;
        VehicleBridge bridge = new VehicleBridge(new Context());
        Method parser = VehicleBridge.class.getDeclaredMethod("parseVhalDump", String.class, long.class);
        parser.setAccessible(true);
        String rows = "lastEvent: Property:0x11600207, zone:0x0, timestamp:%d, floatValues:[0]\n"
                + "lastEvent: Property:0x11400400, zone:0x0, timestamp:1000000000, int32Values:[4]\n";
        try {
            Build.MODEL = "C518";
            SystemClock.overrideMs = 100000L;
            LocalAdbShell.connected = true;
            set(bridge, "lastVhalSnap", parser.invoke(bridge, String.format(java.util.Locale.ROOT, rows, 1000000000L), 100000L));
            set(bridge, "lastVhalQueryElapsedMs", 100000L);
            JSONObject current = bridge.snapshot();
            check(!current.optBoolean("speedStale") && current.getDouble("speed") == 0,
                    "新鲜完整停车快照允许保留未变化的真实零速");
            LocalAdbShell.connected = false;
            current = bridge.snapshot();
            check(current.optBoolean("stale") && current.optBoolean("speedStale") && current.isNull("speed"),
                    "断连后旧P挡零速不能继续冒充实时有效速度");
            LocalAdbShell.connected = true;
            SystemClock.overrideMs = 131000L;
            set(bridge, "lastVhalQueryElapsedMs", 131000L);
            current = bridge.snapshot();
            check(current.optBoolean("stale") && current.optBoolean("speedStale") && current.isNull("speed"),
                    "持续未刷新停车快照超时后必须标记未知速度");
            for (long timestamp : new long[]{0L, 200000000000L}) {
                set(bridge, "lastVhalSnap", parser.invoke(bridge,
                        String.format(java.util.Locale.ROOT, rows, timestamp), 131000L));
                current = bridge.snapshot();
                check(current.optBoolean("speedStale") && current.isNull("speed"),
                        "缺失或未来车速时间戳不能通过停车例外冒充真实零速");
            }
        } finally {
            bridge.release();
            SystemClock.overrideMs = previousClock;
            Build.MODEL = previousModel;
            LocalAdbShell.connected = previousConnection;
        }
        System.out.println("通过：停车零速例外仍受链路、快照与真实时间戳有效性约束");
    }

    private static void localeIndependentWeather() throws Exception {
        java.util.Locale previous = java.util.Locale.getDefault();
        Method translate = WeatherLookup.class.getDeclaredMethod("toZhWeather", String.class);
        translate.setAccessible(true);
        try {
            java.util.Locale.setDefault(java.util.Locale.forLanguageTag("tr-TR"));
            check("小雨".equals(translate.invoke(null, "LIGHT RAIN")), "天气机器标识的大小写不能受系统地区影响");
            check("大风".equals(translate.invoke(null, "WIND")), "天气风力说明在不同系统语言下保持识别");
        } finally {
            java.util.Locale.setDefault(previous);
        }
        System.out.println("通过：天气标识转换不依赖系统语言");
    }

    private static void unknown(JSONObject value, String context) {
        check("car".equals(value.optString("source")), context + "仍保留其他真实车况");
        check(value.isNull("speed"), context + "不能回退成零");
        check(value.optBoolean("speedStale"), context + "必须标记车速失效");
        check(!value.isNull("battery"), context + "不丢弃有效电量");
    }

    private static void vehicle() {
        SystemClock.overrideMs = 100000L;
        LocalAdbShell.connected = false;
        Properties properties = new Properties();
        properties.speed.status = 0;
        properties.speed.timestamp = 100000L * 1000000L;
        properties.speed.value = 10f;
        JSONObject value = carSnapshot(properties);
        check(value.optLong("speed") == 36L && !value.optBoolean("speedStale"),
                "标准车型继续按米每秒乘 3.6 转换");
        Build.MODEL = "C518";
        value = carSnapshot(properties);
        check(value.optLong("speed") == 10L && !value.optBoolean("speedStale"),
                "C518 保留已验证的公里每小时单位");
        Build.MODEL = "测试设备";
        properties.speed.value = 0f;
        value = carSnapshot(properties);
        check(!value.isNull("speed") && value.optLong("speed") == 0 && !value.optBoolean("speedStale"),
                "有效的真实零速仍可展示");
        properties.speed.value = 10f;
        properties.speed.status = 1;
        unknown(carSnapshot(properties), "属性状态不可用");
        properties.speed.status = 0;
        properties.speed.timestamp = 94000L * 1000000L;
        unknown(carSnapshot(properties), "属性时间过期");
        properties.speed.timestamp = 101000L * 1000000L;
        unknown(carSnapshot(properties), "属性时间来自未来");
        properties.speed.timestamp = 0L;
        unknown(carSnapshot(properties), "属性缺失有效时间戳");
        properties.speed.timestamp = 100000L * 1000000L;
        properties.speed.value = Float.NaN;
        unknown(carSnapshot(properties), "属性值非有限数");
        properties.throwSpeed = true;
        unknown(carSnapshot(properties), "属性读取抛出异常");
        unknown(carSnapshot(new BasicProperties()), "只有返回默认零的便捷 getter");
        check(properties.speedConvenienceReads == 0, "速度不能偷偷退回缺少有效性信息的 getter");

        properties.throwSpeed = false;
        properties.speed.status = 1;
        Car.manager = properties;
        LocalAdbShell.connected = true;
        LocalAdbShell.dump = "lastEvent: Property:0x11600207, zone:0x0, timestamp:100000000000, floatValues:[NaN]\n"
                + "lastEvent: Property:0x214036be, zone:0x0, timestamp:100000000000, int32Values:[800]\n";
        VehicleBridge vhal = new VehicleBridge(new Context());
        try {
            JSONObject snap = vhal.snapshot(true);
            check("vhal".equals(snap.optString("source")), "VHAL 仍优先且仅只读");
            check(snap.isNull("speed") && snap.optBoolean("speedStale"),
                    "VHAL 缺少数值时即使时间戳新也必须失效");
        } finally {
            vhal.release();
            LocalAdbShell.connected = false;
            LocalAdbShell.dump = null;
            Car.manager = null;
        }
        System.out.println("通过：未知速度、属性状态/时间戳、真实零速与原车速单位");
    }

    @SuppressWarnings("unchecked")
    private static void lyrics() throws Exception {
        Field cacheField = LyricLookup.class.getDeclaredField("CACHE");
        cacheField.setAccessible(true);
        LruCache<String, LyricLookup.Entry> cache =
                (LruCache<String, LyricLookup.Entry>) cacheField.get(null);
        cache.put("测试前奏|测试歌手|0", new LyricLookup.Entry(Arrays.asList(
                new LyricLookup.Line(30000L, "第一句"),
                new LyricLookup.Line(35000L, "第二句")), "测试封面", false));
        LyricLookup.Slice result = LyricLookup.query("测试前奏", "测试歌手", 0L);
        check(result.cur.isEmpty() && result.prev.isEmpty() && "第一句".equals(result.next),
                "前奏当前句为空、下一句是首句");
        check("测试封面".equals(result.coverUrl), "前奏仍保留封面");
        result = LyricLookup.query("测试前奏", "测试歌手", 29749L);
        check(result.cur.isEmpty() && "第一句".equals(result.next), "首句预读窗口之前保持前奏");
        result = LyricLookup.query("测试前奏", "测试歌手", 29750L);
        check("第一句".equals(result.cur), "保留已有 250 毫秒歌词预读");
        result = LyricLookup.query("测试前奏", "测试歌手", 30000L);
        check("第一句".equals(result.cur) && result.prev.isEmpty() && "第二句".equals(result.next),
                "首句到时正确切换");
        result = LyricLookup.query("测试前奏", "测试歌手", 35000L);
        check("第二句".equals(result.cur) && "第一句".equals(result.prev) && result.next.isEmpty(),
                "末句的前后关系正确");
        System.out.println("通过：真实歌词缓存查询、前奏、首句边界与末句");
    }

    public static void main(String[] args) throws Exception {
        vehicle();
        staleParkedSpeed();
        localeIndependentWeather();
        lyrics();
        System.out.println("原生数据回归全部通过：" + checks + " 项断言");
    }
}
