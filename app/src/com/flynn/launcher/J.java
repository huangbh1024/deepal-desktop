package com.flynn.launcher;

import org.json.JSONArray;
import org.json.JSONObject;

/** 极简 JSON 输出工具（避免每个方法都拼字符串出错，且显式处理 NaN/Infinity 防止静默丢键）。 */
final class J {

    static JSONObject obj() {
        return new JSONObject();
    }

    static JSONArray arr() {
        return new JSONArray();
    }

    static JSONObject put(JSONObject o, String k, Object v) {
        try {
            if (v == null) {
                o.put(k, JSONObject.NULL);
            } else if (v instanceof Double && !Double.isFinite((Double) v)) {
                o.put(k, JSONObject.NULL);
            } else if (v instanceof Float && !Float.isFinite((Float) v)) {
                o.put(k, JSONObject.NULL);
            } else {
                o.put(k, v);
            }
        } catch (Exception ignored) {
        }
        return o;
    }

    static String str(Object o) {
        return o == null ? "null" : o.toString();
    }

    private J() {
    }
}
