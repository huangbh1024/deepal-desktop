package com.flynn.launcher;

import android.app.Activity;
import android.app.Application;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ActivityInfo;
import android.graphics.Rect;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.Display;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.View;

import java.io.File;
import java.lang.ref.WeakReference;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;

import top.niunaijun.blackbox.BlackBoxCore;
import top.niunaijun.blackbox.app.configuration.AppLifecycleCallback;
import top.niunaijun.blackbox.app.configuration.ClientConfiguration;

/**
 * flynn桌面 Application：
 * 1) 在 Android 8~13 初始化 BlackBoxCore 虚拟化容器（Android 14+ 禁用沙箱反射 Hook，避免污染系统 ActivityTaskManager 与跨屏焦点）；
 * 2) 在沙箱子进程监听本包私有的 VIRTUAL_INPUT 广播，通过 WindowManagerGlobal.mViews
 *    自顶向下定位目标 VirtualDisplay 上最顶层的可见窗口（含 Dialog / PopupWindow / 居中竖屏 Activity），
 *    精确换算窗口局部坐标后投递 MotionEvent，彻底解决弹窗点击无反应与坐标偏移问题。
 */
public final class FlynnApplication extends Application {
    private static final String TAG = "FlynnApp";
    static final String ACTION_VIRTUAL_INPUT = "com.flynn.launcher.VIRTUAL_INPUT";

    static String internalBroadcastPermission(Context ctx) {
        String pkg = ctx != null ? ctx.getPackageName() : "com.flynn.launcher";
        return pkg + ".permission.INTERNAL";
    }

    /** 支持 Android 8~14+ 虚拟沙箱（分身）模式；智能自动模式下仍优先走本机 ADB，用户可在设置或单应用长按中主动选用分身 */
    static boolean isSandboxSupported() {
        return Build.VERSION.SDK_INT >= 26;
    }

    private static final class DisplayTouchState {
        TouchPacket activeTouch;
        WeakReference<View> targetView = new WeakReference<View>(null);
    }

    private static final Object sActLock = new Object();
    private static final java.util.Map<Integer, List<WeakReference<Activity>>> sActivitiesByDisplay =
            new java.util.HashMap<Integer, List<WeakReference<Activity>>>();
    private static volatile WeakReference<Activity> sActiveVirtualActivity = new WeakReference<Activity>(null);
    private static volatile boolean sInputReceiverRegistered = false;
    private static final java.util.Map<Integer, DisplayTouchState> sTouchByDisplay =
            new java.util.HashMap<Integer, DisplayTouchState>();

