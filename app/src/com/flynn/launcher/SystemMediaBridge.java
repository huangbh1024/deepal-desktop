package com.flynn.launcher;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaMetadata;
import android.media.session.MediaController;
import android.media.session.MediaSessionManager;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Base64;
import android.util.LruCache;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.List;

/**
 * 第三方音乐同步桥（QQ音乐 / 网易云 / 酷狗 / 酷我 / Spotify 等）：
 * 通过标准 Android MediaSessionManager 读取当前活跃播放会话的歌名/艺人/专辑/封面/实时进度，
 * 并通过 TransportControls 双向控制播放/暂停/切歌/拖动进度。
 */
final class SystemMediaBridge {

    private final Context ctx;
    private final ComponentName listenerComp;
    private final MediaSessionManager msm;

    private final LruCache<String, String> artCache = new LruCache<String, String>(2 * 1024) {
        @Override
        protected int sizeOf(String key, String value) {
            return Math.max(1, (value.length() * 2 + 1023) / 1024);
        }

        @Override
        protected void entryRemoved(boolean evicted, String key, String oldValue, String newValue) {
            if (evicted && artCache.get(key) == null) {
                artIsFallback.remove(key);
            }
        }
    };
    private final java.util.concurrent.ConcurrentHashMap<String, String> labelCache =
            new java.util.concurrent.ConcurrentHashMap<String, String>();
    private final Object stateLock = new Object();
    private final java.util.concurrent.ConcurrentHashMap<String, Boolean> artIsFallback =
            new java.util.concurrent.ConcurrentHashMap<String, Boolean>();
    private final LruCache<String, Boolean> failedArtUris = new LruCache<String, Boolean>(32);
    private String lastTrackId = "";
    private String lastPkg = "";
    private long lastSmoothPos = 0L;
    private String lastSmoothTrackId = "";
    private String prevSongNotifCover = "";
    private String prevSongNotifLyric = "";
    private long trackChangedAt = 0L;
    private volatile String preferredPackage = "";

    void selectPackage(String pkg) { preferredPackage = pkg == null ? "" : pkg; }

    SystemMediaBridge(Context ctx) {
        this.ctx = ctx.getApplicationContext();
        this.listenerComp = new ComponentName(this.ctx, MediaNotificationService.class);
        this.msm = (MediaSessionManager) this.ctx.getSystemService(Context.MEDIA_SESSION_SERVICE);
    }

    boolean hasAccess() {
        try {
            String flat = Settings.Secure.getString(ctx.getContentResolver(), "enabled_notification_listeners");
            if (flat == null || flat.isEmpty()) {
                MediaNotificationService.connected = false;
                return false;
            }
            String selfFull = listenerComp.flattenToString();
            String selfShort = listenerComp.flattenToShortString();
            return flat.contains(selfFull) || flat.contains(selfShort);
        } catch (Throwable t) {
            return MediaNotificationService.connected;
        }
    }

    void ensureBound() {
        if (hasAccess() && !MediaNotificationService.connected) {
            try {
                android.service.notification.NotificationListenerService.requestRebind(listenerComp);
            } catch (Throwable ignored) {
            }
        }
    }

