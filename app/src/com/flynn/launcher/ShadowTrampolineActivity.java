package com.flynn.launcher;

import android.app.Activity;
import android.app.ActivityOptions;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.view.Display;

import java.util.Iterator;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Android 14+ 虚拟沙箱副屏跳板：
 * Android 14 禁止普通应用 (uid 10xxx) 通过 ActivityOptions.setLaunchDisplayId 直接跨屏启动，
 * 但允许由本机 ADB (uid 2000) 通过 `am start --display <id>` 把本跳板拉起在副屏内；
 * 跳板已在副屏上运行，校验随机 token 与目标副屏 displayId 后再显式指定同副屏拉起 BlackBox ProxyActivity，
 * 完整保留所有 Parcelable extras 且防止被第三方猜中 token 或误拉到主屏 Display 0。
 */
public final class ShadowTrampolineActivity extends Activity {

    interface LaunchFailureListener {
        void onLaunchDenied(int displayId);
    }

    private static volatile LaunchFailureListener sFailureListener;

    static void setFailureListener(LaunchFailureListener l) {
        sFailureListener = l;
    }

    private static final class PendingLaunch {
        final Intent shadow;
        final int expectedDisplayId;
        final long createdAt;

        PendingLaunch(Intent shadow, int expectedDisplayId) {
            this.shadow = shadow;
            this.expectedDisplayId = expectedDisplayId;
            this.createdAt = System.currentTimeMillis();
        }
    }

    private static final ConcurrentHashMap<String, PendingLaunch> PENDING =
            new ConcurrentHashMap<String, PendingLaunch>();

    static String stash(Intent shadow, int expectedDisplayId) {
        long now = System.currentTimeMillis();
        Iterator<Map.Entry<String, PendingLaunch>> it = PENDING.entrySet().iterator();
        while (it.hasNext()) {
            Map.Entry<String, PendingLaunch> e = it.next();
            if (e.getValue() == null || (now - e.getValue().createdAt) > 15000L) {
                it.remove();
            }
        }
        if (PENDING.size() > 16) PENDING.clear();
        String token = UUID.randomUUID().toString();
        PENDING.put(token, new PendingLaunch(shadow, expectedDisplayId));
        return token;
    }

    static void discard(String token) {
        if (token != null && !token.isEmpty()) PENDING.remove(token);
    }

    private static void notifyFailure(int displayId) {
        LaunchFailureListener l = sFailureListener;
        if (l != null && displayId > 0) {
            try { l.onLaunchDenied(displayId); } catch (Throwable ignored) {}
        }
    }

    private Display resolveCurrentDisplay() {
        try {
            if (Build.VERSION.SDK_INT >= 30) {
                Display d = getDisplay();
                if (d != null) return d;
            }
        } catch (Throwable ignored) {
        }
        try {
            return getWindowManager() != null ? getWindowManager().getDefaultDisplay() : null;
        } catch (Throwable ignored) {
            return null;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        String token = getIntent() != null ? getIntent().getStringExtra("token") : null;
        PendingLaunch pending = (token != null && !token.isEmpty()) ? PENDING.remove(token) : null;
        if (pending != null && pending.shadow != null) {
            Display d = resolveCurrentDisplay();
            int curDisplayId = d != null ? d.getDisplayId() : Display.DEFAULT_DISPLAY;
            boolean displayOk = curDisplayId != Display.DEFAULT_DISPLAY
                    && (pending.expectedDisplayId <= 0 || curDisplayId == pending.expectedDisplayId);
            if (!displayOk) {
                android.util.Log.w("EmbeddedApps",
                        "ShadowTrampoline rejected launch on display=" + curDisplayId
                                + " expected=" + pending.expectedDisplayId);
                notifyFailure(pending.expectedDisplayId);
            } else {
                try {
                    // 跳板本身已运行在目标副屏 curDisplayId 上，直接 startActivity 即可同屏继承，
                    // 切勿再显式传 opts.setLaunchDisplayId（Android 12–14 会触发 SafeActivityOptions SecurityException 导致黑屏）
                    startActivity(pending.shadow);
                } catch (Throwable t) {
                    android.util.Log.e("EmbeddedApps", "ShadowTrampoline startActivity failed", t);
                    notifyFailure(pending.expectedDisplayId);
                }
            }
        }
        finish();
        overridePendingTransition(0, 0);
    }
}
