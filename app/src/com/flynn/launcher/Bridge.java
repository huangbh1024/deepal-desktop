package com.flynn.launcher;

import android.app.Activity;
import android.app.ActivityManager;
import android.bluetooth.BluetoothAdapter;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioTrack;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.ArrayDeque;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 暴露给网页层的系统能力：
 * - 轮询锁(pollLock)与应用查询锁(appsLock)分离，杜绝主线程生命周期与慢扫包锁竞争导致 ANR；
 * - 拆分快控线程池(fastExec)、后台轮询池(bgExec)、分身专池(cloneExec)，全入口防 RejectedExecutionException；
 * - 用户 prefs 与原生内部存储(flynn_internal)隔离 + 规范路径校验，阻断越权文件删除/暴露；
 * - 原子写盘 + 懒序列化媒体封面，减少 GC 与断电损文件风险。
 */
public final class Bridge {

    private static final class MediaSnap {
        final String jsonWithoutArt;
        final String art;
        final String artKey;
        private volatile String jsonWithArtCache;

        MediaSnap(String withoutArt, String art, String key) {
            this.jsonWithoutArt = withoutArt;
            this.art = art == null ? "" : art;
            this.artKey = key == null ? "" : key;
        }

        String getJsonWithArt() {
            String cached = jsonWithArtCache;
            if (cached != null) return cached;
            try {
                // 即使 art 为空串也显式下发 "art":""，确保切到无封面歌曲或停止播放时前端清空上一首旧封面
                JSONObject o = new JSONObject(jsonWithoutArt);
                o.put("art", art);
                cached = o.toString();
            } catch (Throwable t) {
                cached = jsonWithoutArt;
            }
            jsonWithArtCache = cached;
            return cached;
        }
    }

    interface StringCallback {
        void onResult(String value);
    }

    private final Activity act;
    volatile EmbeddedApps embedded;
    volatile android.webkit.WebView web;
    private android.content.BroadcastReceiver pkgReceiver;
    private final MediaPlayback media;
    private final SystemMediaBridge sysMedia;
    private final VehicleBridge vehicle;
    private final SharedPreferences sp;
    private final SharedPreferences internalSp;

    private final Object pollLock = new Object();
    private final Object appsLock = new Object();
    private final ScheduledExecutorService bgExec;
    private final ScheduledExecutorService vehicleExec;
    private final ExecutorService fastExec;
    private final ExecutorService imageExec;
    private final ExecutorService cloneExec;
    private ScheduledFuture<?> statusTask;
    private ScheduledFuture<?> mediaTask;
    private ScheduledFuture<?> vehicleSlowTask;
    private ScheduledFuture<?> fastVehicleTask;
    private final AtomicBoolean vehicleRefreshInFlight = new AtomicBoolean(false);
    private final AtomicBoolean vehicleForceQueued = new AtomicBoolean(false);
    private volatile long lastFastVehicleRunAt = 0L;
    private boolean pollingActive = false;
    private volatile boolean vehicleFastMode = false;
    private boolean vehiclePanelFastRequested = false;
    private volatile boolean released = false;

    private volatile int cachedAppCount = -1;
    private volatile int windowBrightnessPct = -1;
    private volatile int cachedBrightnessPct = 70;
    private volatile int cachedVolumePct = 60;
    private volatile String cachedAppsJson = null;
    private volatile long cachedAppsAt = 0L;
    private volatile String cachedStatusJson = "{\"battery\":100,\"charging\":false,\"wifi\":true,\"bt\":false,\"mem\":35,\"net\":\"WIFI\",\"online\":true,\"volume\":60,\"brightness\":70}";
    private volatile String cachedVehicleJson = "{\"source\":\"sim\",\"speed\":0,\"gear\":\"P\",\"parkingBrake\":true}";
    private volatile long lastVehicleRefreshAt = 0L;
    private volatile boolean cachedMediaAccess = false;
    private volatile MediaSnap latestMedia = null;
    private volatile String selectedMediaSource = "auto";
    private final java.util.concurrent.atomic.AtomicInteger mediaSelectionGeneration =
            new java.util.concurrent.atomic.AtomicInteger();
    private volatile String cachedVersionName = null;
    private volatile String cachedClonesJson = "[]";
    private volatile String cachedCardPhoto = null;
    private final java.util.concurrent.atomic.AtomicInteger cardPhotoGeneration =
            new java.util.concurrent.atomic.AtomicInteger();
    private final java.util.concurrent.atomic.AtomicInteger petMediaGeneration =
            new java.util.concurrent.atomic.AtomicInteger();
    private final Set<String> pendingCloneOps = Collections.synchronizedSet(new HashSet<String>());

    private final Runnable refreshStatusJob = new Runnable() {
        @Override
        public void run() {
            refreshStatusNow();
        }
    };

    private final Runnable refreshVehicleSlowJob = new Runnable() {
        @Override
        public void run() {
            if (!vehicleFastMode && !released) {
                refreshVehicleNow(false);
            }
        }
    };

    private final Runnable refreshMediaJob = new Runnable() {
        @Override
        public void run() {
            refreshMediaNow();
        }
    };

    static String safeJsJson(String json) {
        if (json == null || json.isEmpty()) return "null";
        return json.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029");
    }

    static String jsString(String s) {
        return safeJsJson(JSONObject.quote(s == null ? "" : s));
    }

    private static ThreadFactory daemonFactory(final String name) {
        return new ThreadFactory() {
            @Override
            public Thread newThread(Runnable r) {
                Thread t = new Thread(r, name);
                t.setDaemon(true);
                return t;
            }
        };
    }

    Bridge(Activity act) {
        this.act = act;
        Context appCtx = act.getApplicationContext();
        this.media = new MediaPlayback(appCtx);
        this.sysMedia = new SystemMediaBridge(appCtx);
        this.vehicle = new VehicleBridge(appCtx);
        this.sp = act.getSharedPreferences("flynn", Context.MODE_PRIVATE);
        this.internalSp = act.getSharedPreferences("flynn_internal", Context.MODE_PRIVATE);
        this.bgExec = Executors.newSingleThreadScheduledExecutor(daemonFactory("FlynnBridgePoll"));
        this.vehicleExec = Executors.newSingleThreadScheduledExecutor(daemonFactory("FlynnVehiclePoll"));
        this.fastExec = Executors.newSingleThreadExecutor(daemonFactory("FlynnBridgeFast"));
        this.imageExec = Executors.newSingleThreadExecutor(daemonFactory("FlynnImageWork"));
        this.cloneExec = Executors.newSingleThreadExecutor(daemonFactory("FlynnCloneOps"));

        migrateInternalPetPrefsOnce();
        registerPackageReceiver();
        this.media.setScanListener(new Runnable() {
            @Override public void run() {
                final String state = media.scanState().toString();
                postBg(refreshMediaJob);
                act.runOnUiThread(new Runnable() {
                    @Override public void run() {
                        android.webkit.WebView view = web;
                        if (!released && view != null) {
                            try { view.evaluateJavascript(
                                    "window.onMediaScanStateChanged&&window.onMediaScanStateChanged(" + safeJsJson(state) + ")", null);
                            } catch (Throwable ignored) {}
                        }
                    }
                });
            }
        });
        this.media.ensureScannedAsync();
        startBgPolling();
        postBg(new Runnable() {
            @Override
            public void run() {
                loadAppsDiskCache();
                queryApps(true);
                refreshClonesCache(true);
            }
        });
    }

    void detachWebView() {
        web = null;
        synchronized (pollLock) {
            vehiclePanelFastRequested = false;
            updateVehicleFastModeLocked();
        }
    }

