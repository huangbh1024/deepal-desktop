package com.flynn.launcher;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.ActivityOptions;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Outline;
import android.graphics.Rect;
import android.graphics.SurfaceTexture;
import android.graphics.drawable.GradientDrawable;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.ViewOutlineProvider;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import top.niunaijun.blackbox.BlackBoxCore;
import top.niunaijun.blackbox.entity.pm.InstallResult;
import top.niunaijun.blackbox.fake.frameworks.BActivityManager;
import top.niunaijun.blackbox.fake.frameworks.BPackageManager;

/**
 * 免 Root 多槽位卡片内运行外部 App（支持同时在多个应用卡片中各自运行独立 App）：
 * - 每个 slotId（pane-0 / pane-1 / pane-2）拥有独立的 FrameLayout、TextureView 与 VirtualDisplay；
 * - 触控坐标按 displayWidth/width 精确映射，通过私有广播交由 FlynnApplication 自顶向下投递给
 *   Dialog / PopupWindow / Activity 对应窗口，解决弹窗无法点击与居中画面偏移；
 * - 拖拽期间隐藏原生窗格（由 WebView 占位卡片遮罩），松手后单次防抖 resize，彻底杜绝黑边与死锁。
 */
final class EmbeddedApps {
    private static final int VIRTUAL_USER_ID = 0;

