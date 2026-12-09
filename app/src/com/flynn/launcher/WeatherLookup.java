package com.flynn.launcher;

import android.os.SystemClock;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 实时天气拉取器：基于当前网络 IP 自动查询所在城市温度与天气状况（30 分钟单调时钟缓存，后台异步不阻塞 UI）。
 */
final class WeatherLookup {
    private static final long TTL_MS = 30L * 60L * 1000L;
    private static final long FAIL_RETRY_MS = 10L * 1000L;
    private static final ExecutorService POOL = Executors.newSingleThreadExecutor(new ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "FlynnWeather");
            t.setDaemon(true);
            return t;
        }
    });

    private static volatile String cachedJson = "";
    private static volatile long cachedAt = 0L;
    private static volatile long lastFailAt = 0L;
    private static volatile long lastManualAt = 0L;
    private static final AtomicBoolean loading = new AtomicBoolean(false);

    static String snapshot() {
        long now = SystemClock.elapsedRealtime();
        if (cachedJson.isEmpty()) {
            if (lastFailAt == 0L || now - lastFailAt > FAIL_RETRY_MS) {
                triggerFetch();
            }
        } else if ((now - cachedAt > TTL_MS) && (lastFailAt == 0L || now - lastFailAt > FAIL_RETRY_MS)) {
            triggerFetch();
        }
        return cachedJson;
    }

    static String forceRefresh() {
        long now = SystemClock.elapsedRealtime();
        if (lastManualAt == 0L || now - lastManualAt > 3000L) {
            lastManualAt = now;
            lastFailAt = 0L;
            triggerFetch();
        }
        return cachedJson;
    }

    private static void triggerFetch() {
        if (!loading.compareAndSet(false, true)) return;
        POOL.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    String res = fetchOpenMeteo();
                    if (res == null || res.isEmpty()) res = fetchWttrFast();
                    if (res == null || res.isEmpty()) res = fetchWttr();
                    if (res != null && !res.isEmpty()) {
                        cachedJson = res;
                        cachedAt = SystemClock.elapsedRealtime();
                    } else {
                        lastFailAt = SystemClock.elapsedRealtime();
                    }
                } catch (Throwable ignored) {
                    lastFailAt = SystemClock.elapsedRealtime();
                } finally {
                    loading.set(false);
                }
            }
        });
    }

    private static String httpGet(String urlStr, int connectMs, int readMs, int maxBytes) {
        HttpURLConnection conn = null;
        InputStream is = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(connectMs);
            conn.setReadTimeout(readMs);
            conn.setRequestProperty("User-Agent", "curl/7.88.1");
            if (conn.getResponseCode() != 200) return null;
            is = conn.getInputStream();
            ByteArrayOutputStream bos = new ByteArrayOutputStream(2048);
            byte[] buf = new byte[4096];
            int n;
            int total = 0;
            while ((n = is.read(buf)) > 0) {
                int take = Math.min(n, maxBytes - total);
                if (take > 0) {
                    bos.write(buf, 0, take);
                    total += take;
                }
                if (total >= maxBytes) break;
            }
            return bos.toString("UTF-8");
        } catch (Throwable t) {
            return null;
        } finally {
            if (is != null) try { is.close(); } catch (Throwable ignored) {}
            if (conn != null) conn.disconnect();
        }
    }

    private static boolean validCoords(double lat, double lon) {
        return Double.isFinite(lat) && Double.isFinite(lon)
                && lat >= -90.0 && lat <= 90.0
                && lon >= -180.0 && lon <= 180.0;
    }

    /** 快速源：优先 HTTPS ipwho.is IP 定位（失败再回退 ip-api）+ Open-Meteo 实时天气与最高/最低温 */
    private static String fetchOpenMeteo() {
        try {
            double lat = Double.NaN;
            double lon = Double.NaN;
            String city = "";
            String ipRaw = httpGet("https://ipwho.is/?lang=zh-CN", 3000, 3500, 65536);
            if (ipRaw != null && !ipRaw.isEmpty()) {
                try {
                    JSONObject ip = new JSONObject(ipRaw);
                    if (ip.optBoolean("success", false)) {
                        double la = ip.optDouble("latitude", Double.NaN);
                        double lo = ip.optDouble("longitude", Double.NaN);
                        if (validCoords(la, lo)) {
                            lat = la;
                            lon = lo;
                            city = ip.optString("city", "");
                        }
                    }
                } catch (Throwable ignored) {}
            }
            if (!validCoords(lat, lon)) {
                String ipRaw2 = httpGet("http://ip-api.com/json/?lang=zh-CN", 2800, 3200, 65536);
                if (ipRaw2 != null && !ipRaw2.isEmpty()) {
                    try {
                        JSONObject ip2 = new JSONObject(ipRaw2);
                        if ("success".equals(ip2.optString("status"))) {
                            double la = ip2.optDouble("lat", Double.NaN);
                            double lo = ip2.optDouble("lon", Double.NaN);
                            if (validCoords(la, lo)) {
                                lat = la;
                                lon = lo;
                                city = ip2.optString("city", "");
                            }
                        }
                    } catch (Throwable ignored) {}
                }
            }
            if (!validCoords(lat, lon)) return null;
            String url = "https://api.open-meteo.com/v1/forecast?latitude=" + lat
                    + "&longitude=" + lon
                    + "&current_weather=true&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1";
            String wRaw = httpGet(url, 3500, 4000, 65536);
            if (wRaw == null || wRaw.isEmpty()) return null;
            JSONObject root = new JSONObject(wRaw);
            JSONObject cur = root.optJSONObject("current_weather");
            if (cur == null || !cur.has("temperature") || cur.isNull("temperature")) return null;
            double tempVal = cur.optDouble("temperature", Double.NaN);
            if (!Double.isFinite(tempVal)) return null;
            int temp = (int) Math.round(tempVal);
            int code = cur.optInt("weathercode", 2);
            int wind = (int) Math.round(cur.optDouble("windspeed", 0.0));
            JSONObject out = new JSONObject();
            out.put("temp", String.valueOf(temp));
            out.put("desc", wmoToZh(code));
            out.put("city", city);
            out.put("code", code);
            if (wind > 0) out.put("wind", String.valueOf(wind));
            JSONObject daily = root.optJSONObject("daily");
            if (daily != null) {
                JSONArray maxArr = daily.optJSONArray("temperature_2m_max");
                JSONArray minArr = daily.optJSONArray("temperature_2m_min");
                if (maxArr != null && maxArr.length() > 0 && minArr != null && minArr.length() > 0) {
                    int hi = (int) Math.round(maxArr.optDouble(0, temp));
                    int lo = (int) Math.round(minArr.optDouble(0, temp));
                    out.put("high", String.valueOf(hi));
                    out.put("low", String.valueOf(lo));
                }
            }
            return out.toString();
        } catch (Throwable t) {
            return null;
        }
    }

    /** 轻量备用源：wttr.in 单行精简格式（强制公制摄氏度） */
    private static String fetchWttrFast() {
        try {
            String raw = httpGet("https://wttr.in/?format=%25t%7C%25C&m&lang=zh-cn", 3500, 4500, 16384);
            if (raw == null) return null;
            raw = raw.trim();
            int bar = raw.indexOf('|');
            if (bar <= 0) return null;
            String tempPart = raw.substring(0, bar).trim();
            String descPart = raw.substring(bar + 1).trim();
            StringBuilder digits = new StringBuilder();
            boolean hasDigit = false;
            for (int i = 0; i < tempPart.length(); i++) {
                char c = tempPart.charAt(i);
                if (c == '-' && digits.length() == 0) digits.append(c);
                else if (c >= '0' && c <= '9') {
                    digits.append(c);
                    hasDigit = true;
                }
            }
            if (!hasDigit) return null;
            String desc = containsChinese(descPart) ? descPart : toZhWeather(descPart);
            JSONObject out = new JSONObject();
            out.put("temp", digits.toString());
            out.put("desc", desc);
            out.put("city", "");
            return out.toString();
        } catch (Throwable t) {
            return null;
        }
    }

    private static String wmoToZh(int code) {
        if (code == 0) return "晴";
        if (code == 1 || code == 2) return "多云";
        if (code == 3) return "阴";
        if (code == 45 || code == 48) return "雾";
        if (code == 51 || code == 53 || code == 55 || code == 56 || code == 57) return "小雨";
        if (code == 61 || code == 66) return "小雨";
        if (code == 63) return "中雨";
        if (code == 65 || code == 67) return "大雨";
        if (code == 71 || code == 77 || code == 85) return "小雪";
        if (code == 73) return "中雪";
        if (code == 75 || code == 86) return "大雪";
        if (code == 80 || code == 81 || code == 82) return "阵雨";
        if (code >= 95) return "雷阵雨";
        return "多云";
    }

    private static String fetchWttr() {
        try {
            // wttr.in format=j1 完整响应常超 64KB，放宽到 256KB 防止截断 JSON
            String body = httpGet("https://wttr.in/?format=j1&lang=zh-cn", 4000, 5000, 262144);
            if (body == null || body.isEmpty()) return null;
            JSONObject root = new JSONObject(body);
            JSONArray cur = root.optJSONArray("current_condition");
            if (cur == null || cur.length() == 0) return null;
            JSONObject c0 = cur.getJSONObject(0);
            String temp = c0.optString("temp_C", "").trim();
            if (temp.isEmpty()) return null;
            String desc = "";
            JSONArray zh = c0.optJSONArray("lang_zh-cn");
            if (zh != null && zh.length() > 0) desc = zh.getJSONObject(0).optString("value", "");
            if (desc.isEmpty() || !containsChinese(desc)) {
                JSONArray en = c0.optJSONArray("weatherDesc");
                String enDesc = (en != null && en.length() > 0) ? en.getJSONObject(0).optString("value", "") : desc;
                desc = toZhWeather(enDesc);
            }
            String city = "";
            JSONArray area = root.optJSONArray("nearest_area");
            if (area != null && area.length() > 0) {
                JSONArray an = area.getJSONObject(0).optJSONArray("areaName");
                if (an != null && an.length() > 0) {
                    String c = an.getJSONObject(0).optString("value", "");
                    if (containsChinese(c)) city = c;
                }
            }
            JSONObject out = new JSONObject();
            out.put("temp", temp);
            out.put("desc", desc);
            out.put("city", city);
            return out.toString();
        } catch (Throwable t) {
            return null;
        }
    }

    private static boolean containsChinese(String s) {
        if (s == null) return false;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c >= 0x4E00 && c <= 0x9FFF) return true;
        }
        return false;
    }

    private static String toZhWeather(String en) {
        if (en == null) return "多云";
        String s = en.toLowerCase(java.util.Locale.ROOT);
        if (s.contains("thunder")) return "雷阵雨";
        if (s.contains("sleet")) return "雨夹雪";
        if (s.contains("blizzard") || s.contains("heavy snow")) return "大雪";
        if (s.contains("snow")) return "雪";
        if (s.contains("heavy rain") || s.contains("torrential")) return "大雨";
        if (s.contains("moderate rain")) return "中雨";
        if (s.contains("drizzle") || s.contains("light rain") || s.contains("patchy rain")) return "小雨";
        if (s.contains("rain") || s.contains("shower")) return "阵雨";
        if (s.contains("haze") || s.contains("smoke") || s.contains("smoky") || s.contains("dust") || s.contains("sand")) return "雾霾";
        if (s.contains("fog") || s.contains("mist")) return "雾";
        if (s.contains("overcast")) return "阴";
        if (s.contains("partly cloudy")) return "多云";
        if (s.contains("cloud")) return "阴";
        if (s.contains("sunny") || s.contains("clear")) return "晴";
        if (s.contains("wind")) return "大风";
        return "多云";
    }
}
