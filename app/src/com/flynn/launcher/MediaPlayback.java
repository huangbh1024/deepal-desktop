package com.flynn.launcher;

import android.content.ContentUris;
import android.content.Context;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaMetadataRetriever;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.LruCache;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Random;
import java.util.Set;

/**
 * 本地音乐：
 * - 扫描锁（scanLock）与播控锁（playerLock）完全分离，绝不在扫盘/封面解码期间阻塞主线程与 AudioFocus；
 * - 严格防释放复活（released 标记 + 回调校验 mp == player + 先清空监听器再 release）；
 * - player.reset() 后重设 AudioAttributes，尊重 AudioFocus 授权结果。
 */
final class MediaPlayback {

    static final class Track {
        long id;
        String title;
        String artist;
        String album;
        volatile long dur;
        Uri uri;
    }

    private final Context ctx;
    private final Object scanLock = new Object();
    private final Object playerLock = new Object();

    private volatile List<Track> tracks = Collections.emptyList();
    private MediaPlayer player;
    private int index = -1;
    private volatile boolean prepared;
    private volatile boolean scanned;
    private volatile boolean released;
    private String scanFailure = "";
    private volatile int loopMode = 0; // 0 顺序 / 1 单曲 / 2 随机
    private int consecutiveErrors = 0;
    private boolean pausedByFocusLoss = false;
    private boolean playWhenPrepared = false;
    private final Random random = new Random();

    // 以实际 UTF-16 KB 计费，上限 2MB
    private final LruCache<String, String> artCache = new LruCache<String, String>(2 * 1024) {
        @Override
        protected int sizeOf(String key, String value) {
            return Math.max(1, (value.length() * 2 + 1023) / 1024);
        }
    };

    private AudioManager am;
    private Object focusRequest;
    private HandlerThread focusThread;
    private Handler focusHandler;

