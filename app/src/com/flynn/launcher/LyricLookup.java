package com.flynn.launcher;

import android.os.SystemClock;
import android.util.Base64;
import android.util.LruCache;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadFactory;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 在线 LRC 歌词与封面兜底拉取器（无需第三方音乐 App 开启桌面歌词或状态栏歌词）：
 * - LRU 有界缓存 + 断网/失败短 TTL（60s 后自动重试，进出地库/隧道自动恢复）；
 * - 快速切歌时自动跳过已过期排队任务，防止 22 路请求级联卡顿；
 * - 单候选异常独立捕获，不中断后续候选与兜底源。
 */
final class LyricLookup {

    static final class Line {
        final long ms;
        final String text;
        Line(long ms, String text) { this.ms = ms; this.text = text; }
    }

    static final class Entry {
        final List<Line> lines;
        final String coverUrl;
        final long fetchedAtMs;
        final boolean negative;
        final int score;

        Entry(List<Line> lines, String coverUrl, boolean negative) {
            this(lines, coverUrl, negative, 0);
        }

        Entry(List<Line> lines, String coverUrl, boolean negative, int score) {
            this.lines = lines;
            this.coverUrl = coverUrl == null ? "" : coverUrl;
            this.fetchedAtMs = SystemClock.elapsedRealtime();
            this.negative = negative;
            this.score = score;
        }
    }

    static final class Slice {
        final String prev, cur, next, coverUrl;
        Slice(String p, String c, String n, String cover) {
            this.prev = p; this.cur = c; this.next = n; this.coverUrl = cover;
        }
    }

    private static final long NEGATIVE_TTL_MS = 60_000L;
    private static final Entry ABORTED_SENTINEL = new Entry(Collections.<Line>emptyList(), "", true, -999);
    private static final Pattern TIME_TAG = Pattern.compile("\\[(\\d{1,3}):(\\d{2})(?:\\.(\\d{1,3}))?\\]");
    private static final LruCache<String, Entry> CACHE = new LruCache<String, Entry>(64);
    private static final ConcurrentHashMap<String, Boolean> INFLIGHT = new ConcurrentHashMap<String, Boolean>();
    private static volatile String latestRequestedKey = "";
    private static final ExecutorService POOL = Executors.newSingleThreadExecutor(new ThreadFactory() {
        @Override
        public Thread newThread(Runnable r) {
            Thread t = new Thread(r, "FlynnLyricLookup");
            t.setDaemon(true);
            return t;
        }
    });

    static Slice query(final String title, final String artist, long posMs) {
        return query(title, artist, posMs, 0L);
    }

