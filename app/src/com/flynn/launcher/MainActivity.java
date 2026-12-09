package com.flynn.launcher;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

public class MainActivity extends Activity {

    private static final int REQ_MEDIA = 1001;
    static final int REQ_PICK_PHOTO = 1002;
    static final int REQ_PICK_PET_MEDIA = 1003;
    private FrameLayout host;
    private View bgLayer;
    private FrameLayout embeddedHost;
    private volatile WebView web;
    private Bridge bridge;
    private EmbeddedApps embedded;
    private boolean lightStatusBarIcons = true;
    private String backdropTheme = "light";
    private String backdropWallpaper = "gradient";
    private volatile boolean webOverlayActive = false;
    private boolean rendererRecreateScheduled = false;
    private final Runnable reapplyBarsTask = new Runnable() {
        @Override
        public void run() {
            if (!isFinishing() && !isDestroyed()) {
                applyImmersive();
            }
        }
    };
    private final Runnable delayedRecreateTask = new Runnable() {
        @Override
        public void run() {
            rendererRecreateScheduled = false;
            if (!isFinishing() && !isDestroyed()) {
                lastRendererRecreateAt = System.currentTimeMillis();
                recreate();
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        loadStatusBarPrefs();
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        getWindow().setBackgroundDrawableResource(android.R.color.black);

        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setAllowContentAccess(false);
        s.setLoadsImagesAutomatically(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setTextZoom(100);
        if (Build.VERSION.SDK_INT >= 26) {
            try {
                // 保持桌面 WebView 渲染进程为高优先级，防止后台切回时被系统 OOM 杀掉变黑屏
                web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
            } catch (Throwable ignored) {
            }
        }
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request != null && request.getUrl() != null ? request.getUrl().toString() : "";
                return !url.startsWith("file:///android_asset/");
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return url == null || !url.startsWith("file:///android_asset/");
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                dispatchSystemBarState();
            }

            @Override
            public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
                android.util.Log.w("MainActivity", "WebView renderer gone, recreating UI");
                webOverlayActive = false;
                if (bridge != null) {
                    bridge.detachWebView();
                }
                if (embedded != null) embedded.detachWebView();
                if (view != null) {
                    try { view.removeJavascriptInterface("Android"); } catch (Throwable ignored) {}
                    if (host != null) {
                        try { host.removeView(view); } catch (Throwable ignored) {}
                    }
                    try { view.destroy(); } catch (Throwable ignored) {}
                }
                web = null;
                if (!isFinishing() && !isDestroyed() && !rendererRecreateScheduled) {
                    long now = System.currentTimeMillis();
                    long elapsed = now - lastRendererRecreateAt;
                    if (elapsed > 2500L) {
                        lastRendererRecreateAt = now;
                        rendererRecreateScheduled = true;
                        if (host != null) {
                            host.removeCallbacks(delayedRecreateTask);
                            host.post(delayedRecreateTask);
                        }
                    } else if (host != null) {
                        // 短时间内连续崩溃也要延迟重试，绝不让桌面永久黑屏
                        long delay = Math.max(400L, 2600L - elapsed);
                        rendererRecreateScheduled = true;
                        host.removeCallbacks(delayedRecreateTask);
                        host.postDelayed(delayedRecreateTask, delay);
                    }
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public android.graphics.Bitmap getDefaultVideoPoster() {
                // 彻底消除 Android WebView 默认的巨大灰色播放按钮占位图
                return android.graphics.Bitmap.createBitmap(1, 1, android.graphics.Bitmap.Config.ARGB_8888);
            }
        });
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);

        bridge = new Bridge(this);
        web.addJavascriptInterface(bridge, "Android");

        // 双层原生合成：Z0 原生壁纸 -> Z1 原生内嵌应用卡片容器 -> 透明 WebView（桌面与全部浮层）
        // 打开设置/车况/抽屉/菜单等任意桌面内功能时不再隐藏卡片，浮层直接叠加在实时卡片上方并自动接管触控
        host = new FrameLayout(this) {
            private boolean touchToEmbedded = false;

            @Override
            public boolean dispatchTouchEvent(MotionEvent ev) {
                if (ev == null) return false;
                int act = ev.getActionMasked();
                if (act == MotionEvent.ACTION_DOWN) {
                    touchToEmbedded = false;
                    if (!webOverlayActive && embedded != null && embeddedHost != null
                            && embedded.hitTestInteractiveSlot(ev.getX(), ev.getY())) {
                        touchToEmbedded = true;
                    }
                }
                if (touchToEmbedded && embeddedHost != null) {
                    boolean handled = embeddedHost.dispatchTouchEvent(ev);
                    if (act == MotionEvent.ACTION_DOWN && !handled) {
                        touchToEmbedded = false;
                        WebView w = web;
                        return w != null ? w.dispatchTouchEvent(ev) : super.dispatchTouchEvent(ev);
                    }
                    if (act == MotionEvent.ACTION_UP || act == MotionEvent.ACTION_CANCEL) {
                        touchToEmbedded = false;
                    }
                    return handled;
                }
                if (act == MotionEvent.ACTION_UP || act == MotionEvent.ACTION_CANCEL) {
                    touchToEmbedded = false;
                }
                WebView w = web;
                if (w != null && w.getParent() == this) {
                    return w.dispatchTouchEvent(ev);
                }
                return super.dispatchTouchEvent(ev);
            }
        };
        host.setMotionEventSplittingEnabled(false);

        bgLayer = new View(this);
        applyBackdropDrawable();
        host.addView(bgLayer, new FrameLayout.LayoutParams(-1, -1));

        embeddedHost = new FrameLayout(this);
        embeddedHost.setMotionEventSplittingEnabled(false);
        host.addView(embeddedHost, new FrameLayout.LayoutParams(-1, -1));

        host.addView(web, new FrameLayout.LayoutParams(-1, -1));
        embedded = new EmbeddedApps(this, embeddedHost, web);
        bridge.embedded = embedded;
        bridge.web = web;
        setContentView(host);
        applyImmersive();
        watchSystemBars();
        host.post(new Runnable() {
            @Override
            public void run() {
                dispatchSystemBarState();
            }
        });
        web.loadUrl("file:///android_asset/www/index.html");

        askMediaPermission();
    }

