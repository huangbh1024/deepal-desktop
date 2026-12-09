'use strict';
// 直接编译生产服务，并从生产桥提取完整方法做故障注入；不依赖设备或 Gradle。
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'work/fix-all/原生业务回归');
fs.mkdirSync(output, { recursive: true });
const bridge = fs.readFileSync(path.join(root, 'app/src/com/flynn/launcher/Bridge.java'), 'utf8');
const playback = fs.readFileSync(path.join(root, 'app/src/com/flynn/launcher/MediaPlayback.java'), 'utf8');
const embedded = fs.readFileSync(path.join(root, 'app/src/com/flynn/launcher/EmbeddedApps.java'), 'utf8');
const notification = fs.readFileSync(path.join(root, 'app/src/com/flynn/launcher/MediaNotificationService.java'), 'utf8');

function method(source, signature) {
  const start = source.indexOf(signature);
  if (start < 0) throw Error('生产方法不存在：' + signature);
  let depth = 0, state = '', escaped = false;
  for (let i = source.indexOf('{', start); i < source.length; i++) {
    const c = source[i], n = source[i + 1];
    if (state === '行注释') { if (c === '\n') state = ''; continue; }
    if (state === '块注释') { if (c === '*' && n === '/') { state = ''; i++; } continue; }
    if (state) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === state) state = '';
      continue;
    }
    if (c === '/' && n === '/') { state = '行注释'; i++; continue; }
    if (c === '/' && n === '*') { state = '块注释'; i++; continue; }
    if (c === '"' || c === "'") { state = c; continue; }
    if (c === '{') depth++;
    if (c === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  throw Error('生产方法括号不完整：' + signature);
}
const pick = (source, names) => names.map(name => method(source, name)).join('\n');
const files = {
  'android/content/Context.java': `package android.content;
public class Context {
 public static final String NOTIFICATION_SERVICE="通知";
 public static final java.util.List<Intent> queue=new java.util.ArrayList<Intent>();
 public static boolean rejectStart;
 public Context getApplicationContext(){return this;}
 public Object startForegroundService(Intent i){return startService(i);}
 public Object startService(Intent i){if(rejectStart)throw new IllegalStateException("拒绝启动");queue.add(i);return null;}
 public boolean stopService(Intent i){return true;}
 public Object getSystemService(String n){return new android.app.NotificationManager();}
}`,
  'android/content/Intent.java': `package android.content; public class Intent {
 private String action; private long generation;
 public static final String ACTION_OPEN_DOCUMENT="文档",ACTION_PICK="照片",ACTION_GET_CONTENT="内容",CATEGORY_OPENABLE="打开",EXTRA_MIME_TYPES="类型";
 public static final int FLAG_ACTIVITY_NEW_TASK=1;
 public Intent(){} public Intent(String s){action=s;} public Intent(Context c,Class<?> k){}
 public Intent setAction(String s){action=s;return this;} public String getAction(){return action;}
 public Intent putExtra(String k,long g){generation=g;return this;} public Intent putExtra(String k,String[] s){return this;}
 public long getLongExtra(String k,long d){return generation;} public Intent addFlags(int n){return this;}
 public Intent addCategory(String s){return this;} public Intent setType(String s){return this;}
 public static Intent createChooser(Intent i,String title){return i;}
}`,
  'android/app/Service.java': `package android.app; public class Service extends android.content.Context {
 public static final int START_NOT_STICKY=2,STOP_FOREGROUND_REMOVE=1; public static boolean rejectForeground;
 public int stopped,promotions; public void onCreate(){} public int onStartCommand(android.content.Intent i,int f,int id){return 2;}
 public void onDestroy(){} public android.os.IBinder onBind(android.content.Intent i){return null;}
 public void startForeground(int id,Notification n){if(rejectForeground)throw new IllegalStateException("前台失败");promotions++;}
 public void startForeground(int id,Notification n,int t){startForeground(id,n);}
 public void stopForeground(int f){} public void stopForeground(boolean b){} public void stopSelf(){stopped++;} public void stopSelf(int id){stopped++;}
}`,
  'android/app/Notification.java': `package android.app; public class Notification { public static class Builder {
 public Builder(android.content.Context c){} public Builder(android.content.Context c,String s){}
 public Builder setSmallIcon(int i){return this;} public Builder setContentTitle(String s){return this;}
 public Builder setContentText(String s){return this;} public Builder setOngoing(boolean b){return this;}
 public Notification build(){return new Notification();}}}`,
  'android/app/NotificationManager.java': `package android.app; public class NotificationManager {public static final int IMPORTANCE_LOW=2;public void createNotificationChannel(NotificationChannel c){}}`,
  'android/app/NotificationChannel.java': `package android.app; public class NotificationChannel {public NotificationChannel(String a,String b,int c){}}`,
  'android/content/pm/ServiceInfo.java': `package android.content.pm;public class ServiceInfo {public static final int FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK=2;}`,
  'android/os/Build.java': `package android.os;public class Build {public static class VERSION {public static int SDK_INT=30;}public static class VERSION_CODES {public static final int N=24,O=26,Q=29;}}`,
  'android/os/IBinder.java': `package android.os;public interface IBinder {}`,
  'android/os/Looper.java': `package android.os; public class Looper {public static final Looper MAIN=new Looper();public static Looper current=MAIN;public static Looper myLooper(){return current;}public static Looper getMainLooper(){return MAIN;}}`,
  'android/os/Handler.java': `package android.os;public class Handler {public void post(Runnable r){r.run();}}`,
  'android/util/Log.java': `package android.util;public class Log {public static int w(String a,String b){return 0;}public static int e(String a,String b,Throwable t){return 0;}}`,
  'android/media/AudioRouting.java': `package android.media;public interface AudioRouting {interface OnRoutingChangedListener {void onRoutingChanged(AudioRouting r);}}`,
  'com/flynn/launcher/R.java': `package com.flynn.launcher;public class R {public static class mipmap {public static final int ic_launcher=1;}}`,
};