    static Slice query(final String title, final String artist, long posMs, final long durMs) {
        if (title == null || title.trim().isEmpty()) return null;
        final String cleanTitle = cleanQuery(title);
        final String cleanArtist = cleanArtist(artist == null ? "" : artist);
        // 缓存键纳入 5s 分桶时长，避免切歌首帧 durMs=0 时缓存错版本歌词永久污染后续真时长查询
        final long durBucket = durMs > 15000L ? Math.round(durMs / 5000.0) : 0L;
        final String key = cleanTitle + "|" + cleanArtist + "|" + durBucket;
        latestRequestedKey = key;

        Entry entry = CACHE.get(key);
        boolean needFetch = (entry == null)
                || (entry.negative && (SystemClock.elapsedRealtime() - entry.fetchedAtMs) > NEGATIVE_TTL_MS);
        if (needFetch) {
            final String prevCover = (entry != null && !entry.coverUrl.isEmpty()) ? entry.coverUrl : "";
            if (INFLIGHT.putIfAbsent(key, Boolean.TRUE) == null) {
                POOL.execute(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            // 切歌后已不再是当前曲目，直接跳过排队任务，避免分钟级滞后
                            if (!key.equals(latestRequestedKey)) return;
                            Entry fetched = fetchCascaded(cleanTitle, cleanArtist, durMs, key);
                            // 若检索中途因切歌被中止，绝不写入 60s 负缓存（防止 A->B->A 切回后误判无词）
                            if (fetched == ABORTED_SENTINEL) return;
                            if (!key.equals(latestRequestedKey) && fetched == null) return;
                            if (fetched != null) {
                                String cov = !fetched.coverUrl.isEmpty() ? fetched.coverUrl : prevCover;
                                CACHE.put(key, cov.equals(fetched.coverUrl) ? fetched
                                        : new Entry(fetched.lines, cov, fetched.negative, fetched.score));
                            } else if (key.equals(latestRequestedKey)) {
                                CACHE.put(key, new Entry(Collections.<Line>emptyList(), prevCover, true));
                            }
                        } catch (Throwable ignored) {
                            if (key.equals(latestRequestedKey)) {
                                CACHE.put(key, new Entry(Collections.<Line>emptyList(), prevCover, true));
                            }
                        } finally {
                            INFLIGHT.remove(key);
                        }
                    }
                });
            }
            if (entry == null) return null;
        }

        if (entry.lines.isEmpty()) {
            return entry.coverUrl.isEmpty() ? null : new Slice("", "", "", entry.coverUrl);
        }

        // 二分查找当前时间点对应的歌词行
        List<Line> ls = entry.lines;
        int lo = 0, hi = ls.size() - 1, idx = -1;
        while (lo <= hi) {
            int mid = (lo + hi) >>> 1;
            if (ls.get(mid).ms <= posMs + 250L) {
                idx = mid;
                lo = mid + 1;
            } else {
                hi = mid - 1;
            }
        }
        String prev = idx > 0 ? ls.get(idx - 1).text : "";
        // 前奏尚未到首句时保持当前句为空，首句作为下一句展示。
        String cur = idx >= 0 ? ls.get(idx).text : "";
        String next = (idx + 1 < ls.size()) ? ls.get(idx + 1).text : "";
        return new Slice(prev, cur, next, entry.coverUrl);
    }

    private static boolean isStale(String key) {
        return !key.equals(latestRequestedKey);
    }

    private static String normalizeForMatch(String s) {
        if (s == null || s.isEmpty()) return "";
        return s.toLowerCase(java.util.Locale.US)
                .replaceAll("[\\s\\p{Punct}（）【】《》「」『』·—\\-_,，.。!！?？:：;；'\"、/\\\\]+", "");
    }

    /** 候选歌名/歌手/时长联合打分；歌名不匹配、歌手明显不符弱匹配或时长偏差超 25s 直接判 -1 拒绝 */
    private static int scoreCandidate(String qTitle, String qArtist, long durMs,
                                      String cTitle, String cArtist, long cDurMs) {
        String qt = normalizeForMatch(qTitle);
        String ct = normalizeForMatch(cTitle);
        if (qt.isEmpty() || ct.isEmpty()) return -1;

        int score = 0;
        if (qt.equals(ct)) {
            score += 40;
        } else if ((qt.length() >= 2 && ct.contains(qt)) || (ct.length() >= 2 && qt.contains(ct))) {
            score += 22;
        } else {
            return -1;
        }

        if (durMs > 15000L && cDurMs > 15000L) {
            long diff = Math.abs(cDurMs - durMs);
            if (diff > 25000L) return -1;
            if (diff <= 1500L) score += 50;
            else if (diff <= 3500L) score += 35;
            else if (diff <= 8000L) score += 18;
            else if (diff <= 15000L) score += 5;
            else score -= 12;
        }

        String qa = normalizeForMatch(qArtist);
        String ca = normalizeForMatch(cArtist);
        if (!qa.isEmpty() && !ca.isEmpty()) {
            if (ca.equals(qa) || (qa.length() >= 2 && ca.contains(qa)) || (ca.length() >= 2 && qa.contains(ca))) {
                score += 35;
            } else {
                score -= 25;
            }
        }
        return score >= 30 ? score : -1;
    }

    private static Entry pickBetter(Entry a, Entry b) {
        boolean ha = a != null && !a.lines.isEmpty();
        boolean hb = b != null && !b.lines.isEmpty();
        if (ha && !hb) return a;
        if (hb && !ha) return b;
        if (!ha) return null;
        return b.score >= a.score ? b : a;
    }

    private static Entry fetchCascaded(String title, String artist, long durMs, String key) {
        String bestCover = "";
        Entry best = null;
        int highConfidence = durMs > 15000L ? 95 : 70;

        if (isStale(key)) return ABORTED_SENTINEL;
        // 1. 网易云（歌名 + 歌手 + 时长校验）
        Entry ne = fetchFromNetEase(title, artist, durMs, key);
        if (isStale(key)) return ABORTED_SENTINEL;
        if (ne != null) {
            if (!ne.coverUrl.isEmpty()) bestCover = ne.coverUrl;
            if (!ne.lines.isEmpty()) {
                best = ne;
                if (ne.score >= highConfidence) return ne;
            }
        }

        if (isStale(key)) return ABORTED_SENTINEL;
        // 2. 酷狗公开歌词接口（与 QQ/腾讯系曲库时长吻合度高，同样校验歌名/歌手/时长）
        Entry kg = fetchFromKugou(title, artist, durMs, key);
        if (isStale(key)) return ABORTED_SENTINEL;
        if (kg != null && !kg.lines.isEmpty()) {
            best = pickBetter(best, new Entry(kg.lines, !bestCover.isEmpty() ? bestCover : kg.coverUrl, false, kg.score));
            if (best != null && best.score >= highConfidence) return best;
        }
        // 仅高可信度（>=60）时才跳过后续兜底源，避免弱匹配阻断 LrcLib 欧美/日韩曲库
        if (best != null && !best.lines.isEmpty() && best.score >= 60) {
            return new Entry(best.lines, !bestCover.isEmpty() ? bestCover : best.coverUrl, false, best.score);
        }

        // 3. 仅按歌名兜底检索（针对翻唱/氛围版/歌手名不一致的情况，依然强制校验歌名与时长）
        if (!artist.isEmpty()) {
            if (isStale(key)) return ABORTED_SENTINEL;
            Entry kgTitle = fetchFromKugou(title, "", durMs, key);
            if (isStale(key)) return ABORTED_SENTINEL;
            if (kgTitle != null && !kgTitle.lines.isEmpty()) {
                best = pickBetter(best, new Entry(kgTitle.lines, !bestCover.isEmpty() ? bestCover : kgTitle.coverUrl, false, kgTitle.score));
            }
            if (isStale(key)) return ABORTED_SENTINEL;
            Entry neTitle = fetchFromNetEase(title, "", durMs, key);
            if (isStale(key)) return ABORTED_SENTINEL;
            if (neTitle != null) {
                if (bestCover.isEmpty() && !neTitle.coverUrl.isEmpty()) bestCover = neTitle.coverUrl;
                if (!neTitle.lines.isEmpty()) {
                    best = pickBetter(best, new Entry(neTitle.lines, !bestCover.isEmpty() ? bestCover : neTitle.coverUrl, false, neTitle.score));
                }
            }
            if (best != null && !best.lines.isEmpty() && best.score >= 60) {
                return new Entry(best.lines, !bestCover.isEmpty() ? bestCover : best.coverUrl, false, best.score);
            }
        }

        if (isStale(key)) return ABORTED_SENTINEL;
        // 4. LrcLib 兜底（欧美/日韩/国际曲库）
        Entry lrcLib = fetchFromLrcLib(title, artist, durMs, key);
        if (isStale(key)) return ABORTED_SENTINEL;
        if (lrcLib != null && !lrcLib.lines.isEmpty()) {
            best = pickBetter(best, new Entry(lrcLib.lines, !bestCover.isEmpty() ? bestCover : lrcLib.coverUrl, false, lrcLib.score));
        }

        if (best != null && !best.lines.isEmpty()) {
            return new Entry(best.lines, !bestCover.isEmpty() ? bestCover : best.coverUrl, false, best.score);
        }
        return bestCover.isEmpty() ? null : new Entry(Collections.<Line>emptyList(), bestCover, true);
    }

    private static String cleanQuery(String s) {
        if (s == null) return "";
        String out = s.replaceAll("\\s*[\\(（\\[【][^\\)）\\]】]{1,48}[\\)）\\]】]", " ").trim();
        return out.isEmpty() ? s.trim() : out;
    }

    private static String cleanArtist(String s) {
        String out = cleanQuery(s);
        if (out.isEmpty()) return "";
        String[] parts = out.split("\\s*[/、,&]\\s*");
        return (parts.length > 0 && !parts[0].trim().isEmpty()) ? parts[0].trim() : out;
    }

    private static final class ScoredItem {
        final JSONObject obj;
        final int score;
        ScoredItem(JSONObject obj, int score) { this.obj = obj; this.score = score; }
    }

    private static Entry fetchFromNetEase(String title, String artist, long durMs, String key) {
        try {
            String kw = artist.isEmpty() ? title : (title + " " + artist);
            String searchUrl = "https://music.163.com/api/search/get/web?s="
                    + URLEncoder.encode(kw, "UTF-8") + "&type=1&limit=8";
            String body = httpGet(searchUrl, "https://music.163.com/");
            if (body == null || body.isEmpty()) return null;
            JSONObject root = new JSONObject(body);
            JSONObject result = root.optJSONObject("result");
            if (result == null) return null;
            JSONArray songs = result.optJSONArray("songs");
            if (songs == null || songs.length() == 0) return null;

            List<ScoredItem> ranked = new ArrayList<ScoredItem>();
            String firstCover = "";
            for (int i = 0; i < songs.length(); i++) {
                JSONObject item = songs.optJSONObject(i);
                if (item == null) continue;
                String cTitle = cleanQuery(item.optString("name", ""));
                long cDur = item.optLong("duration", 0L);
                StringBuilder cArtists = new StringBuilder();
                JSONArray ar = item.optJSONArray("artists");
                if (ar != null) {
                    for (int ai = 0; ai < ar.length(); ai++) {
                        JSONObject aObj = ar.optJSONObject(ai);
                        if (aObj != null) {
                            if (cArtists.length() > 0) cArtists.append(' ');
                            cArtists.append(aObj.optString("name", ""));
                        }
                    }
                }
                int sc = scoreCandidate(title, artist, durMs, cTitle, cArtists.toString(), cDur);
                if (sc >= 0) {
                    ranked.add(new ScoredItem(item, sc));
                }
            }
            if (ranked.isEmpty()) return null;
            Collections.sort(ranked, new Comparator<ScoredItem>() {
                @Override
                public int compare(ScoredItem a, ScoredItem b) {
                    return Integer.compare(b.score, a.score);
                }
            });

            int maxTry = Math.min(3, ranked.size());
            for (int i = 0; i < maxTry; i++) {
                if (isStale(key)) return null;
                try {
                    ScoredItem si = ranked.get(i);
                    JSONObject item = si.obj;
                    long songId = item.optLong("id", 0L);
                    if (songId <= 0L) continue;

                    String cover = "";
                    JSONObject album = item.optJSONObject("album");
                    if (album != null) {
                        cover = album.optString("picUrl", "");
                        if (cover.isEmpty()) cover = album.optString("blurPicUrl", "");
                    }
                    if (cover.startsWith("http://")) cover = "https://" + cover.substring(7);
                    if (firstCover.isEmpty() && !cover.isEmpty()) firstCover = cover;

                    String lrcBody = httpGet("https://music.163.com/api/song/lyric?id=" + songId + "&lv=1",
                            "https://music.163.com/");
                    if (lrcBody != null && !lrcBody.isEmpty()) {
                        JSONObject lrcRoot = new JSONObject(lrcBody);
                        JSONObject lrcObj = lrcRoot.optJSONObject("lrc");
                        if (lrcObj != null) {
                            List<Line> lines = parseLrc(lrcObj.optString("lyric", ""));
                            if (!lines.isEmpty()) {
                                if (cover.isEmpty()) cover = fetchNetEaseCover(songId);
                                if (cover.isEmpty()) cover = firstCover;
                                return new Entry(lines, cover, false, si.score);
                            }
                        }
                    }
                } catch (Throwable ignored) {
                }
            }

            if (firstCover.isEmpty() && !ranked.isEmpty() && !isStale(key)) {
                long firstId = ranked.get(0).obj.optLong("id", 0L);
                if (firstId > 0L) firstCover = fetchNetEaseCover(firstId);
            }
            return firstCover.isEmpty() ? null : new Entry(Collections.<Line>emptyList(), firstCover, true);
        } catch (Throwable t) {
            return null;
        }
    }

    private static String fetchNetEaseCover(long songId) {
        try {
            String det = httpGet("https://music.163.com/api/song/detail/?ids=%5B" + songId + "%5D",
                    "https://music.163.com/");
            if (det != null) {
                JSONArray ds = new JSONObject(det).optJSONArray("songs");
                if (ds != null && ds.length() > 0) {
                    JSONObject al = ds.getJSONObject(0).optJSONObject("album");
                    if (al != null) {
                        String c = al.optString("picUrl", "");
                        if (c.startsWith("http://")) c = "https://" + c.substring(7);
                        return c;
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return "";
    }

    private static Entry fetchFromKugou(String title, String artist, long durMs, String key) {
        try {
            String kw = artist.isEmpty() ? title : (artist + " - " + title);
            String encodedKw = URLEncoder.encode(kw, "UTF-8");
            String durParam = durMs > 0L ? ("&duration=" + durMs) : "";
            String searchUrl = "https://krcs.kugou.com/search?ver=1&man=yes&client=mobi&keyword="
                    + encodedKw + durParam;
            String body = httpGet(searchUrl, null);
            if ((body == null || body.isEmpty()) && !isStale(key)) {
                body = httpGet("https://lyrics.kugou.com/search?ver=1&man=yes&client=mobi&keyword="
                        + encodedKw + durParam, null);
            }
            if (body == null || body.isEmpty()) return null;

            JSONObject root = new JSONObject(body);
            JSONArray cands = root.optJSONArray("candidates");
            if (cands == null || cands.length() == 0) return null;

            List<ScoredItem> ranked = new ArrayList<ScoredItem>();
            for (int i = 0; i < cands.length(); i++) {
                JSONObject c = cands.optJSONObject(i);
                if (c == null) continue;
                String cTitle = cleanQuery(c.optString("song", ""));
                String cArtist = c.optString("singer", "");
                long cDur = c.optLong("duration", 0L);
                if (cDur > 0L && cDur < 1000L) cDur *= 1000L;
                int sc = scoreCandidate(title, artist, durMs, cTitle, cArtist, cDur);
                if (sc >= 0) {
                    ranked.add(new ScoredItem(c, sc));
                }
            }
            if (ranked.isEmpty()) return null;
            Collections.sort(ranked, new Comparator<ScoredItem>() {
                @Override
                public int compare(ScoredItem a, ScoredItem b) {
                    return Integer.compare(b.score, a.score);
                }
            });

            int maxTry = Math.min(3, ranked.size());
            for (int i = 0; i < maxTry; i++) {
                if (isStale(key)) return null;
                try {
                    ScoredItem si = ranked.get(i);
                    JSONObject c = si.obj;
                    String id = c.optString("id", "");
                    String accessKey = c.optString("accesskey", "");
                    if (id.isEmpty() || accessKey.isEmpty()) continue;

                    String dlUrl = "https://lyrics.kugou.com/download?ver=1&client=pc&id="
                            + URLEncoder.encode(id, "UTF-8")
                            + "&accesskey=" + URLEncoder.encode(accessKey, "UTF-8")
                            + "&fmt=lrc&charset=utf8";
                    String dlBody = httpGet(dlUrl, null);
                    if (dlBody == null || dlBody.isEmpty()) continue;

                    JSONObject dlRoot = new JSONObject(dlBody);
                    String contentB64 = dlRoot.optString("content", "");
                    if (contentB64.isEmpty()) continue;

                    byte[] decoded = Base64.decode(contentB64, Base64.DEFAULT);
                    String lrcText = new String(decoded, "UTF-8");
                    List<Line> lines = parseLrc(lrcText);
                    if (!lines.isEmpty()) {
                        return new Entry(lines, "", false, si.score);
                    }
                } catch (Throwable ignored) {
                }
            }
            return null;
        } catch (Throwable t) {
            return null;
        }
    }

    private static Entry fetchFromLrcLib(String title, String artist, long durMs, String key) {
        try {
            String url = "https://lrclib.net/api/get?track_name=" + URLEncoder.encode(title, "UTF-8");
            if (!artist.isEmpty()) url += "&artist_name=" + URLEncoder.encode(artist, "UTF-8");
            String body = httpGet(url, null);
            if (body != null && !body.isEmpty()) {
                try {
                    JSONObject root = new JSONObject(body);
                    long cDur = Math.round(root.optDouble("duration", 0.0) * 1000.0);
                    int sc = scoreCandidate(title, artist, durMs,
                            cleanQuery(root.optString("trackName", title)),
                            root.optString("artistName", artist), cDur);
                    if (sc >= 0) {
                        List<Line> lines = parseLrc(root.optString("syncedLyrics", ""));
                        if (!lines.isEmpty()) return new Entry(lines, "", false, sc);
                    }
                } catch (Throwable ignored) {
                }
            }

            if (isStale(key)) return null;
            String sUrl = "https://lrclib.net/api/search?track_name=" + URLEncoder.encode(title, "UTF-8");
            if (!artist.isEmpty()) sUrl += "&artist_name=" + URLEncoder.encode(artist, "UTF-8");
            String sBody = httpGet(sUrl, null, 524288);
            if (sBody != null && sBody.trim().startsWith("[")) {
                JSONArray arr = new JSONArray(sBody);
                Entry best = null;
                for (int i = 0; i < arr.length(); i++) {
                    try {
                        JSONObject item = arr.optJSONObject(i);
                        if (item == null) continue;
                        long cDur = Math.round(item.optDouble("duration", 0.0) * 1000.0);
                        int sc = scoreCandidate(title, artist, durMs,
                                cleanQuery(item.optString("trackName", "")),
                                item.optString("artistName", ""), cDur);
                        if (sc < 0) continue;
                        List<Line> lines = parseLrc(item.optString("syncedLyrics", ""));
                        if (!lines.isEmpty()) {
                            best = pickBetter(best, new Entry(lines, "", false, sc));
                        }
                    } catch (Throwable ignored) {
                    }
                }
                if (best != null) return best;
            }
            return null;
        } catch (Throwable t) {
            return null;
        }
    }

    private static String httpGet(String urlStr, String referer) {
        return httpGet(urlStr, referer, 131072);
    }

    private static String httpGet(String urlStr, String referer, int maxBytes) {
        HttpURLConnection conn = null;
        InputStream is = null;
        try {
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(3500);
            conn.setReadTimeout(4000);
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Android 10; Mobile)");
            if (referer != null && !referer.isEmpty()) {
                conn.setRequestProperty("Referer", referer);
            }
            if (conn.getResponseCode() != 200) return null;
            is = conn.getInputStream();
            ByteArrayOutputStream bos = new ByteArrayOutputStream(2048);
            byte[] buf = new byte[4096];
            int n;
            int total = 0;
            while ((n = is.read(buf)) > 0) {
                int take = Math.min(n, maxBytes - total);
                if (take > 0) {
                    bos.write(buf, 0, take);
                    total += take;
                }
                if (total >= maxBytes) break;
            }
            return bos.toString("UTF-8");
        } catch (Throwable t) {
            return null;
        } finally {
            if (is != null) try { is.close(); } catch (Throwable ignored) {}
            if (conn != null) conn.disconnect();
        }
    }

    private static List<Line> parseLrc(String lrc) {
        if (lrc == null || lrc.isEmpty()) return Collections.emptyList();
        if (lrc.charAt(0) == '\uFEFF') lrc = lrc.substring(1);
        List<Line> out = new ArrayList<Line>(48);
        String[] rows = lrc.split("\\r?\\n");
        for (int i = 0; i < rows.length; i++) {
            String row = rows[i];
            if (row == null || row.isEmpty()) continue;
            Matcher m = TIME_TAG.matcher(row);
            List<Long> times = new ArrayList<Long>(2);
            int lastEnd = 0;
            while (m.find()) {
                long min = Long.parseLong(m.group(1));
                long sec = Long.parseLong(m.group(2));
                String frac = m.group(3);
                long ms = 0L;
                if (frac != null) {
                    if (frac.length() == 1) ms = Long.parseLong(frac) * 100L;
                    else if (frac.length() == 2) ms = Long.parseLong(frac) * 10L;
                    else ms = Long.parseLong(frac.substring(0, 3));
                }
                times.add(min * 60000L + sec * 1000L + ms);
                lastEnd = m.end();
            }
            if (times.isEmpty()) continue;
            String text = row.substring(lastEnd).trim();
            if (text.isEmpty() || text.startsWith("作词") || text.startsWith("作曲") || text.startsWith("编曲")
                    || text.startsWith("制作人") || text.startsWith("混音") || text.startsWith("词：") || text.startsWith("曲：")) {
                continue;
            }
            for (int t = 0; t < times.size(); t++) {
                out.add(new Line(times.get(t), text));
            }
        }
        Collections.sort(out, new Comparator<Line>() {
            @Override
            public int compare(Line a, Line b) {
                return Long.compare(a.ms, b.ms);
            }
        });
        return out;
    }
}