    private final Activity activity;
    private final FrameLayout host;
    private volatile android.webkit.WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor(new java.util.concurrent.ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "FlynnEmbWorker");
            t.setDaemon(true);
            return t;
        }
    });
    private final ExecutorService inputWorker = Executors.newSingleThreadExecutor(new java.util.concurrent.ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "FlynnEmbInput");
            t.setDaemon(true);
            return t;
        }
    });
    private final Map<String, Slot> slots = new ConcurrentHashMap<String, Slot>();
    private final LocalTouchClient touchClient = new LocalTouchClient();
    private volatile List<Rect> touchExclusions = java.util.Collections.emptyList();
    private volatile boolean disposed;
    private volatile boolean hostResumed = true;
    private int resumeCycleId = 0;
    private Runnable pendingRecaptureTask;
    private Runnable pendingNavStopTask;
    private BroadcastReceiver shadowLaunchReceiver;

    void detachWebView() {
        web = null;
    }

    /** 同步 WebView 层与卡片重叠的交互热区（如分屏拖拽手柄、边缘拉回条、恢复按钮），命中时交给 WebView 响应 */
    void setTouchExclusions(final String rectsJson, final double viewportW, final double viewportH) {
        if (disposed) return;
        main.post(new Runnable() {
            @Override
            public void run() {
                if (disposed) return;
                if (rectsJson == null || rectsJson.isEmpty() || "[]".equals(rectsJson)
                        || viewportW <= 0 || viewportH <= 0) {
                    touchExclusions = java.util.Collections.emptyList();
                    return;
                }
                int hostW = host.getWidth();
                int hostH = host.getHeight();
                if (hostW <= 0 || hostH <= 0) {
                    android.util.DisplayMetrics dm = activity.getResources().getDisplayMetrics();
                    hostW = dm.widthPixels;
                    hostH = dm.heightPixels;
                }
                float sx = (float) (hostW / viewportW);
                float sy = (float) (hostH / viewportH);
                try {
                    org.json.JSONArray arr = new org.json.JSONArray(rectsJson);
                    List<Rect> list = new ArrayList<Rect>(arr.length());
                    for (int i = 0; i < arr.length(); i++) {
                        org.json.JSONObject o = arr.optJSONObject(i);
                        if (o == null) continue;
                        int l = Math.round((float) o.optDouble("l", 0) * sx);
                        int t = Math.round((float) o.optDouble("t", 0) * sy);
                        int r = Math.round((float) o.optDouble("r", 0) * sx);
                        int b = Math.round((float) o.optDouble("b", 0) * sy);
                        if (r > l && b > t) {
                            list.add(new Rect(l, t, r, b));
                        }
                    }
                    touchExclusions = list;
                } catch (Throwable ignored) {
                }
            }
        });
    }

    /** 命中检测：判断屏幕坐标 (x, y) 是否落在某个活跃可见（未收起/未挂起）的原生卡片槽位上且不在 WebView 排除热区内 */
    boolean hitTestInteractiveSlot(float x, float y) {
        if (disposed || slots.isEmpty()) return false;
        List<Rect> excl = touchExclusions;
        if (excl != null && !excl.isEmpty()) {
            int ix = Math.round(x);
            int iy = Math.round(y);
            for (int i = 0; i < excl.size(); i++) {
                Rect er = excl.get(i);
                if (er != null && er.contains(ix, iy)) {
                    return false;
                }
            }
        }
        for (Slot s : slots.values()) {
            if (s == null || s.pane == null || s.parked || s.suspended) continue;
            if (s.pane.getVisibility() != View.VISIBLE || s.pane.getAlpha() < 0.5f) continue;
            int w = s.pane.getWidth();
            int h = s.pane.getHeight();
            int l = w > 0 ? s.pane.getLeft() : s.left;
            int t = h > 0 ? s.pane.getTop() : s.top;
            int r = w > 0 ? s.pane.getRight() : (s.left + s.width);
            int b = h > 0 ? s.pane.getBottom() : (s.top + s.height);
            if (x >= l && x <= r && y >= t && y <= b) {
                return true;
            }
        }
        return false;
    }

    private void postWorker(Runnable task) {
        if (disposed || task == null || worker.isShutdown()) return;
        try {
            worker.execute(task);
        } catch (java.util.concurrent.RejectedExecutionException ignored) {
        }
    }

    private void postInput(Runnable task) {
        if (task == null || inputWorker.isShutdown()) return;
        try {
            inputWorker.execute(task);
        } catch (java.util.concurrent.RejectedExecutionException ignored) {
        }
    }

    private final LocalAdbShell.DisplayActiveCheck displayCheck = new LocalAdbShell.DisplayActiveCheck() {
        @Override
        public boolean isActive(int displayId) {
            if (disposed || !hostResumed || displayId <= 0) return false;
            for (Slot s : slots.values()) {
                if (s != null && s.displayId == displayId && !s.suspended && !s.parked) {
                    return true;
                }
            }
            return false;
        }
    };

    private static final class Slot {
        final String id;
        FrameLayout pane;
        TextureView texture;
        TextView statusLabel;
        TextView titleView;
        VirtualDisplay display;
        Surface surface;
        SurfaceTexture savedSurfaceTexture;
        String pkg;
        String launchMode = "auto";
        boolean freezeResize = false;
        int left, top, width, height, targetDpi;
        volatile int displayWidth, displayHeight;
        long lastResizeAt;
        Runnable pendingResizeTask;
        volatile int displayId = -1;
        volatile boolean viaAdb = false;
        volatile boolean fixedOrientation = false;
        volatile boolean firstFrameWakeSent = false;
        volatile boolean parked = false;
        volatile boolean jsHidden = false;
        volatile boolean boundsHidden = false;
        volatile boolean suspended = false;
        volatile int resumedInCycle = -1;
        volatile long launchedAt = 0L;
        volatile int emptyChecks = 0;
        volatile long lastResumeAt = 0L;
        volatile int rapidBounceCount = 0;
        volatile String targetComponent = null;
        volatile boolean recaptureAttempted = false;
        volatile int launchedTaskId = 0;
        TouchPacket activeTouch;
        boolean touchViaAdb;
        QueuedTouch pendingMove;
        volatile long failedTouchDownTime = -1L;
        long reportedTouchDownTime = -1L;

        Slot(String id) {
            this.id = id;
        }
    }

    private static final class QueuedTouch {
        TouchPacket packet;
        final boolean viaAdb;

        QueuedTouch(TouchPacket packet, boolean viaAdb) {
            this.packet = packet;
            this.viaAdb = viaAdb;
        }
    }

    private final Runnable slotHealthWatchdog = new Runnable() {
        @Override
        public void run() {
            if (disposed || !hostResumed || slots.isEmpty()) return;
            long now = System.currentTimeMillis();
            for (final Slot slot : slots.values()) {
                if (slot == null || !slot.viaAdb || slot.suspended || slot.parked) continue;
                final int did = slot.displayId;
                final String slotId = slot.id;
                final String pkg = slot.pkg;
                if (did <= 0 || pkg == null) continue;
                // 启动前 6 秒内不判空（给高德/Unity 等大型 App 充足冷启动时间）
                if (slot.launchedAt <= 0L || (now - slot.launchedAt) < 6000L) continue;
                LocalAdbShell.checkDisplayAliveAsync(activity, did, new LocalAdbShell.DisplayAliveCallback() {
                    @Override
                    public void onResult(boolean alive) {
                        if (disposed || slot.displayId != did || slot.suspended || slot.parked) return;
                        if (alive) {
                            slot.emptyChecks = 0;
                            return;
                        }
                        slot.emptyChecks++;
                        if (slot.emptyChecks >= 2) {
                            main.post(new Runnable() {
                                @Override
                                public void run() {
                                    if (disposed || slots.get(slotId) != slot || slot.displayId != did
                                            || slot.suspended || slot.parked) return;
                                    android.util.Log.w("EmbeddedApps",
                                            "Auto-closing zombie VirtualDisplay " + did + " for crashed/exited " + pkg);
                                    String label = labelOf(pkg);
                                    closeSlotInternal(slotId, false, false);
                                    report(slotId, "idle", label + " 已退出或闪退，已自动释放卡片");
                                }
                            });
                        }
                    }
                });
            }
            if (!disposed && hostResumed && !slots.isEmpty()) {
                main.postDelayed(this, 4000L);
            }
        }
    };

    private void scheduleHealthWatchdog() {
        main.removeCallbacks(slotHealthWatchdog);
        if (!disposed && hostResumed && !slots.isEmpty()) {
            main.postDelayed(slotHealthWatchdog, 5000L);
        }
    }

    EmbeddedApps(Activity a, FrameLayout h, android.webkit.WebView w) {
        activity = a;
        host = h;
        host.setMotionEventSplittingEnabled(false);
        web = w;
        if (Build.VERSION.SDK_INT >= 29) {
            ShadowTrampolineActivity.setFailureListener(new ShadowTrampolineActivity.LaunchFailureListener() {
                @Override
                public void onLaunchDenied(int displayId) {
                    handleDisplayLaunchDenied(displayId);
                }
            });
            // 后台预热本机 ADB 自连（模拟器 5555 / 车机无线调试），就绪后主动推送状态给设置页
            final Context appCtx = activity.getApplicationContext();
            Thread warmup = new Thread(new Runnable() {
                @Override
                public void run() {
                    if (!disposed) {
                        LocalAdbShell.ensureConnected(appCtx);
                        if (!disposed) notifyAdbStatus(LocalAdbShell.statusJson());
                    }
                }
            }, "FlynnAdbWarmup");
            warmup.setDaemon(true);
            warmup.start();
            shadowLaunchReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context ctx, Intent fwd) {
                    if (disposed || fwd == null) return;
                    Intent shadow = fwd.getParcelableExtra("shadow");
                    int displayId = fwd.getIntExtra("displayId", -1);
                    if (shadow == null || displayId <= 0) return;
                    // 仅允许启动属于本宿主包的代理 Activity，且目标 displayId 必须对应仍存活未挂起的槽位
                    android.content.ComponentName cmp = shadow.getComponent();
                    if (cmp == null || !activity.getPackageName().equals(cmp.getPackageName())) return;
                    boolean validSlot = false;
                    for (Slot s : slots.values()) {
                        if (s != null && s.displayId == displayId && !s.suspended) {
                            validSlot = true;
                            break;
                        }
                    }
                    if (!validSlot) return;
                    try {
                        ActivityOptions opts = ActivityOptions.makeBasic();
                        opts.setLaunchDisplayId(displayId);
                        activity.startActivity(shadow, opts.toBundle());
                    } catch (Throwable t) {
                        android.util.Log.w("EmbeddedApps", "direct shadow launch on display " + displayId + " denied, trying ADB trampoline: " + t.getMessage());
                        final Intent shadowCopy = shadow;
                        postWorker(new Runnable() {
                            @Override
                            public void run() {
                                if (disposed) return;
                                boolean ok = false;
                                try {
                                    if (LocalAdbShell.ensureConnected(appCtx)) {
                                        String token = ShadowTrampolineActivity.stash(shadowCopy, displayId);
                                        String hostPkg = activity.getPackageName();
                                        // 切勿对宿主自身调用 am compat（会触发系统 force-stop 宿主进程）；
                                        // 仅对副屏 displayId 设置忽略方向请求，并加 MULTIPLE_TASK 避免命中 MainActivity 同任务栈
                                        String cmd = "wm set-ignore-orientation-request -d " + displayId + " true 2>/dev/null; "
                                                + "am start --display " + displayId
                                                + " --windowingMode 1 -f 0x18080000"
                                                + " -n " + LocalAdbShell.shellQuote(hostPkg + "/.ShadowTrampolineActivity")
                                                + " --es token " + LocalAdbShell.shellQuote(token);
                                        String out = LocalAdbShell.exec(appCtx, cmd, 5500L);
                                        android.util.Log.i("EmbeddedApps", "shadow trampoline on display " + displayId + " -> " + (out == null ? "null" : out.trim()));
                                        ok = (out != null && !out.contains("Error:") && !out.contains("SecurityException"));
                                        if (!ok) {
                                            ShadowTrampolineActivity.discard(token);
                                        } else {
                                            Slot matched = null;
                                            for (Slot s : slots.values()) {
                                                if (s != null && s.displayId == displayId) { matched = s; break; }
                                            }
                                            if (matched != null) {
                                                int cw = matched.displayWidth > 0 ? matched.displayWidth : matched.width;
                                                int ch = matched.displayHeight > 0 ? matched.displayHeight : matched.height;
                                                // BlackBox 窗口焦点名为宿主包名而非 guest 包名，传 null 匹配任意有效 Window{ 避免误触发 6 次盲点
                                                LocalAdbShell.wakeDisplayFocusAsync(appCtx, displayId, null, cw, ch, displayCheck, true);
                                            }
                                        }
                                    }
                                } catch (Throwable e2) {
                                    android.util.Log.e("EmbeddedApps", "shadow trampoline failed", e2);
                                }
                                if (!ok) {
                                    handleDisplayLaunchDenied(displayId);
                                }
                            }
                        });
                    }
                }
            };
            IntentFilter f = new IntentFilter(activity.getPackageName() + ".ACTION_LAUNCH_SHADOW");
            String perm = FlynnApplication.internalBroadcastPermission(activity);
            try {
                if (Build.VERSION.SDK_INT >= 33) {
                    activity.registerReceiver(shadowLaunchReceiver, f, perm, null, Context.RECEIVER_NOT_EXPORTED);
                } else {
                    activity.registerReceiver(shadowLaunchReceiver, f, perm, null);
                }
            } catch (Throwable ignored) {
            }
        }
    }

    String status() {
        JSONObject j = J.obj();
        J.put(j, "state", slots.isEmpty() ? "idle" : "launched");
        J.put(j, "detail", "");
        J.put(j, "mode", "blackbox");
        J.put(j, "freeform", true);
        J.put(j, "sdk", Build.VERSION.SDK_INT);
        J.put(j, "activeCount", slots.size());
        J.put(j, "inputReady", true);
        return j.toString();
    }

    void notifyAdbStatus(final String statusJson) {
        main.post(new Runnable() {
            @Override
            public void run() {
                android.webkit.WebView w = web;
                if (w == null || disposed) return;
                w.evaluateJavascript(
                        "(function(){try{window.onAdbStatusUpdated&&window.onAdbStatusUpdated("
                                + Bridge.safeJsJson(statusJson) + ")}catch(e){}})()",
                        null);
            }
        });
    }

    private void report(final String slotId, final String state, final String message) {
        JSONObject j = J.obj();
        J.put(j, "slotId", slotId);
        J.put(j, "state", state);
        J.put(j, "detail", message);
        J.put(j, "mode", "blackbox");
        J.put(j, "freeform", true);
        J.put(j, "inputReady", true);
        final String data = Bridge.safeJsJson(j.toString());
        main.post(new Runnable() {
            @Override
            public void run() {
                android.webkit.WebView w = web;
                if (w == null || disposed) return;
                w.evaluateJavascript(
                        "(function(){try{window.onEmbeddedAppState&&window.onEmbeddedAppState("
                                + data + ")}catch(e){}})()",
                        null);
            }
        });
    }

    private String labelOf(String pkg) {
        try {
            PackageManager pm = activity.getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            CharSequence l = pm.getApplicationLabel(ai);
            if (l != null && l.length() > 0) return l.toString();
        } catch (Throwable ignored) {
        }
        return pkg;
    }

    private TextView makeBarBtn(String text, int bgColor, int textColor, float density) {
        TextView btn = new TextView(activity);
        btn.setText(text);
        btn.setTextColor(textColor);
        btn.setTextSize(13f);
        btn.setGravity(Gravity.CENTER);
        int ph = Math.round(12 * density);
        int pv = Math.round(5 * density);
        btn.setPadding(ph, pv, ph, pv);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(bgColor);
        bg.setCornerRadius(10 * density);
        btn.setBackground(bg);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
        lp.leftMargin = Math.round(6 * density);
        btn.setLayoutParams(lp);
        return btn;
    }

    void open(final String slotId, final String pkg, final double x, final double y, final double w, final double h,
              final double viewportW, final double viewportH, final String mode) {
        if (disposed || slotId == null || pkg == null) return;
        final String resolvedMode = (mode == null || mode.isEmpty()) ? "auto" : mode;
        main.post(new Runnable() {
            @Override
            public void run() {
                openOnUi(slotId, pkg, x, y, w, h, viewportW, viewportH, resolvedMode);
            }
        });
    }

    private void openOnUi(final String slotId, final String pkg, double x, double y, double w, double h,
                          double viewportW, double viewportH, String mode) {
        if (disposed) return;
        // 仅关闭同槽位或同包名的旧实例，不影响其他槽位正在运行的应用；若重开同一包名则不强杀进程避免中断音乐播放
        Slot prevSlot = slots.get(slotId);
        boolean replacingSamePkg = prevSlot != null && pkg.equals(prevSlot.pkg);
        closeSlotInternal(slotId, false, !replacingSamePkg);
        List<String> samePkgSlots = new ArrayList<String>();
        for (Slot existing : slots.values()) {
            if (pkg.equals(existing.pkg)) samePkgSlots.add(existing.id);
        }
        for (String dup : samePkgSlots) {
            closeSlotInternal(dup, true, false);
        }

        if (viewportW <= 0 || viewportH <= 0 || w < 80 || h < 80 || !Double.isFinite(x + y + w + h)) {
            report(slotId, "error", "窗格坐标无效");
            return;
        }

        int hostW = host.getWidth();
        int hostH = host.getHeight();
        if (hostW <= 0 || hostH <= 0) {
            android.util.DisplayMetrics dm = activity.getResources().getDisplayMetrics();
            hostW = dm.widthPixels;
            hostH = dm.heightPixels;
        }
        float sx = (float) (hostW / viewportW);
        float sy = (float) (hostH / viewportH);
        int left = Math.max(0, Math.round((float) x * sx));
        int top = Math.max(0, Math.round((float) y * sy));
        int pw = Math.min(hostW - left, Math.round((float) w * sx));
        int ph = Math.min(hostH - top, Math.round((float) h * sy));
        final float density = activity.getResources().getDisplayMetrics().density;
        if (pw < 80 || ph < 80) {
            report(slotId, "error", "卡片可用尺寸过小");
            return;
        }

        final Slot slot = new Slot(slotId);
        slot.pkg = pkg;
        slot.launchMode = mode;
        slot.freezeResize = isNavigationPackage(pkg);
        slot.left = left;
        slot.top = top;
        slot.width = pw;
        slot.height = ph;
        slot.targetDpi = Math.max(160, Math.min(240,
                activity.getResources().getDisplayMetrics().densityDpi - 40));
        slots.put(slotId, slot);

        slot.pane = new FrameLayout(activity);
        slot.pane.setMotionEventSplittingEnabled(false);
        slot.pane.setBackgroundColor(Color.rgb(16, 22, 36));
        // 与 WebView 中 .pane 的 --r-card (24.65px @ 1920×1080 设计稿) 精确对齐，杜绝四角露白边
        final float stageScale = Math.min(hostW / 1920f, hostH / 1080f);
        final float radiusPx = 24.65f * stageScale;
        slot.pane.setOutlineProvider(new ViewOutlineProvider() {
            @Override
            public void getOutline(View view, Outline outline) {
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), radiusPx);
            }
        });
        slot.pane.setClipToOutline(true);
        slot.pane.setElevation(0f);

        FrameLayout.LayoutParams pp = new FrameLayout.LayoutParams(pw, ph);
        pp.leftMargin = left;
        pp.topMargin = top;
        host.addView(slot.pane, pp);

        slot.texture = new TextureView(activity);
        slot.texture.setPivotX(0f);
        slot.texture.setPivotY(0f);
        slot.pane.addView(slot.texture, new FrameLayout.LayoutParams(pw, ph));

        slot.statusLabel = new TextView(activity);
        boolean preferAdbText = "adb".equals(mode)
                || ("auto".equals(mode) && (!FlynnApplication.isSandboxSupported()
                        || (Build.VERSION.SDK_INT >= 29 && LocalAdbShell.isConnected())));
        slot.statusLabel.setText((preferAdbText ? "正在通过本机 ADB 启动 " : "正在虚拟沙箱中启动 ") + labelOf(pkg) + " …");
        slot.statusLabel.setTextColor(Color.argb(200, 220, 232, 255));
        slot.statusLabel.setTextSize(14f);
        slot.statusLabel.setGravity(Gravity.CENTER);
        slot.pane.addView(slot.statusLabel, new FrameLayout.LayoutParams(-1, -1));

        final LinearLayout bar = new LinearLayout(activity);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(Math.round(14 * density), 0, Math.round(10 * density), 0);
        bar.setBackgroundColor(Color.argb(220, 18, 25, 40));
        bar.setClickable(true);
        bar.setVisibility(View.GONE);

        // 顶部居中「三个点 ···」触发按钮（与三分屏卡片统一视觉）
        final LinearLayout pillHit = new LinearLayout(activity);
        pillHit.setOrientation(LinearLayout.HORIZONTAL);
        pillHit.setGravity(Gravity.CENTER);

        final Runnable hideBarAndShowPill = new Runnable() {
            @Override
            public void run() {
                if (bar.getParent() != null) bar.setVisibility(View.GONE);
                if (pillHit.getParent() != null) pillHit.setVisibility(View.VISIBLE);
            }
        };

        TextView title = new TextView(activity);
        title.setText(labelOf(pkg));
        title.setTextColor(Color.WHITE);
        title.setTextSize(13f);
        title.setSingleLine(true);
        slot.titleView = title;
        bar.addView(title, new LinearLayout.LayoutParams(0, -2, 1));

        TextView full = makeBarBtn("全屏", Color.argb(60, 255, 255, 255), Color.WHITE, density);
        full.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                main.removeCallbacks(hideBarAndShowPill);
                String p = slot.pkg;
                // 切全屏时仅移除虚拟屏槽位，绝不 forceStop 目标进程，并先挂起其余副屏释放焦点
                closeSlotInternal(slotId, true, false);
                suspendAllSlotsOnUi(true);
                if (p != null) {
                    try {
                        Intent fi = activity.getPackageManager().getLaunchIntentForPackage(p);
                        if (fi != null) {
                            fi.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                            activity.startActivity(fi);
                        }
                    } catch (Throwable ignored) {
                    }
                }
            }
        });
        bar.addView(full);

        TextView back = makeBarBtn("返回", Color.argb(60, 255, 255, 255), Color.WHITE, density);
        back.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                sendBackToSlot(slot);
                main.removeCallbacks(hideBarAndShowPill);
                main.postDelayed(hideBarAndShowPill, 3500);
            }
        });
        bar.addView(back);

        TextView end = makeBarBtn("关闭", Color.argb(200, 220, 62, 62), Color.WHITE, density);
        end.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                main.removeCallbacks(hideBarAndShowPill);
                closeSlotInternal(slotId, true, true);
            }
        });
        bar.addView(end);
        slot.pane.addView(bar, new FrameLayout.LayoutParams(-1, Math.round(40 * density)));

        GradientDrawable pillBg = new GradientDrawable();
        pillBg.setColor(Color.argb(110, 12, 18, 32));
        pillBg.setCornerRadius(14 * density);
        pillHit.setBackground(pillBg);
        int dotSize = Math.round(5 * density);
        int dotGap = Math.round(6 * density);
        for (int di = 0; di < 3; di++) {
            View dot = new View(activity);
            GradientDrawable dbg = new GradientDrawable();
            dbg.setShape(GradientDrawable.OVAL);
            dbg.setColor(Color.argb(215, 255, 255, 255));
            dot.setBackground(dbg);
            LinearLayout.LayoutParams dlp = new LinearLayout.LayoutParams(dotSize, dotSize);
            if (di > 0) dlp.leftMargin = dotGap;
            pillHit.addView(dot, dlp);
        }
        pillHit.setOnTouchListener(new View.OnTouchListener() {
            private float downRawX;
            private int activePointerId = -1;
            private boolean draggingCard;
            private long lastMoveEval;

            @Override
            public boolean onTouch(View v, MotionEvent ev) {
                // 拖拽换位期间会主动 park 原生槽位，绝不能拦截后续 MOVE/UP/CANCEL 导致卡片永久卡死在拖拽态！
                if (!draggingCard && (slot.parked || slot.suspended)) return false;
                int act = ev.getActionMasked();
                float rx = ev.getRawX();
                float normX = host.getWidth() > 0 ? (rx / (float) host.getWidth()) : 0f;
                if (act == MotionEvent.ACTION_DOWN) {
                    activePointerId = ev.getPointerId(0);
                    downRawX = rx;
                    draggingCard = false;
                    return true;
                }
                if (act == MotionEvent.ACTION_POINTER_UP) {
                    int idx = ev.getActionIndex();
                    if (ev.getPointerId(idx) == activePointerId) {
                        int newIdx = idx == 0 ? 1 : 0;
                        if (newIdx < ev.getPointerCount()) activePointerId = ev.getPointerId(newIdx);
                    }
                    return true;
                }
                if (act == MotionEvent.ACTION_MOVE) {
                    if (!draggingCard && Math.abs(rx - downRawX) >= 18 * density) {
                        draggingCard = true;
                        main.removeCallbacks(hideBarAndShowPill);
                        bar.setVisibility(View.GONE);
                        pillHit.setVisibility(View.VISIBLE);
                        dispatchNativeDrag("start", slotId, normX);
                    } else if (draggingCard) {
                        long now = System.currentTimeMillis();
                        if (now - lastMoveEval >= 16) {
                            lastMoveEval = now;
                            dispatchNativeDrag("move", slotId, normX);
                        }
                    }
                    return true;
                }
                if (act == MotionEvent.ACTION_UP || act == MotionEvent.ACTION_CANCEL) {
                    activePointerId = -1;
                    if (draggingCard) {
                        draggingCard = false;
                        dispatchNativeDrag(act == MotionEvent.ACTION_CANCEL ? "cancel" : "end", slotId, normX);
                    } else if (act == MotionEvent.ACTION_UP) {
                        main.removeCallbacks(hideBarAndShowPill);
                        if (bar.getVisibility() == View.VISIBLE) {
                            bar.setVisibility(View.GONE);
                            pillHit.setVisibility(View.VISIBLE);
                        } else {
                            bar.setVisibility(View.VISIBLE);
                            pillHit.setVisibility(View.GONE);
                            main.postDelayed(hideBarAndShowPill, 3500);
                        }
                    }
                    return true;
                }
                return false;
            }
        });
        FrameLayout.LayoutParams phLp = new FrameLayout.LayoutParams(
                Math.round(108 * density), Math.round(36 * density), Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        phLp.topMargin = Math.round(4 * density);
        slot.pane.addView(pillHit, phLp);

        slot.texture.setOnTouchListener(new View.OnTouchListener() {
            @Override
            public boolean onTouch(View v, MotionEvent event) {
                int action = event.getActionMasked();
                if (disposed || slot.parked || slot.suspended || slot.displayId <= 0) {
                    cancelTouch(slot);
                    return true;
                }
                if (action == MotionEvent.ACTION_DOWN) {
                    cancelTouch(slot);
                    // DOWN 时固定传输路径，连接状态变化不能把同一手势拆给两个接收端。
                    slot.touchViaAdb = slot.viaAdb;
                    if (v.getParent() != null) v.getParent().requestDisallowInterceptTouchEvent(true);
                } else if (slot.activeTouch == null) {
                    return true;
                }
                if (action == MotionEvent.ACTION_CANCEL) {
                    // 父容器取消分发的快路径可能保留屏幕坐标，改用上一帧已映射的完整指针集合。
                    cancelTouch(slot);
                    return true;
                }
                float vw = v.getWidth() > 0 ? v.getWidth() : slot.width;
                float vh = v.getHeight() > 0 ? v.getHeight() : slot.height;
                float sx = vw > 0 && slot.displayWidth > 0 ? slot.displayWidth / vw : 1f;
                float sy = vh > 0 && slot.displayHeight > 0 ? slot.displayHeight / vh : 1f;
                try {
                    TouchPacket packet = TouchPacket.from(event, slot.displayId, sx, sy);
                    if (!packet.follows(slot.activeTouch)) {
                        cancelTouch(slot);
                        return true;
                    }
                    queueTouch(slot, packet, slot.touchViaAdb);
                    slot.activeTouch = packet.afterEvent();
                } catch (IllegalArgumentException error) {
                    cancelTouch(slot);
                    android.util.Log.w("FlynnTouch", "已取消不完整的触摸手势");
                }
                if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
                    if (v.getParent() != null) v.getParent().requestDisallowInterceptTouchEvent(false);
                }
                return true;
            }
        });

        slot.texture.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override
            public void onSurfaceTextureAvailable(SurfaceTexture st, int tw, int th) {
                if (slots.get(slotId) != slot || disposed) return;
                try {
                    if (slot.suspended) {
                        if (hostResumed) {
                            resumeSuspendedSlotOnUi(slot, st, resumeCycleId);
                        }
                        return;
                    }
                    if (slot.savedSurfaceTexture != null && slot.display != null) {
                        SurfaceTexture saved = slot.savedSurfaceTexture;
                        slot.savedSurfaceTexture = null;
                        if (st != saved && slot.texture != null) {
                            try {
                                slot.texture.setSurfaceTexture(saved);
                                resumeSlotInBlackBox(slot);
                                return;
                            } catch (Throwable ignored) {
                                try { saved.release(); } catch (Throwable ignored2) {}
                            }
                        } else if (st != saved) {
                            try { saved.release(); } catch (Throwable ignored) {}
                        }
                    }
                    if (slot.display != null) {
                        int bw = slot.displayWidth > 0 ? slot.displayWidth : slot.width;
                        int bh = slot.displayHeight > 0 ? slot.displayHeight : slot.height;
                        st.setDefaultBufferSize(bw, bh);
                        Surface old = slot.surface;
                        slot.surface = new Surface(st);
                        slot.display.setSurface(slot.surface);
                        if (old != null) {
                            try { old.release(); } catch (Throwable ignored) {}
                        }
                        resumeSlotInBlackBox(slot);
                        return;
                    }
                    attachDisplayAndLaunch(slot, st, true);
                } catch (Throwable error) {
                    closeSlotInternal(slotId, false, false);
                    report(slotId, "error", "虚拟卡片创建失败：" + error.getMessage());
                }
            }

            @Override
            public void onSurfaceTextureSizeChanged(SurfaceTexture s, int w, int h) {}

            @Override
            public boolean onSurfaceTextureDestroyed(SurfaceTexture s) {
                if (slots.get(slotId) == slot && slot.display != null && !slot.suspended) {
                    SurfaceTexture prev = slot.savedSurfaceTexture;
                    if (prev != null && prev != s) {
                        try { prev.release(); } catch (Throwable ignored) {}
                    }
                    slot.savedSurfaceTexture = s;
                    return false;
                }
                return true;
            }

            @Override
            public void onSurfaceTextureUpdated(SurfaceTexture s) {
                slot.emptyChecks = 0;
                if (!slot.suspended && slot.statusLabel != null && slot.statusLabel.getVisibility() == View.VISIBLE) {
                    slot.statusLabel.setVisibility(View.GONE);
                }
                // Unity / 强制横屏 3D 应用首帧窗口上屏瞬间，立即补一次精确焦点唤醒（杜绝慢机盲等超时黑屏）
                if (!slot.suspended && !slot.parked && slot.viaAdb && slot.fixedOrientation
                        && !slot.firstFrameWakeSent && slot.displayId > 0) {
                    slot.firstFrameWakeSent = true;
                    int cw = slot.displayWidth > 0 ? slot.displayWidth : slot.width;
                    int ch = slot.displayHeight > 0 ? slot.displayHeight : slot.height;
                    LocalAdbShell.wakeDisplayFocusAsync(activity, slot.displayId, slot.pkg, cw, ch, displayCheck, false);
                }
            }
        });
        report(slotId, "starting", "");
    }

    private void queueTouch(final Slot slot, TouchPacket packet, boolean viaAdb) {
        final QueuedTouch queued;
        synchronized (slot) {
            if (packet.maskedAction() == MotionEvent.ACTION_MOVE && slot.pendingMove != null) {
                slot.pendingMove.packet = packet;
                return;
            }
            queued = new QueuedTouch(packet, viaAdb);
            // 仅在两个离散动作之间合并 MOVE，指针增减和结束动作均按 FIFO 保留。
            slot.pendingMove = packet.maskedAction() == MotionEvent.ACTION_MOVE ? queued : null;
        }
        postInput(new Runnable() {
            @Override
            public void run() {
                TouchPacket current;
                synchronized (slot) {
                    current = queued.packet;
                    if (slot.pendingMove == queued) slot.pendingMove = null;
                }
                if (slot.failedTouchDownTime == current.downTime) return;
                if (queued.viaAdb) {
                    if (!touchClient.send(activity.getApplicationContext(), current)) {
                        slot.failedTouchDownTime = current.downTime;
                        if (slot.reportedTouchDownTime != current.downTime) {
                            slot.reportedTouchDownTime = current.downTime;
                            main.post(new Runnable() {
                                @Override
                                public void run() {
                                    if (!disposed && slots.get(slot.id) == slot) {
                                        android.widget.Toast.makeText(activity, "多点触控连接失败，请重新按下重试",
                                                android.widget.Toast.LENGTH_SHORT).show();
                                    }
                                }
                            });
                        }
                    }
                } else {
                    Intent intent = new Intent(FlynnApplication.ACTION_VIRTUAL_INPUT);
                    intent.setPackage(activity.getPackageName());
                    intent.putExtra("type", "touch");
                    current.putInto(intent);
                    activity.sendBroadcast(intent, FlynnApplication.internalBroadcastPermission(activity));
                }
            }
        });
    }

    private void cancelTouch(Slot slot) {
        if (slot == null || slot.activeTouch == null) return;
        TouchPacket previous = slot.activeTouch;
        slot.activeTouch = null;
        queueTouch(slot, previous.cancel(), slot.touchViaAdb);
        if (slot.texture != null && slot.texture.getParent() != null) {
            slot.texture.getParent().requestDisallowInterceptTouchEvent(false);
        }
    }

    void cancelAllTouches() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post(new Runnable() {
                @Override
                public void run() { cancelAllTouches(); }
            });
            return;
        }
        for (Slot slot : slots.values()) cancelTouch(slot);
    }

    // 256 为受 SDK 版本保护的隐藏副屏生命周期标志，保留移除副屏时销毁其内容的既有行为。
    @SuppressLint("WrongConstant")
    private void attachDisplayAndLaunch(Slot slot, SurfaceTexture st, boolean isInitialLaunch) {
        if (slot == null || st == null || disposed) return;
        slot.suspended = false;
        slot.firstFrameWakeSent = false;
        int w = Math.max(80, slot.width);
        int h = Math.max(80, slot.height);
        st.setDefaultBufferSize(w, h);
        Surface oldSurface = slot.surface;
        slot.surface = new Surface(st);
        if (oldSurface != null) {
            try { oldSurface.release(); } catch (Throwable ignored) {}
        }
        DisplayManager dm = (DisplayManager) activity.getSystemService(Activity.DISPLAY_SERVICE);
        int flags = DisplayManager.VIRTUAL_DISPLAY_FLAG_PUBLIC
                | DisplayManager.VIRTUAL_DISPLAY_FLAG_OWN_CONTENT_ONLY;
        if (Build.VERSION.SDK_INT >= 29) {
            flags |= 256; /* VIRTUAL_DISPLAY_FLAG_DESTROY_CONTENT_ON_REMOVAL */
        }
        slot.display = dm.createVirtualDisplay("FlynnCard_" + slot.id,
                w, h, slot.targetDpi, slot.surface, flags);
        if (slot.display == null) throw new IllegalStateException("createVirtualDisplay returned null");
        slot.displayWidth = w;
        slot.displayHeight = h;
        slot.lastResizeAt = System.currentTimeMillis();
        if (slot.texture != null) {
            FrameLayout.LayoutParams tp = (FrameLayout.LayoutParams) slot.texture.getLayoutParams();
            if (tp != null && (tp.width != w || tp.height != h)) {
                tp.width = w;
                tp.height = h;
                slot.texture.setLayoutParams(tp);
            }
            slot.texture.setPivotX(0f);
            slot.texture.setPivotY(0f);
            slot.texture.setScaleX(1f);
            slot.texture.setScaleY(1f);
            slot.texture.setTranslationX(0f);
            slot.texture.setTranslationY(0f);
        }
        final int newId = slot.display.getDisplay().getDisplayId();
        slot.displayId = newId;
        launchInBlackBox(slot, newId, isInitialLaunch);
    }

    /** 跳转系统设置/通知权限/相册/全屏应用前，立即释放副屏 VirtualDisplay（不杀后台音乐进程），确保主屏 100% 独占焦点绝不死锁 */
    void suspendForExternalActivity() {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            suspendAllSlotsOnUi(true);
        } else {
            main.post(new Runnable() {
                @Override
                public void run() {
                    suspendAllSlotsOnUi(true);
                }
            });
        }
    }

    void restoreAfterExternalLaunchFailure() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post(new Runnable() { @Override public void run() { restoreAfterExternalLaunchFailure(); } });
            return;
        }
        if (disposed || !hostResumed || activity.isFinishing() || activity.isDestroyed()) return;
        onHostResume();
    }

    private void cancelHostStopTasks() {
        if (pendingRecaptureTask != null) {
            main.removeCallbacks(pendingRecaptureTask);
            pendingRecaptureTask = null;
        }
        if (pendingNavStopTask != null) {
            main.removeCallbacks(pendingNavStopTask);
            pendingNavStopTask = null;
        }
    }

    void onHostStop() {
        hostResumed = false;
        main.removeCallbacks(slotHealthWatchdog);
        cancelHostStopTasks();
        // 检测是否刚在卡片里启动的 App（如百度地图 WelcomeScreen -> MapsActivity）逃逸跳到了主屏 Display 0，若是则用 shell 权限自动抓回卡片！
        long now = System.currentTimeMillis();
        final List<Slot> candidates = new ArrayList<Slot>();
        for (Slot s : slots.values()) {
            if (s != null && s.viaAdb && !s.suspended && !s.parked && !s.recaptureAttempted
                    && s.pkg != null && s.launchedAt > 0L && (now - s.launchedAt) < 15000L) {
                candidates.add(s);
            }
        }
        if (!candidates.isEmpty()) {
            pendingRecaptureTask = new Runnable() {
                @Override
                public void run() {
                    pendingRecaptureTask = null;
                    if (disposed || hostResumed) return;
                    postWorker(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                if (disposed || hostResumed) return;
                                String topD0 = LocalAdbShell.findTopActivityOnDisplay0(activity);
                                if (topD0 == null || topD0.isEmpty()) return;
                                // 同包名不等于同实例：原车导航桌面与卡片内导航同包，仅当 task 与卡片启动的一致才视为逃逸；
                                // task id 查询失败时宁可放弃抓回，也不把原车导航桌面误抓进卡片（双实例争抢 HUD feed 致卡死）
                                int topTask = LocalAdbShell.findTopTaskIdOnDisplay(activity, 0);
                                for (int i = 0; i < candidates.size(); i++) {
                                    Slot cap = candidates.get(i);
                                    String capPkg = cap.pkg;
                                    if (capPkg != null && topD0.startsWith(capPkg + "/") && slots.get(cap.id) == cap
                                            && cap.launchedTaskId > 0 && topTask == cap.launchedTaskId) {
                                        cap.recaptureAttempted = true;
                                        android.util.Log.i("EmbeddedApps", "Recapturing escaped Display 0 activity into card: " + topD0);
                                        cap.targetComponent = topD0;
                                        cap.rapidBounceCount = 0;
                                        LocalAdbShell.bringHostToFront(activity, activity.getPackageName() + "/.MainActivity");
                                        break;
                                    }
                                }
                            } catch (Throwable ignored) {
                            }
                        }
                    });
                }
            };
            main.postDelayed(pendingRecaptureTask, 380L);
        }
        // 用户已授权：退后台时 force-stop 卡片内导航，释放 HUD 通道，避免残留进程持 feed 致卡死
        final List<String> navPkgs = new ArrayList<>();
        for (Slot s : slots.values()) {
            if (s != null && s.viaAdb && !s.suspended && isNavPackage(s.pkg)) navPkgs.add(s.pkg);
        }
        if (!navPkgs.isEmpty()) {
            pendingNavStopTask = new Runnable() {
                @Override
                public void run() {
                    pendingNavStopTask = null;
                    if (disposed || hostResumed) return;
                    postWorker(new Runnable() {
                        @Override
                        public void run() {
                            if (disposed || hostResumed) return;
                            // 查询 Display 0 前台失败（topD0==null，如 ADB 瞬断或窗口切换间隙）时宁可跳过，绝不盲目重连强杀正在前台引导的原车导航
                            String topD0 = LocalAdbShell.findTopActivityOnDisplay0(activity);
                            if (topD0 == null || topD0.isEmpty()) return;
                            for (int i = 0; i < navPkgs.size(); i++) {
                                String navPkg = navPkgs.get(i);
                                if (topD0.startsWith(navPkg + "/")) continue;
                                LocalAdbShell.forceStop(activity, navPkg);
                            }
                        }
                    });
                }
            };
            // 等原车导航完成前台切换再判定，避免其冷启动升顶前被误杀致 HUD 断喂；用可取消延迟调度替代阻塞 worker sleep
            main.postDelayed(pendingNavStopTask, 1500L);
        }
        if (Looper.myLooper() == Looper.getMainLooper()) {
            suspendAllSlotsOnUi(false);
        } else {
            main.post(new Runnable() {
                @Override
                public void run() {
                    suspendAllSlotsOnUi(false);
                }
            });
        }
    }

    private static boolean isNavPackage(String pkg) {
        return isNavigationPackage(pkg);
    }

    private void suspendAllSlotsOnUi(boolean intentional) {
        if (disposed || slots.isEmpty()) return;
        long now = System.currentTimeMillis();
        for (Slot slot : slots.values()) {
            if (slot == null || slot.suspended) continue;
            cancelTouch(slot);
            slot.suspended = true;
            // 主动切去设置/选图/全屏等不计入异常弹跳；仅被动被挤到后台且距启动/恢复 < 10s 才累计熔断次数
            if (!intentional) {
                long refAt = slot.lastResumeAt > 0L ? slot.lastResumeAt : slot.launchedAt;
                if (refAt > 0L && (now - refAt) < 10_000L) {
                    slot.rapidBounceCount++;
                } else {
                    slot.rapidBounceCount = 0;
                }
            }
            if (slot.pendingResizeTask != null) {
                main.removeCallbacks(slot.pendingResizeTask);
                slot.pendingResizeTask = null;
            }
            VirtualDisplay oldDisplay = slot.display;
            Surface oldSurface = slot.surface;
            SurfaceTexture oldSavedSt = slot.savedSurfaceTexture;
            slot.display = null;
            slot.surface = null;
            slot.savedSurfaceTexture = null;
            slot.displayId = -1;
            if (slot.statusLabel != null && slot.pkg != null) {
                slot.statusLabel.setText("正在恢复 " + labelOf(slot.pkg) + " …");
                slot.statusLabel.setVisibility(View.VISIBLE);
            }
            if (oldDisplay != null) {
                try { oldDisplay.release(); } catch (Throwable ignored) {}
            }
            if (oldSurface != null) {
                try { oldSurface.release(); } catch (Throwable ignored) {}
            }
            if (oldSavedSt != null && (slot.texture == null || slot.texture.getSurfaceTexture() != oldSavedSt)) {
                try { oldSavedSt.release(); } catch (Throwable ignored) {}
            }
        }
    }

    private void resumeSuspendedSlotOnUi(Slot slot, SurfaceTexture st, int cycleId) {
        if (disposed || slot == null || !slot.suspended) return;
        if (slot.rapidBounceCount >= 2) {
            String label = labelOf(slot.pkg);
            closeSlotInternal(slot.id, false, false);
            report(slot.id, "idle", label + " 闪退或自动跳全屏，已停止重复拉起");
            return;
        }
        slot.lastResumeAt = System.currentTimeMillis();
        slot.resumedInCycle = cycleId;
        if (st == null && slot.texture != null && slot.texture.isAvailable()) {
            st = slot.texture.getSurfaceTexture();
        }
        if (st != null) {
            try {
                attachDisplayAndLaunch(slot, st, false);
            } catch (Throwable error) {
                closeSlotInternal(slot.id, false, false);
                report(slot.id, "error", "恢复卡片失败：" + error.getMessage());
            }
        }
    }

    /** 宿主 Activity 从相册/设置/其它全屏页返回后，自动恢复所有挂起或运行中虚拟屏应用的渲染 */
    void onHostResume() {
        hostResumed = true;
        cancelHostStopTasks();
        final int cycle = ++resumeCycleId;
        if (disposed || slots.isEmpty()) return;
        main.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (disposed || !hostResumed || cycle != resumeCycleId || slots.isEmpty()) return;
                for (Slot slot : new ArrayList<Slot>(slots.values())) {
                    if (slot == null || slot.pkg == null || slots.get(slot.id) != slot) continue;
                    if (slot.suspended) {
                        resumeSuspendedSlotOnUi(slot, null, cycle);
                        continue;
                    }
                    // 已在本次 resume 周期由 onSurfaceTextureAvailable 完成重建与启动，避免重复 am start + 双重唤醒
                    if (slot.resumedInCycle == cycle) continue;
                    if (slot.display == null || slot.displayId <= 0) continue;
                    if (slot.surface == null && slot.texture != null && slot.texture.isAvailable()) {
                        SurfaceTexture st = slot.texture.getSurfaceTexture();
                        if (st != null) {
                            try {
                                int bw = slot.displayWidth > 0 ? slot.displayWidth : slot.width;
                                int bh = slot.displayHeight > 0 ? slot.displayHeight : slot.height;
                                st.setDefaultBufferSize(bw, bh);
                                slot.surface = new Surface(st);
                                slot.display.setSurface(slot.surface);
                            } catch (Throwable ignored) {
                            }
                        }
                    }
                    resumeSlotInBlackBox(slot);
                }
                scheduleHealthWatchdog();
            }
        }, 220L);
    }

    private boolean isFixedLandscapeOrUnresizeable(String pkg) {
        try {
            Intent li = activity.getPackageManager().getLaunchIntentForPackage(pkg);
            if (li == null) return false;
            if (li.getComponent() != null) {
                String cls = li.getComponent().getClassName();
                if (cls != null) {
                    String lower = cls.toLowerCase(java.util.Locale.US);
                    if (lower.contains("unity") || lower.contains("gameactivity") || lower.contains("nativeactivity")) {
                        return true;
                    }
                }
            }
            if (pkg != null && pkg.toLowerCase(java.util.Locale.US).contains("taskpanel")) {
                return true;
            }
            // 直接探测原生库目录，精准识别任意包名/壳 Activity 的 Unity / Unreal / Godot 3D 应用（如自研 SR）
            try {
                ApplicationInfo ai = activity.getPackageManager().getApplicationInfo(pkg, 0);
                if (ai != null && ai.nativeLibraryDir != null) {
                    java.io.File libDir = new java.io.File(ai.nativeLibraryDir);
                    if (new java.io.File(libDir, "libunity.so").exists()
                            || new java.io.File(libDir, "libil2cpp.so").exists()
                            || new java.io.File(libDir, "libUE4.so").exists()
                            || new java.io.File(libDir, "libUnreal.so").exists()
                            || new java.io.File(libDir, "libgodot_android.so").exists()) {
                        return true;
                    }
                }
            } catch (Throwable ignored) {}
            android.content.pm.ResolveInfo ri = activity.getPackageManager().resolveActivity(li, 0);
            if (ri == null || ri.activityInfo == null) return false;
            int ori = ri.activityInfo.screenOrientation;
            return ori == android.content.pm.ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE
                    || ori == android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                    || ori == android.content.pm.ActivityInfo.SCREEN_ORIENTATION_REVERSE_LANDSCAPE
                    || ori == android.content.pm.ActivityInfo.SCREEN_ORIENTATION_USER_LANDSCAPE;
        } catch (Throwable ignored) {}
        return false;
    }

    private String resolveComponent(String pkg) {
        try {
            Intent li = activity.getPackageManager().getLaunchIntentForPackage(pkg);
            if (li != null && li.getComponent() != null) {
                return li.getComponent().flattenToShortString();
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private void resumeSlotInBlackBox(final Slot slot) {
        if (slot == null || slot.pkg == null || slot.displayId <= 0) return;
        final String pkg = slot.pkg;
        final int targetDisplayId = slot.displayId;
        postWorker(new Runnable() {
            @Override
            public void run() {
                if (disposed || slot.displayId != targetDisplayId) return;
                if (slot.viaAdb) {
                    String cmp = (slot.targetComponent != null && !slot.targetComponent.isEmpty())
                            ? slot.targetComponent
                            : resolveComponent(pkg);
                    if (cmp != null) {
                        int cw = slot.displayWidth > 0 ? slot.displayWidth : slot.width;
                        int ch = slot.displayHeight > 0 ? slot.displayHeight : slot.height;
                        LocalAdbShell.resumeActivityOnDisplay(activity, targetDisplayId, pkg, cmp,
                                slot.fixedOrientation, cw, ch, displayCheck);
                    }
                    return;
                }
                if (!FlynnApplication.isSandboxSupported()) return;
                try {
                    Intent launch = BPackageManager.get().getLaunchIntentForPackage(pkg, VIRTUAL_USER_ID);
                    if (launch == null) return;
                    launch.putExtra("_flynn_display_id", targetDisplayId);
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                            | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                            | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                    BActivityManager.get().startActivity(launch, VIRTUAL_USER_ID);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private void updateSlotBadge(final Slot slot, final String badge) {
        main.post(new Runnable() {
            @Override
            public void run() {
                if (!disposed && slot != null && slot.titleView != null && slot.pkg != null) {
                    slot.titleView.setText(labelOf(slot.pkg) + " [" + badge + "]");
                }
            }
        });
    }

    private boolean isSlotStillCurrent(Slot slot, String slotId, int targetDisplayId) {
        return !disposed && slot != null && slots.get(slotId) == slot
                && slot.displayId == targetDisplayId && !slot.suspended;
    }

    private void launchInBlackBox(final Slot slot, final int targetDisplayId, final boolean isInitialLaunch) {
        final String pkg = slot.pkg;
        final String slotId = slot.id;
        final String mode = slot.launchMode != null ? slot.launchMode : "auto";
        postWorker(new Runnable() {
            @Override
            public void run() {
                if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                if ("adb".equals(mode) && Build.VERSION.SDK_INT < 29) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                            closeSlotInternal(slotId, false, false);
                            report(slotId, "error", "Android 9 及以下系统不支持本机 ADB 副屏模式，请切回「智能自动」或「沙箱分身」");
                        }
                    });
                    return;
                }
                boolean tryAdb = ("adb".equals(mode) || "auto".equals(mode)) && Build.VERSION.SDK_INT >= 29;
                if (tryAdb) {
                    String cmp = (slot.targetComponent != null && !slot.targetComponent.isEmpty())
                            ? slot.targetComponent
                            : resolveComponent(pkg);
                    boolean isRecapture = (slot.targetComponent != null && !slot.targetComponent.isEmpty());
                    boolean fixedOri = isFixedLandscapeOrUnresizeable(pkg);
                    int cw = slot.displayWidth > 0 ? slot.displayWidth : slot.width;
                    int ch = slot.displayHeight > 0 ? slot.displayHeight : slot.height;
                    // 提前置 viaAdb，确保 7.5s 启动窗口内关闭卡片也能正确 forceStop 真实进程；启动失败再复位
                    slot.viaAdb = true;
                    // 抓回逃逸主界面时不加 -S（保留已初始化状态）；仅对强制横屏/3D 应用首次冷启动加 -S 令 compat 生效
                    boolean launched = cmp != null && LocalAdbShell.startActivityOnDisplay(activity, targetDisplayId, pkg, cmp,
                            !isRecapture && isInitialLaunch && fixedOri, fixedOri, cw, ch, displayCheck);
                    if (!launched) slot.viaAdb = false;
                    if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                    if (launched) {
                        slot.viaAdb = true;
                        postInput(new Runnable() {
                            @Override
                            public void run() {
                                if (!disposed) touchClient.prepare(activity.getApplicationContext());
                            }
                        });
                        slot.fixedOrientation = fixedOri;
                        slot.launchedAt = System.currentTimeMillis();
                        slot.emptyChecks = 0;
                        final int taskDisplayId = targetDisplayId;
                        final long[] probeDelays = new long[]{250L, 700L, 1500L};
                        for (int pi = 0; pi < probeDelays.length; pi++) {
                            main.postDelayed(new Runnable() {
                                @Override
                                public void run() {
                                    if (!isSlotStillCurrent(slot, slotId, taskDisplayId) || slot.launchedTaskId > 0) return;
                                    postWorker(new Runnable() {
                                        @Override
                                        public void run() {
                                            if (disposed || slots.get(slotId) != slot || slot.launchedTaskId > 0) return;
                                            int tid = LocalAdbShell.findTopTaskIdOnDisplay(activity, taskDisplayId);
                                            if (tid > 0) slot.launchedTaskId = tid;
                                        }
                                    });
                                }
                            }, probeDelays[pi]);
                        }
                        updateSlotBadge(slot, "ADB");
                        report(slotId, "launched", "");
                        main.post(new Runnable() {
                            @Override
                            public void run() {
                                if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                                scheduleHealthWatchdog();
                            }
                        });
                        main.postDelayed(new Runnable() {
                            @Override
                            public void run() {
                                if (isSlotStillCurrent(slot, slotId, targetDisplayId)
                                        && slot.statusLabel != null
                                        && slot.statusLabel.getVisibility() == View.VISIBLE) {
                                    slot.statusLabel.setText(labelOf(pkg) + " 未响应或已闪退\n点顶部 ··· 可关闭重试");
                                }
                            }
                        }, 7000L);
                        return;
                    }
                    if ("adb".equals(mode)) {
                        final String authSt = LocalAdbShell.getAuthState();
                        final String reason = "auth_failed".equals(authSt)
                                ? "车机 ADB 密码验证失败，请在「设置 → 本机 ADB 密码」中核对"
                                : ("need_password".equals(authSt)
                                        ? "车机需要 ADB 密码，请在「设置 → 本机 ADB 密码」中填写（梧桐默认 adb36987）"
                                        : "本机 ADB 未连接，请先在车机开启「无线调试」或「OTG-ADB」");
                        main.post(new Runnable() {
                            @Override
                            public void run() {
                                if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                                closeSlotInternal(slotId, false, false);
                                report(slotId, "error", reason);
                            }
                        });
                        return;
                    }
                }
                if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                // Android 14+ 无本机 ADB 时无法绕过非受信 VirtualDisplay 限制，先预判快速降级，避免先克隆百 MB 大包再必然失败
                if (!FlynnApplication.isSandboxSupported()
                        || (Build.VERSION.SDK_INT >= 34 && !LocalAdbShell.isConnected())) {
                    final String authSt = LocalAdbShell.getAuthState();
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                            closeSlotInternal(slotId, false, false);
                            if ("sandbox".equals(mode)) {
                                report(slotId, "error", "Android " + Build.VERSION.SDK_INT + " 系统不支持沙箱虚拟屏，请切换为「智能自动」或「本机 ADB」");
                            } else {
                                suspendAllSlotsOnUi(true);
                                String fbMsg = "auth_failed".equals(authSt)
                                        ? "车机 ADB 密码验证失败，已降级全屏打开 " + labelOf(pkg) + "（请在设置核对密码）"
                                        : ("need_password".equals(authSt)
                                                ? "车机需要 ADB 密码，已降级全屏打开 " + labelOf(pkg)
                                                : "本机 ADB 未连接，已自动降级为系统全屏打开 " + labelOf(pkg));
                                report(slotId, "fallback", fbMsg);
                                if (pkg != null && !pkg.isEmpty()) {
                                    launchFallbackWindow(pkg, null);
                                }
                            }
                        }
                    });
                    return;
                }
                main.post(new Runnable() {
                    @Override
                    public void run() {
                        if (isSlotStillCurrent(slot, slotId, targetDisplayId) && slot.statusLabel != null) {
                            slot.statusLabel.setText("正在虚拟沙箱中启动 " + labelOf(pkg) + " …");
                        }
                    }
                });
                updateSlotBadge(slot, "沙箱");
                try {
                    BlackBoxCore core = BlackBoxCore.get();
                    if (!core.isInstalled(pkg, VIRTUAL_USER_ID)) {
                        main.post(new Runnable() {
                            @Override
                            public void run() {
                                if (isSlotStillCurrent(slot, slotId, targetDisplayId) && slot.statusLabel != null) {
                                    slot.statusLabel.setText("首次导入沙箱：" + labelOf(pkg) + " …");
                                }
                            }
                        });
                        InstallResult res = core.installPackageAsUser(pkg, VIRTUAL_USER_ID);
                        if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                        if (res == null || !res.success) {
                            final String msg = res != null && res.msg != null ? res.msg : "沙箱导入失败";
                            main.post(new Runnable() {
                                @Override
                                public void run() {
                                    if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                                    closeSlotInternal(slotId, false, false);
                                    report(slotId, "error", "导入失败：" + msg);
                                }
                            });
                            return;
                        }
                    }
                    if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                    Intent launch = BPackageManager.get().getLaunchIntentForPackage(pkg, VIRTUAL_USER_ID);
                    if (launch == null) {
                        main.post(new Runnable() {
                            @Override
                            public void run() {
                                if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                                closeSlotInternal(slotId, false, false);
                                report(slotId, "error", "沙箱中未找到启动入口");
                            }
                        });
                        return;
                    }
                    launch.putExtra("_flynn_display_id", targetDisplayId);
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    BActivityManager.get().startActivity(launch, VIRTUAL_USER_ID);
                    if (isSlotStillCurrent(slot, slotId, targetDisplayId)) {
                        report(slotId, "launched", "");
                    }
                } catch (final Throwable t) {
                    main.post(new Runnable() {
                        @Override
                        public void run() {
                            if (!isSlotStillCurrent(slot, slotId, targetDisplayId)) return;
                            closeSlotInternal(slotId, false, false);
                            report(slotId, "error", "沙箱启动异常：" + t.getMessage());
                        }
                    });
                }
            }
        });
    }

    private void dispatchNativeDrag(final String phase, final String slotId, final float normX) {
        android.webkit.WebView w = web;
        if (w == null || disposed) return;
        w.evaluateJavascript(
                "(function(){try{window.onNativeCardDrag&&window.onNativeCardDrag("
                        + Bridge.jsString(phase) + "," + Bridge.jsString(slotId) + "," + normX + ")}catch(e){}})()",
                null);
    }

    private void sendBackToSlot(final Slot slot) {
        if (slot == null || slot.displayId <= 0) return;
        cancelTouch(slot);
        if (slot.viaAdb) {
            final int id = slot.displayId;
            postInput(new Runnable() {
                @Override
                public void run() {
                    LocalAdbShell.injectBack(activity, id);
                }
            });
            return;
        }
        Intent i = new Intent(FlynnApplication.ACTION_VIRTUAL_INPUT);
        i.setPackage(activity.getPackageName());
        i.putExtra("displayId", slot.displayId);
        i.putExtra("type", "back");
        activity.sendBroadcast(i, FlynnApplication.internalBroadcastPermission(activity));
    }

    void updateBounds(final String slotId, final double x, final double y, final double w, final double h,
                      final double viewportW, final double viewportH) {
        main.post(new Runnable() {
            @Override
            public void run() {
                final Slot slot = slots.get(slotId);
                if (disposed || slot == null || slot.pane == null || slot.texture == null) return;
                if (viewportW <= 0 || viewportH <= 0) return;
                if (w < 60 || h < 60 || x + w <= 0 || x >= viewportW) {
                    slot.boundsHidden = true;
                    applySlotParkState(slot, true);
                    return;
                }
                int hostW = host.getWidth();
                int hostH = host.getHeight();
                if (hostW <= 0 || hostH <= 0) {
                    android.util.DisplayMetrics dm = activity.getResources().getDisplayMetrics();
                    hostW = dm.widthPixels;
                    hostH = dm.heightPixels;
                }
                float sx = (float) (hostW / viewportW);
                float sy = (float) (hostH / viewportH);
                int left = Math.max(0, Math.round((float) x * sx));
                int top = Math.max(0, Math.round((float) y * sy));
                int right = Math.min(hostW, Math.round((float) (x + w) * sx));
                int bottom = Math.min(hostH, Math.round((float) (y + h) * sy));
                int pw = right - left;
                int ph = bottom - top;
                if (pw < 60 || ph < 60) {
                    slot.boundsHidden = true;
                    applySlotParkState(slot, true);
                    return;
                }

                boolean sizeChanged = (pw != slot.width || ph != slot.height)
                        || (slot.displayWidth > 0 && (pw != slot.displayWidth || ph != slot.displayHeight));
                slot.left = left;
                slot.top = top;
                boolean wasBoundsHidden = slot.boundsHidden;
                slot.boundsHidden = false;
                if (wasBoundsHidden && !slot.jsHidden && slot.parked) {
                    slot.width = pw;
                    slot.height = ph;
                    applySlotParkState(slot, false);
                } else if (!slot.parked) {
                    FrameLayout.LayoutParams pp = (FrameLayout.LayoutParams) slot.pane.getLayoutParams();
                    if (pp.leftMargin != left || pp.topMargin != top || pp.width != pw || pp.height != ph) {
                        pp.leftMargin = left;
                        pp.topMargin = top;
                        pp.width = pw;
                        pp.height = ph;
                        slot.pane.setLayoutParams(pp);
                    }
                }

                if (sizeChanged) {
                    slot.width = pw;
                    slot.height = ph;
                    if (slot.freezeResize) {
                        applyVisualTransform(slot);
                    } else {
                        if (slot.displayWidth > 0 && slot.displayHeight > 0) {
                            slot.texture.setTranslationX(0f);
                            slot.texture.setTranslationY(0f);
                            slot.texture.setScaleX(pw / (float) slot.displayWidth);
                            slot.texture.setScaleY(ph / (float) slot.displayHeight);
                        }
                        scheduleSlotResize(slot);
                    }
                }
            }
        });
    }

    private static boolean isNavigationPackage(String pkg) {
        if (pkg == null || pkg.isEmpty()) return false;
        String p = pkg.toLowerCase(java.util.Locale.US);
        return p.startsWith("com.autonavi.")
                || p.contains("amap")
                || p.contains("baidumap")
                || p.contains("naviauto")
                || p.startsWith("com.baidu.carlife")
                || p.startsWith("com.tencent.map")
                || p.startsWith("com.tencent.wecarflow")
                || p.startsWith("com.tencent.wecarnavi")
                || p.startsWith("com.huawei.maps")
                || p.startsWith("cld.navi.")
                || p.startsWith("com.sogou.map")
                || p.contains("navinfo")
                || p.contains("neusoft.navi")
                || p.contains("mapbar")
                || p.contains("navigation")
                || p.equals("com.google.android.apps.maps")
                || p.equals("com.waze");
    }

    /** 导航类冻结 VirtualDisplay 分辨率：仅用 TextureView 矩阵缩放/居中显示，彻底避免 Configuration Change 打断导航 */
    private void applyVisualTransform(Slot slot) {
        if (slot == null || slot.texture == null) return;
        int dw = slot.displayWidth;
        int dh = slot.displayHeight;
        int pw = slot.width;
        int ph = slot.height;
        if (dw <= 0 || dh <= 0 || pw <= 0 || ph <= 0) return;

        FrameLayout.LayoutParams tp = (FrameLayout.LayoutParams) slot.texture.getLayoutParams();
        if (tp != null && (tp.width != dw || tp.height != dh)) {
            tp.width = dw;
            tp.height = dh;
            slot.texture.setLayoutParams(tp);
        }

        float sx = pw / (float) dw;
        float sy = ph / (float) dh;
        float ratio = sx / Math.max(0.01f, sy);
        float finalSx;
        float finalSy;
        float tx;
        float ty;
        if (ratio >= 0.75f && ratio <= 1.32f) {
            finalSx = sx;
            finalSy = sy;
            tx = 0f;
            ty = 0f;
        } else if (ratio > 1.32f) {
            // 显著拉宽：保留 100% 纵向视野（不裁切顶部转向牌与底部导航栏），横向限制拉伸上限并居中
            finalSy = sy;
            finalSx = sy * 1.32f;
            tx = (pw - dw * finalSx) * 0.5f;
            ty = 0f;
        } else {
            // 显著拉窄：等比居中完整显示（Fit-Center），确保地图按钮与导航信息完整可点
            float fit = Math.min(sx, sy);
            finalSx = fit;
            finalSy = fit;
            tx = (pw - dw * fit) * 0.5f;
            ty = (ph - dh * fit) * 0.5f;
        }
        slot.texture.setPivotX(0f);
        slot.texture.setPivotY(0f);
        slot.texture.setScaleX(finalSx);
        slot.texture.setScaleY(finalSy);
        slot.texture.setTranslationX(tx);
        slot.texture.setTranslationY(ty);
    }

    /** 用户在卡片菜单手动触发：按当前卡片尺寸执行一次真实 VirtualDisplay.resize() 重新适配排版 */
    boolean refitSlot(final String slotId) {
        if (disposed || slotId == null || slotId.isEmpty()) return false;
        final Slot slot = slots.get(slotId);
        if (slot == null || slot.suspended || slot.parked || slot.boundsHidden || slot.displayId <= 0) return false;
        main.post(new Runnable() {
            @Override
            public void run() {
                if (disposed || slots.get(slotId) != slot || slot.display == null || slot.texture == null
                        || slot.suspended || slot.parked || slot.boundsHidden) return;
                if (slot.pendingResizeTask != null) {
                    main.removeCallbacks(slot.pendingResizeTask);
                    slot.pendingResizeTask = null;
                }
                int rw = slot.width;
                int rh = slot.height;
                if (rw < 60 || rh < 60) return;
                if (rw == slot.displayWidth && rh == slot.displayHeight) {
                    FrameLayout.LayoutParams tp0 = (FrameLayout.LayoutParams) slot.texture.getLayoutParams();
                    if (tp0 != null && (tp0.width != rw || tp0.height != rh)) {
                        tp0.width = rw;
                        tp0.height = rh;
                        slot.texture.setLayoutParams(tp0);
                    }
                    slot.texture.setTranslationX(0f);
                    slot.texture.setTranslationY(0f);
                    slot.texture.setScaleX(1f);
                    slot.texture.setScaleY(1f);
                    return;
                }
                int prevW = slot.displayWidth;
                int prevH = slot.displayHeight;
                slot.displayWidth = rw;
                slot.displayHeight = rh;
                slot.lastResizeAt = System.currentTimeMillis();
                try {
                    FrameLayout.LayoutParams tp = (FrameLayout.LayoutParams) slot.texture.getLayoutParams();
                    if (tp != null) {
                        tp.width = rw;
                        tp.height = rh;
                        slot.texture.setLayoutParams(tp);
                    }
                    slot.texture.setTranslationX(0f);
                    slot.texture.setTranslationY(0f);
                    slot.texture.setScaleX(1f);
                    slot.texture.setScaleY(1f);
                    SurfaceTexture st = slot.texture.getSurfaceTexture();
                    if (st != null) {
                        st.setDefaultBufferSize(rw, rh);
                    }
                    slot.display.resize(rw, rh, slot.targetDpi);
                    if (slot.viaAdb && slot.fixedOrientation && slot.displayId > 0 && !slot.freezeResize) {
                        LocalAdbShell.wakeDisplayFocusAsync(activity, slot.displayId, slot.pkg, rw, rh, displayCheck, false);
                    }
                } catch (Throwable ignored) {
                    slot.displayWidth = prevW;
                    slot.displayHeight = prevH;
                    if (slot.freezeResize) applyVisualTransform(slot);
                }
            }
        });
        return true;
    }

    private void scheduleSlotResize(final Slot slot) {
        if (slot.freezeResize) {
            applyVisualTransform(slot);
            return;
        }
        if (slot.pendingResizeTask != null) {
            main.removeCallbacks(slot.pendingResizeTask);
        }
        slot.pendingResizeTask = new Runnable() {
            @Override
            public void run() {
                slot.pendingResizeTask = null;
                if (disposed || slot.display == null || slot.texture == null) return;
                if (slot.width < 60 || slot.height < 60) return;
                // 尺寸变化在 48px 以内（如拖换同宽卡片或微调误差）不重建 VirtualDisplay，避免导航等应用被系统重启 Activity
                if (Math.abs(slot.width - slot.displayWidth) < 48 && Math.abs(slot.height - slot.displayHeight) < 48) {
                    slot.texture.setScaleX(1f);
                    slot.texture.setScaleY(1f);
                    FrameLayout.LayoutParams tp0 = (FrameLayout.LayoutParams) slot.texture.getLayoutParams();
                    if (tp0 != null && (tp0.width != slot.width || tp0.height != slot.height)) {
                        tp0.width = slot.width;
                        tp0.height = slot.height;
                        slot.texture.setLayoutParams(tp0);
                    }
                    return;
                }
                long now = System.currentTimeMillis();
                long wait = 550L - (now - slot.lastResizeAt);
                if (wait > 0) {
                    slot.pendingResizeTask = this;
                    main.postDelayed(this, wait);
                    return;
                }
                final int prevW = slot.displayWidth;
                final int prevH = slot.displayHeight;
                final int rw = slot.width;
                final int rh = slot.height;
                slot.displayWidth = rw;
                slot.displayHeight = rh;
                slot.lastResizeAt = now;
                try {
                    FrameLayout.LayoutParams tp = (FrameLayout.LayoutParams) slot.texture.getLayoutParams();
                    tp.width = rw;
                    tp.height = rh;
                    slot.texture.setLayoutParams(tp);
                    slot.texture.setScaleX(1f);
                    slot.texture.setScaleY(1f);
                    SurfaceTexture st = slot.texture.getSurfaceTexture();
                    if (st != null) {
                        st.setDefaultBufferSize(rw, rh);
                    }
                    slot.display.resize(rw, rh, slot.targetDpi);
                    if (slot.viaAdb && slot.fixedOrientation && slot.displayId > 0 && !slot.freezeResize) {
                        LocalAdbShell.wakeDisplayFocusAsync(activity, slot.displayId, slot.pkg, rw, rh, displayCheck, false);
                    }
                } catch (Throwable ignored) {
                    slot.displayWidth = prevW;
                    slot.displayHeight = prevH;
                }
            }
        };
        main.postDelayed(slot.pendingResizeTask, 140L);
    }

    private void applySlotParkState(Slot s, boolean park) {
        if (s == null || s.pane == null) return;
        if (park) cancelTouch(s);
        boolean wasParked = s.parked;
        s.parked = park;
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) s.pane.getLayoutParams();
        if (park) {
            // 保持 View.VISIBLE + 2x2 微尺寸，确保 RenderThread 持续消费 SurfaceTexture BufferQueue，
            // 彻底杜绝打开设置面板/应用抽屉或卡片被挤出屏幕时第三方动画应用填满 3 帧缓冲导致死锁！
            s.pane.setVisibility(View.VISIBLE);
            s.pane.setAlpha(0.015f);
            if (lp != null && (lp.leftMargin != 0 || lp.topMargin != 0 || lp.width != 2 || lp.height != 2)) {
                lp.leftMargin = 0;
                lp.topMargin = 0;
                lp.width = 2;
                lp.height = 2;
                s.pane.setLayoutParams(lp);
            }
        } else {
            s.pane.setVisibility(View.VISIBLE);
            s.pane.setAlpha(1f);
            if (lp != null && s.width >= 60 && s.height >= 60) {
                if (lp.leftMargin != s.left || lp.topMargin != s.top || lp.width != s.width || lp.height != s.height) {
                    lp.leftMargin = s.left;
                    lp.topMargin = s.top;
                    lp.width = s.width;
                    lp.height = s.height;
                    s.pane.setLayoutParams(lp);
                }
            }
            if (s.freezeResize) {
                applyVisualTransform(s);
            }
            if (wasParked && !s.suspended && s.viaAdb && s.fixedOrientation && s.displayId > 0 && !s.freezeResize) {
                int cw = s.displayWidth > 0 ? s.displayWidth : s.width;
                int ch = s.displayHeight > 0 ? s.displayHeight : s.height;
                LocalAdbShell.wakeDisplayFocusAsync(activity, s.displayId, s.pkg, cw, ch, displayCheck, false);
            }
        }
    }

    void setVisible(final String slotId, final boolean visible) {
        main.post(new Runnable() {
            @Override
            public void run() {
                if (disposed) return;
                if (slotId == null || slotId.isEmpty()) {
                    for (Slot s : slots.values()) {
                        s.jsHidden = !visible;
                        applySlotParkState(s, s.jsHidden || s.boundsHidden);
                    }
                    return;
                }
                Slot s = slots.get(slotId);
                if (s != null) {
                    s.jsHidden = !visible;
                    applySlotParkState(s, s.jsHidden || s.boundsHidden);
                }
            }
        });
    }

    private void closeSlotInternal(String slotId, boolean notify, final boolean stopProcess) {
        final Slot slot = slots.remove(slotId);
        if (slot == null) return;
        cancelTouch(slot);
        if (slot.pendingResizeTask != null) {
            main.removeCallbacks(slot.pendingResizeTask);
            slot.pendingResizeTask = null;
        }
        final boolean wasAdb = slot.viaAdb;
        final String pkgToStop = stopProcess ? slot.pkg : null;
        final int oldDisplayId = slot.displayId;
        final VirtualDisplay oldDisplay = slot.display;
        final Surface oldSurface = slot.surface;
        final SurfaceTexture oldSavedSt = slot.savedSurfaceTexture;
        final TextureView oldTexture = slot.texture;

        slot.display = null;
        slot.surface = null;
        slot.savedSurfaceTexture = null;
        slot.displayId = -1;
        slot.pkg = null;

        // 必须先同步解绑并释放 VirtualDisplay 与 Surface，再 removeView 销毁 TextureView 的 SurfaceTexture，
        // 避免 SurfaceFlinger 向已废弃 BufferQueue queueBuffer，也避免 release() shutdownNow() 丢弃清理导致虚拟屏泄漏！
        if (oldDisplay != null) {
            try { oldDisplay.setSurface(null); } catch (Throwable ignored) {}
            try { oldDisplay.release(); } catch (Throwable ignored) {}
        }
        if (oldSurface != null) {
            try { oldSurface.release(); } catch (Throwable ignored) {}
        }
        if (oldSavedSt != null && (oldTexture == null || oldTexture.getSurfaceTexture() != oldSavedSt)) {
            try { oldSavedSt.release(); } catch (Throwable ignored) {}
        }

        if (slot.pane != null) {
            host.removeView(slot.pane);
            slot.pane = null;
        }
        slot.texture = null;
        slot.statusLabel = null;
        slot.titleView = null;

        if (oldDisplayId > 0 && !wasAdb && FlynnApplication.isSandboxSupported()) {
            try {
                Intent fin = new Intent(FlynnApplication.ACTION_VIRTUAL_INPUT);
                fin.setPackage(activity.getPackageName());
                fin.putExtra("displayId", oldDisplayId);
                fin.putExtra("type", "finish");
                activity.sendBroadcast(fin, FlynnApplication.internalBroadcastPermission(activity));
            } catch (Throwable ignored) {
            }
        }
        if (pkgToStop != null && !disposed) {
            final Context appCtx = activity.getApplicationContext();
            postWorker(new Runnable() {
                @Override
                public void run() {
                    if (wasAdb) {
                        try { LocalAdbShell.forceStop(appCtx, pkgToStop); } catch (Throwable ignored) {}
                    } else if (FlynnApplication.isSandboxSupported()) {
                        try {
                            BlackBoxCore.get().stopPackage(pkgToStop, VIRTUAL_USER_ID);
                        } catch (Throwable ignored) {
                        }
                    }
                }
            });
        }
        if (notify) report(slotId, "idle", "");
    }

    private void handleDisplayLaunchDenied(final int displayId) {
        main.post(new Runnable() {
            @Override
            public void run() {
                if (disposed) return;
                Slot target = null;
                for (Slot s : slots.values()) {
                    if (s != null && s.displayId == displayId) {
                        target = s;
                        break;
                    }
                }
                if (target == null) return;
                final String slotId = target.id;
                final String pkg = target.pkg;
                final String mode = target.launchMode != null ? target.launchMode : "auto";
                Rect bounds = null;
                if (target.pane != null) {
                    int[] loc = new int[2];
                    target.pane.getLocationOnScreen(loc);
                    int pw = target.pane.getWidth() > 0 ? target.pane.getWidth() : target.width;
                    int ph = target.pane.getHeight() > 0 ? target.pane.getHeight() : target.height;
                    if (pw > 60 && ph > 60) {
                        bounds = new Rect(loc[0], loc[1], loc[0] + pw, loc[1] + ph);
                    }
                }
                closeSlotInternal(slotId, false, false);
                if ("sandbox".equals(mode)) {
                    report(slotId, "error", "Android " + Build.VERSION.SDK_INT + " 拦截了沙箱虚拟屏，请切回「智能自动」或「本机 ADB」");
                    return;
                }
                suspendAllSlotsOnUi(true);
                report(slotId, "fallback", "本机 ADB 未连接，已自动降级为系统全屏打开 " + labelOf(pkg));
                if (pkg != null && !pkg.isEmpty()) {
                    launchFallbackWindow(pkg, bounds);
                }
            }
        });
    }

    private void launchFallbackWindow(String pkg, Rect bounds) {
        try {
            Intent launch = activity.getPackageManager().getLaunchIntentForPackage(pkg);
            if (launch == null) {
                restoreAfterExternalLaunchFailure();
                return;
            }
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(launch);
        } catch (Throwable t) {
            android.util.Log.e("EmbeddedApps", "降级为全屏启动失败：" + pkg, t);
            restoreAfterExternalLaunchFailure();
        }
    }

    void hide(final String slotId) {
        if (disposed) return;
        main.post(new Runnable() {
            @Override
            public void run() {
                if (disposed) return;
                if (slotId == null || slotId.isEmpty()) {
                    List<String> keys = new ArrayList<String>(slots.keySet());
                    for (String k : keys) closeSlotInternal(k, true, true);
                } else {
                    closeSlotInternal(slotId, true, true);
                }
            }
        });
    }

    void hideAll() {
        hide(null);
    }

    void release() {
        disposed = true;
        hostResumed = false;
        web = null;
        ShadowTrampolineActivity.setFailureListener(null);
        touchExclusions = java.util.Collections.emptyList();
        cancelHostStopTasks();
        main.removeCallbacksAndMessages(null);
        if (shadowLaunchReceiver != null) {
            try { activity.unregisterReceiver(shadowLaunchReceiver); } catch (Throwable ignored) {}
            shadowLaunchReceiver = null;
        }
        List<String> keys = new ArrayList<String>(slots.keySet());
        for (String k : keys) closeSlotInternal(k, false, false);
        worker.shutdownNow();
        postInput(new Runnable() {
            @Override
            public void run() { touchClient.close(); }
        });
        // 排空已排队的 CANCEL，再关闭连接，防止目标应用残留按下状态。
        inputWorker.shutdown();
    }
}