    boolean openAccessSettings(Context actCtx) {
        try {
            Intent i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            actCtx.startActivity(i);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private MediaController pickController() {
        if (msm == null || !hasAccess()) return null;
        List<MediaController> list;
        try {
            list = msm.getActiveSessions(listenerComp);
        } catch (Throwable t) {
            return null;
        }
        if (list == null || list.isEmpty()) return null;
        String selfPkg = ctx.getPackageName();
        MediaController playing = null;
        MediaController withMeta = null;
        MediaController fallback = null;
        MediaController preferred = null;

        for (int i = 0; i < list.size(); i++) {
            try {
                MediaController mc = list.get(i);
                if (mc == null) continue;
                if (selfPkg.equals(mc.getPackageName())) continue;
                if (mc.getPackageName().equals(preferredPackage)) preferred = mc;
                PlaybackState ps = mc.getPlaybackState();
                MediaMetadata md = mc.getMetadata();
                int st = ps == null ? PlaybackState.STATE_NONE : ps.getState();
                if (st == PlaybackState.STATE_PLAYING || st == PlaybackState.STATE_BUFFERING) {
                    if (playing == null) playing = mc;
                    if (preferredPackage.isEmpty()) break;
                }
                if (withMeta == null && md != null && !str(md, MediaMetadata.METADATA_KEY_TITLE).isEmpty()) {
                    withMeta = mc;
                }
                if (fallback == null && ps != null && st != PlaybackState.STATE_NONE) {
                    fallback = mc;
                }
            } catch (Throwable ignored) {
                // 单个死会话的 DeadObjectException 不影响其余活跃会话
            }
        }
        if (preferred != null) return preferred;
        if (!preferredPackage.isEmpty()) return null;
        if (playing != null) return playing;
        if (withMeta != null) return withMeta;
        return fallback;
    }

    boolean hasActiveSession() {
        return pickController() != null;
    }

    boolean isPlaying() {
        MediaController mc = pickController();
        if (mc == null) return false;
        try {
            PlaybackState ps = mc.getPlaybackState();
            return ps != null && (ps.getState() == PlaybackState.STATE_PLAYING
                    || ps.getState() == PlaybackState.STATE_BUFFERING);
        } catch (Throwable t) {
            return false;
        }
    }

    /** 精准播放指定包名音乐应用的会话，避免误启动其它后台播放器 */
    boolean playForPackage(String targetPkg) {
        if (msm == null || !hasAccess() || targetPkg == null || targetPkg.isEmpty()) return false;
        try {
            List<MediaController> list = msm.getActiveSessions(listenerComp);
            if (list == null) return false;
            for (int i = 0; i < list.size(); i++) {
                try {
                    MediaController mc = list.get(i);
                    if (mc == null || !targetPkg.equals(mc.getPackageName())) continue;
                    PlaybackState ps = mc.getPlaybackState();
                    boolean playing = ps != null && (ps.getState() == PlaybackState.STATE_PLAYING
                            || ps.getState() == PlaybackState.STATE_BUFFERING);
                    if (!playing) mc.getTransportControls().play();
                    preferredPackage = targetPkg;
                    return true;
                } catch (Throwable ignored) {
                }
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    JSONObject snapshot(String lastArtKey) {
      synchronized (stateLock) {
        MediaController mc = pickController();
        if (mc == null) return null;

        MediaMetadata md;
        PlaybackState ps;
        String pkg;
        try {
            md = mc.getMetadata();
            ps = mc.getPlaybackState();
            pkg = mc.getPackageName() == null ? "" : mc.getPackageName();
        } catch (Throwable t) {
            return null;
        }

        String title = str(md, MediaMetadata.METADATA_KEY_TITLE);
        if (title.isEmpty()) title = str(md, MediaMetadata.METADATA_KEY_DISPLAY_TITLE);
        String artist = str(md, MediaMetadata.METADATA_KEY_ARTIST);
        if (artist.isEmpty()) artist = str(md, MediaMetadata.METADATA_KEY_ALBUM_ARTIST);
        if (artist.isEmpty()) artist = str(md, MediaMetadata.METADATA_KEY_DISPLAY_SUBTITLE);
        String album = str(md, MediaMetadata.METADATA_KEY_ALBUM);
        long dur = md == null ? 0L : Math.max(0L, md.getLong(MediaMetadata.METADATA_KEY_DURATION));

        boolean playing = false;
        long pos = 0L;
        if (ps != null) {
            int st = ps.getState();
            playing = (st == PlaybackState.STATE_PLAYING || st == PlaybackState.STATE_BUFFERING);
            long basePos = Math.max(0L, ps.getPosition());
            long updTime = ps.getLastPositionUpdateTime();
            // 仅真正 STATE_PLAYING 时才按倍速外推进度；缓冲 STATE_BUFFERING 时保持 basePos 防止歌词跑在声音前面
            if (st == PlaybackState.STATE_PLAYING && updTime > 0L) {
                long delta = SystemClock.elapsedRealtime() - updTime;
                // 防止部分播放器错传墙钟时间导致 delta 为极大负值或 int 溢出把进度归零
                if (delta < 0L || delta > 6L * 3600L * 1000L) {
                    delta = 0L;
                }
                float speed = ps.getPlaybackSpeed();
                if (speed <= 0f || !Float.isFinite(speed)) speed = 1f;
                pos = basePos + Math.round((double) delta * (double) speed);
            } else {
                pos = basePos;
            }
            if (dur > 0 && pos > dur) pos = dur;
            if (pos < 0) pos = 0;
        }

        String trackId = pkg + "|" + title + "|" + artist;
        if (!trackId.equals(lastTrackId)) {
            // 仅在同一音乐 App 内切歌时记录上一首通知封面与通知歌词，跨 App 切换时清空避免误屏蔽
            if (!lastTrackId.isEmpty() && pkg.equals(lastPkg)) {
                String oldCov = MediaNotificationService.COVERS.get(pkg);
                prevSongNotifCover = oldCov == null ? "" : oldCov;
                String oldLrc = MediaNotificationService.LYRICS.get(pkg);
                prevSongNotifLyric = oldLrc == null ? "" : oldLrc;
            } else {
                prevSongNotifCover = "";
                prevSongNotifLyric = "";
            }
            lastTrackId = trackId;
            lastPkg = pkg;
            trackChangedAt = SystemClock.elapsedRealtime();
        }

        // 播放期间抑制播放器 PlaybackState 上报的微小回退抖动（< 0.9s），防止歌词在时间轴边界短暂闪回上一句
        if (trackId.equals(lastSmoothTrackId)) {
            if (playing && pos < lastSmoothPos && (lastSmoothPos - pos) < 900L) {
                pos = lastSmoothPos;
            }
        } else {
            lastSmoothTrackId = trackId;
        }
        lastSmoothPos = pos;

        String lyricPrev = "";
        String lyric = "";
        String lyricNext = "";

        // 优先使用带完整时间轴的 LRC 逐句歌词（避免通知栏临时文案与 LRC 交替覆盖导致歌词闪烁）
        LyricLookup.Slice lrcSlice = LyricLookup.query(title, artist, pos, dur);
        String onlineCover = "";
        if (lrcSlice != null) {
            if (!lrcSlice.cur.isEmpty()) {
                lyricPrev = lrcSlice.prev;
                lyric = lrcSlice.cur;
                lyricNext = lrcSlice.next;
            }
            onlineCover = lrcSlice.coverUrl;
        }
        if (lyric.isEmpty()) {
            String notifLyric = MediaNotificationService.LYRICS.get(pkg);
            boolean isStaleOldLyric = notifLyric != null && !notifLyric.isEmpty()
                    && notifLyric.equals(prevSongNotifLyric)
                    && (SystemClock.elapsedRealtime() - trackChangedAt) < 4000L;
            if (notifLyric != null && !notifLyric.equals(title) && !isStaleOldLyric) lyric = notifLyric;
        }
        if (lyric == null || lyric.isEmpty()) {
            String desc = str(md, MediaMetadata.METADATA_KEY_DISPLAY_DESCRIPTION);
            if (!desc.isEmpty() && !desc.equals(title) && !desc.equals(artist)) lyric = desc;
            else lyric = "";
        }

        String art = extractArt("ms:" + trackId, pkg, md, onlineCover);
        String artKey = "ms:" + trackId + (art.isEmpty() ? "|0" : ("|" + art.hashCode()));
        boolean includeArt = lastArtKey == null || !artKey.equals(lastArtKey);

        JSONObject o = J.obj();
        J.put(o, "source", "session");
        J.put(o, "sourcePkg", pkg);
        J.put(o, "sourceName", labelOf(pkg));
        J.put(o, "mediaAccess", true);
        J.put(o, "playing", playing);
        J.put(o, "index", -1);
        J.put(o, "title", title);
        J.put(o, "artist", artist);
        J.put(o, "album", album);
        J.put(o, "pos", pos);
        J.put(o, "dur", dur);
        J.put(o, "artKey", artKey);
        if (includeArt) {
            J.put(o, "art", art);
        }
        J.put(o, "lyricPrev", lyricPrev);
        J.put(o, "lyric", lyric == null ? "" : lyric);
        J.put(o, "lyricNext", lyricNext);
        J.put(o, "loop", 0);
        J.put(o, "count", 1);
        return o;
      }
    }

    boolean toggle() {
        MediaController mc = pickController();
        if (mc == null) return false;
        try {
            PlaybackState ps = mc.getPlaybackState();
            boolean playing = ps != null && (ps.getState() == PlaybackState.STATE_PLAYING
                    || ps.getState() == PlaybackState.STATE_BUFFERING);
            if (playing) mc.getTransportControls().pause();
            else mc.getTransportControls().play();
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    boolean next() {
        MediaController mc = pickController();
        if (mc == null) return false;
        try {
            mc.getTransportControls().skipToNext();
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    boolean prev() {
        MediaController mc = pickController();
        if (mc == null) return false;
        try {
            mc.getTransportControls().skipToPrevious();
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    boolean seek(long ms) {
        synchronized (stateLock) {
            MediaController mc = pickController();
            if (mc == null) return false;
            try {
                long target = Math.max(0L, ms);
                lastSmoothPos = target;
                mc.getTransportControls().seekTo(target);
                return true;
            } catch (Throwable t) {
                return false;
            }
        }
    }

    private Bitmap decodeSampledUri(Uri uri, int maxDim) {
        InputStream is1 = null;
        InputStream is2 = null;
        try {
            BitmapFactory.Options o1 = new BitmapFactory.Options();
            o1.inJustDecodeBounds = true;
            is1 = ctx.getContentResolver().openInputStream(uri);
            if (is1 != null) {
                BitmapFactory.decodeStream(is1, null, o1);
            }
            int sample = 1;
            int maxSrc = Math.max(o1.outWidth, o1.outHeight);
            while (maxSrc > 0 && maxSrc / sample > maxDim * 2) sample *= 2;
            BitmapFactory.Options o2 = new BitmapFactory.Options();
            o2.inSampleSize = sample;
            is2 = ctx.getContentResolver().openInputStream(uri);
            if (is2 == null) return null;
            return BitmapFactory.decodeStream(is2, null, o2);
        } catch (Throwable ignored) {
            return null;
        } finally {
            if (is1 != null) try { is1.close(); } catch (Throwable ignored) {}
            if (is2 != null) try { is2.close(); } catch (Throwable ignored) {}
        }
    }

    private String extractArt(String key, String pkg, MediaMetadata md, String onlineCover) {
        String hit = artCache.get(key);
        boolean hitIsFallback = Boolean.TRUE.equals(artIsFallback.get(key));
        if (hit != null && !hit.isEmpty() && !hitIsFallback) return hit;

        Bitmap bmp = null;
        boolean owned = false;
        String httpUrl = "";
        try {
            if (md != null) {
                bmp = md.getBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART);
                if (bmp == null) bmp = md.getBitmap(MediaMetadata.METADATA_KEY_ART);
                if (bmp == null) bmp = md.getBitmap(MediaMetadata.METADATA_KEY_DISPLAY_ICON);
                if (bmp == null) {
                    String uriStr = str(md, MediaMetadata.METADATA_KEY_ALBUM_ART_URI);
                    if (uriStr.isEmpty()) uriStr = str(md, MediaMetadata.METADATA_KEY_ART_URI);
                    if (uriStr.isEmpty()) uriStr = str(md, MediaMetadata.METADATA_KEY_DISPLAY_ICON_URI);
                    if (!uriStr.isEmpty()) {
                        if (uriStr.startsWith("http://") || uriStr.startsWith("https://")) {
                            httpUrl = uriStr;
                        } else if ((uriStr.startsWith("content:") || uriStr.startsWith("file:"))
                                && failedArtUris.get(uriStr) == null) {
                            bmp = decodeSampledUri(Uri.parse(uriStr), 320);
                            if (bmp != null) {
                                owned = true;
                            } else {
                                failedArtUris.put(uriStr, Boolean.TRUE);
                            }
                        }
                    }
                }
            }
            String out = "";
            boolean fromMetadata = false;
            if (bmp != null && !bmp.isRecycled()) {
                int w = bmp.getWidth(), h = bmp.getHeight();
                int target = Math.min(320, Math.max(w, h));
                Bitmap scaled = null;
                Bitmap swCopy = null;
                try {
                    Bitmap src = bmp;
                    if (Build.VERSION.SDK_INT >= 26 && src.getConfig() == Bitmap.Config.HARDWARE) {
                        swCopy = src.copy(Bitmap.Config.ARGB_8888, false);
                        src = swCopy;
                    }
                    if (src != null) {
                        if (target > 0 && Math.max(w, h) > 320) {
                            float k = (float) target / Math.max(w, h);
                            scaled = Bitmap.createScaledBitmap(src,
                                    Math.max(1, Math.round(w * k)),
                                    Math.max(1, Math.round(h * k)), true);
                            src = scaled;
                        }
                        ByteArrayOutputStream bos = new ByteArrayOutputStream(6144);
                        src.compress(Bitmap.CompressFormat.JPEG, 82, bos);
                        out = "data:image/jpeg;base64,"
                                + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                        fromMetadata = true;
                    }
                } catch (Throwable ignored) {
                } finally {
                    if (scaled != null && scaled != swCopy && scaled != bmp && !scaled.isRecycled()) scaled.recycle();
                    if (swCopy != null && !swCopy.isRecycled()) swCopy.recycle();
                }
            }
            if (out.isEmpty() && !httpUrl.isEmpty()) {
                out = httpUrl;
                fromMetadata = true;
            }
            if (!out.isEmpty()) {
                artCache.put(key, out);
                artIsFallback.put(key, !fromMetadata);
                return out;
            }
            if (hit != null && !hit.isEmpty()) return hit;
            // 兜底 1：通知栏大图标封面（若同 App 切歌瞬间通知栏还是上一首的旧图，跳过不误缓存）
            if (pkg != null) {
                String notifCover = MediaNotificationService.COVERS.get(pkg);
                boolean isStaleOldSong = notifCover != null && !notifCover.isEmpty()
                        && notifCover.equals(prevSongNotifCover)
                        && (SystemClock.elapsedRealtime() - trackChangedAt) < 4000L;
                if (notifCover != null && !notifCover.isEmpty() && !isStaleOldSong) {
                    out = notifCover;
                }
            }
            // 兜底 2：在线搜索返回的高清封面 URL（标记 fallback，后续若 MediaMetadata 补到原生封面仍可自动升级）
            if (out.isEmpty() && onlineCover != null && !onlineCover.isEmpty()) {
                out = onlineCover;
            }
            if (!out.isEmpty()) {
                artCache.put(key, out);
                artIsFallback.put(key, true);
            }
            return out;
        } catch (Throwable t) {
            return hit == null ? "" : hit;
        } finally {
            if (owned && bmp != null && !bmp.isRecycled()) bmp.recycle();
        }
    }

    private String labelOf(String pkg) {
        if (pkg == null || pkg.isEmpty()) return "";
        String cached = labelCache.get(pkg);
        if (cached != null) return cached;
        try {
            PackageManager pm = ctx.getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(pkg, 0);
            CharSequence l = pm.getApplicationLabel(ai);
            if (l != null && l.length() > 0) {
                String res = l.toString();
                labelCache.put(pkg, res);
                return res;
            }
        } catch (Throwable ignored) {
        }
        labelCache.put(pkg, pkg);
        return pkg;
    }

    private static String str(MediaMetadata md, String key) {
        if (md == null) return "";
        CharSequence cs = md.getText(key);
        if (cs != null && cs.length() > 0) return cs.toString().trim();
        String s = md.getString(key);
        return s == null ? "" : s.trim();
    }
}
