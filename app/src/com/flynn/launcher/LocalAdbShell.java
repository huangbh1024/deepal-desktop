package com.flynn.launcher;

import android.content.Context;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.util.Base64;
import android.util.Log;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.FileReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509ExtendedKeyManager;
import javax.net.ssl.X509TrustManager;

/**
 * 纯 Java 本机 ADB 自连客户端（适配长安梧桐 C518 / vecentek 车机与普通安卓设备）：
 * - 自动查找本机 adbd 端口：上次缓存端口 → 5555 → /proc/net/tcp{6} uid=2000 无线调试端口 → mDNS 广播；
 * - 支持明文 ADB（5555）与 Android 11+ 无线调试 TLS（STLS 升级）；
 * - 维护一条常驻交互式 `shell:` 会话，自动识别 vecentek / 梧桐车机首屏 `please input verify password:`
 *   并自动应答密码（默认 `adb36987`，可在设置页修改），一次认证后全程复用，所有命令毫秒级执行且绝不重复认证！
 */
final class LocalAdbShell {
    private static final String TAG = "LocalAdbShell";
    private static final String PREF_NAME = "flynn_self_adb";
    private static final String KEY_PORT = "last_port";
    private static final String KEY_SHELL_PASS = "shell_password";
    private static final String KEY_PASS_CUSTOMIZED = "shell_password_customized";
    /** 长安梧桐 C518 / vecentek 车机默认 ADB Shell 校验密码（参考 ADB-Installer CarStatusPage） */
    static final String DEFAULT_CAR_SHELL_PASSWORD = "adb36987";

    private static final int A_CNXN = 0x4e584e43;
    private static final int A_AUTH = 0x48545541;
    private static final int A_OPEN = 0x4e45504f;
    private static final int A_OKAY = 0x59414b4f;
    private static final int A_CLSE = 0x45534c43;
    private static final int A_WRTE = 0x45545257;
    private static final int A_STLS = 0x534c5453;

    private static final int AUTH_TOKEN = 1;
    private static final int AUTH_SIGNATURE = 2;
    private static final int AUTH_RSAPUBLICKEY = 3;

    private static final int A_VERSION = 0x01000001;
    private static final int A_MAXDATA = 256 * 1024;
    private static final int STLS_VERSION = 0x01000000;

    private static final String[] PASSWORD_HINTS = {
            "password", "passwd", "pwd:", "密码", "口令",
            "please input", "enter pass", "input pass", "verify pass"
    };

    private static final String[] WRONG_PASSWORD_HINTS = {
            "incorrect password", "wrong password", "invalid password", "password error",
            "incorrect pass", "wrong pass",
            "verify fail", "verify failed", "auth failed", "login incorrect",
            "permission denied", "access denied", "authentication failed",
            "密码错误", "密码不正确", "密码有误", "验证失败", "认证失败"
    };

    private static final java.util.concurrent.locks.ReentrantLock LOCK =
            new java.util.concurrent.locks.ReentrantLock();
    private static final Packet EOF_PACKET = new Packet();
    private static volatile Socket socket;
    private static DataInputStream in;
    private static OutputStream out;
    private static LinkedBlockingQueue<Packet> pktQueue;
    private static Thread readerThread;
    private static volatile int connectedPort = -1;
    private static volatile String connectedHost = "127.0.0.1";
    private static volatile boolean connected = false;

    // 常驻交互式 shell: 流状态（同一条会话只需过一次 vecentek 密码校验）
    private static int shellLocalId = -1;
    private static int shellRemoteId = -1;
    private static volatile boolean shellOpen = false;
    private static boolean shellPasswordSent = false;

    private static volatile String authState = "idle"; // idle | ok | auth_failed | need_password | disconnected
    private static volatile int lastFoundPort = -1;
    private static volatile String lastLaunchDiag = "";
    private static final Set<String> compatConfiguredPkgs = Collections.synchronizedSet(new HashSet<String>());
    private static final AtomicInteger nextLocalId = new AtomicInteger(1);

    private static volatile long lastFailAt = 0L;
    private static final java.util.concurrent.atomic.AtomicBoolean reconnecting =
            new java.util.concurrent.atomic.AtomicBoolean(false);
    private static final long FAIL_COOLDOWN_MS = 6000L;