    private void postBg(Runnable task) {
        if (released || task == null || bgExec.isShutdown()) return;
        try {
            bgExec.execute(task);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void scheduleBg(Runnable task, long delayMs) {
        if (released || task == null || bgExec.isShutdown()) return;
        try {
            bgExec.schedule(task, delayMs, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void postFast(Runnable task) {
        if (released || task == null || fastExec.isShutdown()) return;
        try {
            fastExec.execute(task);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void postImage(Runnable task) {
        if (released || task == null || imageExec.isShutdown()) return;
        try {
            imageExec.execute(task);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void postClone(Runnable task) {
        if (released || task == null || cloneExec.isShutdown()) return;
        try {
            cloneExec.execute(task);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void postVehicle(Runnable task) {
        if (released || task == null || vehicleExec.isShutdown()) return;
        try {
            vehicleExec.execute(task);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void migrateInternalPetPrefsOnce() {
        try {
            if (internalSp.getBoolean("migrated.pet.v1", false)) return;
            SharedPreferences.Editor ie = internalSp.edit();
            if (sp.contains("pet.media.h264v1")) {
                ie.putBoolean("pet.media.h264v1", sp.getBoolean("pet.media.h264v1", false));
            }
            String oldPath = sp.getString("pet.media.path", "");
            if (oldPath != null && !oldPath.isEmpty() && isSafePetMediaFile(new File(oldPath))) {
                ie.putString("pet.media.path", oldPath);
                ie.putString("pet.media.kind", sp.getString("pet.media.kind", "video"));
            }
            ie.putBoolean("migrated.pet.v1", true).apply();
            sp.edit().remove("pet.media.path").remove("pet.media.kind").remove("pet.media.h264v1").apply();
        } catch (Throwable ignored) {
        }
    }

    private File petMediaDir() {
        File dir = new File(act.getFilesDir(), "pet_media");
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    /** 仅允许读写应用私有 filesDir 下的 pet_media/ 或旧版 pet_media_* 文件，阻断路径穿越 */
    private boolean isSafePetMediaFile(File f) {
        if (f == null) return false;
        try {
            String target = f.getCanonicalPath();
            String filesRoot = act.getFilesDir().getCanonicalPath();
            String subDir = new File(act.getFilesDir(), "pet_media").getCanonicalPath();
            if (target.startsWith(subDir + File.separator)) return true;
            // 兼容老版本直接写在 filesDir 根目录的 pet_media_*.mp4/gif/webp（规范化后再校验父目录与文件名，阻断符号链接/子目录绕过）
            File canon = new File(target);
            if (filesRoot.equals(canon.getParent()) && canon.getName().startsWith("pet_media_")) {
                return true;
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    private static void writeFileAtomic(File target, byte[] data) throws Exception {
        File parent = target.getParentFile();
        if (parent != null && !parent.exists()) parent.mkdirs();
        File tmp = new File(parent, target.getName() + "." + Thread.currentThread().getId() + ".tmp");
        FileOutputStream fos = null;
        try {
            fos = new FileOutputStream(tmp);
            fos.write(data);
            fos.flush();
            try { fos.getFD().sync(); } catch (Throwable ignored) {}
        } finally {
            if (fos != null) try { fos.close(); } catch (Throwable ignored) {}
        }
        if (!tmp.renameTo(target)) {
            if (target.exists()) target.delete();
            if (!tmp.renameTo(target)) {
                tmp.delete();
                throw new java.io.IOException("Atomic rename failed: " + target.getName());
            }
        }
    }

    private String appVersion() {
        if (cachedVersionName != null) return cachedVersionName;
        try {
            android.content.pm.PackageInfo pi = act.getPackageManager().getPackageInfo(act.getPackageName(), 0);
            if (pi != null && pi.versionName != null && !pi.versionName.isEmpty()) {
                cachedVersionName = pi.versionName;
                return cachedVersionName;
            }
        } catch (Throwable ignored) {
        }
        cachedVersionName = "2.0";
        return cachedVersionName;
    }

    private void startBgPolling() {
        synchronized (pollLock) {
            if (released || bgExec.isShutdown()) return;
            pollingActive = true;
            try {
                if (statusTask == null || statusTask.isCancelled()) {
                    statusTask = bgExec.scheduleWithFixedDelay(refreshStatusJob, 0L, 3000L, TimeUnit.MILLISECONDS);
                }
                if (mediaTask == null || mediaTask.isCancelled()) {
                    // 音乐/歌词进度纯内存读取与二分查找（<1ms），350ms 刷新显著降低声音与歌词的同步滞后
                    mediaTask = bgExec.scheduleWithFixedDelay(refreshMediaJob, 0L, 350L, TimeUnit.MILLISECONDS);
                }
                if (!vehicleExec.isShutdown() && (vehicleSlowTask == null || vehicleSlowTask.isCancelled())) {
                    vehicleSlowTask = vehicleExec.scheduleWithFixedDelay(refreshVehicleSlowJob, 0L, 3000L, TimeUnit.MILLISECONDS);
                }
                updateVehicleFastModeLocked();
            } catch (RejectedExecutionException ignored) {
            }
        }
    }

    private void stopBgPolling() {
        synchronized (pollLock) {
            pollingActive = false;
            if (statusTask != null) {
                statusTask.cancel(false);
                statusTask = null;
            }
            if (mediaTask != null) {
                mediaTask.cancel(false);
                mediaTask = null;
            }
            if (vehicleSlowTask != null) {
                vehicleSlowTask.cancel(false);
                vehicleSlowTask = null;
            }
            vehiclePanelFastRequested = false;
            updateVehicleFastModeLocked();
        }
    }

    // The panel and sound simulation request fast reads independently.
    private void updateVehicleFastModeLocked() {
        boolean allowFast = !released && !vehicleExec.isShutdown()
                && pollingActive && vehiclePanelFastRequested;
        boolean changed = allowFast != vehicleFastMode;
        if (changed) {
            vehicleFastMode = allowFast;
            vehicle.setFastMode(allowFast);
        }
        if (fastVehicleTask != null && !allowFast) {
            fastVehicleTask.cancel(false);
            fastVehicleTask = null;
        }
        if (!allowFast || fastVehicleTask != null) return;
        try {
            lastFastVehicleRunAt = 0L;
            fastVehicleTask = vehicleExec.scheduleAtFixedRate(new Runnable() {
                @Override
                public void run() {
                    if (!vehicleFastMode || released) return;
                    long now = SystemClock.elapsedRealtime();
                    if (lastFastVehicleRunAt != 0L && (now - lastFastVehicleRunAt) < 200L) return;
                    lastFastVehicleRunAt = now;
                    refreshVehicleNow(false);
                }
            }, 0L, 250L, TimeUnit.MILLISECONDS);
        } catch (RejectedExecutionException ignored) {
        }
    }

    private void startExternalActivity(final Intent intent) {
        if (intent == null) return;
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    EmbeddedApps emb = embedded;
                    if (emb != null) emb.suspendForExternalActivity();
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    act.startActivity(intent);
                } catch (Throwable ignored) {
                    restoreAfterExternalLaunchFailure("无法打开系统页面");
                }
            }
        });
    }

    /** 启动失败不会产生 onResume，必须在当前仍前台时主动恢复已挂起的卡片。 */
    private void restoreAfterExternalLaunchFailure(String message) {
        EmbeddedApps emb = embedded;
        if (emb != null) emb.restoreAfterExternalLaunchFailure();
        toast(message);
    }

    /* ───────── 设备 ───────── */

    @JavascriptInterface
    public String platform() {
        JSONObject o = J.obj();
        DisplayMetrics dm = new DisplayMetrics();
        try {
            act.getWindowManager().getDefaultDisplay().getMetrics(dm);
        } catch (Throwable ignored) {
        }
        String primaryAbi = (Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0)
                ? Build.SUPPORTED_ABIS[0] : "";
        boolean isEmu = primaryAbi.startsWith("x86")
                || (Build.HARDWARE != null && (Build.HARDWARE.contains("goldfish") || Build.HARDWARE.contains("ranchu")));
        J.put(o, "sdk", Build.VERSION.SDK_INT);
        J.put(o, "abi", primaryAbi);
        J.put(o, "isEmulator", isEmu);
        J.put(o, "brand", Build.BRAND);
        J.put(o, "model", Build.MODEL);
        J.put(o, "display", dm.widthPixels + "x" + dm.heightPixels);
        J.put(o, "isCar", act.getPackageManager().hasSystemFeature(PackageManager.FEATURE_AUTOMOTIVE));
        J.put(o, "version", appVersion());
        return o.toString();
    }

    /* ───────── 声浪输出设备 ───────── */

    @JavascriptInterface
    public String embeddedStatus() {
        EmbeddedApps emb = embedded;
        return emb == null ? "{}" : emb.status();
    }

    @JavascriptInterface
    public String adbStatus() {
        return LocalAdbShell.statusJson();
    }

    @JavascriptInterface
    public String getAdbPassword() {
        return LocalAdbShell.getShellPassword(act);
    }

    @JavascriptInterface
    public void setAdbPassword(String pwd) {
        LocalAdbShell.setShellPassword(act, pwd);
    }

    @JavascriptInterface
    public String adbReconnect() {
        LocalAdbShell.reconnectAsync(act, new LocalAdbShell.ReconnectCallback() {
            @Override
            public void onResult(String statusJson) {
                EmbeddedApps emb = embedded;
                if (emb != null) emb.notifyAdbStatus(statusJson);
            }
        });
        return LocalAdbShell.statusJson();
    }

    @JavascriptInterface
    public void openEmbedded(String slotId, String pkg, double x, double y, double w, double h, double vw, double vh) {
        EmbeddedApps emb = embedded;
        if (emb != null) emb.open(slotId, pkg, x, y, w, h, vw, vh, "auto");
    }

    @JavascriptInterface
    public void openEmbeddedWithMode(String slotId, String pkg, double x, double y, double w, double h, double vw, double vh, String mode) {
        EmbeddedApps emb = embedded;
        if (emb != null) emb.open(slotId, pkg, x, y, w, h, vw, vh, mode);
    }

    private void refreshClonesCache(boolean notifyIfNonEmpty) {
        JSONArray arr = new JSONArray();
        if (FlynnApplication.isSandboxSupported()) {
            try {
                List<android.content.pm.PackageInfo> list =
                        top.niunaijun.blackbox.BlackBoxCore.get().getInstalledPackages(0, 0);
                if (list != null) {
                    for (android.content.pm.PackageInfo pi : list) {
                        if (pi != null && pi.packageName != null && !pi.packageName.isEmpty()) {
                            arr.put(pi.packageName);
                        }
                    }
                }
            } catch (Throwable ignored) {
            }
        }
        cachedClonesJson = arr.toString();
        if (notifyIfNonEmpty && arr.length() > 0) {
            notifyCloneUpdated("sync", "", true, "");
        }
    }

    private void ensureHostLocationPermission() {
        if (Build.VERSION.SDK_INT < 23) return;
        try {
            boolean fine = act.checkSelfPermission(android.Manifest.permission.ACCESS_FINE_LOCATION)
                    == PackageManager.PERMISSION_GRANTED;
            if (fine) return;
            if (LocalAdbShell.isConnected()) {
                String selfPkg = act.getPackageName();
                if (LocalAdbShell.isValidPackage(selfPkg)) {
                    String qPkg = LocalAdbShell.shellQuote(selfPkg);
                    LocalAdbShell.exec(act,
                            "pm grant " + qPkg + " android.permission.ACCESS_FINE_LOCATION 2>/dev/null; "
                                    + "pm grant " + qPkg + " android.permission.ACCESS_COARSE_LOCATION 2>/dev/null; "
                                    + "pm grant " + qPkg + " android.permission.ACCESS_BACKGROUND_LOCATION 2>/dev/null",
                            3000L);
                }
            } else {
                act.runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            act.requestPermissions(new String[]{
                                    android.Manifest.permission.ACCESS_FINE_LOCATION,
                                    android.Manifest.permission.ACCESS_COARSE_LOCATION
                            }, 2002);
                        } catch (Throwable ignored) {
                        }
                    }
                });
            }
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public String listClones() {
        return cachedClonesJson;
    }

    @JavascriptInterface
    public void createClone(final String pkg) {
        if (pkg == null || pkg.isEmpty()) return;
        if (!FlynnApplication.isSandboxSupported()) {
            notifyCloneUpdated("create", pkg, false, "当前系统不支持虚拟沙箱");
            return;
        }
        if (!pendingCloneOps.add(pkg)) return;
        postClone(new Runnable() {
            @Override
            public void run() {
                try {
                    ensureHostLocationPermission();
                    top.niunaijun.blackbox.BlackBoxCore core = top.niunaijun.blackbox.BlackBoxCore.get();
                    if (core.isInstalled(pkg, 0)) {
                        refreshClonesCache(false);
                        notifyCloneUpdated("create", pkg, true, "已存在分身");
                        return;
                    }
                    top.niunaijun.blackbox.entity.pm.InstallResult res = core.installPackageAsUser(pkg, 0);
                    boolean ok = res != null && res.success;
                    refreshClonesCache(false);
                    notifyCloneUpdated("create", pkg, ok, ok ? "" : (res != null && res.msg != null ? res.msg : "导入失败"));
                } catch (Throwable t) {
                    notifyCloneUpdated("create", pkg, false, t.getMessage() == null ? "创建异常" : t.getMessage());
                } finally {
                    pendingCloneOps.remove(pkg);
                }
            }
        });
    }

    @JavascriptInterface
    public void removeClone(final String pkg) {
        if (pkg == null || pkg.isEmpty()) return;
        if (!FlynnApplication.isSandboxSupported()) {
            notifyCloneUpdated("remove", pkg, false, "当前系统不支持虚拟沙箱");
            return;
        }
        if (!pendingCloneOps.add(pkg)) return;
        postClone(new Runnable() {
            @Override
            public void run() {
                try {
                    top.niunaijun.blackbox.BlackBoxCore core = top.niunaijun.blackbox.BlackBoxCore.get();
                    try { core.stopPackage(pkg, 0); } catch (Throwable ignored) {}
                    core.uninstallPackageAsUser(pkg, 0);
                    refreshClonesCache(false);
                    notifyCloneUpdated("remove", pkg, true, "");
                } catch (Throwable t) {
                    notifyCloneUpdated("remove", pkg, false, t.getMessage() == null ? "删除失败" : t.getMessage());
                } finally {
                    pendingCloneOps.remove(pkg);
                }
            }
        });
    }

    private void notifyCloneUpdated(final String action, final String pkg, final boolean ok, final String msg) {
        final JSONObject o = J.obj();
        J.put(o, "action", action);
        J.put(o, "pkg", pkg);
        J.put(o, "ok", ok);
        J.put(o, "msg", msg == null ? "" : msg);
        final String payload = safeJsJson(o.toString());
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                android.webkit.WebView w = web;
                if (w != null && !released) {
                    try {
                        w.evaluateJavascript(
                                "(function(){try{window.onCloneUpdated&&window.onCloneUpdated(" + payload + ")}catch(e){}})()",
                                null);
                    } catch (Throwable ignored) {}
                }
            }
        });
    }

    @JavascriptInterface
    public void resizeEmbedded(String slotId, double x, double y, double w, double h, double vw, double vh) {
        EmbeddedApps emb = embedded;
        if (emb != null) emb.updateBounds(slotId, x, y, w, h, vw, vh);
    }

    @JavascriptInterface
    public boolean refitEmbedded(String slotId) {
        EmbeddedApps emb = embedded;
        return emb != null && emb.refitSlot(slotId);
    }

    @JavascriptInterface
    public void closeEmbedded(String slotId) {
        EmbeddedApps emb = embedded;
        if (emb != null) emb.hide(slotId);
    }

    @JavascriptInterface
    public void closeAllEmbedded() {
        EmbeddedApps emb = embedded;
        if (emb != null) emb.hideAll();
    }

    @JavascriptInterface
    public void setEmbeddedVisible(String slotId, boolean visible) {
        EmbeddedApps emb = embedded;
        if (emb != null) emb.setVisible(slotId, visible);
    }

    @JavascriptInterface
    public void setEmbeddedTouchExclusions(String rectsJson, double vw, double vh) {
        EmbeddedApps emb = embedded;
        if (emb != null) emb.setTouchExclusions(rectsJson, vw, vh);
    }

    /* ───────── 应用 ───────── */

    private void loadAppsDiskCache() {
        File f = new File(act.getCacheDir(), "apps_cache_v2.json");
        if (!f.exists() || f.length() <= 2) return;
        FileInputStream fis = null;
        try {
            byte[] buf = new byte[(int) f.length()];
            fis = new FileInputStream(f);
            int off = 0, n;
            while (off < buf.length && (n = fis.read(buf, off, buf.length - off)) > 0) off += n;
            String s = new String(buf, 0, off, "UTF-8");
            if (s.startsWith("[")) {
                boolean updated = false;
                synchronized (appsLock) {
                    if (cachedAppsJson == null) {
                        cachedAppsJson = s;
                        cachedAppsAt = SystemClock.elapsedRealtime();
                        updated = true;
                    }
                }
                if (updated) notifyAppsUpdated();
            }
        } catch (Throwable ignored) {
        } finally {
            if (fis != null) try { fis.close(); } catch (Throwable ignored) {}
        }
    }

    private void saveAppsDiskCache(String json) {
        if (json == null || json.length() <= 2) return;
        try {
            File f = new File(act.getCacheDir(), "apps_cache_v2.json");
            writeFileAtomic(f, json.getBytes("UTF-8"));
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public String apps() {
        String snap = cachedAppsJson;
        if (snap != null) return snap;
        return queryApps(false);
    }

    @JavascriptInterface
    public String refreshApps() {
        postBg(new Runnable() {
            @Override
            public void run() {
                queryApps(true);
            }
        });
        return cachedAppsJson != null ? cachedAppsJson : queryApps(false);
    }

    private String queryApps(boolean force) {
        synchronized (appsLock) {
            long now = SystemClock.elapsedRealtime();
            if (!force && cachedAppsJson != null && (now - cachedAppsAt) < 30000L) {
                return cachedAppsJson;
            }
            JSONArray out = new JSONArray();
            try {
                PackageManager pm = act.getPackageManager();
                Intent main = new Intent(Intent.ACTION_MAIN, null);
                main.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> list = pm.queryIntentActivities(main, 0);
                List<JSONObject> rows = new ArrayList<JSONObject>(list.size());
                Set<String> seen = new HashSet<String>(list.size());
                String selfPkg = act.getPackageName();
                for (int i = 0; i < list.size(); i++) {
                    ResolveInfo ri = list.get(i);
                    if (ri == null || ri.activityInfo == null) continue;
                    String pkg = ri.activityInfo.packageName;
                    if (pkg == null || pkg.equals(selfPkg) || !seen.add(pkg)) continue;
                    ApplicationInfo ai = ri.activityInfo.applicationInfo;
                    if (ai == null) {
                        try {
                            ai = pm.getApplicationInfo(pkg, 0);
                        } catch (Throwable ignored) {
                        }
                    }
                    JSONObject o = J.obj();
                    CharSequence label = ri.loadLabel(pm);
                    J.put(o, "name", label == null ? pkg : label.toString());
                    J.put(o, "pkg", pkg);
                    J.put(o, "system", ai != null && Icons.isSystem(ai));
                    J.put(o, "icon", Icons.dataUrl(act, pkg));
                    rows.add(o);
                }
                Collections.sort(rows, new Comparator<JSONObject>() {
                    @Override
                    public int compare(JSONObject a, JSONObject b) {
                        return a.optString("name").compareToIgnoreCase(b.optString("name"));
                    }
                });
                for (int i = 0; i < rows.size(); i++) out.put(rows.get(i));
                cachedAppCount = rows.size();
            } catch (Throwable ignored) {
            }
            String prev = cachedAppsJson;
            String built = out.toString();
            cachedAppsJson = built;
            cachedAppsAt = now;
            saveAppsDiskCache(built);
            if (prev == null || !built.equals(prev)) {
                notifyAppsUpdated();
            }
            return built;
        }
    }

    private void registerPackageReceiver() {
        try {
            pkgReceiver = new android.content.BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (released) return;
                    try {
                        Uri data = intent != null ? intent.getData() : null;
                        String pkg = data != null ? data.getSchemeSpecificPart() : null;
                        if (pkg != null && !pkg.isEmpty()) {
                            Icons.invalidate(pkg);
                        }
                    } catch (Throwable ignored) {
                    }
                    cachedAppsAt = 0L;
                    postBg(new Runnable() {
                        @Override
                        public void run() {
                            queryApps(true);
                        }
                    });
                }
            };
            IntentFilter f = new IntentFilter();
            f.addAction(Intent.ACTION_PACKAGE_ADDED);
            f.addAction(Intent.ACTION_PACKAGE_REMOVED);
            f.addAction(Intent.ACTION_PACKAGE_REPLACED);
            f.addDataScheme("package");
            if (Build.VERSION.SDK_INT >= 33) {
                act.registerReceiver(pkgReceiver, f, Context.RECEIVER_EXPORTED);
            } else {
                act.registerReceiver(pkgReceiver, f);
            }
        } catch (Throwable ignored) {
        }
    }

    private void notifyAppsUpdated() {
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                android.webkit.WebView w = web;
                if (w == null || released) return;
                try {
                    w.evaluateJavascript("(function(){try{window.onAppsUpdated&&window.onAppsUpdated()}catch(e){}})()", null);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    private int countAppsFast() {
        return cachedAppCount >= 0 ? cachedAppCount : 0;
    }

    @JavascriptInterface
    public String icon(String pkg) {
        return Icons.dataUrl(act, pkg);
    }

    @JavascriptInterface
    public boolean launch(String pkg) {
        try {
            Intent i = act.getPackageManager().getLaunchIntentForPackage(pkg);
            if (i == null) return false;
            startExternalActivity(i);
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    @JavascriptInterface
    public void uninstall(String pkg) {
        if (pkg == null || pkg.isEmpty()) return;
        try {
            Intent i = new Intent(Intent.ACTION_DELETE, Uri.fromParts("package", pkg, null));
            startExternalActivity(i);
            cachedAppsAt = 0L;
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public void appInfo(String pkg) {
        if (pkg == null || pkg.isEmpty()) return;
        try {
            Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", pkg, null));
            startExternalActivity(i);
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public boolean stop(final String pkg) {
        if (pkg == null || pkg.isEmpty()) return false;
        postFast(new Runnable() {
            @Override
            public void run() {
                try {
                    ActivityManager am = (ActivityManager) act.getSystemService(Context.ACTIVITY_SERVICE);
                    if (am != null) am.killBackgroundProcesses(pkg);
                } catch (Throwable ignored) {}
            }
        });
        return true;
    }

    /* ───────── 状态 / 快捷开关（后台定时快照，JavaBridge 0ms 纯内存返回） ───────── */

    @JavascriptInterface
    public String status() {
        return cachedStatusJson;
    }

    private void refreshStatusNow() {
        JSONObject o = J.obj();
        try {
            BatteryManager bm = (BatteryManager) act.getSystemService(Context.BATTERY_SERVICE);
            int level = bm == null ? -1 : bm.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
            if (level < 0 || level > 100) level = -1;
            Intent bi = act.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            int plugged = bi == null ? 0 : bi.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
            if (level < 0 && bi != null) {
                int raw = bi.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = bi.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                if (raw >= 0 && scale > 0) level = Math.round(raw * 100f / scale);
            }
            J.put(o, "battery", level);
            J.put(o, "charging", plugged != 0);
        } catch (Throwable ignored) {
        }
        try {
            ConnectivityManager cm = (ConnectivityManager) act.getSystemService(Context.CONNECTIVITY_SERVICE);
            NetworkInfo ni = cm == null ? null : cm.getActiveNetworkInfo();
            J.put(o, "net", ni == null ? "none" : (ni.getTypeName() == null ? "none" : ni.getTypeName()));
            J.put(o, "online", ni != null && ni.isConnected());
        } catch (Throwable ignored) {
        }
        try {
            WifiManager wm = (WifiManager) act.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
            J.put(o, "wifi", wm != null && wm.isWifiEnabled());
        } catch (Throwable ignored) {
        }
        try {
            BluetoothAdapter ba = BluetoothAdapter.getDefaultAdapter();
            J.put(o, "bt", ba != null && ba.isEnabled());
        } catch (Throwable ignored) {
        }
        try {
            ActivityManager am = (ActivityManager) act.getSystemService(Context.ACTIVITY_SERVICE);
            if (am != null) {
                ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                if (mi.totalMem > 0) {
                    int usedPct = Math.round((mi.totalMem - mi.availMem) * 100f / mi.totalMem);
                    J.put(o, "mem", Math.max(0, Math.min(100, usedPct)));
                }
            }
        } catch (Throwable ignored) {
        }
        try {
            int vol = readVolumeRaw();
            int bri = readBrightnessRaw();
            cachedVolumePct = vol;
            cachedBrightnessPct = bri;
            J.put(o, "volume", vol);
            J.put(o, "brightness", bri);
        } catch (Throwable ignored) {
        }
        J.put(o, "time", System.currentTimeMillis());
        cachedStatusJson = o.toString();
    }

    private int readVolumeRaw() {
        try {
            AudioManager am = (AudioManager) act.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return cachedVolumePct;
            int max = Math.max(1, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC));
            return Math.round(am.getStreamVolume(AudioManager.STREAM_MUSIC) * 100f / max);
        } catch (Throwable t) {
            return cachedVolumePct;
        }
    }

    private int readBrightnessRaw() {
        if (windowBrightnessPct >= 0) return windowBrightnessPct;
        try {
            int sys = Settings.System.getInt(act.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS);
            int max = sys > 255 ? (sys > 1023 ? 4095 : 1023) : 255;
            return Math.max(5, Math.min(100, Math.round(sys * 100f / max)));
        } catch (Throwable t) {
            return cachedBrightnessPct;
        }
    }

    @JavascriptInterface
    public int volume() {
        return cachedVolumePct;
    }

    @JavascriptInterface
    public void setVolume(final int pct) {
        final int clamped = Math.max(0, Math.min(100, pct));
        cachedVolumePct = clamped;
        postFast(new Runnable() {
            @Override
            public void run() {
                try {
                    AudioManager am = (AudioManager) act.getSystemService(Context.AUDIO_SERVICE);
                    if (am == null) return;
                    int max = am.getStreamMaxVolume(AudioManager.STREAM_MUSIC);
                    int v = Math.round(clamped * max / 100f);
                    am.setStreamVolume(AudioManager.STREAM_MUSIC, v, 0);
                } catch (Throwable ignored) {
                }
            }
        });
    }

    @JavascriptInterface
    public int brightness() {
        return windowBrightnessPct >= 0 ? windowBrightnessPct : cachedBrightnessPct;
    }

    @JavascriptInterface
    public void setBrightness(int pct) {
        final int v = Math.max(5, Math.min(100, pct));
        windowBrightnessPct = v;
        cachedBrightnessPct = v;
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    WindowManager.LayoutParams lp = act.getWindow().getAttributes();
                    lp.screenBrightness = v / 100f;
                    act.getWindow().setAttributes(lp);
                } catch (Throwable ignored) {
                }
            }
        });
        postFast(new Runnable() {
            @Override
            public void run() {
                try {
                    if (Build.VERSION.SDK_INT < 23 || Settings.System.canWrite(act)) {
                        Settings.System.putInt(act.getContentResolver(), Settings.System.SCREEN_BRIGHTNESS,
                                Math.round(v * 255f / 100f));
                    }
                } catch (Throwable ignored) {
                }
            }
        });
    }

    @JavascriptInterface
    public void openPanel(String what) {
        try {
            Intent i = new Intent(Settings.ACTION_SETTINGS);
            if ("wifi".equals(what)) i = new Intent(Settings.ACTION_WIFI_SETTINGS);
            else if ("bt".equals(what)) i = new Intent(Settings.ACTION_BLUETOOTH_SETTINGS);
            else if ("display".equals(what)) i = new Intent(Settings.ACTION_DISPLAY_SETTINGS);
            else if ("sound".equals(what)) i = new Intent(Settings.ACTION_SOUND_SETTINGS);
            startExternalActivity(i);
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public void wallpaper(boolean pick) {
        try {
            Intent i = new Intent(Intent.ACTION_SET_WALLPAPER);
            startExternalActivity(i);
        } catch (Throwable ignored) {
        }
    }

    /* ───────── 设置持久化（与内部私有路径隔离） ───────── */

    @JavascriptInterface
    public String prefs(String op, String key, String val) {
        try {
            if ("get".equals(op)) return sp.getString(key, val == null ? "" : val);
            if ("put".equals(op)) {
                sp.edit().putString(key, val == null ? "" : val).apply();
                return val == null ? "" : val;
            }
            if ("all".equals(op)) {
                JSONObject o = J.obj();
                Map<String, ?> all = sp.getAll();
                for (Map.Entry<String, ?> e : all.entrySet()) {
                    Object v = e.getValue();
                    o.put(e.getKey(), v == null ? "" : v.toString());
                }
                return o.toString();
            }
            if ("del".equals(op)) {
                sp.edit().remove(key).apply();
                return "";
            }
        } catch (Throwable ignored) {
        }
        return "";
    }

    /* ───────── 音乐（优先同步第三方 MediaSession，无外部会话时回退本地播放） ───────── */

    @JavascriptInterface
    public boolean hasMediaAccess() {
        boolean has = sysMedia.hasAccess();
        cachedMediaAccess = has;
        return has;
    }

    @JavascriptInterface
    public void openMediaAccess() {
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    EmbeddedApps emb = embedded;
                    if (emb != null) emb.suspendForExternalActivity();
                    if (!sysMedia.openAccessSettings(act)) restoreAfterExternalLaunchFailure("无法打开通知权限设置");
                } catch (Throwable ignored) { restoreAfterExternalLaunchFailure("无法打开通知权限设置"); }
            }
        });
    }

    @JavascriptInterface
    public String tracks() {
        return media.list().toString();
    }

    @JavascriptInterface
    public long rescanMedia() {
        return media.rescan();
    }

    @JavascriptInterface
    public String mediaScanState() {
        return media.scanState().toString();
    }

    @JavascriptInterface
    public boolean selectMediaSource(final String source) {
        if (!"local".equals(source) && !"session".equals(source)) return false;
        final int selection = selectMediaSourceInternal(source);
        if ("session".equals(source)) {
            sysMedia.selectPackage("");
            postFast(new Runnable() { @Override public void run() {
                if (selection == mediaSelectionGeneration.get()) media.pause();
            } });
        }
        postBg(refreshMediaJob);
        return true;
    }

    private int selectMediaSourceInternal(String source) {
        synchronized (mediaSelectionGeneration) {
            selectedMediaSource = source;
            return mediaSelectionGeneration.incrementAndGet();
        }
    }

    private boolean useSystemMedia() {
        return "session".equals(selectedMediaSource) || ("auto".equals(selectedMediaSource)
                && !media.hasSelection() && sysMedia.hasActiveSession());
    }

    @JavascriptInterface
    public void playIndex(final int i) {
        final int selection = selectMediaSourceInternal("local");
        postFast(new Runnable() {
            @Override
            public void run() {
                if (selection != mediaSelectionGeneration.get()) return;
                media.playIndex(i);
                postBg(refreshMediaJob);
            }
        });
    }

    @JavascriptInterface
    public void toggle() {
        final int selection = mediaSelectionGeneration.get();
        postFast(new Runnable() {
            @Override
            public void run() {
                if (selection != mediaSelectionGeneration.get()) return;
                if (useSystemMedia()) sysMedia.toggle(); else media.toggle();
                postBg(refreshMediaJob);
            }
        });
    }

    /** 未在播放时：启动用户选择的默认音乐 App（如 QQ音乐），仅针对该包或系统播放键尝试续播 */
    @JavascriptInterface
    public boolean launchAndPlayMusic(final String pkg) {
        if (pkg == null || pkg.isEmpty()) return false;
        boolean ok = launch(pkg);
        if (ok) {
            final int selection = selectMediaSourceInternal("session");
            sysMedia.selectPackage(pkg);
            postFast(new Runnable() { @Override public void run() {
                if (selection == mediaSelectionGeneration.get()) media.pause();
            } });
            scheduleBg(new Runnable() {
                @Override
                public void run() {
                    if (selection != mediaSelectionGeneration.get() || !"session".equals(selectedMediaSource)) return;
                    try {
                        if (sysMedia.isPlaying()) return;
                        if (sysMedia.playForPackage(pkg)) return;
                        AudioManager am = (AudioManager) act.getSystemService(Context.AUDIO_SERVICE);
                        if (am != null) {
                            long now = SystemClock.uptimeMillis();
                            am.dispatchMediaKeyEvent(new android.view.KeyEvent(now, now,
                                    android.view.KeyEvent.ACTION_DOWN, android.view.KeyEvent.KEYCODE_MEDIA_PLAY, 0));
                            am.dispatchMediaKeyEvent(new android.view.KeyEvent(now, now,
                                    android.view.KeyEvent.ACTION_UP, android.view.KeyEvent.KEYCODE_MEDIA_PLAY, 0));
                        }
                    } catch (Throwable ignored) {
                    }
                }
            }, 1500L);
        }
        return ok;
    }

    @JavascriptInterface
    public void next() {
        final int selection = mediaSelectionGeneration.get();
        postFast(new Runnable() {
            @Override
            public void run() {
                if (selection != mediaSelectionGeneration.get()) return;
                if (useSystemMedia()) sysMedia.next(); else media.next();
                postBg(refreshMediaJob);
            }
        });
    }

    @JavascriptInterface
    public void prev() {
        final int selection = mediaSelectionGeneration.get();
        postFast(new Runnable() {
            @Override
            public void run() {
                if (selection != mediaSelectionGeneration.get()) return;
                if (useSystemMedia()) sysMedia.prev(); else media.prev();
                postBg(refreshMediaJob);
            }
        });
    }

    @JavascriptInterface
    public void seek(final int ms) {
        final int selection = mediaSelectionGeneration.get();
        postFast(new Runnable() {
            @Override
            public void run() {
                if (selection != mediaSelectionGeneration.get()) return;
                if (useSystemMedia()) sysMedia.seek(ms); else media.seek(ms);
                postBg(refreshMediaJob);
            }
        });
    }

    @JavascriptInterface
    public void setLoopMode(final int mode) {
        media.setLoopMode(mode);
    }

    private void refreshMediaNow() {
        try {
            boolean hasAcc = sysMedia.hasAccess();
            cachedMediaAccess = hasAcc;
            int selection = mediaSelectionGeneration.get();
            JSONObject full = null;
            boolean systemSource = useSystemMedia();
            if (systemSource) {
                full = sysMedia.snapshot(null);
            }
            if (full == null) {
                if (systemSource) {
                    // 显式选择的第三方会话暂时不可用时保留来源，不把本地暂停曲目冒充会话。
                    full = J.obj();
                    J.put(full, "source", "session");
                    J.put(full, "playing", false);
                    J.put(full, "index", -1);
                    for (String field : new String[]{"title", "artist", "album", "art", "artKey",
                            "sourcePkg", "sourceName", "lyric", "lyricPrev", "lyricNext"}) {
                        J.put(full, field, "");
                    }
                    J.put(full, "pos", 0);
                    J.put(full, "dur", 0);
                    J.put(full, "count", 0);
                    J.put(full, "loop", 0);
                    J.put(full, "mediaAccess", hasAcc);
                    J.put(full, "unavailable", true);
                } else {
                    full = media.state(null);
                    J.put(full, "source", "local");
                    J.put(full, "mediaAccess", hasAcc);
                }
            }
            JSONObject scan = media.scanState();
            J.put(full, "scanGeneration", scan.optLong("generation"));
            J.put(full, "scanCompletedGeneration", scan.optLong("completedGeneration"));
            J.put(full, "scanning", scan.optBoolean("scanning"));
            J.put(full, "scanError", scan.optString("error"));
            String key = full.optString("artKey", "");
            String art = full.optString("art", "");
            full.remove("art");
            // 仅每 850ms 序列化轻量无封面 JSON，含 Base64 封面的 JSON 按需懒构建
            String withoutArt = full.toString();
            if (selection == mediaSelectionGeneration.get()) latestMedia = new MediaSnap(withoutArt, art, key);
        } catch (Throwable ignored) {
        }
    }

    @JavascriptInterface
    public String mediaState() {
        return mediaStateDelta(null);
    }

    @JavascriptInterface
    public String mediaStateDelta(String lastArtKey) {
        MediaSnap snap = latestMedia;
        if (snap == null) {
            return "{\"playing\":false,\"index\":-1,\"title\":\"\",\"artist\":\"\",\"album\":\"\",\"pos\":0,\"dur\":0,\"artKey\":\"\",\"art\":\"\",\"loop\":0,\"count\":0,\"source\":\"local\",\"mediaAccess\":"
                    + (cachedMediaAccess ? "true" : "false") + "}";
        }
        if ("__skip__".equals(lastArtKey) || (lastArtKey != null && !lastArtKey.isEmpty() && lastArtKey.equals(snap.artKey))) {
            return snap.jsonWithoutArt;
        }
        return snap.getJsonWithArt();
    }

    /* ───────── 诊断 ───────── */

    @JavascriptInterface
    public String diag() {
        JSONObject o = J.obj();
        try {
            J.put(o, "package", act.getPackageName());
            J.put(o, "version", appVersion());
            J.put(o, "sdk", Build.VERSION.SDK_INT);
            J.put(o, "model", Build.MODEL);
            J.put(o, "manufacturer", Build.MANUFACTURER);
            J.put(o, "tracks", media.sizeFast());
            J.put(o, "mediaAccess", cachedMediaAccess);
            J.put(o, "media", mediaStateDelta("__skip__"));
            J.put(o, "apps", countAppsFast());
            J.put(o, "vehicle", cachedVehicleJson);
            EmbeddedApps emb = embedded;
            J.put(o, "embedded", emb == null ? "{}" : emb.status());
            J.put(o, "adbStatus", LocalAdbShell.statusJson());
            J.put(o, "adbDiag", LocalAdbShell.getLastLaunchDiag());
            int perm = -1;
            try {
                perm = act.checkSelfPermission(android.Manifest.permission.READ_MEDIA_AUDIO);
            } catch (Throwable ignored) {
            }
            J.put(o, "readMediaAudio", perm);
            try {
                J.put(o, "readStorage", act.checkSelfPermission(android.Manifest.permission.READ_EXTERNAL_STORAGE));
            } catch (Throwable ignored) {
            }
            J.put(o, "externalStorage", android.os.Environment.getExternalStorageState());
        } catch (Throwable e) {
            J.put(o, "error", String.valueOf(e));
        }
        return o.toString();
    }

    /* ───────── 车控（独立单线程 vehicleExec 隔离，绝不阻塞音乐歌词/状态轮询） ───────── */

    private void refreshVehicleNow(boolean force) {
        if (released) return;
        try {
            String json = vehicle.snapshot(force).toString();
            cachedVehicleJson = json;
            lastVehicleRefreshAt = SystemClock.elapsedRealtime();
        } catch (Throwable ignored) {
        }
    }

    public String vehicle() {
        // 高频模式由独立 vehicleExec 的 fastVehicleTask 节流驱动，绝不随前端 100ms 轮询重复入队堆积
        if (!vehicleFastMode) {
            long now = SystemClock.elapsedRealtime();
            if ((lastVehicleRefreshAt == 0L || (now - lastVehicleRefreshAt) > 2500L)
                    && vehicleRefreshInFlight.compareAndSet(false, true)) {
                postVehicle(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            refreshVehicleNow(false);
                        } finally {
                            vehicleRefreshInFlight.set(false);
                        }
                    }
                });
            }
        }
        return cachedVehicleJson;
    }

    @JavascriptInterface
    public void setVehicleFastMode(final boolean fast) {
        synchronized (pollLock) {
            vehiclePanelFastRequested = fast;
            updateVehicleFastModeLocked();
        }
    }

    @JavascriptInterface
    public void refreshVehicle() {
        if (!vehicleForceQueued.compareAndSet(false, true)) return;
        postVehicle(new Runnable() {
            @Override
            public void run() {
                vehicleForceQueued.set(false);
                refreshVehicleNow(true);
            }
        });
    }

    @JavascriptInterface
    public void pickCardPhoto() {
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    EmbeddedApps emb = embedded;
                    if (emb != null) emb.suspendForExternalActivity();
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType("image/*");
                    act.startActivityForResult(i, MainActivity.REQ_PICK_PHOTO);
                } catch (Throwable t) {
                    try {
                        Intent i2 = new Intent(Intent.ACTION_PICK);
                        i2.setType("image/*");
                        act.startActivityForResult(i2, MainActivity.REQ_PICK_PHOTO);
                    } catch (Throwable ignored) {
                        restoreAfterExternalLaunchFailure("无法打开照片选择器");
                    }
                }
            }
        });
    }

    @JavascriptInterface
    public String getCardPhoto() {
        synchronized (cardPhotoGeneration) {
            String hit = cachedCardPhoto;
            if (hit != null) return hit;
            try {
                File f = new File(act.getFilesDir(), "card_photo.jpg");
                if (!f.exists() || f.length() <= 0 || f.length() > 8L * 1024L * 1024L) {
                    cachedCardPhoto = "";
                    return "";
                }
                byte[] buf = new byte[(int) f.length()];
                int off = 0, n;
                FileInputStream fis = new FileInputStream(f);
                try {
                    while (off < buf.length && (n = fis.read(buf, off, buf.length - off)) > 0) off += n;
                } finally {
                    fis.close();
                }
                if (off <= 0) {
                    cachedCardPhoto = "";
                    return "";
                }
                String res = "data:image/jpeg;base64,"
                        + android.util.Base64.encodeToString(buf, 0, off, android.util.Base64.NO_WRAP);
                cachedCardPhoto = res;
                return res;
            } catch (Throwable ignored) {
                return "";
            }
        }
    }

    @JavascriptInterface
    public void clearCardPhoto() {
        synchronized (cardPhotoGeneration) {
            cardPhotoGeneration.incrementAndGet();
            cachedCardPhoto = "";
            // 清除和导入使用同一队列，旧清除不得晚于后一次新照片落盘。
            postImage(new Runnable() {
                @Override
                public void run() {
                    try {
                        File f = new File(act.getFilesDir(), "card_photo.jpg");
                        if (f.exists()) f.delete();
                    } catch (Throwable ignored) {
                    }
                }
            });
        }
    }

    void saveCardPhotoAsync(final Uri uri, final StringCallback cb) {
        synchronized (cardPhotoGeneration) {
            if (released) return;
            final int generation = cardPhotoGeneration.incrementAndGet();
            postImage(new Runnable() {
                @Override
                public void run() {
                    if (released || generation != cardPhotoGeneration.get()) return;
                    final String dataUrl = saveCardPhotoFromUri(uri, generation);
                    if (cb != null) act.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            synchronized (cardPhotoGeneration) {
                                // 已排入主线程的旧导入结果也必须服从最后一次清除或新导入。
                                if (!released && generation == cardPhotoGeneration.get()) cb.onResult(dataUrl);
                            }
                        }
                    });
                }
            });
        }
    }

    private String saveCardPhotoFromUri(Uri uri, int generation) {
        try {
            android.graphics.BitmapFactory.Options o1 = new android.graphics.BitmapFactory.Options();
            o1.inJustDecodeBounds = true;
            InputStream is1 = act.getContentResolver().openInputStream(uri);
            if (is1 != null) {
                try { android.graphics.BitmapFactory.decodeStream(is1, null, o1); } finally { is1.close(); }
            }
            int sample = 1;
            int maxDim = Math.max(o1.outWidth, o1.outHeight);
            while (maxDim / sample > 960) sample *= 2;
            android.graphics.BitmapFactory.Options o2 = new android.graphics.BitmapFactory.Options();
            o2.inSampleSize = sample;
            android.graphics.Bitmap bmp = null;
            InputStream is2 = act.getContentResolver().openInputStream(uri);
            if (is2 != null) {
                try { bmp = android.graphics.BitmapFactory.decodeStream(is2, null, o2); } finally { is2.close(); }
            }
            if (bmp == null) return "";
            ByteArrayOutputStream bos = new ByteArrayOutputStream(32768);
            try {
                bmp.compress(android.graphics.Bitmap.CompressFormat.JPEG, 86, bos);
            } finally {
                bmp.recycle();
            }
            byte[] bytes = bos.toByteArray();
            String res = "data:image/jpeg;base64,"
                    + android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP);
            synchronized (cardPhotoGeneration) {
                if (released || generation != cardPhotoGeneration.get()) return "";
                File out = new File(act.getFilesDir(), "card_photo.jpg");
                writeFileAtomic(out, bytes);
                cachedCardPhoto = res;
                return res;
            }
        } catch (Throwable ignored) {
            return "";
        }
    }

    @JavascriptInterface
    public void pickPetMedia() {
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    EmbeddedApps emb = embedded;
                    if (emb != null) emb.suspendForExternalActivity();
                    Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                    i.setType("*/*");
                    i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{
                            "video/mp4", "video/webm", "video/*", "image/gif", "image/webp"
                    });
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    act.startActivityForResult(Intent.createChooser(i, "选择宠物动态视频或动图 (MP4 / GIF)"),
                            MainActivity.REQ_PICK_PET_MEDIA);
                } catch (Throwable ignored) {
                    restoreAfterExternalLaunchFailure("无法打开系统文件选择器");
                }
            }
        });
    }

    @JavascriptInterface
    public String getPetMedia() {
        synchronized (petMediaGeneration) {
            try {
                if (!internalSp.getBoolean("pet.media.h264v1", false)) {
                    clearPetMedia();
                    internalSp.edit().putBoolean("pet.media.h264v1", true).apply();
                    return "";
                }
                String path = internalSp.getString("pet.media.path", "");
                String kind = internalSp.getString("pet.media.kind", "");
                if (path == null || path.isEmpty()) return "";
                File f = new File(path);
                if (!isSafePetMediaFile(f) || !f.exists() || f.length() <= 0) return "";
                JSONObject o = J.obj();
                J.put(o, "url", "file://" + f.getCanonicalPath() + "?v=" + f.lastModified());
                J.put(o, "kind", kind == null || kind.isEmpty() ? "video" : kind);
                return o.toString();
            } catch (Throwable t) {
                return "";
            }
        }
    }

    @JavascriptInterface
    public void clearPetMedia() {
        synchronized (petMediaGeneration) {
            petMediaGeneration.incrementAndGet();
            try {
                String old = internalSp.getString("pet.media.path", "");
                internalSp.edit().remove("pet.media.path").remove("pet.media.kind").apply();
                if (old != null && !old.isEmpty()) {
                    final File f = new File(old);
                    if (isSafePetMediaFile(f)) {
                        postImage(new Runnable() {
                            @Override
                            public void run() {
                                try { if (f.exists()) f.delete(); } catch (Throwable ignored) {}
                            }
                        });
                    }
                }
            } catch (Throwable ignored) {
            }
        }
    }

    void savePetMediaAsync(final Uri uri, final StringCallback cb) {
        synchronized (petMediaGeneration) {
            if (released) return;
            // 先完成旧格式迁移，首次轮询读取不能把正在导入的新媒体当作旧数据取消。
            getPetMedia();
            final int generation = petMediaGeneration.incrementAndGet();
            postImage(new Runnable() {
                @Override
                public void run() {
                    if (released || generation != petMediaGeneration.get()) return;
                    final String result = savePetMediaFromUri(uri, generation);
                    if (cb != null) act.runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            synchronized (petMediaGeneration) {
                                if (!released && generation == petMediaGeneration.get()) cb.onResult(result);
                            }
                        }
                    });
                }
            });
        }
    }

    private String savePetMediaFromUri(Uri uri, int generation) {
        InputStream in = null;
        FileOutputStream out = null;
        File tmpFile = null;
        try {
            String mime = act.getContentResolver().getType(uri);
            if (mime == null) mime = "";
            String lower = mime.toLowerCase(java.util.Locale.US);
            String ext = ".mp4";
            String kind = "video";
            if (lower.contains("gif")) { ext = ".gif"; kind = "image"; }
            else if (lower.contains("webp")) { ext = ".webp"; kind = "image"; }
            else if (lower.contains("webm")) { ext = ".webm"; kind = "video"; }
            else if (lower.startsWith("image/")) { ext = ".jpg"; kind = "image"; }

            in = act.getContentResolver().openInputStream(uri);
            if (in == null) return "";

            File dir = petMediaDir();
            long ts = System.currentTimeMillis();
            tmpFile = new File(dir, "pet_media_" + ts + ext + ".tmp");
            File dst = new File(dir, "pet_media_" + ts + ext);

            out = new FileOutputStream(tmpFile);
            byte[] buf = new byte[16384];
            int n;
            long total = 0L;
            final long maxBytes = 40L * 1024L * 1024L;
            boolean exceeded = false;
            while ((n = in.read(buf)) > 0) {
                total += n;
                if (total > maxBytes) {
                    exceeded = true;
                    break;
                }
                out.write(buf, 0, n);
            }
            out.flush();
            out.close();
            out = null;

            if (exceeded || total <= 0L) {
                try { tmpFile.delete(); } catch (Throwable ignored) {}
                if (exceeded) toast("文件超过 40MB 上限，请选择更小的视频或动图");
                return "";
            }
            synchronized (petMediaGeneration) {
                if (released || generation != petMediaGeneration.get() || !tmpFile.renameTo(dst)) {
                    try { tmpFile.delete(); } catch (Throwable ignored) {}
                    return "";
                }
                tmpFile = null;

                // 新文件完全落盘后再清理旧文件，并标记 h264v1 避免新安装用户首次调用 getPetMedia() 误删刚导入的视频
                String old = internalSp.getString("pet.media.path", "");
                internalSp.edit()
                        .putBoolean("pet.media.h264v1", true)
                        .putString("pet.media.path", dst.getCanonicalPath())
                        .putString("pet.media.kind", kind)
                        .apply();
                if (old != null && !old.isEmpty()) {
                    File oldFile = new File(old);
                    if (isSafePetMediaFile(oldFile) && !oldFile.getCanonicalPath().equals(dst.getCanonicalPath())) {
                        try { oldFile.delete(); } catch (Throwable ignored) {}
                    }
                }

                JSONObject o = J.obj();
                J.put(o, "url", "file://" + dst.getCanonicalPath() + "?v=" + dst.lastModified());
                J.put(o, "kind", kind);
                return o.toString();
            }
        } catch (Throwable t) {
            if (tmpFile != null) try { tmpFile.delete(); } catch (Throwable ignored) {}
            return "";
        } finally {
            if (in != null) try { in.close(); } catch (Throwable ignored) {}
            if (out != null) try { out.close(); } catch (Throwable ignored) {}
        }
    }

    @JavascriptInterface
    public String weather() {
        return WeatherLookup.snapshot();
    }

    @JavascriptInterface
    public String refreshWeather() {
        return WeatherLookup.forceRefresh();
    }

    /** 返回车机原厂系统桌面（查找除本包外的系统 HOME 启动器，找不到则退后台） */
    @JavascriptInterface
    public void goSystemHome() {
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    EmbeddedApps emb = embedded;
                    if (emb != null) emb.suspendForExternalActivity();
                    PackageManager pm = act.getPackageManager();
                    Intent home = new Intent(Intent.ACTION_MAIN);
                    home.addCategory(Intent.CATEGORY_HOME);
                    List<ResolveInfo> list = pm.queryIntentActivities(home, PackageManager.MATCH_DEFAULT_ONLY);
                    String self = act.getPackageName();
                    if (list != null) {
                        for (int i = 0; i < list.size(); i++) {
                            ResolveInfo ri = list.get(i);
                            if (ri != null && ri.activityInfo != null
                                    && ri.activityInfo.packageName != null
                                    && !self.equals(ri.activityInfo.packageName)) {
                                Intent target = new Intent(Intent.ACTION_MAIN);
                                target.addCategory(Intent.CATEGORY_HOME);
                                target.setClassName(ri.activityInfo.packageName, ri.activityInfo.name);
                                target.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED);
                                act.startActivity(target);
                                return;
                            }
                        }
                    }
                    if (!act.moveTaskToBack(true)) restoreAfterExternalLaunchFailure("无法返回系统桌面");
                } catch (Throwable ignored) {
                    try {
                        if (!act.moveTaskToBack(true)) restoreAfterExternalLaunchFailure("无法返回系统桌面");
                    } catch (Throwable ignored2) { restoreAfterExternalLaunchFailure("无法返回系统桌面"); }
                }
            }
        });
    }

    /* ───────── 杂项 ───────── */

    @JavascriptInterface
    public boolean isSystemDark() {
        try {
            if (act instanceof MainActivity) {
                return ((MainActivity) act).isSystemNightMode();
            }
            int mode = act.getResources().getConfiguration().uiMode
                    & android.content.res.Configuration.UI_MODE_NIGHT_MASK;
            return mode == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        } catch (Throwable ignored) {
            return false;
        }
    }

    @JavascriptInterface
    public void setStatusBarAppearance(final boolean lightTheme) {
        if (act instanceof MainActivity) {
            ((MainActivity) act).updateStatusBarAppearance(lightTheme);
        }
    }

    @JavascriptInterface
    public void setBackdropStyle(final String theme, final String wallpaper) {
        if (act instanceof MainActivity) {
            ((MainActivity) act).updateBackdropStyle(theme, wallpaper);
        }
    }

    @JavascriptInterface
    public void setWebOverlayActive(final boolean active) {
        if (act instanceof MainActivity) {
            ((MainActivity) act).setWebOverlayActive(active);
        }
    }

    @JavascriptInterface
    public void toast(final String msg) {
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                android.widget.Toast.makeText(act, msg, android.widget.Toast.LENGTH_SHORT).show();
            }
        });
    }

    @JavascriptInterface
    public void exit() {
        act.runOnUiThread(new Runnable() {
            @Override
            public void run() {
                act.finishAffinity();
            }
        });
    }

    void onMediaPermissionGranted() {
        rescanMedia();
    }

    void onResume() {
        startBgPolling();
        postBg(new Runnable() {
            @Override
            public void run() {
                sysMedia.ensureBound();
                refreshMediaNow();
                refreshStatusNow();
            }
        });
    }

    void onStop() {
        stopBgPolling();
    }

    void invalidateAppsCache() {
        cachedAppsAt = 0L;
    }

    void release() {
        released = true;
        web = null;
        embedded = null;
        if (pkgReceiver != null) {
            try { act.unregisterReceiver(pkgReceiver); } catch (Throwable ignored) {}
            pkgReceiver = null;
        }
        stopBgPolling();
        bgExec.shutdownNow();
        // 使用 shutdown() 而非 shutdownNow() 避免粗暴打断共享静态 LocalAdbShell 正在执行的命令；异步释放 vehicle 绝不卡死主线程
        vehicleExec.shutdown();
        fastExec.shutdownNow();
        imageExec.shutdownNow();
        cloneExec.shutdownNow();
        media.release();
        final VehicleBridge vb = vehicle;
        Thread relT = new Thread(new Runnable() {
            @Override
            public void run() {
                try { vb.release(); } catch (Throwable ignored) {}
            }
        }, "FlynnVehicleRelease");
        relT.setDaemon(true);
        relT.start();
    }
}
