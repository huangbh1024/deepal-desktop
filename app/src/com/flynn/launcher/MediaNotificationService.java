package com.flynn.launcher;

import android.app.Notification;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Bundle;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.util.Base64;
import android.widget.RemoteViews;

import java.io.ByteArrayOutputStream;
import java.lang.reflect.Field;
import java.util.Iterator;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 系统通知监听服务：
 * 1) 为 MediaSessionManager.getActiveSessions() 提供合法授权；
 * 2) 抓取状态栏歌词（tickerText）；
 * 3) 仅对媒体/音乐类通知异步提取并有界缩放专辑封面（避免大图拷贝 OOM、避免非媒体通知移除误清缓存、避免后台任务持有 Service 引用）。
 */
public final class MediaNotificationService extends NotificationListenerService {

    static volatile boolean connected = false;
    static final ConcurrentHashMap<String, String> LYRICS = new ConcurrentHashMap<String, String>();
    static final ConcurrentHashMap<String, String> COVERS = new ConcurrentHashMap<String, String>();
    private static final ConcurrentHashMap<String, String> MEDIA_NOTIF_KEYS = new ConcurrentHashMap<String, String>();
    private static final ConcurrentHashMap<String, Long> PKG_GEN = new ConcurrentHashMap<String, Long>();
    private static final AtomicLong GEN_SEQ = new AtomicLong(1L);
    private static final int MAX_COVER_DIM = 280;

