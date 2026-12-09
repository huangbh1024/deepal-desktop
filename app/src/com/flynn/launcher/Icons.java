package com.flynn.launcher;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.util.Base64;
import android.util.LruCache;

import java.io.ByteArrayOutputStream;

/** App 图标 → 轻量 WebP data URL。按 UTF-16 实际 KB 计费的 4MB LRU 缓存，统一缩放到 96px，支持包变更失效与硬件位图安全转换。 */
final class Icons {

    private static final int MAX_ICON_PX = 96;

    // 以实际 UTF-16 KB 计费：4096 KB ≈ 4 MB，可稳定缓存 250+ 个 96px WebP 图标
    private static final LruCache<String, String> CACHE = new LruCache<String, String>(4 * 1024) {
        @Override
        protected int sizeOf(String key, String value) {
            return Math.max(1, (value.length() * 2 + 1023) / 1024);
        }
    };

    static void invalidate(String pkg) {
        if (pkg == null || pkg.isEmpty()) {
            CACHE.evictAll();
        } else {
            CACHE.remove(pkg);
        }
    }

    static String dataUrl(Context ctx, String pkg) {
        if (ctx == null || pkg == null || pkg.isEmpty()) return "";
        String hit = CACHE.get(pkg);
        if (hit != null) return hit;
        String out = "";
        Bitmap owned = null;
        Bitmap swCopy = null;
        try {
            PackageManager pm = ctx.getPackageManager();
            Drawable d = pm.getApplicationIcon(pkg);
            Bitmap src = null;
            if (d instanceof BitmapDrawable && ((BitmapDrawable) d).getBitmap() != null) {
                Bitmap raw = ((BitmapDrawable) d).getBitmap();
                if (raw.isRecycled()) return "";
                int rw = raw.getWidth();
                int rh = raw.getHeight();
                if (rw > MAX_ICON_PX || rh > MAX_ICON_PX) {
                    float k = (float) MAX_ICON_PX / Math.max(rw, rh);
                    int nw = Math.max(1, Math.round(rw * k));
                    int nh = Math.max(1, Math.round(rh * k));
                    if (Build.VERSION.SDK_INT >= 26 && raw.getConfig() == Bitmap.Config.HARDWARE) {
                        swCopy = raw.copy(Bitmap.Config.ARGB_8888, false);
                        if (swCopy != null) {
                            owned = Bitmap.createScaledBitmap(swCopy, nw, nh, true);
                            src = owned;
                        }
                    } else {
                        owned = Bitmap.createScaledBitmap(raw, nw, nh, true);
                        src = owned;
                    }
                } else if (Build.VERSION.SDK_INT >= 26 && raw.getConfig() == Bitmap.Config.HARDWARE) {
                    swCopy = raw.copy(Bitmap.Config.ARGB_8888, false);
                    src = swCopy;
                } else {
                    src = raw;
                }
            } else if (d != null) {
                int w = d.getIntrinsicWidth();
                int h = d.getIntrinsicHeight();
                if (w <= 0 || h <= 0) {
                    w = MAX_ICON_PX;
                    h = MAX_ICON_PX;
                } else if (w > MAX_ICON_PX || h > MAX_ICON_PX) {
                    float k = (float) MAX_ICON_PX / Math.max(w, h);
                    w = Math.max(1, Math.round(w * k));
                    h = Math.max(1, Math.round(h * k));
                }
                owned = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
                Canvas c = new Canvas(owned);
                d.setBounds(0, 0, w, h);
                d.draw(c);
                src = owned;
            }
            if (src != null && !src.isRecycled()) {
                ByteArrayOutputStream bos = new ByteArrayOutputStream(2048);
                Bitmap.CompressFormat fmt = Build.VERSION.SDK_INT >= 30
                        ? Bitmap.CompressFormat.WEBP_LOSSY
                        : Bitmap.CompressFormat.WEBP;
                if (src.compress(fmt, 82, bos)) {
                    out = "data:image/webp;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                } else {
                    bos.reset();
                    if (src.compress(Bitmap.CompressFormat.PNG, 100, bos)) {
                        out = "data:image/png;base64," + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                    }
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (owned != null && !owned.isRecycled()) {
                owned.recycle();
            }
            if (swCopy != null && !swCopy.isRecycled()) {
                swCopy.recycle();
            }
        }
        // 仅缓存有效结果，避免临时异常永久缓存空串
        if (!out.isEmpty()) {
            CACHE.put(pkg, out);
        }
        return out;
    }

    static boolean isSystem(ApplicationInfo ai) {
        return (ai.flags & (ApplicationInfo.FLAG_SYSTEM | ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)) != 0;
    }

    private Icons() {
    }
}