    @Override
    protected void attachBaseContext(Context base) {
        super.attachBaseContext(base);
        if (!isSandboxSupported()) {
            return;
        }
        try {
            BlackBoxCore.get().closeCodeInit();
        } catch (Throwable t) {
            Log.w(TAG, "closeCodeInit: " + t.getMessage());
        }
        try {
            BlackBoxCore.get().onBeforeMainApplicationAttach(this, base);
        } catch (Throwable t) {
            Log.w(TAG, "onBeforeMainApplicationAttach: " + t.getMessage());
        }
        try {
            final String hostPkg = base.getPackageName();
            BlackBoxCore.get().doAttachBaseContext(base, new ClientConfiguration() {
                @Override
                public String getHostPackageName() {
                    return hostPkg;
                }

                @Override
                public boolean isHideRoot() {
                    return false;
                }

                @Override
                public boolean isEnableDaemonService() {
                    return false;
                }

                @Override
                public boolean isUseVpnNetwork() {
                    return false;
                }

                @Override
                public boolean isDisableFlagSecure() {
                    return true;
                }

                @Override
                public boolean requestInstallPackage(File file, int userId) {
                    return false;
                }
            });
            BlackBoxCore.get().addAppLifecycleCallback(new AppLifecycleCallback() {
                @Override
                public void onActivityCreated(Activity activity, Bundle savedInstanceState) {
                    trackVirtualActivity(activity);
                    unlockOrientationForVirtualDisplay(activity);
                    Context hostCtx = BlackBoxCore.getContext();
                    ensureInputReceiver(hostCtx != null ? hostCtx : activity.getApplicationContext());
                }

                @Override
                public void onActivityResumed(Activity activity) {
                    trackVirtualActivity(activity);
                    unlockOrientationForVirtualDisplay(activity);
                    Context hostCtx = BlackBoxCore.getContext();
                    ensureInputReceiver(hostCtx != null ? hostCtx : activity.getApplicationContext());
                }

                @Override
                public void onActivityDestroyed(Activity activity) {
                    untrackVirtualActivity(activity);
                }
            });
        } catch (Throwable t) {
            Log.e(TAG, "BlackBox attach failed", t);
        }
        try {
            BlackBoxCore.get().onAfterMainApplicationAttach(this, base);
        } catch (Throwable t) {
            Log.w(TAG, "onAfterMainApplicationAttach: " + t.getMessage());
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        if (!isSandboxSupported()) {
            return;
        }
        try {
            BlackBoxCore.get().doCreate();
        } catch (Throwable t) {
            Log.e(TAG, "BlackBox doCreate failed", t);
        }
    }

    @SuppressWarnings("unchecked")
    private static List<View> getRootViewsOnDisplay(int targetDisplay) {
        List<View> out = new ArrayList<View>();
        try {
            Class<?> wmgClass = Class.forName("android.view.WindowManagerGlobal");
            Method getInst = wmgClass.getDeclaredMethod("getInstance");
            getInst.setAccessible(true);
            Object wmg = getInst.invoke(null);
            Field viewsField = wmgClass.getDeclaredField("mViews");
            viewsField.setAccessible(true);
            Object lockObj = null;
            try {
                Field lockField = wmgClass.getDeclaredField("mLock");
                lockField.setAccessible(true);
                lockObj = lockField.get(wmg);
            } catch (Throwable ignored) {
            }
            List<View> snapshot = null;
            if (lockObj != null) {
                synchronized (lockObj) {
                    List<View> all = (List<View>) viewsField.get(wmg);
                    if (all != null) snapshot = new ArrayList<View>(all);
                }
            } else {
                List<View> all = (List<View>) viewsField.get(wmg);
                if (all != null) snapshot = new ArrayList<View>(all);
            }
            if (snapshot != null) {
                for (int i = 0; i < snapshot.size(); i++) {
                    View v = snapshot.get(i);
                    if (v == null || v.getVisibility() != View.VISIBLE || !v.isAttachedToWindow()) continue;
                    Display d = v.getDisplay();
                    if (targetDisplay > 0 && (d == null || d.getDisplayId() != targetDisplay)) continue;
                    out.add(v);
                }
            }
        } catch (Throwable ignored) {
        }
        return out;
    }

    private static void getWindowOrigin(View root, int[] outXY) {
        outXY[0] = 0;
        outXY[1] = 0;
        try {
            root.getLocationOnScreen(outXY);
            if (outXY[0] != 0 || outXY[1] != 0) return;
        } catch (Throwable ignored) {
        }
        try {
            Field attachField = View.class.getDeclaredField("mAttachInfo");
            attachField.setAccessible(true);
            Object attachInfo = attachField.get(root);
            if (attachInfo != null) {
                Field winLeft = attachInfo.getClass().getDeclaredField("mWindowLeft");
                Field winTop = attachInfo.getClass().getDeclaredField("mWindowTop");
                winLeft.setAccessible(true);
                winTop.setAccessible(true);
                outXY[0] = winLeft.getInt(attachInfo);
                outXY[1] = winTop.getInt(attachInfo);
                return;
            }
        } catch (Throwable ignored) {
        }
        try {
            Rect r = new Rect();
            root.getWindowVisibleDisplayFrame(r);
            if (root.getWidth() > 0 && r.width() > root.getWidth()) {
                outXY[0] = r.left + (r.width() - root.getWidth()) / 2;
            }
            if (root.getHeight() > 0 && r.height() > root.getHeight()) {
                outXY[1] = r.top + (r.height() - root.getHeight()) / 2;
            }
        } catch (Throwable ignored) {
        }
    }

    private static void trackVirtualActivity(Activity activity) {
        if (activity == null) return;
        synchronized (sActLock) {
            sActiveVirtualActivity = new WeakReference<Activity>(activity);
            try {
                Display d = activity.getWindowManager().getDefaultDisplay();
                if (d != null && d.getDisplayId() != Display.DEFAULT_DISPLAY) {
                    int did = d.getDisplayId();
                    List<WeakReference<Activity>> stack = sActivitiesByDisplay.get(did);
                    if (stack == null) {
                        stack = new ArrayList<WeakReference<Activity>>();
                        sActivitiesByDisplay.put(did, stack);
                    }
                    for (int i = stack.size() - 1; i >= 0; i--) {
                        Activity a = stack.get(i).get();
                        if (a == null || a == activity || a.isDestroyed()) {
                            stack.remove(i);
                        }
                    }
                    stack.add(new WeakReference<Activity>(activity));
                }
            } catch (Throwable ignored) {
            }
        }
    }

    private static void untrackVirtualActivity(Activity activity) {
        if (activity == null) return;
        synchronized (sActLock) {
            Activity replacement = null;
            java.util.Iterator<java.util.Map.Entry<Integer, List<WeakReference<Activity>>>> it =
                    sActivitiesByDisplay.entrySet().iterator();
            while (it.hasNext()) {
                List<WeakReference<Activity>> stack = it.next().getValue();
                for (int i = stack.size() - 1; i >= 0; i--) {
                    Activity a = stack.get(i).get();
                    if (a == null || a == activity || a.isDestroyed()) {
                        stack.remove(i);
                    } else if (replacement == null && !a.isFinishing()) {
                        replacement = a;
                    }
                }
                if (stack.isEmpty()) {
                    it.remove();
                }
            }
            Activity cur = sActiveVirtualActivity.get();
            if (cur == null || cur == activity || cur.isDestroyed()) {
                sActiveVirtualActivity = new WeakReference<Activity>(replacement);
            }
        }
    }

    private static Activity resolveTopActivity(int targetDisplay) {
        synchronized (sActLock) {
            if (targetDisplay > 0) {
                List<WeakReference<Activity>> stack = sActivitiesByDisplay.get(targetDisplay);
                if (stack != null) {
                    for (int i = stack.size() - 1; i >= 0; i--) {
                        Activity a = stack.get(i).get();
                        if (a == null || a.isDestroyed()) {
                            stack.remove(i);
                            continue;
                        }
                        if (!a.isFinishing()) return a;
                    }
                    if (stack.isEmpty()) sActivitiesByDisplay.remove(targetDisplay);
                }
            }
            Activity fallback = sActiveVirtualActivity.get();
            if (fallback != null && !fallback.isFinishing() && !fallback.isDestroyed()) {
                return fallback;
            }
            return null;
        }
    }

    private static void unlockOrientationForVirtualDisplay(Activity activity) {
        if (activity == null) return;
        try {
            Display d = activity.getWindowManager().getDefaultDisplay();
            if (d != null && d.getDisplayId() != Display.DEFAULT_DISPLAY) {
                // 取消 App 锁死横屏/竖屏导致的上下黑边或左右黑边，铺满整个虚拟卡片
                activity.setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED);
            }
        } catch (Throwable ignored) {
        }
    }