    private static final ExecutorService POOL = Executors.newSingleThreadExecutor(new ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "FlynnNotifCover");
            t.setDaemon(true);
            return t;
        }
    });

    private static void evictIfNeeded(ConcurrentHashMap<String, String> map, int maxEntries) {
        if (map.size() < maxEntries) return;
        Iterator<String> it = map.keySet().iterator();
        if (it.hasNext()) {
            map.remove(it.next());
        }
    }

    private static boolean isLikelyMediaNotification(String pkg, Notification n) {
        if (n == null) return false;
        if (Notification.CATEGORY_TRANSPORT.equals(n.category)) return true;
        Bundle extras = n.extras;
        if (extras != null) {
            if (extras.containsKey(Notification.EXTRA_MEDIA_SESSION)) return true;
            String tmpl = extras.getString(Notification.EXTRA_TEMPLATE, "");
            if (tmpl != null && tmpl.contains("MediaStyle")) return true;
        }
        if (pkg != null && (n.flags & Notification.FLAG_ONGOING_EVENT) != 0) {
            String p = pkg.toLowerCase(java.util.Locale.US);
            if (p.contains("music") || p.contains("kugou") || p.contains("kuwo")
                    || p.contains("spotify") || p.contains("ximalaya") || p.contains("audio")
                    || p.contains("fm") || p.contains("radio") || p.contains("podcast")) {
                return true;
            }
        }
        return false;
    }

    @Override
    public void onListenerConnected() {
        super.onListenerConnected();
        connected = true;
        try {
            StatusBarNotification[] active = getActiveNotifications();
            if (active != null) {
                for (int i = 0; i < active.length; i++) {
                    processNotification(active[i]);
                }
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onListenerDisconnected() {
        super.onListenerDisconnected();
        connected = false;
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        processNotification(sbn);
    }

    private void processNotification(final StatusBarNotification sbn) {
        if (sbn == null) return;
        try {
            final Notification n = sbn.getNotification();
            if (n == null) return;
            final String pkg = sbn.getPackageName();
            if (pkg == null) return;

            final boolean isMedia = isLikelyMediaNotification(pkg, n);
            if (!isMedia) return;

            final long gen;
            synchronized (PKG_GEN) {
                String key = sbn.getKey();
                if (key != null) {
                    evictIfNeeded(MEDIA_NOTIF_KEYS, 32);
                    MEDIA_NOTIF_KEYS.put(pkg, key);
                }
                gen = GEN_SEQ.getAndIncrement();
                PKG_GEN.put(pkg, gen);

                // 1) 状态栏歌词（优先 tickerText，仅记录音乐/媒体包避免被聊天消息污染）
                CharSequence ticker = n.tickerText;
                if (ticker != null) {
                    String line = ticker.toString().trim();
                    if (!line.isEmpty() && line.length() <= 120) {
                        evictIfNeeded(LYRICS, 24);
                        LYRICS.put(pkg, line);
                    }
                }
            }

            // 2) 异步提取并压缩专辑封面（仅捕获 ApplicationContext 避免泄漏 Service 引用）
            final Context appCtx = getApplicationContext();
            POOL.execute(new Runnable() {
                @Override
                public void run() {
                    extractAndStoreCover(appCtx, pkg, n, gen);
                }
            });
        } catch (Throwable ignored) {
        }
    }

    private static void extractAndStoreCover(Context appCtx, String pkg, Notification n, long gen) {
        try {
            Long latest = PKG_GEN.get(pkg);
            if (latest != null && latest != gen) return;

            Bitmap bmp = extractCoverFromRemoteViews(n.bigContentView);
            if (bmp == null) bmp = extractCoverFromRemoteViews(n.contentView);
            boolean owned = false;
            try {
                if (bmp == null) {
                    Bundle extras = n.extras;
                    if (extras != null) {
                        Object li = extras.get(Notification.EXTRA_LARGE_ICON);
                        if (li instanceof Bitmap) {
                            bmp = (Bitmap) li;
                        } else if (li instanceof Icon && appCtx != null) {
                            Drawable dr = ((Icon) li).loadDrawable(appCtx);
                            bmp = drawableToBoundedBitmap(dr, MAX_COVER_DIM);
                            owned = (bmp != null);
                        }
                        if (bmp == null) {
                            Object big = extras.get(Notification.EXTRA_PICTURE);
                            if (big instanceof Bitmap) bmp = (Bitmap) big;
                        }
                    }
                }
                if (bmp == null && appCtx != null) {
                    Icon icon = n.getLargeIcon();
                    if (icon != null) {
                        Drawable dr = icon.loadDrawable(appCtx);
                        bmp = drawableToBoundedBitmap(dr, MAX_COVER_DIM);
                        owned = (bmp != null);
                    }
                }
                if (bmp != null && !bmp.isRecycled() && bmp.getWidth() >= 64 && bmp.getHeight() >= 64) {
                    int w = bmp.getWidth(), h = bmp.getHeight();
                    Bitmap scaled = null;
                    Bitmap swCopy = null;
                    try {
                        Bitmap src = bmp;
                        if (Build.VERSION.SDK_INT >= 26 && src.getConfig() == Bitmap.Config.HARDWARE) {
                            swCopy = src.copy(Bitmap.Config.ARGB_8888, false);
                            if (swCopy == null) return;
                            src = swCopy;
                        }
                        if (Math.max(w, h) > MAX_COVER_DIM) {
                            float k = (float) MAX_COVER_DIM / Math.max(w, h);
                            scaled = Bitmap.createScaledBitmap(src,
                                    Math.max(1, Math.round(w * k)),
                                    Math.max(1, Math.round(h * k)), true);
                            src = scaled;
                        }
                        ByteArrayOutputStream bos = new ByteArrayOutputStream(6144);
                        src.compress(Bitmap.CompressFormat.JPEG, 82, bos);
                        String dataUrl = "data:image/jpeg;base64,"
                                + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                        // 校验与发布必须和通知撤销共用锁，避免撤销刚清空的旧封面再次复活。
                        synchronized (PKG_GEN) {
                            Long curGen = PKG_GEN.get(pkg);
                            if (curGen != null && curGen == gen) {
                                evictIfNeeded(COVERS, 24);
                                COVERS.put(pkg, dataUrl);
                            }
                        }
                    } finally {
                        if (scaled != null && !scaled.isRecycled()) scaled.recycle();
                        if (swCopy != null && !swCopy.isRecycled()) swCopy.recycle();
                    }
                }
            } catch (Throwable ignored) {
            } finally {
                if (owned && bmp != null && !bmp.isRecycled()) bmp.recycle();
            }
        } catch (Throwable ignored) {
        }
    }

    @SuppressWarnings("unchecked")
    private static Bitmap extractCoverFromRemoteViews(RemoteViews rv) {
        if (rv == null) return null;
        try {
            Field cacheField = RemoteViews.class.getDeclaredField("mBitmapCache");
            cacheField.setAccessible(true);
            Object cache = cacheField.get(rv);
            if (cache == null) return null;
            Field listField = cache.getClass().getDeclaredField("mBitmaps");
            listField.setAccessible(true);
            List<Bitmap> bitmaps = (List<Bitmap>) listField.get(cache);
            if (bitmaps == null || bitmaps.isEmpty()) return null;
            Bitmap best = null;
            long bestArea = 0L;
            for (int i = 0; i < bitmaps.size(); i++) {
                Bitmap b = bitmaps.get(i);
                if (b == null || b.isRecycled()) continue;
                int w = b.getWidth(), h = b.getHeight();
                if (w < 80 || h < 80) continue;
                float ratio = (float) w / (float) h;
                if (ratio < 0.65f || ratio > 1.55f) continue;
                long area = (long) w * (long) h;
                if (area > bestArea) {
                    bestArea = area;
                    best = b;
                }
            }
            return best;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private static Bitmap drawableToBoundedBitmap(Drawable dr, int maxDim) {
        if (dr == null) return null;
        if (dr instanceof BitmapDrawable) {
            Bitmap b = ((BitmapDrawable) dr).getBitmap();
            if (b != null && !b.isRecycled()) {
                int w = b.getWidth(), h = b.getHeight();
                int nw = w, nh = h;
                if (Math.max(w, h) > maxDim) {
                    float k = (float) maxDim / Math.max(w, h);
                    nw = Math.max(1, Math.round(w * k));
                    nh = Math.max(1, Math.round(h * k));
                }
                Bitmap src = b;
                Bitmap sw = null;
                Bitmap out = null;
                try {
                    if (Build.VERSION.SDK_INT >= 26 && b.getConfig() == Bitmap.Config.HARDWARE) {
                        sw = b.copy(Bitmap.Config.ARGB_8888, false);
                        if (sw == null) return null;
                        src = sw;
                    }
                    if (nw == w && nh == h) {
                        if (sw != null) {
                            out = sw;
                            sw = null; // 移交所有权给调用方，避免 finally 自回收
                        } else {
                            out = b.copy(Bitmap.Config.ARGB_8888, false);
                        }
                        return out;
                    }
                    out = Bitmap.createScaledBitmap(src, nw, nh, true);
                    if (out == sw) sw = null;
                    return out;
                } finally {
                    if (sw != null && sw != out && !sw.isRecycled()) sw.recycle();
                }
            }
        }
        int w = dr.getIntrinsicWidth();
        int h = dr.getIntrinsicHeight();
        if (w <= 1 || h <= 1) {
            w = Math.min(240, maxDim);
            h = Math.min(240, maxDim);
        } else if (Math.max(w, h) > maxDim) {
            float k = (float) maxDim / Math.max(w, h);
            w = Math.max(1, Math.round(w * k));
            h = Math.max(1, Math.round(h * k));
        }
        Bitmap out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas c = new Canvas(out);
        dr.setBounds(0, 0, w, h);
        dr.draw(c);
        return out;
    }

    @Override
    public void onNotificationRemoved(StatusBarNotification sbn) {
        if (sbn == null || sbn.getPackageName() == null) return;
        String pkg = sbn.getPackageName();
        synchronized (PKG_GEN) {
            String trackedKey = MEDIA_NOTIF_KEYS.get(pkg);
            if (trackedKey == null) return;
            String removedKey = sbn.getKey();
            // 仅当被移除的是已追踪的媒体通知（而非同 App 的普通推送通知）时才清空缓存，并递增版本号防止异步任务回写
            if (removedKey != null && trackedKey.equals(removedKey)) {
                MEDIA_NOTIF_KEYS.remove(pkg);
                PKG_GEN.put(pkg, GEN_SEQ.getAndIncrement());
                if (PKG_GEN.size() > 48) {
                    Iterator<String> it = PKG_GEN.keySet().iterator();
                    while (it.hasNext() && PKG_GEN.size() > 32) {
                        String k = it.next();
                        if (!MEDIA_NOTIF_KEYS.containsKey(k)) it.remove();
                    }
                }
                LYRICS.remove(pkg);
                COVERS.remove(pkg);
            }
        }
    }
}