    private final AudioManager.OnAudioFocusChangeListener focusListener =
            new AudioManager.OnAudioFocusChangeListener() {
                @Override
                public void onAudioFocusChange(int change) {
                    synchronized (playerLock) {
                        if (released || player == null) return;
                        try {
                            if (change == AudioManager.AUDIOFOCUS_LOSS) {
                                playWhenPrepared = false;
                                pausedByFocusLoss = false;
                                if (prepared && player.isPlaying()) player.pause();
                            } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
                                // 准备中的曲目也要等待焦点恢复，迟到的准备回调不能自行抢回焦点。
                                pausedByFocusLoss = playWhenPrepared;
                                if (prepared && player.isPlaying()) player.pause();
                            } else if (change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK) {
                                player.setVolume(0.25f, 0.25f);
                            } else if (change == AudioManager.AUDIOFOCUS_GAIN) {
                                boolean resume = pausedByFocusLoss;
                                pausedByFocusLoss = false;
                                player.setVolume(1.0f, 1.0f);
                                if (resume && prepared && playWhenPrepared) {
                                    player.start();
                                }
                            }
                        } catch (Throwable ignored) {
                        }
                    }
                }
            };

    MediaPlayback(Context ctx) {
        this.ctx = ctx.getApplicationContext();
        this.am = (AudioManager) this.ctx.getSystemService(Context.AUDIO_SERVICE);
    }

    private Handler getFocusHandlerLocked() {
        if (focusHandler != null) return focusHandler;
        focusThread = new HandlerThread("FlynnAudioFocus");
        focusThread.setDaemon(true);
        focusThread.start();
        focusHandler = new Handler(focusThread.getLooper());
        return focusHandler;
    }

    private static AudioAttributes buildMediaAttributes() {
        return new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                .build();
    }

    /** 首次懒扫描（仅加 scanLock，不阻塞播控与主线程） */
    private void ensureScanned() {
        if (scanned) return;
        scan();
    }

    /** 显式重扫（授权后或手动刷新调用） */
    long rescan() {
        return requestScan(true);
    }

    /** 扫描本地音频（最多 200 首），全程不持 playerLock，扫完后原子替换曲目列表 */
    void scan() {
        synchronized (scanLock) {
            if (released) return;
            scanFailure = "";
            List<Track> built = new ArrayList<Track>();
            Cursor c = null;
            try {
                Uri uri = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
                String[] proj = {
                        MediaStore.Audio.Media._ID,
                        MediaStore.Audio.Media.TITLE,
                        MediaStore.Audio.Media.ARTIST,
                        MediaStore.Audio.Media.ALBUM,
                        MediaStore.Audio.Media.DURATION
                };
                String where = MediaStore.Audio.Media.IS_MUSIC + "!=0 AND "
                        + MediaStore.Audio.Media.DURATION + ">30000";
                c = ctx.getContentResolver().query(uri, proj, where, null,
                        MediaStore.Audio.Media.TITLE + " ASC");
                if (c != null) {
                    while (c.moveToNext() && built.size() < 200) {
                        Track t = new Track();
                        t.id = c.getLong(0);
                        t.title = safe(c.getString(1), "未知曲目");
                        t.artist = safe(c.getString(2), "未知艺人");
                        t.album = safe(c.getString(3), "");
                        t.dur = c.getLong(4);
                        t.uri = ContentUris.withAppendedId(uri, t.id);
                        built.add(t);
                    }
                }
            } catch (Throwable failure) {
                scanFailure = failure instanceof SecurityException ? "未获本地音频读取权限"
                        : "无法读取系统曲库：" + failure.getClass().getSimpleName();
            } finally {
                if (c != null) try { c.close(); } catch (Throwable ignored) {}
            }
            if (built.isEmpty()) scanDirs(built);
            if (!built.isEmpty()) scanFailure = "";

            List<Track> immutable = Collections.unmodifiableList(built);
            synchronized (playerLock) {
                if (released) return;
                List<Track> cur = tracks;
                Uri playingUri = (index >= 0 && index < cur.size()) ? cur.get(index).uri : null;
                tracks = immutable;
                scanned = true;
                if (playingUri != null) {
                    int found = -1;
                    for (int i = 0; i < immutable.size(); i++) {
                        if (playingUri.equals(immutable.get(i).uri)) {
                            found = i;
                            break;
                        }
                    }
                    index = found;
                } else if (index >= immutable.size()) {
                    index = immutable.isEmpty() ? -1 : 0;
                }
            }
        }
    }

    private static final String[] AUDIO_EXT = {".mp3", ".m4a", ".aac", ".flac", ".wav", ".ogg"};

    private void scanDirs(List<Track> out) {
        try {
            File base = android.os.Environment.getExternalStorageDirectory();
            if (base == null || !base.isDirectory()) return;
            File[] roots = {
                    new File(base, "Music"),
                    new File(base, "Download"),
                    new File(base, "Downloads"),
                    new File(base, "audio"),
                    base
            };
            Set<String> seenFiles = new HashSet<String>();
            Set<String> seenDirs = new HashSet<String>();
            for (File r : roots) {
                if (r == null || !r.isDirectory()) continue;
                walk(r, 0, seenFiles, seenDirs, out);
                if (out.size() >= 200) break;
            }
        } catch (Throwable ignored) {
        }
    }

    private void walk(File dir, int depth, Set<String> seenFiles, Set<String> seenDirs, List<Track> out) {
        if (depth > 3 || out.size() >= 200) return;
        String dirKey;
        try {
            dirKey = dir.getCanonicalPath();
        } catch (Throwable e) {
            dirKey = dir.getAbsolutePath();
        }
        if (!seenDirs.add(dirKey)) return;
        File[] fs = dir.listFiles();
        if (fs == null) return;
        for (File f : fs) {
            if (out.size() >= 200) return;
            if (f.isDirectory()) {
                String n = f.getName();
                if (n.startsWith(".") || n.equalsIgnoreCase("Android")) continue;
                walk(f, depth + 1, seenFiles, seenDirs, out);
                continue;
            }
            String name = f.getName();
            String lower = name.toLowerCase(Locale.ROOT);
            boolean audio = false;
            for (String ext : AUDIO_EXT) {
                if (lower.endsWith(ext)) {
                    audio = true;
                    break;
                }
            }
            if (!audio || f.length() < 200 * 1024) continue;
            String key;
            try {
                key = f.getCanonicalPath();
            } catch (Throwable e) {
                key = f.getAbsolutePath();
            }
            if (!seenFiles.add(key)) continue;
            Track t = new Track();
            t.id = -(out.size() + 1L);
            t.title = name.replaceAll("\\.[A-Za-z0-9]+$", "");
            t.artist = "本地文件";
            t.album = dir.getName();
            t.dur = 0;
            t.uri = Uri.fromFile(f);
            out.add(t);
        }
    }

    /** 零锁快照返回曲目列表（未扫描时触发后台异步扫，绝不在 JavaBridge 阻塞扫盘） */
    JSONArray list() {
        if (!scanned) {
            ensureScannedAsync();
        }
        List<Track> snap = tracks;
        int curIdx;
        synchronized (playerLock) {
            curIdx = index;
        }
        JSONArray a = new JSONArray();
        for (int i = 0; i < snap.size(); i++) {
            Track t = snap.get(i);
            JSONObject o = J.obj();
            J.put(o, "i", i);
            J.put(o, "id", t.id);
            J.put(o, "title", t.title);
            J.put(o, "artist", t.artist);
            J.put(o, "album", t.album);
            J.put(o, "dur", t.dur);
            String cachedArt = (i == curIdx && t.uri != null) ? artCache.get(t.uri.toString()) : null;
            J.put(o, "art", cachedArt == null ? "" : cachedArt);
            a.put(o);
        }
        return a;
    }

    int sizeFast() {
        return scanned ? tracks.size() : 0;
    }

    private final java.util.concurrent.atomic.AtomicBoolean scanInFlight =
            new java.util.concurrent.atomic.AtomicBoolean(false);
    private final Object scanStateLock = new Object();
    private long scanGeneration, completedScanGeneration;
    private String scanError = "";
    private volatile Runnable scanListener;

    void setScanListener(Runnable listener) { scanListener = listener; }

    JSONObject scanState() {
        synchronized (scanStateLock) {
            JSONObject state = J.obj();
            J.put(state, "generation", scanGeneration);
            J.put(state, "completedGeneration", completedScanGeneration);
            J.put(state, "scanning", scanInFlight.get());
            J.put(state, "error", scanError);
            J.put(state, "count", tracks.size());
            return state;
        }
    }

    private void notifyScanChanged() {
        Runnable listener = scanListener;
        if (listener != null && !released) {
            try { listener.run(); } catch (Throwable ignored) {}
        }
    }

    private long requestScan(boolean force) {
        final long requested;
        boolean launch;
        synchronized (scanStateLock) {
            if (released) return scanGeneration;
            if (!force && (scanned || scanInFlight.get())) return scanGeneration;
            requested = ++scanGeneration;
            scanError = "";
            if (force) scanned = false;
            launch = scanInFlight.compareAndSet(false, true);
        }
        notifyScanChanged();
        if (!launch) return requested;
        Thread worker = new Thread(new Runnable() {
            @Override public void run() {
                while (!released) {
                    long generation;
                    synchronized (scanStateLock) { generation = scanGeneration; }
                    String error = "";
                    try {
                        synchronized (scanLock) { scan(); error = scanFailure; }
                    } catch (Throwable failure) {
                        error = "曲库扫描失败：" + failure.getClass().getSimpleName();
                    }
                    boolean finished;
                    synchronized (scanStateLock) {
                        completedScanGeneration = generation;
                        scanError = error;
                        finished = released || generation == scanGeneration;
                        if (finished) scanInFlight.set(false);
                    }
                    notifyScanChanged();
                    if (finished) return;
                }
                scanInFlight.set(false);
            }
        }, "FlynnMediaScan");
        worker.setDaemon(true);
        try { worker.start(); } catch (Throwable failure) {
            synchronized (scanStateLock) {
                scanInFlight.set(false);
                completedScanGeneration = scanGeneration;
                scanError = "无法启动曲库扫描";
            }
            notifyScanChanged();
        }
        return requested;
    }

    /** 后台异步预扫描，不阻塞 UI 或 JavaBridge；并发去重防止 350ms 轮询重复创建扫描线程 */
    void ensureScannedAsync() {
        requestScan(false);
    }

    /** 锁外提取并缓存专辑封面，不持 playerLock */
    String art(Track t) {
        if (t == null || t.uri == null) return "";
        String key = t.uri.toString();
        String hit = artCache.get(key);
        if (hit != null) return hit;
        String out = "";
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        Bitmap bmp = null;
        Bitmap scaled = null;
        try {
            r.setDataSource(ctx, t.uri);
            byte[] pic = r.getEmbeddedPicture();
            if (pic != null && pic.length > 0) {
                BitmapFactory.Options opts = new BitmapFactory.Options();
                opts.inJustDecodeBounds = true;
                BitmapFactory.decodeByteArray(pic, 0, pic.length, opts);
                int maxDim = Math.max(opts.outWidth, opts.outHeight);
                int sample = 1;
                while (maxDim / sample > 512) sample *= 2;
                opts.inJustDecodeBounds = false;
                opts.inSampleSize = sample;
                bmp = BitmapFactory.decodeByteArray(pic, 0, pic.length, opts);
                if (bmp != null) {
                    int w = bmp.getWidth(), h = bmp.getHeight();
                    int target = Math.min(320, Math.max(w, h));
                    if (target > 0) {
                        float k = (float) target / Math.max(w, h);
                        int nw = Math.max(1, Math.round(w * k));
                        int nh = Math.max(1, Math.round(h * k));
                        Bitmap src = bmp;
                        if (nw != w || nh != h) {
                            scaled = Bitmap.createScaledBitmap(bmp, nw, nh, true);
                            src = scaled;
                        }
                        ByteArrayOutputStream bos = new ByteArrayOutputStream(6144);
                        src.compress(Bitmap.CompressFormat.JPEG, 80, bos);
                        out = "data:image/jpeg;base64,"
                                + Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP);
                    }
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (scaled != null && !scaled.isRecycled()) scaled.recycle();
            if (bmp != null && !bmp.isRecycled()) bmp.recycle();
            try { r.release(); } catch (Throwable ignored) {}
        }
        artCache.put(key, out);
        return out;
    }

    private void ensurePlayerLocked() {
        if (released) return;
        if (player == null) {
            player = new MediaPlayer();
            player.setAudioAttributes(buildMediaAttributes());
            player.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer mp) {
                    synchronized (playerLock) {
                        if (released || mp != player) return;
                        List<Track> snap = tracks;
                        if (snap.isEmpty()) return;
                        if (loopMode == 1) {
                            playIndexLocked(index < 0 ? 0 : index);
                        } else if (loopMode == 2 && snap.size() > 1) {
                            int n = index;
                            while (n == index) n = random.nextInt(snap.size());
                            playIndexLocked(n);
                        } else {
                            nextLocked();
                        }
                    }
                }
            });
            player.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer mp, int what, int extra) {
                    synchronized (playerLock) {
                        if (released || mp != player) return true;
                        prepared = false;
                        consecutiveErrors++;
                        List<Track> snap = tracks;
                        if (consecutiveErrors <= 3 && snap.size() > 1) {
                            nextLocked();
                        } else {
                            try { mp.reset(); } catch (Throwable ignored) {}
                        }
                    }
                    return true;
                }
            });
            player.setOnPreparedListener(new MediaPlayer.OnPreparedListener() {
                @Override
                public void onPrepared(MediaPlayer mp) {
                    synchronized (playerLock) {
                        if (released || mp != player) return;
                        prepared = true;
                        consecutiveErrors = 0;
                        try {
                            List<Track> snap = tracks;
                            if (index >= 0 && index < snap.size()) {
                                Track t = snap.get(index);
                                int d = mp.getDuration();
                                if (t.dur <= 0 && d > 0) t.dur = d;
                            }
                        } catch (Throwable ignored) {
                        }
                        if (playWhenPrepared && !pausedByFocusLoss && requestFocusLocked()) {
                            try {
                                mp.setVolume(1.0f, 1.0f);
                                mp.start();
                            } catch (Throwable ignored) {
                            }
                        }
                    }
                }
            });
        }
    }

    private boolean requestFocusLocked() {
        try {
            if (am == null) am = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return true;
            int res;
            if (Build.VERSION.SDK_INT >= 26) {
                AudioFocusRequest req = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(buildMediaAttributes())
                        .setOnAudioFocusChangeListener(focusListener, getFocusHandlerLocked())
                        .build();
                focusRequest = req;
                res = am.requestAudioFocus(req);
            } else {
                res = am.requestAudioFocus(focusListener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN);
            }
            return res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        } catch (Throwable ignored) {
            return true;
        }
    }

    private void playIndexLocked(int i) {
        if (released) return;
        List<Track> snap = tracks;
        if (i < 0 || i >= snap.size()) return;
        index = i;
        playWhenPrepared = true;
        prepared = false;
        pausedByFocusLoss = false;
        try {
            ensurePlayerLocked();
            if (player == null) return;
            player.reset();
            // reset() 会重置 AudioAttributes，必须在 setDataSource 前重新设定以保证 AAOS 音区路由正确
            player.setAudioAttributes(buildMediaAttributes());
            player.setDataSource(ctx, snap.get(i).uri);
            player.prepareAsync();
        } catch (Throwable ignored) {
        }
    }

    void playIndex(int i) {
        if (!scanned) ensureScanned();
        synchronized (playerLock) {
            playIndexLocked(i);
        }
    }

    void toggle() {
        if (!scanned) ensureScanned();
        synchronized (playerLock) {
            if (released) return;
            List<Track> snap = tracks;
            try {
                if (player == null) {
                    if (!snap.isEmpty()) playIndexLocked(index < 0 ? 0 : index);
                    return;
                }
                if (player.isPlaying()) {
                    playWhenPrepared = false;
                    pausedByFocusLoss = false;
                    player.pause();
                } else {
                    if (!prepared) {
                        if (!snap.isEmpty()) playIndexLocked(index < 0 ? 0 : index);
                    } else if (requestFocusLocked()) {
                        playWhenPrepared = true;
                        player.setVolume(1.0f, 1.0f);
                        player.start();
                    }
                }
            } catch (Throwable ignored) {
            }
        }
    }

    private void nextLocked() {
        List<Track> snap = tracks;
        if (snap.isEmpty()) return;
        if (loopMode == 2 && snap.size() > 1) {
            int n = index;
            while (n == index) n = random.nextInt(snap.size());
            playIndexLocked(n);
        } else {
            playIndexLocked((index + 1) % snap.size());
        }
    }

    void next() {
        if (!scanned) ensureScanned();
        synchronized (playerLock) {
            nextLocked();
        }
    }

    void prev() {
        if (!scanned) ensureScanned();
        synchronized (playerLock) {
            List<Track> snap = tracks;
            if (snap.isEmpty()) return;
            int target = (index <= 0) ? (snap.size() - 1) : (index - 1);
            playIndexLocked(target);
        }
    }

    void seek(int ms) {
        synchronized (playerLock) {
            if (released) return;
            try {
                if (player != null && prepared) player.seekTo(Math.max(0, ms));
            } catch (Throwable ignored) {
            }
        }
    }

    void setLoopMode(int mode) {
        if (mode < 0 || mode > 2) mode = 0;
        loopMode = mode;
    }

    void release() {
        released = true;
        synchronized (playerLock) {
            try {
                if (player != null) {
                    MediaPlayer mp = player;
                    player = null;
                    try { mp.setOnCompletionListener(null); } catch (Throwable ignored) {}
                    try { mp.setOnErrorListener(null); } catch (Throwable ignored) {}
                    try { mp.setOnPreparedListener(null); } catch (Throwable ignored) {}
                    mp.release();
                }
                prepared = false;
            } catch (Throwable ignored) {
            }
            try {
                if (am != null) {
                    if (Build.VERSION.SDK_INT >= 26 && focusRequest instanceof AudioFocusRequest) {
                        am.abandonAudioFocusRequest((AudioFocusRequest) focusRequest);
                    } else {
                        am.abandonAudioFocus(focusListener);
                    }
                }
                focusRequest = null;
            } catch (Throwable ignored) {
            }
            if (focusThread != null) {
                try { focusThread.quitSafely(); } catch (Throwable ignored) {}
                focusThread = null;
                focusHandler = null;
            }
        }
    }

    boolean isPlaying() {
        synchronized (playerLock) {
            if (released) return false;
            try {
                return player != null && prepared && player.isPlaying();
            } catch (Throwable t) {
                return false;
            }
        }
    }

    boolean hasSelection() {
        synchronized (playerLock) { return !released && index >= 0 && index < tracks.size(); }
    }

    void pause() {
        synchronized (playerLock) {
            playWhenPrepared = false;
            pausedByFocusLoss = false;
            try { if (player != null && prepared && player.isPlaying()) player.pause(); } catch (Throwable ignored) {}
        }
    }

    JSONObject state(String lastArtKey) {
        if (!scanned) ensureScannedAsync();
        boolean playing = false;
        int pos = 0, dur = 0;
        int curIndex;
        List<Track> snap;
        Track t;
        synchronized (playerLock) {
            snap = tracks;
            curIndex = index;
            t = (curIndex >= 0 && curIndex < snap.size()) ? snap.get(curIndex) : null;
            try {
                if (!released && player != null && prepared) {
                    playing = player.isPlaying();
                    pos = player.getCurrentPosition();
                    dur = player.getDuration();
                }
            } catch (Throwable ignored) {
            }
        }
        String artKey = (t != null && t.uri != null) ? t.uri.toString() : "";
        boolean includeArt = lastArtKey == null || !artKey.equals(lastArtKey);
        JSONObject o = J.obj();
        J.put(o, "playing", playing);
        J.put(o, "index", curIndex);
        J.put(o, "title", t == null ? "" : t.title);
        J.put(o, "artist", t == null ? "" : t.artist);
        J.put(o, "album", t == null ? "" : t.album);
        J.put(o, "pos", pos);
        J.put(o, "dur", dur > 0 ? dur : (t == null ? 0 : t.dur));
        J.put(o, "artKey", artKey);
        if (includeArt) {
            J.put(o, "art", t != null ? art(t) : "");
        }
        J.put(o, "loop", loopMode);
        J.put(o, "count", snap.size());
        return o;
    }

    private static String safe(String s, String def) {
        return (s == null || s.trim().length() == 0 || "<unknown>".equals(s)) ? def : s;
    }
}