    /** 一段完整多指手势固定发往 DOWN 时选中的同一窗口，弹窗变化后不能接续半段手势。 */
    private static void dispatchVirtualTouch(TouchPacket packet) {
        int displayId = packet.displayId;
        int action = packet.maskedAction();
        DisplayTouchState state = sTouchByDisplay.get(displayId);
        if (action == MotionEvent.ACTION_DOWN) {
            cancelVirtualTouch(displayId);
            state = new DisplayTouchState();
            int[] origin = new int[2];
            View target = null;
            List<View> roots = getRootViewsOnDisplay(displayId);
            for (int i = roots.size() - 1; i >= 0; i--) {
                View root = roots.get(i);
                int flags = windowFlags(root);
                if ((flags & android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE) != 0) continue;
                if (root.getWidth() <= 0 || root.getHeight() <= 0) continue;
                getWindowOrigin(root, origin);
                boolean inside = packet.x(0) >= origin[0] && packet.x(0) <= origin[0] + root.getWidth()
                        && packet.y(0) >= origin[1] && packet.y(0) <= origin[1] + root.getHeight();
                boolean modal = (flags & (android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                        | android.view.WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)) == 0;
                if (inside || modal) {
                    target = root;
                    break;
                }
            }
            if (target == null && roots.isEmpty()) {
                Activity activity = resolveTopActivity(displayId);
                if (activity != null && activity.getWindow() != null) {
                    View decor = activity.getWindow().getDecorView();
                    Display display = decor != null ? decor.getDisplay() : null;
                    if (display != null && display.getDisplayId() == displayId
                            && (windowFlags(decor) & android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE) == 0) {
                        target = decor;
                    }
                }
            }
            if (target == null) return;
            state.targetView = new WeakReference<View>(target);
            sTouchByDisplay.put(displayId, state);
        }
        if (state == null || !packet.follows(state.activeTouch)) {
            cancelVirtualTouch(displayId);
            return;
        }
        View target = state.targetView.get();
        if (target == null || !target.isAttachedToWindow()) {
            cancelVirtualTouch(displayId);
            return;
        }
        int[] origin = new int[2];
        getWindowOrigin(target, origin);
        MotionEvent event = packet.toMotionEvent(origin[0], origin[1]);
        // 先记下活动集合，即使目标分发抛异常，也能发送匹配全部指针的 CANCEL。
        state.activeTouch = packet.afterEvent();
        try {
            target.dispatchTouchEvent(event);
        } catch (Throwable error) {
            cancelVirtualTouch(displayId);
            Log.w(TAG, "分身触摸分发失败，已取消手势");
        } finally {
            event.recycle();
        }
        if (state.activeTouch == null) sTouchByDisplay.remove(displayId);
    }