const jsonStubs = `
static class JSONObject extends java.util.LinkedHashMap<String,Object> {
 String optString(String k,String d){Object v=get(k);return v==null?d:String.valueOf(v);}
 String optString(String k){return optString(k,"");}
 long optLong(String k){Object v=get(k);return v instanceof Number?((Number)v).longValue():0;}
 boolean optBoolean(String k){return Boolean.TRUE.equals(get(k));}
}
static class J {static JSONObject obj(){return new JSONObject();}static void put(JSONObject o,String k,Object v){o.put(k,v);}}
static void check(boolean ok,String text){if(!ok)throw new AssertionError(text);}
`;
files['SourceHarness.java'] = `
import java.util.*;public class SourceHarness {
${jsonStubs}
static class MediaPlayback {
 boolean playing,selected;int toggles,nexts,prevs,seeks;
 boolean hasSelection(){return selected;}void pause(){playing=false;}void playIndex(int i){selected=true;playing=true;}
 void toggle(){toggles++;selected=true;playing=!playing;}void next(){nexts++;}void prev(){prevs++;}void seek(int ms){seeks++;}
 JSONObject state(String key){JSONObject o=J.obj();o.put("playing",playing);o.put("index",0);return o;}
 JSONObject scanState(){return J.obj();}
}
static class SystemMediaBridge {
 boolean active=true,playing;int toggles,nexts,prevs,seeks;Runnable snapshotHook;
 boolean hasAccess(){return true;}boolean hasActiveSession(){return active;}void selectPackage(String s){}
 boolean toggle(){toggles++;playing=!playing;return active;}boolean next(){nexts++;return active;}boolean prev(){prevs++;return active;}boolean seek(long ms){seeks++;return active;}
 JSONObject snapshot(String key){if(snapshotHook!=null){Runnable r=snapshotHook;snapshotHook=null;r.run();}if(!active)return null;JSONObject o=J.obj();o.put("source","session");o.put("index",-1);return o;}
}
static class MediaSnap {String jsonWithoutArt;MediaSnap(String s,String a,String k){jsonWithoutArt=s;}}
final MediaPlayback media=new MediaPlayback();final SystemMediaBridge sysMedia=new SystemMediaBridge();
String selectedMediaSource="auto";final java.util.concurrent.atomic.AtomicInteger mediaSelectionGeneration=new java.util.concurrent.atomic.AtomicInteger();
boolean cachedMediaAccess;MediaSnap latestMedia;Runnable refreshMediaJob=()->refreshMediaNow();
boolean deferFast;List<Runnable> fastQueue=new ArrayList<Runnable>();
void postFast(Runnable r){if(deferFast)fastQueue.add(r);else r.run();}void postBg(Runnable r){r.run();}
${pick(bridge, ['private int selectMediaSourceInternal(', 'private boolean useSystemMedia(', 'public boolean selectMediaSource(',
  'public void playIndex(', 'public void toggle(', 'public void next()', 'public void prev()', 'public void seek(', 'private void refreshMediaNow('])}
public static void main(String[] args){
 SourceHarness h=new SourceHarness();h.playIndex(0);h.toggle();
 check(!h.media.playing&&h.latestMedia.jsonWithoutArt.contains("source=local"),"暂停本地导致切源");
 h.next();h.prev();h.seek(100);check(h.media.nexts==1&&h.media.prevs==1&&h.media.seeks==1&&h.sysMedia.toggles==0,"暂停后播控错误路由");
 h.toggle();check(h.media.playing&&h.media.toggles==2&&h.sysMedia.toggles==0,"恢复错误播放器");
 h.selectMediaSource("session");h.toggle();h.next();h.prev();h.seek(200);
 check(h.sysMedia.toggles==1&&h.sysMedia.nexts==1&&h.sysMedia.prevs==1&&h.sysMedia.seeks==1&&!h.media.playing,"显式选择会话不生效");
 h.sysMedia.active=false;h.refreshMediaNow();h.toggle();check(h.latestMedia.jsonWithoutArt.contains("source=session")&&!h.media.playing,"会话消失抢回本地");
 for(String field:new String[]{"title","artist","album","artKey","sourcePkg","sourceName","lyric","lyricPrev","lyricNext"})
  check(h.latestMedia.jsonWithoutArt.contains(field+"="),"会话失效未发送完整空字段："+field);
 for(String field:new String[]{"pos","dur","count","loop"})check(h.latestMedia.jsonWithoutArt.contains(field+"=0"),"会话失效未清进度或计数："+field);
 SourceHarness auto=new SourceHarness();auto.refreshMediaNow();check(auto.latestMedia.jsonWithoutArt.contains("source=session"),"初始第三方选择失效");
 String before=auto.latestMedia.jsonWithoutArt;auto.sysMedia.snapshotHook=()->auto.selectMediaSourceInternal("local");auto.refreshMediaNow();
 check(auto.latestMedia.jsonWithoutArt.equals(before),"旧来源快照覆盖新选择");auto.refreshMediaNow();check(auto.latestMedia.jsonWithoutArt.contains("source=local"),"新来源未发布");
 SourceHarness queued=new SourceHarness();queued.deferFast=true;queued.playIndex(0);queued.selectMediaSource("session");
 for(Runnable r:queued.fastQueue)r.run();check(!queued.media.selected&&queued.selectedMediaSource.equals("session"),"旧播放任务覆盖后一次会话选择");
 SourceHarness stale=new SourceHarness();stale.media.selected=true;stale.selectMediaSourceInternal("local");stale.deferFast=true;
 stale.toggle();stale.next();stale.prev();stale.seek(1);stale.selectMediaSourceInternal("session");
 for(Runnable r:stale.fastQueue)r.run();check(stale.sysMedia.toggles==0&&stale.sysMedia.nexts==0&&stale.sysMedia.prevs==0&&stale.sysMedia.seeks==0,"旧播控任务串到新来源");
 System.out.println("来源回归通过：暂停/恢复、全部播控、会话消失与迟到快照");
}
}`;
files['ScanHarness.java'] = `
import java.util.*;import java.util.concurrent.*;public class ScanHarness {
${jsonStubs}
boolean released,scanned;String scanFailure="",scanError="";long scanGeneration,completedScanGeneration;
final Object scanStateLock=new Object(),scanLock=new Object();final java.util.concurrent.atomic.AtomicBoolean scanInFlight=new java.util.concurrent.atomic.AtomicBoolean();
volatile Runnable scanListener;List<String> tracks=new ArrayList<String>();int scans;
CountDownLatch firstStarted=new CountDownLatch(1),releaseFirst=new CountDownLatch(1);
void scan(){scans++;if(scans==1){firstStarted.countDown();try{check(releaseFirst.await(2,TimeUnit.SECONDS),"扫描阻塞超时");}catch(InterruptedException e){throw new RuntimeException(e);}}tracks=Arrays.asList("曲目"+scans);scanned=true;}
${pick(playback, ['long rescan()', 'JSONObject scanState()', 'private void notifyScanChanged()', 'private long requestScan(', 'void ensureScannedAsync()'])}
public static void main(String[] args)throws Exception{
 ScanHarness h=new ScanHarness();List<Long> completed=Collections.synchronizedList(new ArrayList<Long>());CountDownLatch notified=new CountDownLatch(1);
 h.scanListener=()->{JSONObject state=h.scanState();completed.add(state.optLong("completedGeneration"));if(!state.optBoolean("scanning")&&state.optLong("completedGeneration")==3)notified.countDown();};
 long one=h.rescan();check(h.firstStarted.await(1,TimeUnit.SECONDS),"未异步扫描");long two=h.rescan(),three=h.rescan();
 check(one==1&&two==2&&three==3&&h.scanState().optBoolean("scanning"),"扫描请求代次错误");
 h.releaseFirst.countDown();long until=System.currentTimeMillis()+2000;while(h.scanState().optBoolean("scanning")&&System.currentTimeMillis()<until)Thread.sleep(2);
 check(!h.scanState().optBoolean("scanning")&&h.completedScanGeneration==3&&h.scans==2,"扫描未完成最新请求或未合并");
 check(notified.await(1,TimeUnit.SECONDS),"最新完成回调未发出");
 check(completed.contains(1L)&&completed.contains(3L),"缺少完成通知");
 h.released=true;check(h.rescan()==3&&h.scans==2,"释放后扫描复活");
 ScanHarness listener=new ScanHarness();listener.releaseFirst.countDown();listener.scanListener=()->{throw new IllegalStateException("通知失败");};listener.rescan();
 until=System.currentTimeMillis()+2000;while(listener.scanState().optBoolean("scanning")&&System.currentTimeMillis()<until)Thread.sleep(2);
 check(listener.completedScanGeneration==1&&!listener.scanInFlight.get(),"回调异常阻断扫描");
 System.out.println("扫描回归通过：异步代次、连续重扫、完成通知、释放与回调异常");
}
}`;
files['ExternalHarness.java'] = `
import android.content.Intent;public class ExternalHarness {
${jsonStubs}
static class MainActivity {static final int REQ_PICK_PHOTO=1,REQ_PICK_PET_MEDIA=2;}
static class PackageManager {boolean missing;Intent getLaunchIntentForPackage(String pkg){return missing?null:new Intent();}}
static class Activity {int attempts,failures;boolean finishing,destroyed;final PackageManager packages=new PackageManager();PackageManager getPackageManager(){return packages;}void runOnUiThread(Runnable r){r.run();}
 void startActivity(Intent i){if(attempts++<failures)throw new IllegalStateException("系统页面不存在");}
 void startActivityForResult(Intent i,int request){startActivity(i);}boolean isFinishing(){return finishing;}boolean isDestroyed(){return destroyed;}}
static class EmbeddedApps {int suspended,restored;void suspendForExternalActivity(){suspended++;}void restoreAfterExternalLaunchFailure(){restored++;}}
static class SystemMedia {boolean succeed;boolean openAccessSettings(Activity a){return succeed;}}
final Activity act=new Activity();final EmbeddedApps embedded=new EmbeddedApps();final SystemMedia sysMedia=new SystemMedia();int toasts;
void toast(String s){toasts++;}
${pick(bridge, ['private void startExternalActivity(', 'private void restoreAfterExternalLaunchFailure(', 'public void openMediaAccess()', 'public void pickCardPhoto()', 'public void pickPetMedia()'])}
public static void main(String[] args){
 ExternalHarness h=new ExternalHarness();h.act.failures=1;h.startExternalActivity(new Intent());check(h.embedded.suspended==1&&h.embedded.restored==1,"通用设置失败未恢复");
 h=new ExternalHarness();h.act.failures=1;h.pickCardPhoto();check(h.act.attempts==2&&h.embedded.restored==0,"照片后备成功却错误恢复");
 h=new ExternalHarness();h.act.failures=2;h.pickCardPhoto();check(h.act.attempts==2&&h.embedded.restored==1,"照片最终失败未恢复");
 h=new ExternalHarness();h.act.failures=1;h.pickPetMedia();check(h.embedded.restored==1,"宠物最终失败未恢复");
 h=new ExternalHarness();h.openMediaAccess();check(h.embedded.restored==1,"通知权限失败未恢复");
 h=new ExternalHarness();h.sysMedia.succeed=true;h.openMediaAccess();check(h.embedded.restored==0,"通知设置成功却错误恢复");
 System.out.println("外部页面回归通过：设置、照片两级后备、宠物与权限失败");
}
}`;
files['RecoveryHarness.java'] = `
import android.os.*;import android.content.Intent;public class RecoveryHarness {
${jsonStubs}
static class Rect {}
boolean disposed,hostResumed=true;int resumed;Handler main=new Handler();ExternalHarness.Activity activity=new ExternalHarness.Activity();
void onHostResume(){resumed++;}
${pick(embedded, ['void restoreAfterExternalLaunchFailure()', 'private void launchFallbackWindow('])}
public static void main(String[] args){RecoveryHarness h=new RecoveryHarness();h.restoreAfterExternalLaunchFailure();check(h.resumed==1,"前台未恢复");
 h.hostResumed=false;h.restoreAfterExternalLaunchFailure();check(h.resumed==1,"后台误重建副屏");
 h.hostResumed=true;h.activity.finishing=true;h.restoreAfterExternalLaunchFailure();check(h.resumed==1,"正在退出仍恢复");
 h.activity.finishing=false;h.disposed=true;h.restoreAfterExternalLaunchFailure();check(h.resumed==1,"释放后恢复");
 RecoveryHarness missing=new RecoveryHarness();missing.activity.packages.missing=true;missing.launchFallbackWindow("测试包",null);
 check(missing.resumed==1&&missing.activity.attempts==0,"降级入口消失后其它槽位一直挂起");
 RecoveryHarness denied=new RecoveryHarness();denied.activity.failures=1;denied.launchFallbackWindow("测试包",null);
 check(denied.resumed==1&&denied.activity.attempts==1,"降级启动异常后其它槽位一直挂起");
 RecoveryHarness launched=new RecoveryHarness();launched.launchFallbackWindow("测试包",null);
 check(launched.resumed==0&&launched.activity.attempts==1,"降级成功后提前恢复副屏");
 System.out.println("槽位恢复回归通过：仅前台存活宿主恢复、降级入口消失与启动拒绝");
}
}`;
files['FocusHarness.java'] = `
import java.util.*;public class FocusHarness {
${jsonStubs}
static class AudioManager {
 static final int AUDIOFOCUS_LOSS=-1,AUDIOFOCUS_LOSS_TRANSIENT=-2,AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK=-3,AUDIOFOCUS_GAIN=1;
 interface OnAudioFocusChangeListener {void onAudioFocusChange(int change);}
}
static class Track {long dur;}
static class MediaPlayer {
 interface OnCompletionListener {void onCompletion(MediaPlayer mp);}
 interface OnErrorListener {boolean onError(MediaPlayer mp,int what,int extra);}
 interface OnPreparedListener {void onPrepared(MediaPlayer mp);}
 boolean preparing,playing;int starts;OnPreparedListener preparedListener;
 void setAudioAttributes(Object attributes){}void setOnCompletionListener(OnCompletionListener l){}
 void setOnErrorListener(OnErrorListener l){}void setOnPreparedListener(OnPreparedListener l){preparedListener=l;}
 boolean isPlaying(){if(preparing)throw new IllegalStateException("准备期间不可查询播放状态");return playing;}
 void pause(){playing=false;}void setVolume(float l,float r){}void start(){starts++;playing=true;}void reset(){}
 int getDuration(){return 1000;}void finishPreparing(){preparing=false;preparedListener.onPrepared(this);}
}
final Object playerLock=new Object();boolean released,prepared,pausedByFocusLoss,playWhenPrepared=true;
int consecutiveErrors,loopMode,index=0,focusRequests;MediaPlayer player;List<Track> tracks=Arrays.asList(new Track());
Random random=new Random();boolean focusGranted=true;
Object buildMediaAttributes(){return null;}void playIndexLocked(int i){}void nextLocked(){}
boolean requestFocusLocked(){focusRequests++;return focusGranted;}
${method(playback, 'private final AudioManager.OnAudioFocusChangeListener focusListener =')};
${pick(playback, ['private void ensurePlayerLocked()', 'void pause()'])}
static FocusHarness pending(){FocusHarness h=new FocusHarness();h.ensurePlayerLocked();h.player.preparing=true;return h;}
public static void main(String[] args){
 FocusHarness permanent=pending();permanent.focusListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS);permanent.player.finishPreparing();
 check(!permanent.playWhenPrepared&&permanent.player.starts==0&&permanent.focusRequests==0,"永久失焦后迟到准备回调抢回焦点并播放");
 FocusHarness transientLoss=pending();transientLoss.focusListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT);transientLoss.player.finishPreparing();
 check(transientLoss.pausedByFocusLoss&&transientLoss.player.starts==0&&transientLoss.focusRequests==0,"瞬时失焦期间准备完成提前开声");
 transientLoss.focusListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN);
 check(transientLoss.player.starts==1&&!transientLoss.pausedByFocusLoss,"焦点恢复后没有继续待播曲目");
 FocusHarness earlyGain=pending();earlyGain.focusListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT);
 earlyGain.focusListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN);earlyGain.player.finishPreparing();
 check(earlyGain.player.starts==1&&!earlyGain.pausedByFocusLoss,"准备期间已恢复焦点仍被错误挂起");
 FocusHarness manualPause=pending();manualPause.focusListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT);manualPause.pause();
 manualPause.player.finishPreparing();manualPause.focusListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN);
 check(manualPause.player.starts==0,"用户暂停后失焦恢复仍开声");
 FocusHarness playing=pending();playing.player.finishPreparing();playing.focusListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT);
 check(!playing.player.playing&&playing.pausedByFocusLoss,"正在播放时瞬时失焦未暂停");playing.focusListener.onAudioFocusChange(AudioManager.AUDIOFOCUS_GAIN);
 check(playing.player.starts==2,"正常瞬时失焦无法续播");
 System.out.println("音频焦点回归通过：准备期间永久/瞬时失焦、提前恢复、用户暂停与正常续播");
}
}`;
files['NotificationHarness.java'] = `
import java.util.*;import java.util.concurrent.*;import java.util.concurrent.atomic.*;import java.io.*;
public class NotificationHarness {
${jsonStubs}
static class Context {}
static class RemoteViews {}
static class Drawable {}
static class Icon {Drawable loadDrawable(Context context){return null;}}
static class Bundle {Object get(String key){return null;}}
static class Build {static class VERSION {static final int SDK_INT=30;}}
static class Base64 {static final int NO_WRAP=0;static String encodeToString(byte[] data,int flags){return "图片";}}
static class Bitmap {
 static class Config {static final Config HARDWARE=new Config(),ARGB_8888=new Config();}
 static class CompressFormat {static final CompressFormat JPEG=new CompressFormat();}
 boolean recycled;int getWidth(){return 100;}int getHeight(){return 100;}boolean isRecycled(){return recycled;}
 Config getConfig(){return Config.ARGB_8888;}Bitmap copy(Config config,boolean mutable){return new Bitmap();}
 static Bitmap createScaledBitmap(Bitmap bitmap,int width,int height,boolean filter){return new Bitmap();}
 void compress(CompressFormat format,int quality,ByteArrayOutputStream output){}void recycle(){recycled=true;}
}
static class Notification {static final String EXTRA_LARGE_ICON="大图",EXTRA_PICTURE="图片";RemoteViews bigContentView,contentView;Bundle extras;Icon getLargeIcon(){return null;}}
static class StatusBarNotification {String getPackageName(){return "媒体包";}String getKey(){return "通知键";}}
static final CountDownLatch beforePut=new CountDownLatch(1),allowPut=new CountDownLatch(1);
static final ConcurrentHashMap<String,String> COVERS=new ConcurrentHashMap<String,String>(){
 @Override public String put(String key,String value){beforePut.countDown();try{check(allowPut.await(3,TimeUnit.SECONDS),"封面发布等待超时");}catch(InterruptedException error){throw new AssertionError(error);}return super.put(key,value);}
};
static final ConcurrentHashMap<String,String> MEDIA_NOTIF_KEYS=new ConcurrentHashMap<String,String>(),LYRICS=new ConcurrentHashMap<String,String>();
static final ConcurrentHashMap<String,Long> PKG_GEN=new ConcurrentHashMap<String,Long>();
static final AtomicLong GEN_SEQ=new AtomicLong(2L);static final int MAX_COVER_DIM=280;
static Bitmap extractCoverFromRemoteViews(RemoteViews views){return new Bitmap();}
static Bitmap drawableToBoundedBitmap(Drawable drawable,int max){return null;}
${pick(notification, ['private static void evictIfNeeded(', 'private static void extractAndStoreCover(', 'public void onNotificationRemoved('])}
public static void main(String[] args)throws Exception{
 PKG_GEN.put("媒体包",1L);MEDIA_NOTIF_KEYS.put("媒体包","通知键");LYRICS.put("媒体包","旧歌词");
 Thread cover=new Thread(()->extractAndStoreCover(new Context(),"媒体包",new Notification(),1L));cover.start();
 check(beforePut.await(1,TimeUnit.SECONDS),"封面任务没有到达发布边界");
 Thread removed=new Thread(()->new NotificationHarness().onNotificationRemoved(new StatusBarNotification()));removed.start();
 long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(2);
 while(removed.isAlive()&&removed.getState()!=Thread.State.BLOCKED&&System.nanoTime()<deadline)Thread.yield();
 allowPut.countDown();cover.join(2000);removed.join(2000);
 check(!cover.isAlive()&&!removed.isAlive(),"通知封面竞态测试没有结束");
 check(!COVERS.containsKey("媒体包")&&!LYRICS.containsKey("媒体包"),"通知已移除后旧封面仍被迟到任务写回");
 check(!MEDIA_NOTIF_KEYS.containsKey("媒体包")&&PKG_GEN.get("媒体包")==2L,"通知移除未保留正确失效代次");
 System.out.println("通知封面回归通过：封面最终发布与通知移除并发时无旧缓存复活");
}
}`;
files['android/net/Uri.java'] = `package android.net;public class Uri {public final byte[] data;public Uri(String text){data=text.getBytes(java.nio.charset.StandardCharsets.UTF_8);}}`;
files['android/util/Base64.java'] = `package android.util;public class Base64 {public static final int NO_WRAP=0;public static String encodeToString(byte[] data,int flags){return java.util.Base64.getEncoder().encodeToString(data);}public static String encodeToString(byte[] data,int offset,int length,int flags){return encodeToString(java.util.Arrays.copyOfRange(data,offset,offset+length),flags);}}`;
files['android/graphics/Bitmap.java'] = `package android.graphics;public class Bitmap {public static class CompressFormat {public static final CompressFormat JPEG=new CompressFormat();}final byte[] data;public Bitmap(byte[] bytes){data=bytes;}public void recycle(){}public boolean compress(CompressFormat format,int quality,java.io.OutputStream output){try{output.write(data);return true;}catch(java.io.IOException error){return false;}}}`;
files['android/graphics/BitmapFactory.java'] = `package android.graphics;public class BitmapFactory {
 public static class Options {public boolean inJustDecodeBounds;public int outWidth,outHeight,inSampleSize;}
 public static volatile java.util.concurrent.CountDownLatch decoding,allowDecode;
 public static Bitmap decodeStream(java.io.InputStream input,Object padding,Options options){
  if(options.inJustDecodeBounds){options.outWidth=100;options.outHeight=100;return null;}
  if(decoding!=null){decoding.countDown();try{if(!allowDecode.await(3,java.util.concurrent.TimeUnit.SECONDS))throw new AssertionError("图片解码等待超时");}catch(InterruptedException error){throw new AssertionError(error);}}
  try{byte[] data=input.readAllBytes();return data.length==0?null:new Bitmap(data);}catch(java.io.IOException error){return null;}
 }
}`;
files['PhotoHarness.java'] = `
import java.io.*;import java.nio.file.*;import java.util.*;import java.util.concurrent.*;import java.util.concurrent.atomic.*;import android.net.Uri;
public class PhotoHarness {
${jsonStubs}
static class Resolver {
 static volatile CountDownLatch copying,allowCopy;
 String getType(Uri uri){return "video/mp4";}
 InputStream openInputStream(Uri uri){return new ByteArrayInputStream(uri.data){
  boolean waited;
  @Override public synchronized int read(byte[] bytes,int offset,int length){if(!waited&&copying!=null){waited=true;copying.countDown();try{check(allowCopy.await(3,TimeUnit.SECONDS),"宠物媒体复制等待超时");}catch(InterruptedException error){throw new AssertionError(error);}}return super.read(bytes,offset,length);}
 };}
}
static class Preferences {
 final Map<String,Object> values=new ConcurrentHashMap<String,Object>();
 boolean getBoolean(String key,boolean fallback){Object value=values.get(key);return value instanceof Boolean?(Boolean)value:fallback;}
 String getString(String key,String fallback){Object value=values.get(key);return value instanceof String?(String)value:fallback;}
 Preferences edit(){return this;}Preferences putBoolean(String key,boolean value){values.put(key,value);return this;}
 Preferences putString(String key,String value){values.put(key,value);return this;}Preferences remove(String key){values.remove(key);return this;}void apply(){}
}
static class Activity {
 final File dir;final Resolver resolver=new Resolver();final Queue<Runnable> ui=new ConcurrentLinkedQueue<Runnable>();boolean onUi;
 Activity()throws IOException{dir=Files.createTempDirectory("照片回归").toFile();}
 File getFilesDir(){return dir;}Resolver getContentResolver(){return resolver;}
 void runOnUiThread(Runnable task){if(onUi)task.run();else ui.add(task);}
 void drainUi(){onUi=true;try{Runnable task;while((task=ui.poll())!=null)task.run();}finally{onUi=false;}}
}
final Activity act;volatile boolean released;volatile String cachedCardPhoto;
final AtomicInteger cardPhotoGeneration=new AtomicInteger();
final AtomicInteger petMediaGeneration=new AtomicInteger();final Preferences internalSp=new Preferences();
final ExecutorService images=Executors.newSingleThreadExecutor(task->{Thread thread=new Thread(task);thread.setDaemon(true);return thread;});
PhotoHarness()throws IOException{act=new Activity();}
void postFast(Runnable task){task.run();}void postImage(Runnable task){images.execute(task);}
void toast(String message){}
void idle()throws Exception{images.submit(()->{}).get(2,TimeUnit.SECONDS);}
${pick(bridge, ['interface StringCallback', 'private static void writeFileAtomic(', 'public String getCardPhoto()', 'public void clearCardPhoto()', 'void saveCardPhotoAsync(', 'String saveCardPhotoFromUri('])}
${pick(bridge, ['private File petMediaDir()', 'private boolean isSafePetMediaFile(', 'public String getPetMedia()', 'public void clearPetMedia()', 'String savePetMediaFromUri('])}
${method(bridge, 'void savePetMediaAsync(')}
static void blockDecode(){android.graphics.BitmapFactory.decoding=new CountDownLatch(1);android.graphics.BitmapFactory.allowDecode=new CountDownLatch(1);}
static void unblockDecode(){android.graphics.BitmapFactory.allowDecode.countDown();}
static void normalDecode(){android.graphics.BitmapFactory.decoding=null;android.graphics.BitmapFactory.allowDecode=null;}
void save(String text,List<String> delivered){saveCardPhotoAsync(new Uri(text),value->act.runOnUiThread(()->{if(value!=null&&!value.isEmpty())delivered.add(value);}));}
void verifyCleared(List<String> delivered,String message){check(getCardPhoto().isEmpty()&&!new File(act.dir,"card_photo.jpg").exists()&&delivered.isEmpty(),message);}
void savePet(String text,List<String> delivered){savePetMediaAsync(new Uri(text),value->act.runOnUiThread(()->{if(value!=null&&!value.isEmpty())delivered.add(value);}));}
void verifyPetCleared(List<String> delivered,String message){
 File[] files=petMediaDir().listFiles();check(internalSp.getString("pet.media.path","").isEmpty()&&(files==null||files.length==0)&&delivered.isEmpty(),message);
}
public static void main(String[] args)throws Exception{
 PhotoHarness active=new PhotoHarness();List<String> updates=new ArrayList<String>();blockDecode();active.save("旧照片",updates);
 check(android.graphics.BitmapFactory.decoding.await(1,TimeUnit.SECONDS),"导入未到达解码边界");active.clearCardPhoto();unblockDecode();active.idle();active.act.drainUi();
 active.verifyCleared(updates,"导入解码期间清除后旧照片重新写盘或回调复活");
 normalDecode();PhotoHarness queued=new PhotoHarness();updates=new ArrayList<String>();queued.save("旧照片",updates);queued.idle();
 queued.clearCardPhoto();queued.idle();queued.act.drainUi();queued.verifyCleared(updates,"清除后迟到主线程回调重新显示旧照片");
 PhotoHarness newer=new PhotoHarness();updates=new ArrayList<String>();newer.clearCardPhoto();newer.save("新照片",updates);newer.idle();newer.act.drainUi();
 check(updates.size()==1&&updates.get(0).equals(newer.getCardPhoto())&&new File(newer.act.dir,"card_photo.jpg").exists(),"清除任务删除了后一次新导入");
 PhotoHarness failed=new PhotoHarness();updates=new ArrayList<String>();Files.write(new File(failed.act.dir,"card_photo.jpg").toPath(),new byte[]{1});
 failed.clearCardPhoto();failed.save("",updates);failed.idle();failed.act.drainUi();failed.verifyCleared(updates,"后一次导入失败导致清除前旧照片残留");
 PhotoHarness closed=new PhotoHarness();updates=new ArrayList<String>();blockDecode();closed.save("迟到照片",updates);
 check(android.graphics.BitmapFactory.decoding.await(1,TimeUnit.SECONDS),"释放用例未到达解码边界");closed.released=true;unblockDecode();closed.idle();closed.act.drainUi();
 closed.verifyCleared(updates,"宿主释放后照片任务继续发布");normalDecode();
 PhotoHarness pet=new PhotoHarness();updates=new ArrayList<String>();Resolver.copying=new CountDownLatch(1);Resolver.allowCopy=new CountDownLatch(1);pet.savePet("旧视频",updates);
 check(Resolver.copying.await(1,TimeUnit.SECONDS),"宠物媒体未到达复制边界");pet.clearPetMedia();Resolver.allowCopy.countDown();pet.idle();pet.act.drainUi();
 pet.verifyPetCleared(updates,"宠物媒体复制期间清除后旧媒体复活");Resolver.copying=null;
 PhotoHarness petQueued=new PhotoHarness();updates=new ArrayList<String>();petQueued.savePet("旧视频",updates);petQueued.idle();petQueued.clearPetMedia();petQueued.idle();petQueued.act.drainUi();
 petQueued.verifyPetCleared(updates,"宠物媒体清除后旧主线程回调复活");
 PhotoHarness petNew=new PhotoHarness();updates=new ArrayList<String>();petNew.clearPetMedia();petNew.savePet("新视频",updates);petNew.idle();petNew.act.drainUi();
 check(updates.size()==1&&!petNew.getPetMedia().isEmpty()&&new File(petNew.internalSp.getString("pet.media.path","")).exists(),"宠物媒体后一次导入未保留");
 PhotoHarness petClosed=new PhotoHarness();updates=new ArrayList<String>();Resolver.copying=new CountDownLatch(1);Resolver.allowCopy=new CountDownLatch(1);petClosed.savePet("迟到视频",updates);
 check(Resolver.copying.await(1,TimeUnit.SECONDS),"宠物媒体释放用例未到达复制边界");petClosed.released=true;Resolver.allowCopy.countDown();petClosed.idle();petClosed.act.drainUi();
 petClosed.verifyPetCleared(updates,"宿主释放后宠物媒体任务继续发布");Resolver.copying=null;
 PhotoHarness firstPet=new PhotoHarness();updates=new ArrayList<String>();Resolver.copying=new CountDownLatch(1);Resolver.allowCopy=new CountDownLatch(1);firstPet.savePet("首次视频",updates);
 check(Resolver.copying.await(1,TimeUnit.SECONDS),"首次宠物媒体未到达复制边界");firstPet.getPetMedia();Resolver.allowCopy.countDown();firstPet.idle();firstPet.act.drainUi();
 check(updates.size()==1&&!firstPet.getPetMedia().isEmpty(),"首次读取触发旧格式迁移，取消了正在导入的新媒体");Resolver.copying=null;
 System.out.println("图片与宠物媒体回归通过：导入中清除、迟到回调、后续新导入、导入失败与宿主释放");
}
}`;

const sources = [];
for (const [name, content] of Object.entries(files)) {
  const target = path.join(output, name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  sources.push(target);
}
cp.execFileSync('javac', ['-J-Dfile.encoding=UTF-8', '-encoding', 'UTF-8', '-d', path.join(output, 'classes'), ...sources], { stdio: 'inherit' });
for (const name of ['SourceHarness', 'ScanHarness', 'ExternalHarness', 'RecoveryHarness', 'FocusHarness', 'NotificationHarness', 'PhotoHarness']) {
  cp.execFileSync('java', ['-Dfile.encoding=UTF-8', '-cp', path.join(output, 'classes'), name], { stdio: 'inherit', timeout: 15000 });
}