    private static long lastRendererRecreateAt = 0L;

    private void askMediaPermission() {
        try {
            boolean useMediaAudio = Build.VERSION.SDK_INT >= 33
                    && getApplicationInfo().targetSdkVersion >= 33;
            String perm = useMediaAudio
                    ? Manifest.permission.READ_MEDIA_AUDIO
                    : Manifest.permission.READ_EXTERNAL_STORAGE;
            if (checkSelfPermission(perm) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{perm}, REQ_MEDIA);
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_PICK_PHOTO && res == RESULT_OK && data != null && data.getData() != null && bridge != null) {
            final android.net.Uri uri = data.getData();
            bridge.saveCardPhotoAsync(uri, new Bridge.StringCallback() {
                @Override
                public void onResult(final String dataUrl) {
                    if (dataUrl != null && !dataUrl.isEmpty()) {
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                WebView w = web;
                                if (isDestroyed() || w == null) return;
                                w.evaluateJavascript(
                                        "(function(){try{window.onCardPhotoUpdated&&window.onCardPhotoUpdated("
                                                + Bridge.jsString(dataUrl) + ")}catch(e){}})()",
                                        null);
                            }
                        });
                    }
                }
            });
        } else if (req == REQ_PICK_PET_MEDIA && res == RESULT_OK && data != null && data.getData() != null && bridge != null) {
            final android.net.Uri uri = data.getData();
            bridge.savePetMediaAsync(uri, new Bridge.StringCallback() {
                @Override
                public void onResult(final String json) {
                    if (json != null && !json.isEmpty()) {
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                WebView w = web;
                                if (isDestroyed() || w == null) return;
                                w.evaluateJavascript(
                                        "(function(){try{window.onPetMediaUpdated&&window.onPetMediaUpdated("
                                                + Bridge.safeJsJson(json) + ")}catch(e){}})()",
                                        null);
                            }
                        });
                    }
                }
            });
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        super.onRequestPermissionsResult(code, perms, res);
        if (code == REQ_MEDIA && res != null && res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED) {
            if (bridge != null) bridge.onMediaPermissionGranted();
            if (web != null) {
                web.evaluateJavascript(
                        "(function(){try{window.onAndroidMediaReady&&window.onAndroidMediaReady()}catch(e){}})()",
                        null);
            }
        }
    }

    boolean isSystemNightMode() {
        return isNightModeConfig(getResources().getConfiguration());
    }

    private static boolean isNightModeConfig(Configuration cfg) {
        if (cfg == null) return false;
        return (cfg.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    private String resolveEffectiveTheme(String prefTheme, Configuration cfg) {
        if ("dark".equals(prefTheme)) return "dark";
        if ("light".equals(prefTheme)) return "light";
        return isNightModeConfig(cfg) ? "dark" : "light";
    }

    private void loadStatusBarPrefs() {
        try {
            android.content.SharedPreferences sp = getSharedPreferences("flynn", MODE_PRIVATE);
            sp.edit().remove("set.statusBarMode").apply();
            String th = sp.getString("set.theme", "auto");
            String eff = resolveEffectiveTheme(th, getResources().getConfiguration());
            lightStatusBarIcons = !"dark".equals(eff);
            backdropTheme = eff;
            String wp = sp.getString("set.wallpaper", "gradient");
            backdropWallpaper = ("color".equals(wp) || "solid".equals(wp)) ? "color" : "gradient";
        } catch (Throwable ignored) {
        }
    }

    private void applyBackdropDrawable() {
        if (bgLayer == null) return;
        boolean light = !"dark".equals(backdropTheme);
        boolean solid = "color".equals(backdropWallpaper) || "solid".equals(backdropWallpaper);
        if (light) {
            if (solid) {
                bgLayer.setBackgroundColor(0xFF8891BF);
            } else {
                GradientDrawable gd = new GradientDrawable(
                        GradientDrawable.Orientation.TL_BR,
                        new int[]{0xFF7E87B8, 0xFF9EA7CF, 0xFF7079AA});
                bgLayer.setBackground(gd);
            }
        } else {
            if (solid) {
                bgLayer.setBackgroundColor(0xFF080B10);
            } else {
                GradientDrawable gd = new GradientDrawable(
                        GradientDrawable.Orientation.TOP_BOTTOM,
                        new int[]{0xFF0E1526, 0xFF131C33, 0xFF0A0F1C});
                bgLayer.setBackground(gd);
            }
        }
    }

    void updateBackdropStyle(final String theme, final String wallpaper) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                backdropTheme = "dark".equals(theme) ? "dark" : "light";
                backdropWallpaper = ("color".equals(wallpaper) || "solid".equals(wallpaper)) ? "color" : "gradient";
                applyBackdropDrawable();
            }
        });
    }

    void setWebOverlayActive(boolean active) {
        webOverlayActive = active;
        if (active && embedded != null) embedded.cancelAllTouches();
    }

    void updateStatusBarAppearance(final boolean lightTheme) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                lightStatusBarIcons = lightTheme;
                if (host != null) host.removeCallbacks(reapplyBarsTask);
                applyImmersive();
                if (host != null) host.post(new Runnable() {
                    @Override
                    public void run() {
                        View decor = getWindow().getDecorView();
                        if (Build.VERSION.SDK_INT >= 30) {
                            WindowInsets insets = decor.getRootWindowInsets();
                            if (insets != null) {
                                android.graphics.Insets top = insets.getInsets(
                                        WindowInsets.Type.statusBars() | WindowInsets.Type.displayCutout());
                                notifySystemTopInset(top.top,
                                        insets.isVisible(WindowInsets.Type.statusBars()));
                            }
                        } else {
                            WindowInsets ri = decor.getRootWindowInsets();
                            int top = ri == null ? 0 : ri.getSystemWindowInsetTop();
                            int bottom = ri == null ? 0 : ri.getSystemWindowInsetBottom();
                            notifySystemTopInset(top, top > 0);
                            notifySystemBottomBar(bottom > 0);
                        }
                    }
                });
            }
        });
    }

    private void applyImmersive() {
        Window w = getWindow();
        // 不隐藏/不抢占状态栏：车机 ROM 会为普通应用窗口预留系统栏区域，强制全屏反而画到栏下被遮挡
        w.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN
                | WindowManager.LayoutParams.FLAG_TRANSLUCENT_STATUS
                | WindowManager.LayoutParams.FLAG_TRANSLUCENT_NAVIGATION);
        if (Build.VERSION.SDK_INT >= 30) {
            w.setDecorFitsSystemWindows(false);
            // 确保 DecorView 已初始化再获取 WindowInsetsController，避免 Android 14 PhoneWindow.getInsetsController() 空指针
            w.getDecorView();
            android.view.WindowInsetsController ctrl = null;
            try { ctrl = w.getInsetsController(); } catch (Throwable ignored) {}
            if (ctrl != null) {
                ctrl.setSystemBarsBehavior(
                        android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                ctrl.hide(WindowInsets.Type.navigationBars());
                int appearance = lightStatusBarIcons
                        ? android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        : 0;
                ctrl.setSystemBarsAppearance(appearance,
                        android.view.WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS);
            }
        } else {
            int vis = View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            if (lightStatusBarIcons && Build.VERSION.SDK_INT >= 23) {
                vis |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            }
            w.getDecorView().setSystemUiVisibility(vis);
        }
    }

    private void watchSystemBars() {
        final View d = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= 30) {
            d.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    boolean navVisible = insets != null && insets.isVisible(WindowInsets.Type.navigationBars());
                    notifySystemBottomBar(navVisible);
                    android.graphics.Insets statusInsets = insets == null ? android.graphics.Insets.NONE
                            : insets.getInsets(WindowInsets.Type.statusBars() | WindowInsets.Type.displayCutout());
                    notifySystemTopInset(statusInsets.top, insets != null
                            && insets.isVisible(WindowInsets.Type.statusBars()));
                    return v.onApplyWindowInsets(insets);
                }
            });
        } else {
            d.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
                @Override
                public WindowInsets onApplyWindowInsets(View v, WindowInsets insets) {
                    int top = insets == null ? 0 : insets.getSystemWindowInsetTop();
                    int bottom = insets == null ? 0 : insets.getSystemWindowInsetBottom();
                    notifySystemTopInset(top, top > 0);
                    notifySystemBottomBar(bottom > 0);
                    return v.onApplyWindowInsets(insets);
                }
            });
            d.setOnSystemUiVisibilityChangeListener(new View.OnSystemUiVisibilityChangeListener() {
                @Override
                public void onSystemUiVisibilityChange(int visibility) {
                    WindowInsets ri = d.getRootWindowInsets();
                    int top = ri == null ? 0 : ri.getSystemWindowInsetTop();
                    boolean navVisible = (visibility & View.SYSTEM_UI_FLAG_HIDE_NAVIGATION) == 0
                            || (ri != null && ri.getSystemWindowInsetBottom() > 0);
                    notifySystemBottomBar(navVisible);
                    notifySystemTopInset(top, top > 0);
                }
            });
        }
    }

    private void notifySystemBottomBar(final boolean visible) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                WebView w = web;
                if (isDestroyed() || w == null) return;
                w.evaluateJavascript(
                        "(function(){try{window.onSystemBottomBar&&window.onSystemBottomBar("
                                + (visible ? "true" : "false") + ")}catch(e){}})()",
                        null);
            }
        });
    }

    private void notifySystemTopInset(final int insetPx, final boolean visible) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                WebView w = web;
                if (isDestroyed() || w == null) return;
                android.util.DisplayMetrics metrics = getResources().getDisplayMetrics();
                float density = metrics == null ? 1f : metrics.density;
                final int insetDp = Math.max(0, Math.round(insetPx / Math.max(.1f, density)));
                w.evaluateJavascript(
                        "(function(){try{window.onSystemTopBar&&window.onSystemTopBar("
                                + insetDp + "," + (visible ? "true" : "false")
                                + ")}catch(e){}})()",
                        null);
            }
        });
    }

    private void dispatchSystemBarState() {
        View decor = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsets insets = decor.getRootWindowInsets();
            if (insets != null) {
                android.graphics.Insets top = insets.getInsets(
                        WindowInsets.Type.statusBars() | WindowInsets.Type.displayCutout());
                notifySystemTopInset(top.top, insets.isVisible(WindowInsets.Type.statusBars()));
                notifySystemBottomBar(insets.isVisible(WindowInsets.Type.navigationBars()));
            }
        } else {
            WindowInsets ri = decor.getRootWindowInsets();
            int height = ri == null ? 0 : ri.getSystemWindowInsetTop();
            int bottom = ri == null ? 0 : ri.getSystemWindowInsetBottom();
            notifySystemTopInset(height, height > 0);
            notifySystemBottomBar(bottom > 0);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean has) {
        super.onWindowFocusChanged(has);
        if (has) applyImmersive();
    }

    @Override
    public void onBackPressed() {
        if (web != null) {
            web.evaluateJavascript(
                    "(function(){try{return String(!!(window.onAndroidBack&&window.onAndroidBack()))}catch(e){return 'false'}})()",
                    new android.webkit.ValueCallback<String>() {
                        @Override
                        public void onReceiveValue(String v) {
                            if (v == null || !v.contains("true")) {
                                goHome();
                            }
                        }
                    });
        } else {
            goHome();
        }
    }

    /** 桌面不应该被"返回"杀掉：若本应用已是默认 Home 则留在首页不闪烁重建虚拟屏，否则退回系统 Home。 */
    private void goHome() {
        try {
            Intent i = new Intent(Intent.ACTION_MAIN);
            i.addCategory(Intent.CATEGORY_HOME);
            android.content.pm.ResolveInfo ri = getPackageManager().resolveActivity(i, PackageManager.MATCH_DEFAULT_ONLY);
            if (ri != null && ri.activityInfo != null && getPackageName().equals(ri.activityInfo.packageName)) {
                return;
            }
            if (embedded != null) embedded.suspendForExternalActivity();
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(i);
        } catch (Throwable ignored) {
            if (embedded != null) embedded.restoreAfterExternalLaunchFailure();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        webOverlayActive = false;
        applyImmersive();
        if (host != null) {
            host.removeCallbacks(reapplyBarsTask);
            host.postDelayed(reapplyBarsTask, 220L);
        }
        if (web != null) {
            web.evaluateJavascript(
                    "(function(){try{window.onAndroidNewIntent&&window.onAndroidNewIntent()}catch(e){}})()",
                    null);
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (web != null) {
            web.onResume();
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        boolean night = isNightModeConfig(newConfig);
        try {
            android.content.SharedPreferences sp = getSharedPreferences("flynn", MODE_PRIVATE);
            String th = sp.getString("set.theme", "auto");
            if (!"dark".equals(th) && !"light".equals(th)) {
                backdropTheme = night ? "dark" : "light";
                if (!webOverlayActive) lightStatusBarIcons = !night;
                applyBackdropDrawable();
                applyImmersive();
            }
        } catch (Throwable ignored) {
        }
        if (web != null) {
            web.evaluateJavascript(
                    "(function(){try{window.onSystemThemeChanged&&window.onSystemThemeChanged(" + night + ")}catch(e){}})()",
                    null);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        applyImmersive();
        if (host != null) {
            host.removeCallbacks(reapplyBarsTask);
            host.postDelayed(reapplyBarsTask, 220L);
        }
        if (bridge != null) bridge.onResume();
        if (embedded != null) embedded.onHostResume();
        if (web != null) {
            web.onResume();
            final boolean night = isSystemNightMode();
            web.evaluateJavascript(
                    "(function(){try{window.onSystemThemeChanged&&window.onSystemThemeChanged(" + night + ");window.onAndroidResume&&window.onAndroidResume()}catch(e){}})()",
                    null);
        }
    }

    @Override
    protected void onPause() {
        // Android 9 (single-resume) pauses MainActivity whenever an embedded VirtualDisplay
        // Activity resumes, even though MainActivity is still fully visible on Display #0.
        // Never call web.onPause() here — pause WebView only in onStop() when actually hidden.
        super.onPause();
    }

    @Override
    protected void onStop() {
        if (embedded != null) embedded.onHostStop();
        if (bridge != null) bridge.onStop();
        if (web != null) {
            web.evaluateJavascript(
                    "(function(){try{window.onAndroidPause&&window.onAndroidPause()}catch(e){}})()",
                    null);
            web.onPause();
        }
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        if (host != null) {
            host.removeCallbacks(reapplyBarsTask);
            host.removeCallbacks(delayedRecreateTask);
        }
        rendererRecreateScheduled = false;
        if (embedded != null) embedded.release();
        if (bridge != null) bridge.release();
        WebView w = web;
        web = null;
        if (w != null) {
            try { w.removeJavascriptInterface("Android"); } catch (Throwable ignored) {}
            if (host != null) {
                try { host.removeView(w); } catch (Throwable ignored) {}
            }
            try { w.destroy(); } catch (Throwable ignored) {}
        }
        super.onDestroy();
    }
}