    private static int windowFlags(View root) {
        android.view.ViewGroup.LayoutParams params = root.getLayoutParams();
        return params instanceof android.view.WindowManager.LayoutParams
                ? ((android.view.WindowManager.LayoutParams) params).flags : 0;
    }

    private static void cancelVirtualTouch(int displayId) {
        DisplayTouchState state = sTouchByDisplay.remove(displayId);
        if (state == null || state.activeTouch == null) return;
        View target = state.targetView.get();
        if (target == null) return;
        int[] origin = new int[2];
        getWindowOrigin(target, origin);
        MotionEvent cancel = state.activeTouch.cancel().toMotionEvent(origin[0], origin[1]);
        try { target.dispatchTouchEvent(cancel); } catch (Throwable ignored) {}
        finally { cancel.recycle(); }
    }

    private static void ensureInputReceiver(Context appCtx) {
        if (sInputReceiverRegistered || appCtx == null) return;
        synchronized (FlynnApplication.class) {
            if (sInputReceiverRegistered) return;
            BroadcastReceiver rx = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (intent == null) return;
                    final int targetDisplay = intent.getIntExtra("displayId", -1);
                    final String type = intent.getStringExtra("type");
                    if ("touch".equals(type)) {
                        final TouchPacket packet = TouchPacket.from(intent);
                        if (packet != null) dispatchVirtualTouch(packet);
                        return;
                    }
                    if ("finish".equals(type) || "back".equals(type)) cancelVirtualTouch(targetDisplay);
                    final Activity act = resolveTopActivity(targetDisplay);
                    if (act == null || act.isFinishing() || act.isDestroyed()) return;
                    try {
                        Display d = act.getWindowManager().getDefaultDisplay();
                        if (d != null && targetDisplay > 0 && d.getDisplayId() != targetDisplay) {
                            return;
                        }
                    } catch (Throwable ignored) {
                    }
                    if ("finish".equals(type)) {
                        act.runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                try {
                                    act.finishAndRemoveTask();
                                } catch (Throwable t) {
                                    try {
                                        act.finish();
                                    } catch (Throwable ignored) {
                                    }
                                }
                            }
                        });
                        return;
                    }
                    if ("back".equals(type)) {
                        act.runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                try {
                                    act.onBackPressed();
                                } catch (Throwable ignored) {
                                }
                            }
                        });
                        return;
                    }

                }
            };
            IntentFilter filter = new IntentFilter(ACTION_VIRTUAL_INPUT);
            String perm = internalBroadcastPermission(appCtx);
            try {
                if (Build.VERSION.SDK_INT >= 33) {
                    appCtx.registerReceiver(rx, filter, perm, null, Context.RECEIVER_NOT_EXPORTED);
                } else {
                    appCtx.registerReceiver(rx, filter, perm, null);
                }
                sInputReceiverRegistered = true;
            } catch (Throwable t) {
                Log.w(TAG, "register VIRTUAL_INPUT receiver failed: " + t.getMessage());
            }
        }
    }
}