    private static final java.util.concurrent.ScheduledExecutorService ASYNC_SCHED =
            Executors.newScheduledThreadPool(4, new ThreadFactory() {
                @Override
                public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "FlynnAdbAsync");
                    t.setDaemon(true);
                    return t;
                }
            });
    private static final ExecutorService RECONNECT_EXEC =
            Executors.newSingleThreadExecutor(new ThreadFactory() {
                @Override
                public Thread newThread(Runnable r) {
                    Thread t = new Thread(r, "FlynnAdbReconnect");
                    t.setDaemon(true);
                    return t;
                }
            });
    private static final Set<Integer> aliveCheckInFlight =
            Collections.newSetFromMap(new java.util.concurrent.ConcurrentHashMap<Integer, Boolean>());

    private static final java.util.regex.Pattern PKG_PATTERN =
            java.util.regex.Pattern.compile("^[A-Za-z0-9._]+$");
    private static final java.util.regex.Pattern CMP_PATTERN =
            java.util.regex.Pattern.compile("^[A-Za-z0-9._/$]+$");

    static boolean isValidPackage(String pkg) {
        return pkg != null && !pkg.isEmpty() && PKG_PATTERN.matcher(pkg).matches();
    }

    static boolean isValidComponent(String cmp) {
        return cmp != null && !cmp.isEmpty() && cmp.contains("/") && CMP_PATTERN.matcher(cmp).matches();
    }

    static String shellQuote(String s) {
        if (s == null) return "''";
        return "'" + s.replace("'", "'\\''") + "'";
    }

    private static boolean matchesDisplayId(String line, int displayId) {
        if (line == null) return false;
        String needle = "mDisplayId=" + displayId;
        int idx = line.indexOf(needle);
        while (idx >= 0) {
            boolean leftOk = (idx == 0) || !Character.isLetterOrDigit(line.charAt(idx - 1));
            int after = idx + needle.length();
            boolean rightOk = (after >= line.length()) || !Character.isDigit(line.charAt(after));
            if (leftOk && rightOk) return true;
            idx = line.indexOf(needle, idx + 1);
        }
        return false;
    }

    interface DisplayActiveCheck {
        boolean isActive(int displayId);
    }

    interface ReconnectCallback {
        void onResult(String statusJson);
    }

    private static KeyPair cachedKeyPair;

    private LocalAdbShell() {}

    static String getShellPassword(Context ctx) {
        try {
            android.content.SharedPreferences sp = ctx.getApplicationContext()
                    .getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE);
            if (!sp.getBoolean(KEY_PASS_CUSTOMIZED, false)) {
                return DEFAULT_CAR_SHELL_PASSWORD;
            }
            String v = sp.getString(KEY_SHELL_PASS, "");
            return v == null ? "" : v.replace("\r", "").replace("\n", "");
        } catch (Throwable ignored) {
            return DEFAULT_CAR_SHELL_PASSWORD;
        }
    }

    static void setShellPassword(Context ctx, String password) {
        try {
            String clean = password == null ? "" : password.replace("\r", "").replace("\n", "").trim();
            ctx.getApplicationContext()
                    .getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_SHELL_PASS, clean)
                    .putBoolean(KEY_PASS_CUSTOMIZED, true)
                    .apply();
        } catch (Throwable ignored) {
        }
    }

    static boolean isConnected() {
        return connected && shellOpen && socket != null && !socket.isClosed();
    }

    static int getConnectedPort() {
        return isConnected() ? connectedPort : -1;
    }

    static String getAuthState() {
        return authState;
    }

    static String getLastLaunchDiag() {
        return lastLaunchDiag;
    }

    static String statusJson() {
        boolean ok = isConnected();
        int port = ok ? connectedPort : lastFoundPort;
        return "{\"connected\":" + (ok ? "true" : "false")
                + ",\"port\":" + port
                + ",\"reconnecting\":" + (reconnecting.get() ? "true" : "false")
                + ",\"authState\":\"" + authState + "\"}";
    }

    /** 主动异步重置并重新探测本机 adbd（绝不阻塞 WebView JavaBridge 线程，独立线程防看门狗饿死） */
    static void reconnectAsync(final Context ctx, final ReconnectCallback cb) {
        if (!reconnecting.compareAndSet(false, true)) {
            if (cb != null) cb.onResult(statusJson());
            return;
        }
        final Context appCtx = ctx.getApplicationContext();
        RECONNECT_EXEC.execute(new Runnable() {
            @Override
            public void run() {
                try {
                    reconnect(appCtx);
                } finally {
                    reconnecting.set(false);
                    if (cb != null) {
                        try { cb.onResult(statusJson()); } catch (Throwable ignored) {}
                    }
                }
            }
        });
    }

    /** 主动重置并重新探测本机 adbd（必须在后台线程调用） */
    static boolean reconnect(Context ctx) {
        LOCK.lock();
        try {
            closeLocked();
            lastFailAt = 0L;
            authState = "idle";
        } finally {
            LOCK.unlock();
        }
        return ensureConnected(ctx);
    }

    /** 确保已连接本机 adbd 并完成常驻 Shell 会话与密码认证（必须在后台线程调用） */
    static boolean ensureConnected(Context ctx) {
        LOCK.lock();
        try {
            if (isConnected()) return true;
            long now = System.currentTimeMillis();
            if (now - lastFailAt < FAIL_COOLDOWN_MS) return false;
            lastFoundPort = -1;
            int port = findAndConnect(ctx);
            if (port > 0) {
                lastFoundPort = port;
                connectedPort = port;
                try {
                    ctx.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)
                            .edit().putInt(KEY_PORT, port).apply();
                } catch (Throwable ignored) {}
                Log.i(TAG, "TCP/TLS connected to local adbd on " + connectedHost + ":" + port + ", opening persistent shell...");
                if (openAndAuthShellLocked(ctx)) {
                    try {
                        // 轻量关闭 mksh 行编辑、提示符与 PTY 回显；若此步流已断开/超时则必须关闭连接而非留脏流
                        execOnShellLocked(ctx, "export PS1='' PS2=''; set +o emacs +o vi 2>/dev/null; stty -echo 2>/dev/null", 3000L, false);
                    } catch (IOException ioe) {
                        Log.w(TAG, "Shell init setup failed, closing desynced stream: " + ioe.getMessage());
                        closeLocked();
                        authState = "disconnected";
                        lastFailAt = System.currentTimeMillis();
                        return false;
                    }
                    connected = true;
                    authState = "ok";
                    Log.i(TAG, "Persistent ADB shell ready on " + connectedHost + ":" + port);
                    // 较慢的系统设置与权限授予异步执行，避免冷启动卡死握手流
                    final Context appCtx = ctx.getApplicationContext();
                    final String selfPkg = ctx.getPackageName();
                    if (isValidPackage(selfPkg)) {
                        ASYNC_SCHED.execute(new Runnable() {
                            @Override
                            public void run() {
                                String qPkg = shellQuote(selfPkg);
                                exec(appCtx,
                                        "settings put global force_resizable_activities 1; "
                                                + "wm set-multi-window-config --supportsNonResizable 1 --respectsActivityMinWidthHeight -1 2>/dev/null; "
                                                + "pm grant " + qPkg + " android.permission.ACCESS_FINE_LOCATION 2>/dev/null; "
                                                + "pm grant " + qPkg + " android.permission.ACCESS_COARSE_LOCATION 2>/dev/null; "
                                                + "pm grant " + qPkg + " android.permission.ACCESS_BACKGROUND_LOCATION 2>/dev/null",
                                        6000L);
                            }
                        });
                    }
                    return true;
                }
                // Shell 认证失败（例如车机密码不对），关闭连接并保留明确的 authState 给 UI
                Log.w(TAG, "Persistent shell auth failed on port " + port + ", state=" + authState);
                closeLocked();
                lastFailAt = System.currentTimeMillis();
                return false;
            }
            authState = "disconnected";
            lastFailAt = System.currentTimeMillis();
            return false;
        } finally {
            LOCK.unlock();
        }
    }

    /** 执行单条 shell 命令并返回输出（失败返回 null） */
    static String exec(Context ctx, String cmd) {
        return exec(ctx, cmd, 5000L);
    }

    static String exec(Context ctx, String cmd, long timeoutMs) {
        LOCK.lock();
        try {
            if (!ensureConnected(ctx)) return null;
            try {
                return execOnShellLocked(ctx, cmd, timeoutMs, false);
            } catch (Throwable t) {
                Log.w(TAG, "exec failed, reconnecting: " + t.getMessage());
                closeLocked();
                lastFailAt = 0L;
                if (!ensureConnected(ctx)) return null;
                try {
                    return execOnShellLocked(ctx, cmd, timeoutMs, false);
                } catch (Throwable t2) {
                    Log.e(TAG, "exec retry failed: " + t2.getMessage());
                    closeLocked();
                    return null;
                }
            }
        } finally {
            LOCK.unlock();
        }
    }

    /** 仅在常驻 ADB shell 已就绪时轻量执行只读命令；未连接时零锁返回，绝不触发重连或阻塞调用方 */
    static String execIfConnected(Context ctx, String cmd, long timeoutMs) {
        if (!isConnected()) return null;
        LOCK.lock();
        try {
            if (!isConnected()) return null;
            try {
                return execOnShellLocked(ctx, cmd, timeoutMs, false);
            } catch (Throwable t) {
                Log.w(TAG, "execIfConnected failed: " + t.getMessage());
                closeLocked();
                return null;
            }
        } finally {
            LOCK.unlock();
        }
    }

    /** 车况只读轮询：shell 正被卡片触控等交互命令占用时跳过本帧，不等待抢同一条会话。 */
    static String execIfConnectedLowPriority(Context ctx, String cmd, long timeoutMs) {
        if (!isConnected() || !LOCK.tryLock()) return null;
        try {
            if (!isConnected()) return null;
            try {
                return execOnShellLocked(ctx, cmd, timeoutMs, false);
            } catch (Throwable t) {
                Log.w(TAG, "low-priority exec failed: " + t.getMessage());
                closeLocked();
                return null;
            }
        } finally {
            LOCK.unlock();
        }
    }

    /** 快捷：在指定 VirtualDisplay 上启动真实 App（仅对强制横屏/Unity 应用在首次启动前配置兼容覆盖并持续守护窗口焦点） */
    static boolean startActivityOnDisplay(final Context ctx, final int displayId, final String pkg, String component,
                                          boolean forceRestart, boolean needsOrientationOverride,
                                          final int w, final int h, final DisplayActiveCheck check) {
        if (!isValidComponent(component)) {
            Log.w(TAG, "Refusing invalid component: " + component);
            return false;
        }
        StringBuilder sb = new StringBuilder();
        sb.append("wm set-ignore-orientation-request -d ").append(displayId).append(" true 2>/dev/null; ");
        boolean applyCompat = needsOrientationOverride && isValidPackage(pkg) && !compatConfiguredPkgs.contains(pkg);
        if (applyCompat) {
            String qPkg = shellQuote(pkg);
            // 仅首次对该包配置自由缩放与忽略方向锁，避免后续重复执行 5 条 am compat 拖慢启动
            sb.append("am compat disable 265452344 ").append(qPkg).append(" 2>/dev/null; ");
            sb.append("am compat enable FORCE_RESIZE_APP ").append(qPkg).append(" 2>/dev/null; ");
            sb.append("am compat enable 265464455 ").append(qPkg).append(" 2>/dev/null; ");
            sb.append("am compat enable 254631730 ").append(qPkg).append(" 2>/dev/null; ");
            sb.append("am compat enable 265451093 ").append(qPkg).append(" 2>/dev/null; ");
        }
        sb.append("am start ");
        if (forceRestart) sb.append("-S ");
        sb.append("--display ").append(displayId)
                .append(" --windowingMode 1 -f 0x10000000 -n ").append(shellQuote(component));
        String res = exec(ctx, sb.toString(), 7500L);
        if (res == null) return false;
        String trimmed = res.trim();
        Log.i(TAG, "am start display=" + displayId + " cmp=" + component + " fixedOri=" + needsOrientationOverride + " -> " + trimmed);
        lastLaunchDiag = "display=" + displayId + " fixedOri=" + needsOrientationOverride + " cmp=" + component + " res=" + (trimmed.length() > 140 ? trimmed.substring(0, 140) : trimmed);
        boolean ok = !trimmed.contains("Error:") && !trimmed.contains("Exception");
        if (ok) {
            if (applyCompat) compatConfiguredPkgs.add(pkg);
            wakeDisplayFocusAsync(ctx, displayId, pkg, w, h, check, needsOrientationOverride);
        }
        return ok;
    }

    /** 查询指定 VirtualDisplay 当前是否已持有有效 Window 焦点（Unity 等引擎必须拿到 onWindowFocusChanged(true) 才启动渲染循环） */
    static boolean isDisplayFocused(Context ctx, int displayId, String pkg) {
        if (displayId <= 0) return false;
        String out = exec(ctx, "dumpsys window displays | grep -E 'mDisplayId=|mCurrentFocus='", 2500L);
        if (out == null || out.isEmpty()) return false;
        String[] lines = out.split("\n");
        boolean inTarget = false;
        for (int i = 0; i < lines.length; i++) {
            String ln = lines[i].trim();
            if (ln.contains("mDisplayId=")) {
                inTarget = matchesDisplayId(ln, displayId);
                continue;
            }
            if (inTarget && ln.contains("mCurrentFocus=")) {
                lastLaunchDiag = "display=" + displayId + " " + ln;
                if (ln.contains("mCurrentFocus=null")) return false;
                if (pkg != null && !pkg.isEmpty()) {
                    return ln.contains(pkg);
                }
                return ln.contains("Window{");
            }
        }
        return false;
    }

    /**
     * 唤醒副屏窗口焦点（使用 ScheduledExecutorService 非阻塞分段调度，绝不阻塞线程池）：
     * - multiStage=true 时分阶段结合 dumpsys 焦点校验，一旦焦点生效立刻停止；
     * - multiStage=false 用于首帧上屏、拖拽恢复、resize 后做单次轻量补焦。
     */
    static void wakeDisplayFocusAsync(final Context ctx, final int displayId, final String pkg,
                                      final int w, final int h, final DisplayActiveCheck check,
                                      final boolean multiStage) {
        if (ctx == null || displayId <= 0) return;
        final int safeX = Math.max(8, Math.min(24, w / 12));
        final int safeY = Math.max(24, h - Math.max(12, Math.min(36, h / 12)));
        final int midX = Math.max(20, w / 2);
        final int midY = Math.max(20, h / 2);
        final Context appCtx = ctx.getApplicationContext();
        final long[] delays = multiStage ? new long[]{700L, 1100L, 1500L, 2000L, 2600L, 3200L} : new long[]{450L};
        scheduleWakeStep(appCtx, displayId, pkg, safeX, safeY, midX, midY, check, multiStage, delays, 0);
    }

    private static void scheduleWakeStep(final Context appCtx, final int displayId, final String pkg,
                                         final int safeX, final int safeY, final int midX, final int midY,
                                         final DisplayActiveCheck check, final boolean multiStage,
                                         final long[] delays, final int step) {
        if (step >= delays.length) return;
        ASYNC_SCHED.schedule(new Runnable() {
            @Override
            public void run() {
                try {
                    if (check != null && !check.isActive(displayId)) return;
                    boolean focused = isDisplayFocused(appCtx, displayId, pkg);
                    if (focused && (!multiStage || step >= 1)) {
                        Log.i(TAG, "Display " + displayId + " focused for " + pkg + " at step " + step);
                        return;
                    }
                    int tx = (step == 2) ? midX : safeX;
                    int ty = (step == 2) ? midY : safeY;
                    exec(appCtx, "input -d " + displayId + " tap " + tx + " " + ty, 2500L);
                    if (step + 1 < delays.length && (check == null || check.isActive(displayId))) {
                        scheduleWakeStep(appCtx, displayId, pkg, safeX, safeY, midX, midY,
                                check, multiStage, delays, step + 1);
                    }
                } catch (Throwable ignored) {}
            }
        }, delays[step], TimeUnit.MILLISECONDS);
    }

    /** 宿主恢复前台时唤醒已运行在虚拟屏中的真实 App（仅对强制横屏/Unity 应用且确认虚拟屏仍处于前台可见状态时补发焦点点击） */
    static void resumeActivityOnDisplay(final Context ctx, final int displayId, final String pkg, String component,
                                        final boolean needsOrientationOverride, final int w, final int h,
                                        final DisplayActiveCheck check) {
        if (!isValidComponent(component) || displayId <= 0) return;
        if (check != null && !check.isActive(displayId)) return;
        exec(ctx, "am start --display " + displayId + " --windowingMode 1 -f 0x10020000 -n " + shellQuote(component), 5000L);
        if (needsOrientationOverride) {
            wakeDisplayFocusAsync(ctx, displayId, pkg, w, h, check, false);
        }
    }

    /** 快捷：向指定 VirtualDisplay 注入点击 */
    static void injectTap(Context ctx, int displayId, int x, int y) {
        exec(ctx, "input -d " + displayId + " tap " + x + " " + y, 2500L);
    }

    /** 单指兼容入口；应用卡片的完整多指手势由常驻触摸助手注入。 */
    static void injectMotionEvent(Context ctx, int displayId, String action, int x, int y) {
        if (ctx == null || displayId <= 0) return;
        if (!"DOWN".equals(action) && !"MOVE".equals(action)
                && !"UP".equals(action) && !"CANCEL".equals(action)) return;
        execIfConnected(ctx, "input -d " + displayId + " motionevent " + action + " "
                + Math.max(0, x) + " " + Math.max(0, y), 1200L);
    }

    /** 快捷：向指定 VirtualDisplay 注入滑动 */
    static void injectSwipe(Context ctx, int displayId, int x1, int y1, int x2, int y2, int durMs) {
        exec(ctx, "input -d " + displayId + " swipe " + x1 + " " + y1 + " " + x2 + " " + y2 + " " + Math.max(40, durMs), 3000L);
    }

    /** 快捷：向指定 VirtualDisplay 注入返回键 */
    static void injectBack(Context ctx, int displayId) {
        exec(ctx, "input -d " + displayId + " keyevent 4", 2500L);
    }

    /** 异步检测指定 VirtualDisplay 上是否仍有存活的应用窗口（避免 App 闪退后残留僵尸虚拟屏拖垮渲染队列） */
    interface DisplayAliveCallback {
        void onResult(boolean alive);
    }

    static void checkDisplayAliveAsync(final Context ctx, final int displayId, final DisplayAliveCallback cb) {
        if (ctx == null || displayId <= 0 || cb == null) return;
        if (!aliveCheckInFlight.add(displayId)) return;
        final Context appCtx = ctx.getApplicationContext();
        ASYNC_SCHED.execute(new Runnable() {
            @Override
            public void run() {
                boolean alive = true; // 通信异常时默认保守认为存活，避免误关正常卡片
                try {
                    if (!isConnected()) {
                        cb.onResult(true);
                        return;
                    }
                    // 兼容 Android 9/10 (AppWindowToken{ / Window{) 与 Android 11+ (ActivityRecord{)；仅复用已连会话避免慢机触发重连风暴
                    String out = execIfConnected(appCtx, "dumpsys window displays | grep -E 'mDisplayId=|ActivityRecord\\{|AppWindowToken\\{|Window\\{|mCurrentFocus=|mTopFullscreenOpaqueWindowState='", 3000L);
                    if (out != null && !out.isEmpty()) {
                        String[] lines = out.split("\n");
                        boolean sawAnyDisplay = false;
                        boolean foundDisplay = false;
                        boolean inTarget = false;
                        boolean hasActivityOrWin = false;
                        for (int i = 0; i < lines.length; i++) {
                            String ln = lines[i].trim();
                            if (ln.contains("mDisplayId=")) {
                                sawAnyDisplay = true;
                                inTarget = matchesDisplayId(ln, displayId);
                                if (inTarget) foundDisplay = true;
                                continue;
                            }
                            if (!inTarget) continue;
                            if (ln.contains("ActivityRecord{") || ln.contains("AppWindowToken{") || ln.contains("Window{")) {
                                hasActivityOrWin = true;
                            } else if (ln.contains("mCurrentFocus=") && !ln.contains("mCurrentFocus=null")) {
                                hasActivityOrWin = true;
                            } else if (ln.contains("mTopFullscreenOpaqueWindowState=")
                                    && !ln.contains("mTopFullscreenOpaqueWindowState=null")) {
                                hasActivityOrWin = true;
                            }
                        }
                        // 仅当 dumpsys 返回了有效显示列表时才判定，避免 shell/grep 异常时误关正常卡片
                        if (sawAnyDisplay && (!foundDisplay || !hasActivityOrWin)) {
                            alive = false;
                        }
                    }
                } catch (Throwable ignored) {
                    alive = true;
                } finally {
                    aliveCheckInFlight.remove(displayId);
                }
                cb.onResult(alive);
            }
        });
    }

    /** 查询主屏 Display 0 当前前台焦点组件名（形如 com.baidu.BaiduMap/com.baidu.baidumaps.MapsActivity），一次查询即可匹配所有候选卡片 */
    static String findTopActivityOnDisplay0(Context ctx) {
        if (ctx == null || !isConnected()) return null;
        String out = execIfConnected(ctx, "dumpsys window displays | grep -E 'mDisplayId=|mFocusedApp='", 2500L);
        if (out == null || out.isEmpty()) return null;
        String[] lines = out.split("\n");
        boolean inD0 = false;
        for (int i = 0; i < lines.length; i++) {
            String ln = lines[i].trim();
            if (ln.contains("mDisplayId=")) {
                inD0 = matchesDisplayId(ln, 0);
                continue;
            }
            if (!inD0 || !ln.contains("mFocusedApp=") || ln.contains("mFocusedApp=null")) continue;
            // 形如 mFocusedApp=ActivityRecord{d6c4dc4 u0 com.baidu.BaiduMap/com.baidu.baidumaps.MapsActivity t65}
            int slash = ln.indexOf('/');
            if (slash <= 0) return null;
            int start = ln.lastIndexOf(' ', slash);
            if (start < 0) start = ln.lastIndexOf('{', slash);
            if (start < 0) return null;
            start++;
            int end = ln.indexOf(' ', slash);
            if (end < 0) end = ln.indexOf('}', slash);
            if (end > start) {
                String cmp = ln.substring(start, end).trim();
                return isValidComponent(cmp) ? cmp : null;
            }
        }
        return null;
    }

    /** 查询主屏 Display 0 当前前台焦点是否为指定包名 */
    static String findTopActivityOnDisplay0(Context ctx, String pkg) {
        if (!isValidPackage(pkg)) return null;
        String cmp = findTopActivityOnDisplay0(ctx);
        return (cmp != null && cmp.startsWith(pkg + "/")) ? cmp : null;
    }

    /** 查询指定 display 前台焦点 Activity 所属 task id（mFocusedApp 行尾 tNN），用于区分同包名的不同实例 */
    static int findTopTaskIdOnDisplay(Context ctx, int displayId) {
        if (ctx == null || !isConnected()) return -1;
        String out = execIfConnected(ctx, "dumpsys window displays | grep -E 'mDisplayId=|mFocusedApp='", 2500L);
        if (out == null || out.isEmpty()) return -1;
        String[] lines = out.split("\n");
        boolean inTarget = false;
        for (int i = 0; i < lines.length; i++) {
            String ln = lines[i].trim();
            if (ln.contains("mDisplayId=")) {
                inTarget = matchesDisplayId(ln, displayId);
                continue;
            }
            if (!inTarget || !ln.contains("mFocusedApp=") || ln.contains("mFocusedApp=null")) continue;
            // 形如 t65} 或 t65 f}：只提取 " t" 后连续数字，避免带标志位触发 NumberFormatException
            int t = ln.lastIndexOf(" t");
            if (t < 0) return -1;
            int idx = t + 2;
            int end = idx;
            while (end < ln.length() && Character.isDigit(ln.charAt(end))) {
                end++;
            }
            if (end == idx) return -1;
            try {
                return Integer.parseInt(ln.substring(idx, end));
            } catch (Throwable ignored) {
                return -1;
            }
        }
        return -1;
    }

    /** 将本桌面主 Activity 拉回主屏 Display 0 前台（配合逃逸应用自动抓回卡片） */
    static void bringHostToFront(Context ctx, String hostComponent) {
        if (ctx == null || !isValidComponent(hostComponent)) return;
        exec(ctx, "am start --display 0 -f 0x10020000 -n " + shellQuote(hostComponent), 3000L);
    }

    /** 快捷：关闭指定包名应用 */
    static void forceStop(Context ctx, String pkg) {
        if (!isValidPackage(pkg)) return;
        exec(ctx, "am force-stop " + shellQuote(pkg), 3000L);
    }

    /* ───────── 常驻交互式 Shell 会话管理（兼容 vecentek 车机首屏密码认证） ───────── */

    private static boolean openAndAuthShellLocked(Context ctx) {
        try {
            shellLocalId = nextLocalId.getAndIncrement();
            shellRemoteId = -1;
            shellOpen = false;
            shellPasswordSent = false;

            writePacket(out, A_OPEN, shellLocalId, 0, "shell:\0".getBytes("UTF-8"));

            long openDeadline = System.currentTimeMillis() + 3000L;
            while (System.currentTimeMillis() < openDeadline) {
                Packet pkt = pollPacketLocked(120);
                if (pkt == null) continue;
                if (pkt.arg1 != shellLocalId) {
                    handleStrayPacket(pkt);
                    continue;
                }
                if (pkt.cmd == A_OKAY) {
                    shellRemoteId = pkt.arg0;
                    shellOpen = true;
                    break;
                } else if (pkt.cmd == A_CLSE) {
                    authState = "disconnected";
                    return false;
                }
            }
            if (!shellOpen || shellRemoteId <= 0) {
                authState = "disconnected";
                return false;
            }

            // 读取首屏输出：vecentek 车机会立即输出 `please input verify password:`，普通设备输出提示符或静默
            String banner = readShellForLocked(3000L, 900L, 250L);
            if (!banner.isEmpty()) {
                Log.d(TAG, "Shell banner: " + banner.replace("\r", "").replace("\n", " | "));
            }
            if (looksLikePasswordPrompt(banner)) {
                String pwd = getShellPassword(ctx);
                if (pwd.isEmpty()) {
                    authState = "need_password";
                    return false;
                }
                Log.i(TAG, "Detected car ADB shell password prompt, sending shell password...");
                writeShellLineLocked(pwd, null);
                shellPasswordSent = true;
                String after = readShellForLocked(2500L, 1500L, 260L);
                // 仅凭明确错误文案才立即拒登，避免把 "verify password success" / "密码验证成功" 误判失败；其余交给下方 echo FLYNN_OK 裁决
                if (looksLikeWrongPassword(after)) {
                    Log.w(TAG, "Car ADB shell password rejected");
                    authState = "auth_failed";
                    return false;
                }
            }

            // 发一条极轻量哨兵验证 shell 真正可执行（仅此处允许首屏延迟密码兜底）
            String probe = execOnShellLocked(ctx, "echo FLYNN_OK", 3500L, true);
            if (probe != null && probe.contains("FLYNN_OK")) {
                authState = "ok";
                return true;
            }
            if (!"auth_failed".equals(authState) && !"need_password".equals(authState)) {
                authState = "disconnected";
            }
            return false;
        } catch (Throwable t) {
            Log.w(TAG, "openAndAuthShellLocked failed: " + t.getMessage());
            if (!"auth_failed".equals(authState) && !"need_password".equals(authState)) {
                authState = "disconnected";
            }
            return false;
        }
    }

    private static String execOnShellLocked(Context ctx, String cmd, long timeoutMs, boolean allowPasswordFallback) throws IOException {
        if (!shellOpen || shellRemoteId <= 0) throw new IOException("Shell stream not open");

        // 零延迟排空队列中上一条命令残留的提示符包
        drainShellQueueLocked();

        int maxAttempts = allowPasswordFallback ? 2 : 1;
        for (int attempt = 0; attempt < maxAttempts; attempt++) {
            String tag = Long.toHexString(System.nanoTime() & 0xFFFFFFL);
            String startMarker = "__FNS_" + tag + "__";
            String endMarker = "__FNE_" + tag + "__";
            String fullCmd = "echo " + startMarker + "; " + cmd + "; echo ''; echo " + endMarker + "$?";

            ByteArrayOutputStream rawBuf = new ByteArrayOutputStream(512);
            writeShellLineLocked(fullCmd, rawBuf);

            long deadline = System.currentTimeMillis() + Math.max(1500L, timeoutMs);
            boolean finished = false;
            String decoded = rawBuf.size() > 0 ? rawBuf.toString("UTF-8") : "";
            if (!decoded.isEmpty() && hasEndMarkerLine(decoded, endMarker)) {
                finished = true;
            }
            while (!finished && System.currentTimeMillis() < deadline) {
                long remain = deadline - System.currentTimeMillis();
                if (remain <= 0) break;
                Packet pkt = pollPacketLocked(Math.min(120L, remain));
                if (pkt == null) continue;
                if (pkt.arg1 != shellLocalId) {
                    handleStrayPacket(pkt);
                    continue;
                }
                if (pkt.cmd == A_WRTE) {
                    if (pkt.data != null && pkt.data.length > 0) {
                        rawBuf.write(pkt.data);
                        decoded = rawBuf.toString("UTF-8");
                    }
                    writePacket(out, A_OKAY, shellLocalId, shellRemoteId, null);
                    if (hasEndMarkerLine(decoded, endMarker)) {
                        finished = true;
                        break;
                    }
                    // 仅在首次握手验证允许补发车机密码，认证后绝不把普通 stdout 中的 "password" 当作密码提示！
                    if (allowPasswordFallback && !shellPasswordSent && attempt == 0 && looksLikePasswordPrompt(decoded)) {
                        String pwd = getShellPassword(ctx);
                        if (pwd.isEmpty()) {
                            authState = "need_password";
                            throw new IOException("ADB shell requires password");
                        }
                        Log.i(TAG, "Mid-command password prompt detected, answering and retrying...");
                        writeShellLineLocked(pwd, null);
                        shellPasswordSent = true;
                        String after = readShellForLocked(2000L, 1000L, 250L);
                        if (looksLikeWrongPassword(after)) {
                            authState = "auth_failed";
                            throw new IOException("ADB shell password rejected");
                        }
                        break;
                    }
                } else if (pkt.cmd == A_CLSE) {
                    shellOpen = false;
                    throw new IOException("Shell stream closed by remote");
                }
            }

            if (finished) {
                return extractFramedOutput(decoded, startMarker, endMarker);
            }
            if (allowPasswordFallback && attempt == 0 && shellPasswordSent && looksLikePasswordPrompt(decoded)) {
                continue;
            }
            if (allowPasswordFallback && looksLikePasswordPrompt(decoded)) {
                authState = "auth_failed";
                throw new IOException("Still waiting for ADB shell password");
            }
            throw new IOException("Shell command timeout after " + timeoutMs + "ms");
        }
        throw new IOException("Shell command failed");
    }

    private static void drainShellQueueLocked() throws IOException {
        if (pktQueue == null) return;
        while (true) {
            Packet pkt = pktQueue.poll();
            if (pkt == null) break;
            if (pkt == EOF_PACKET) {
                shellOpen = false;
                throw new IOException("EOF");
            }
            if (pkt.arg1 != shellLocalId) {
                handleStrayPacket(pkt);
                continue;
            }
            if (pkt.cmd == A_WRTE) {
                writePacket(out, A_OKAY, shellLocalId, shellRemoteId, null);
            } else if (pkt.cmd == A_CLSE) {
                shellOpen = false;
                throw new IOException("Shell stream closed while idle");
            }
        }
    }

    private static void writeShellLineLocked(String line, ByteArrayOutputStream pendingOut) throws IOException {
        byte[] bytes = (line + "\n").getBytes("UTF-8");
        int off = 0;
        while (off < bytes.length) {
            int chunk = Math.min(4096, bytes.length - off);
            byte[] part;
            if (off == 0 && chunk == bytes.length) {
                part = bytes;
            } else {
                part = new byte[chunk];
                System.arraycopy(bytes, off, part, 0, chunk);
            }
            writePacket(out, A_WRTE, shellLocalId, shellRemoteId, part);
            off += chunk;
            // 若分片写入则必须收到 A_OKAY 才能发下一片，同时保留期间到达的 A_WRTE 输出
            if (off < bytes.length) {
                boolean gotOkay = false;
                long ackEnd = System.currentTimeMillis() + 2000L;
                while (System.currentTimeMillis() < ackEnd) {
                    Packet p = pollPacketLocked(60);
                    if (p == null) continue;
                    if (p.arg1 != shellLocalId) {
                        handleStrayPacket(p);
                        continue;
                    }
                    if (p.cmd == A_OKAY) {
                        gotOkay = true;
                        break;
                    }
                    if (p.cmd == A_WRTE) {
                        if (pendingOut != null && p.data != null && p.data.length > 0) {
                            pendingOut.write(p.data);
                        }
                        writePacket(out, A_OKAY, shellLocalId, shellRemoteId, null);
                    } else if (p.cmd == A_CLSE) {
                        shellOpen = false;
                        throw new IOException("Shell closed during write");
                    }
                }
                if (!gotOkay) {
                    shellOpen = false;
                    throw new IOException("Shell write flow-control timeout");
                }
            }
        }
    }

    private static String readShellForLocked(long maxWaitMs, long giveUpNoDataMs, long idleAfterDataMs) throws IOException {
        ByteArrayOutputStream rawBuf = new ByteArrayOutputStream(256);
        long start = System.currentTimeMillis();
        long deadline = start + maxWaitMs;
        long lastDataAt = 0L;
        while (true) {
            long now = System.currentTimeMillis();
            if (now >= deadline) break;
            if (lastDataAt > 0L && (now - lastDataAt) >= idleAfterDataMs) break;
            if (lastDataAt == 0L && giveUpNoDataMs > 0L && (now - start) >= giveUpNoDataMs) break;

            long waitLeft = deadline - now;
            if (lastDataAt > 0L) waitLeft = Math.min(waitLeft, idleAfterDataMs - (now - lastDataAt));
            else if (giveUpNoDataMs > 0L) waitLeft = Math.min(waitLeft, giveUpNoDataMs - (now - start));
            Packet pkt = pollPacketLocked(Math.max(15L, Math.min(100L, waitLeft)));
            if (pkt == null) continue;
            if (pkt.arg1 != shellLocalId) {
                handleStrayPacket(pkt);
                continue;
            }
            if (pkt.cmd == A_WRTE) {
                if (pkt.data != null && pkt.data.length > 0) {
                    rawBuf.write(pkt.data);
                    lastDataAt = System.currentTimeMillis();
                }
                writePacket(out, A_OKAY, shellLocalId, shellRemoteId, null);
            } else if (pkt.cmd == A_CLSE) {
                shellOpen = false;
                throw new IOException("Shell stream closed while reading");
            }
        }
        return rawBuf.toString("UTF-8");
    }

    private static void handleStrayPacket(Packet pkt) {
        if (pkt.cmd == A_WRTE || pkt.cmd == A_OKAY) {
            try { writePacket(out, A_CLSE, pkt.arg1, pkt.arg0, null); } catch (Throwable ignored) {}
        }
    }

    /** 仅匹配独立结束行 `endMarker + 完整数字退出码 + 换行`，杜绝多位退出码截断或命令行回显误命中 */
    private static boolean hasEndMarkerLine(String text, String endMarker) {
        return findEndMarkerIndex(text, endMarker) >= 0;
    }

    private static int findEndMarkerIndex(String text, String endMarker) {
        if (text == null || text.isEmpty()) return -1;
        int mLen = endMarker.length();
        int idx = text.indexOf(endMarker);
        while (idx >= 0) {
            boolean lineStart = (idx == 0 || text.charAt(idx - 1) == '\n' || text.charAt(idx - 1) == '\r');
            int pos = idx + mLen;
            int digits = 0;
            while (pos < text.length()) {
                char c = text.charAt(pos);
                if (c >= '0' && c <= '9') {
                    digits++;
                    pos++;
                } else {
                    break;
                }
            }
            if (lineStart && digits > 0 && pos < text.length()) {
                char endCh = text.charAt(pos);
                if (endCh == '\n' || endCh == '\r') {
                    return idx;
                }
            }
            idx = text.indexOf(endMarker, idx + 1);
        }
        return -1;
    }

    /** 仅截取独立 startMarker 行之后、endMarker 行之前的内容，完全免疫无 stty 车机的长命令折行回显与 PS1 污染 */
    private static String extractFramedOutput(String raw, String startMarker, String endMarker) {
        String norm = raw.replace("\r", "");
        int endIdx = findEndMarkerIndex(norm, endMarker);
        String body = endIdx >= 0 ? norm.substring(0, endIdx) : norm;

        int startIdx = -1;
        String exactLine = "\n" + startMarker + "\n";
        int p = body.indexOf(exactLine);
        if (p >= 0) {
            startIdx = p + exactLine.length();
        } else if (body.startsWith(startMarker + "\n")) {
            startIdx = startMarker.length() + 1;
        }
        if (startIdx >= 0 && startIdx <= body.length()) {
            return body.substring(startIdx).trim();
        }
        // 兜底：过滤含标记的行
        String[] lines = body.split("\n");
        StringBuilder outSb = new StringBuilder(body.length());
        for (int i = 0; i < lines.length; i++) {
            String ln = lines[i];
            if (ln.contains(startMarker) || ln.contains(endMarker)) continue;
            if (outSb.length() > 0) outSb.append('\n');
            outSb.append(ln);
        }
        return outSb.toString().trim();
    }

    private static boolean looksLikePasswordPrompt(String text) {
        if (text == null || text.trim().isEmpty()) return false;
        String lower = text.toLowerCase(Locale.US);
        for (String h : PASSWORD_HINTS) {
            if (lower.contains(h)) return true;
        }
        return false;
    }

    private static boolean looksLikeWrongPassword(String text) {
        if (text == null || text.trim().isEmpty()) return false;
        String lower = text.toLowerCase(Locale.US);
        for (String h : WRONG_PASSWORD_HINTS) {
            if (lower.contains(h)) return true;
        }
        return false;
    }

    /* ───────── 端口发现 & TCP/TLS 握手 ───────── */

    private static final String[] LOOPBACK_HOSTS = {"::1", "127.0.0.1"};

    private static int findAndConnect(Context ctx) {
        Set<Integer> candidates = new LinkedHashSet<Integer>();
        try {
            int cached = ctx.getApplicationContext().getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE).getInt(KEY_PORT, -1);
            if (cached > 0) candidates.add(cached);
        } catch (Throwable ignored) {}
        candidates.add(5555);
        candidates.addAll(readAdbPropPorts());
        candidates.addAll(scanProcAdbdPorts());

        for (int p : candidates) {
            if (tryConnectPort(ctx, p)) return p;
        }
        // mDNS 兜底（Android 11+ 无线调试端口）
        int mdnsPort = discoverMdnsPort(ctx, 3500L);
        if (mdnsPort > 0 && !candidates.contains(mdnsPort)) {
            if (tryConnectPort(ctx, mdnsPort)) return mdnsPort;
        }
        return -1;
    }

    /** 读取系统属性里声明的 adbd 端口（优先反射 SystemProperties，免 fork 开销） */
    private static List<Integer> readAdbPropPorts() {
        List<Integer> ports = new ArrayList<Integer>();
        String[] keys = {"service.adb.tcp.port", "service.adb.tls.port", "persist.adb.tcp.port"};
        java.lang.reflect.Method sysPropGet = null;
        try {
            Class<?> spCls = Class.forName("android.os.SystemProperties");
            sysPropGet = spCls.getMethod("get", String.class, String.class);
        } catch (Throwable ignored) {
        }
        for (String key : keys) {
            String raw = null;
            if (sysPropGet != null) {
                try {
                    Object v = sysPropGet.invoke(null, key, "");
                    if (v instanceof String) raw = ((String) v).trim();
                } catch (Throwable ignored) {
                }
            }
            if (raw != null && !raw.isEmpty()) {
                try {
                    int p = Integer.parseInt(raw);
                    if (p > 0 && p <= 65535 && !ports.contains(p)) ports.add(p);
                } catch (Throwable ignored) {
                }
            }
        }
        return ports;
    }

    private static List<Integer> scanProcAdbdPorts() {
        List<Integer> ports = new ArrayList<Integer>();
        String[] paths = {"/proc/net/tcp6", "/proc/net/tcp"};
        for (String path : paths) {
            BufferedReader br = null;
            try {
                br = new BufferedReader(new FileReader(path));
                br.readLine(); // skip header
                String line;
                while ((line = br.readLine()) != null) {
                    String[] cols = line.trim().split("\\s+");
                    if (cols.length < 8) continue;
                    if (!"0A".equals(cols[3])) continue;     // LISTEN
                    if (!"2000".equals(cols[7])) continue;   // shell uid
                    int colon = cols[1].lastIndexOf(':');
                    if (colon < 0) continue;
                    int port = Integer.parseInt(cols[1].substring(colon + 1), 16);
                    if (port == 5555 || (port >= 32768 && port <= 60999)) {
                        if (!ports.contains(port)) ports.add(port);
                    }
                }
            } catch (Throwable ignored) {
            } finally {
                if (br != null) try { br.close(); } catch (Throwable ignored) {}
            }
        }
        return ports;
    }

    private static boolean isLocalAddress(java.net.InetAddress addr) {
        if (addr == null) return false;
        if (addr.isLoopbackAddress()) return true;
        try {
            java.util.Enumeration<java.net.NetworkInterface> ifaces = java.net.NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                java.net.NetworkInterface ni = ifaces.nextElement();
                java.util.Enumeration<java.net.InetAddress> addrs = ni.getInetAddresses();
                while (addrs != null && addrs.hasMoreElements()) {
                    java.net.InetAddress local = addrs.nextElement();
                    if (addr.equals(local)) return true;
                }
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    private static int discoverMdnsPort(Context ctx, long timeoutMs) {
        final AtomicReference<Integer> found = new AtomicReference<Integer>(-1);
        final CountDownLatch latch = new CountDownLatch(1);
        final java.util.ArrayDeque<NsdServiceInfo> resolveQueue = new java.util.ArrayDeque<NsdServiceInfo>();
        final boolean[] resolving = new boolean[]{false};
        final java.util.concurrent.atomic.AtomicBoolean done = new java.util.concurrent.atomic.AtomicBoolean(false);
        NsdManager nsd = null;
        NsdManager.DiscoveryListener listener = null;
        try {
            nsd = (NsdManager) ctx.getApplicationContext().getSystemService(Context.NSD_SERVICE);
            if (nsd == null) return -1;
            final NsdManager nsdRef = nsd;
            final Runnable[] pumpHolder = new Runnable[1];
            pumpHolder[0] = new Runnable() {
                @Override
                public void run() {
                    while (!done.get() && found.get() <= 0) {
                        NsdServiceInfo next;
                        synchronized (resolveQueue) {
                            if (done.get() || resolving[0] || found.get() > 0 || resolveQueue.isEmpty()) return;
                            next = resolveQueue.poll();
                            resolving[0] = true;
                        }
                        try {
                            nsdRef.resolveService(next, new NsdManager.ResolveListener() {
                                @Override
                                public void onResolveFailed(NsdServiceInfo si, int e) {
                                    synchronized (resolveQueue) { resolving[0] = false; }
                                    if (!done.get() && found.get() <= 0) pumpHolder[0].run();
                                }

                                @Override
                                public void onServiceResolved(NsdServiceInfo si) {
                                    try {
                                        int p = si.getPort();
                                        if (p > 0 && isLocalAddress(si.getHost())) {
                                            found.compareAndSet(-1, p);
                                            done.set(true);
                                            latch.countDown();
                                        }
                                    } finally {
                                        synchronized (resolveQueue) { resolving[0] = false; }
                                        if (!done.get() && found.get() <= 0) pumpHolder[0].run();
                                    }
                                }
                            });
                            return;
                        } catch (Throwable ignored) {
                            synchronized (resolveQueue) { resolving[0] = false; }
                        }
                    }
                }
            };
            listener = new NsdManager.DiscoveryListener() {
                @Override public void onStartDiscoveryFailed(String s, int e) { done.set(true); latch.countDown(); }
                @Override public void onStopDiscoveryFailed(String s, int e) {}
                @Override public void onDiscoveryStarted(String s) {}
                @Override public void onDiscoveryStopped(String s) {}
                @Override public void onServiceLost(NsdServiceInfo info) {}
                @Override
                public void onServiceFound(NsdServiceInfo info) {
                    if (info == null || done.get() || found.get() > 0) return;
                    synchronized (resolveQueue) {
                        if (done.get()) return;
                        resolveQueue.offer(info);
                    }
                    pumpHolder[0].run();
                }
            };
            nsd.discoverServices("_adb-tls-connect._tcp.", NsdManager.PROTOCOL_DNS_SD, listener);
            latch.await(timeoutMs, TimeUnit.MILLISECONDS);
        } catch (Throwable ignored) {
        } finally {
            done.set(true);
            synchronized (resolveQueue) {
                resolveQueue.clear();
            }
            if (nsd != null && listener != null) {
                try { nsd.stopServiceDiscovery(listener); } catch (Throwable ignored) {}
            }
        }
        return found.get();
    }

    private static boolean tryConnectPort(Context ctx, int port) {
        for (String host : LOOPBACK_HOSTS) {
            if (tryConnectHostPort(ctx, host, port)) return true;
        }
        return false;
    }

    private static boolean tryConnectHostPort(Context ctx, String host, int port) {
        Socket s = null;
        try {
            s = new Socket();
            s.connect(new InetSocketAddress(host, port), 700);
            s.setSoTimeout(3500);
            s.setTcpNoDelay(true);
            DataInputStream dis = new DataInputStream(s.getInputStream());
            OutputStream os = s.getOutputStream();

            writePacket(os, A_CNXN, A_VERSION, A_MAXDATA, "host::flynn\0".getBytes("UTF-8"));
            KeyPair kp = loadOrCreateKeyPair(ctx);
            boolean sentPubKey = false;

            for (int step = 0; step < 6; step++) {
                Packet pkt = readPacketBlocking(dis);
                if (pkt == null) break;
                if (pkt.cmd == A_CNXN) {
                    // 握手完成后切换到无限阻塞读包线程 + 队列，杜绝 Conscrypt TLSv1.3 SSLSocket 短超时拆断记录的风险
                    s.setSoTimeout(0);
                    final Socket boundSock = s;
                    final DataInputStream boundIn = dis;
                    final LinkedBlockingQueue<Packet> q = new LinkedBlockingQueue<Packet>();
                    Thread rt = new Thread(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                while (socket == boundSock) {
                                    Packet p = readPacketBlocking(boundIn);
                                    if (p == null) break;
                                    q.offer(p);
                                }
                            } catch (Throwable ignored) {
                            } finally {
                                q.offer(EOF_PACKET);
                                if (socket == boundSock) {
                                    connected = false;
                                    shellOpen = false;
                                }
                            }
                        }
                    }, "FlynnAdbReader");
                    rt.setDaemon(true);
                    socket = s;
                    connectedHost = host;
                    in = dis;
                    out = os;
                    pktQueue = q;
                    readerThread = rt;
                    rt.start();
                    return true;
                } else if (pkt.cmd == A_STLS) {
                    writePacket(os, A_STLS, STLS_VERSION, 0, null);
                    // TLS peer-host 固定传 "localhost"，避免 Conscrypt 在部分 Android 11/12 车机上拒绝 IPv6 字面量 "::1"
                    SSLSocket ssl = upgradeToTls(s, kp);
                    ssl.setSoTimeout(3500);
                    s = ssl;
                    dis = new DataInputStream(ssl.getInputStream());
                    os = ssl.getOutputStream();
                    // TLS 握手完成后等待 CNXN
                } else if (pkt.cmd == A_AUTH && pkt.arg0 == AUTH_TOKEN) {
                    if (!sentPubKey) {
                        byte[] sig = signToken(kp.getPrivate(), pkt.data);
                        writePacket(os, A_AUTH, AUTH_SIGNATURE, 0, sig);
                        sentPubKey = true;
                    } else {
                        byte[] pub = encodeAdbPublicKey((RSAPublicKey) kp.getPublic());
                        writePacket(os, A_AUTH, AUTH_RSAPUBLICKEY, 0, pub);
                    }
                }
            }
        } catch (Throwable t) {
            Log.d(TAG, "connect " + host + ":" + port + " failed: " + t.getMessage());
        }
        if (s != null) {
            try { s.close(); } catch (Throwable ignored) {}
        }
        return false;
    }

    private static void closeLocked() {
        connected = false;
        connectedPort = -1;
        connectedHost = "127.0.0.1";
        shellOpen = false;
        shellLocalId = -1;
        shellRemoteId = -1;
        shellPasswordSent = false;
        Socket s = socket;
        socket = null;
        if (s != null) {
            try { s.close(); } catch (Throwable ignored) {}
        }
        if (pktQueue != null) {
            pktQueue.clear();
            pktQueue.offer(EOF_PACKET);
            pktQueue = null;
        }
        readerThread = null;
        in = null;
        out = null;
    }

    private static final class Packet {
        int cmd, arg0, arg1;
        byte[] data;
    }

    private static void writePacket(OutputStream os, int cmd, int arg0, int arg1, byte[] data) throws IOException {
        int len = data == null ? 0 : data.length;
        int sum = 0;
        if (data != null) {
            for (byte b : data) sum += (b & 0xFF);
        }
        ByteBuffer hdr = ByteBuffer.allocate(24).order(ByteOrder.LITTLE_ENDIAN);
        hdr.putInt(cmd);
        hdr.putInt(arg0);
        hdr.putInt(arg1);
        hdr.putInt(len);
        hdr.putInt(sum);
        hdr.putInt(cmd ^ 0xFFFFFFFF);
        os.write(hdr.array());
        if (len > 0) os.write(data);
        os.flush();
    }

    /**
     * 从独立阻塞读包线程队列取包：全程不调用 SSLSocket.setSoTimeout，
     * 在车机 TLSv1.3 无线 ADB 与普通 5555 端口下均可精确毫秒等待且绝不破坏帧对齐或 TLS 会话。
     */
    private static Packet pollPacketLocked(long timeoutMs) throws IOException {
        LinkedBlockingQueue<Packet> q = pktQueue;
        if (socket == null || q == null) throw new IOException("Socket closed");
        Packet p;
        try {
            p = q.poll(Math.max(1L, timeoutMs), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IOException("Interrupted");
        }
        if (p == EOF_PACKET) {
            shellOpen = false;
            connected = false;
            throw new IOException("EOF");
        }
        return p;
    }

    private static Packet readPacketBlocking(DataInputStream dis) throws IOException {
        byte[] hdrBytes = new byte[24];
        dis.readFully(hdrBytes);
        return finishPacket(hdrBytes, dis);
    }

    private static Packet finishPacket(byte[] hdrBytes, DataInputStream dis) throws IOException {
        ByteBuffer hdr = ByteBuffer.wrap(hdrBytes).order(ByteOrder.LITTLE_ENDIAN);
        Packet p = new Packet();
        p.cmd = hdr.getInt();
        p.arg0 = hdr.getInt();
        p.arg1 = hdr.getInt();
        int len = hdr.getInt();
        hdr.getInt(); // checksum
        int magic = hdr.getInt();
        if (magic != (p.cmd ^ 0xFFFFFFFF)) {
            throw new IOException("Invalid ADB packet magic");
        }
        if (len < 0 || len > 2 * 1024 * 1024) {
            throw new IOException("Invalid ADB packet length: " + len);
        }
        if (len > 0) {
            p.data = new byte[len];
            dis.readFully(p.data);
        } else {
            p.data = new byte[0];
        }
        return p;
    }

    /* ───────── RSA 密钥与 TLSv1.3 自签名证书 ───────── */

    private static synchronized KeyPair loadOrCreateKeyPair(Context ctx) throws Exception {
        if (cachedKeyPair != null) return cachedKeyPair;
        File dir = new File(ctx.getApplicationContext().getFilesDir(), "self_adb_key");
        if (!dir.exists()) dir.mkdirs();
        File privFile = new File(dir, "adb.pk8");
        File pubFile = new File(dir, "adb.pub");
        if (privFile.exists() && pubFile.exists()) {
            try {
                byte[] privBytes = readAll(privFile);
                byte[] pubBytes = readAll(pubFile);
                KeyFactory kf = KeyFactory.getInstance("RSA");
                PrivateKey priv = kf.generatePrivate(new PKCS8EncodedKeySpec(privBytes));
                PublicKey pub = kf.generatePublic(new X509EncodedKeySpec(pubBytes));
                cachedKeyPair = new KeyPair(pub, priv);
                return cachedKeyPair;
            } catch (Throwable ignored) {}
        }
        KeyPairGenerator kpg = KeyPairGenerator.getInstance("RSA");
        kpg.initialize(2048);
        KeyPair kp = kpg.generateKeyPair();
        writeAll(privFile, kp.getPrivate().getEncoded());
        writeAll(pubFile, kp.getPublic().getEncoded());
        cachedKeyPair = kp;
        return kp;
    }

    private static byte[] readAll(File f) throws IOException {
        InputStream is = new FileInputStream(f);
        try {
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = is.read(buf)) > 0) baos.write(buf, 0, n);
            return baos.toByteArray();
        } finally {
            is.close();
        }
    }

    private static void writeAll(File f, byte[] data) throws IOException {
        FileOutputStream fos = new FileOutputStream(f);
        try {
            fos.write(data);
        } finally {
            fos.close();
        }
    }

    // ASN.1 DER SHA-1 DigestInfo prefix: ADB AUTH_TOKEN 本身作为已算好的 20 字节 SHA-1 摘要参与 RSA PKCS#1 v1.5 验签
    private static final byte[] SHA1_DIGEST_INFO_PREFIX = {
            0x30, 0x21, 0x30, 0x09, 0x06, 0x05, 0x2b, 0x0e,
            0x03, 0x02, 0x1a, 0x05, 0x00, 0x04, 0x14
    };

    private static byte[] signToken(PrivateKey priv, byte[] token) throws Exception {
        Signature sig = Signature.getInstance("NONEwithRSA");
        sig.initSign(priv);
        sig.update(SHA1_DIGEST_INFO_PREFIX);
        sig.update(token);
        return sig.sign();
    }

    /** 构造 ADB RSA 公钥格式（RSAPublicKey 2048-bit 结构体 Base64 + 名称） */
    private static byte[] encodeAdbPublicKey(RSAPublicKey pub) throws Exception {
        BigInteger n = pub.getModulus();
        BigInteger r32 = BigInteger.ZERO.setBit(32);
        BigInteger r = BigInteger.ZERO.setBit(2048);
        BigInteger rr = r.multiply(r).mod(n);
        BigInteger rem = n.remainder(r32);
        BigInteger n0inv = rem.modInverse(r32).negate();

        ByteBuffer bb = ByteBuffer.allocate(524).order(ByteOrder.LITTLE_ENDIAN);
        bb.putInt(64); // 2048 / 32
        bb.putInt(n0inv.intValue());
        BigInteger tmp = n;
        for (int i = 0; i < 64; i++) {
            BigInteger[] dr = tmp.divideAndRemainder(r32);
            bb.putInt(dr[1].intValue());
            tmp = dr[0];
        }
        tmp = rr;
        for (int i = 0; i < 64; i++) {
            BigInteger[] dr = tmp.divideAndRemainder(r32);
            bb.putInt(dr[1].intValue());
            tmp = dr[0];
        }
        bb.putInt(pub.getPublicExponent().intValue());
        String b64 = Base64.encodeToString(bb.array(), Base64.NO_WRAP);
        return (b64 + " flynn@car\0").getBytes("UTF-8");
    }

    /** Android 11+ 无线调试 TLS 升级（ro.adb.secure=0 下无需预先配对） */
    private static SSLSocket upgradeToTls(Socket raw, final KeyPair kp) throws Exception {
        final X509Certificate cert = generateSelfSignedCert(kp);
        SSLContext sslCtx = SSLContext.getInstance("TLSv1.3");
        KeyManager km = new X509ExtendedKeyManager() {
            @Override public String[] getClientAliases(String k, java.security.Principal[] i) { return new String[]{"adb"}; }
            @Override public String chooseClientAlias(String[] k, java.security.Principal[] i, Socket s) { return "adb"; }
            @Override public String[] getServerAliases(String k, java.security.Principal[] i) { return null; }
            @Override public String chooseServerAlias(String k, java.security.Principal[] i, Socket s) { return null; }
            @Override public X509Certificate[] getCertificateChain(String a) { return new X509Certificate[]{cert}; }
            @Override public PrivateKey getPrivateKey(String a) { return kp.getPrivate(); }
        };
        TrustManager tm = new X509TrustManager() {
            @Override public void checkClientTrusted(X509Certificate[] c, String a) {}
            @Override public void checkServerTrusted(X509Certificate[] c, String a) {}
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
        };
        sslCtx.init(new KeyManager[]{km}, new TrustManager[]{tm}, new SecureRandom());
        SSLSocketFactory sf = sslCtx.getSocketFactory();
        SSLSocket ssl = (SSLSocket) sf.createSocket(raw, "localhost", raw.getPort(), true);
        ssl.setUseClientMode(true);
        ssl.startHandshake();
        return ssl;
    }

    /** 极简纯 Java DER X.509 自签名证书（无需 BouncyCastle） */
    private static X509Certificate generateSelfSignedCert(KeyPair kp) throws Exception {
        byte[] version = derWrap(0xA0, derInt(BigInteger.valueOf(2))); // v3
        byte[] serial = derInt(BigInteger.valueOf(System.currentTimeMillis()));
        // sha256WithRSAEncryption OID 1.2.840.113549.1.1.11
        byte[] sigAlg = derSeq(new byte[]{0x06, 0x09, 0x2A, (byte) 0x86, 0x48, (byte) 0x86, (byte) 0xF7, 0x0D, 0x01, 0x01, 0x0B, 0x05, 0x00});
        // CN=FlynnLauncher
        byte[] cn = derSeq(new byte[]{0x06, 0x03, 0x55, 0x04, 0x03}, derUtf8("FlynnLauncher"));
        byte[] name = derSeq(derWrap(0x31, cn));
        // Validity: 2024-01-01 ~ 2039-01-01
        byte[] validity = derSeq(derUtcTime("240101000000Z"), derUtcTime("390101000000Z"));
        byte[] spki = kp.getPublic().getEncoded();
        byte[] tbs = derSeq(version, serial, sigAlg, name, validity, name, spki);

        Signature sig = Signature.getInstance("SHA256withRSA");
        sig.initSign(kp.getPrivate());
        sig.update(tbs);
        byte[] sigBytes = sig.sign();
        byte[] bitStr = new byte[sigBytes.length + 1];
        bitStr[0] = 0;
        System.arraycopy(sigBytes, 0, bitStr, 1, sigBytes.length);
        byte[] certDer = derSeq(tbs, sigAlg, derWrap(0x03, bitStr));
        CertificateFactory cf = CertificateFactory.getInstance("X.509");
        Certificate c = cf.generateCertificate(new java.io.ByteArrayInputStream(certDer));
        return (X509Certificate) c;
    }

    private static byte[] derWrap(int tag, byte[] content) {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        baos.write(tag);
        int len = content.length;
        if (len < 128) {
            baos.write(len);
        } else if (len < 256) {
            baos.write(0x81);
            baos.write(len);
        } else {
            baos.write(0x82);
            baos.write((len >> 8) & 0xFF);
            baos.write(len & 0xFF);
        }
        baos.write(content, 0, len);
        return baos.toByteArray();
    }

    private static byte[] derSeq(byte[]... items) {
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        for (byte[] it : items) baos.write(it, 0, it.length);
        return derWrap(0x30, baos.toByteArray());
    }

    private static byte[] derInt(BigInteger bi) {
        return derWrap(0x02, bi.toByteArray());
    }

    private static byte[] derUtf8(String s) throws Exception {
        return derWrap(0x0C, s.getBytes("UTF-8"));
    }

    private static byte[] derUtcTime(String s) throws Exception {
        return derWrap(0x17, s.getBytes("US-ASCII"));
    }
}
