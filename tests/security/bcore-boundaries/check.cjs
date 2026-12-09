'use strict';
// 提取生产边界方法做真实文件与调用身份回归，不运行设备或 Gradle。
const fs = require('node:fs');
const path = require('node:path');
const cp = require('node:child_process');
const root = path.resolve(__dirname, '../../..');
const base = path.join(root, 'third_party/blackbox/Bcore/src/main/java/top/niunaijun/blackbox');
const output = path.join(root, 'work/fix-all/沙箱边界回归');
fs.mkdirSync(output, { recursive: true });
function member(source, signature) {
  const start = source.indexOf(signature);
  if (start < 0) throw Error('生产成员不存在：' + signature);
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
  throw Error('生产成员括号不完整：' + signature);
}
const fileProvider = fs.readFileSync(path.join(base, 'fake/provider/FileProvider.java'), 'utf8');
const media = fs.readFileSync(path.join(base, 'media/BlackBoxMediaStore.java'), 'utf8');
const provider = fs.readFileSync(path.join(base, 'proxy/ProxyContentProvider.java'), 'utf8');
const contract = fs.readFileSync(path.join(base, 'media/BlackBoxMediaContract.java'), 'utf8');
const manifest = fs.readFileSync(path.join(root, 'third_party/blackbox/Bcore/src/main/AndroidManifest.xml'), 'utf8');
const providers = [...manifest.matchAll(/<provider\b[^>]*\/>/gs)].map(match => match[0])
  .filter(element => /android:name="\.proxy\.ProxyContentProvider\$P\d+"/.test(element));
if (providers.length !== 50 || providers.some(element => !/android:exported="false"/.test(element))) {
  throw Error('50个内部进程提供器必须由真实Android清单限制为同UID访问');
}
const checks = 'static void check(boolean ok,String text){if(!ok)throw new AssertionError(text);}';
const files = {
  'FilePathHarness.java': `
import java.io.*;import java.nio.file.*;import java.util.*;
public class FilePathHarness {
${checks}
static class TextUtils {static boolean isEmpty(String text){return text==null||text.isEmpty();}}
static class Uri {
 final String path;Uri(String value){path=value;}String getEncodedPath(){return path;}
 static String encode(String value){return encode(value,"");}
 static String encode(String value,String allow){String result=java.net.URLEncoder.encode(value,java.nio.charset.StandardCharsets.UTF_8).replace("+","%20");return allow.contains("/")?result.replace("%2F","/"):result;}
 static String decode(String value){return java.net.URLDecoder.decode(value,java.nio.charset.StandardCharsets.UTF_8);}
 static class Builder {String path;Builder scheme(String value){return this;}Builder authority(String value){return this;}Builder encodedPath(String value){path=value.startsWith("/")?value:"/"+value;return this;}Uri build(){return new Uri(path);}}
}
interface PathStrategy {Uri getUriForFile(File file);File getFileForUri(Uri uri);}
${member(fileProvider, 'static class SimplePathStrategy')}
public static void main(String[] args)throws Exception{
 File folder=Files.createTempDirectory("共享文件边界").toFile(),allowed=new File(folder,"files"),sibling=new File(folder,"files-secret");
 check(allowed.mkdirs()&&sibling.mkdirs(),"测试目录创建失败");File ordinary=new File(allowed,"照片 空格.jpg"),secret=new File(sibling,"私密.txt");
 Files.write(ordinary.toPath(),new byte[]{1});Files.write(secret.toPath(),new byte[]{2});
 SimplePathStrategy strategy=new SimplePathStrategy("测试权限");strategy.addRoot("内部",allowed);
 check(strategy.getFileForUri(strategy.getUriForFile(ordinary)).equals(ordinary.getCanonicalFile()),"正常中文文件路径不能往返");
 boolean rejected=false;try{strategy.getUriForFile(secret);}catch(IllegalArgumentException expected){rejected=true;}
 check(rejected,"生成共享URI时接受了同名前缀的兄弟目录");
 rejected=false;try{strategy.getFileForUri(new Uri("/"+Uri.encode("内部")+"/"+Uri.encode("../files-secret/私密.txt","/")));}catch(SecurityException expected){rejected=true;}
 check(rejected,"解析共享URI时允许穿越到同名前缀的兄弟目录");
 check(strategy.getFileForUri(strategy.getUriForFile(allowed)).equals(allowed.getCanonicalFile()),"根目录URI不能正常往返");
 System.out.println("共享文件边界回归通过：正常中文路径、兄弟目录、穿越与根目录");
}
}`,
  'MediaPathHarness.java': `
import java.io.*;import java.nio.file.*;import java.util.*;
public class MediaPathHarness {
${checks}
static class TextUtils {static boolean isEmpty(String text){return text==null||text.isEmpty();}}
static class BlackBoxMediaContract {
 static final String ROOT_IMAGES="DCIM/BlackBoxGallery/",ROOT_VIDEOS="Movies/BlackBoxGallery/";
 static final String COL_ID="_id",COL_USER_ID="user_id",COL_MEDIA_TYPE="media_type",COL_DATA="_data",COL_CANONICAL_PATH="canonical_path",COL_ROOT_PATH="root_path";
 static final String COL_DISPLAY_NAME="_display_name",COL_TITLE="title",COL_MIME_TYPE="mime_type",COL_SIZE="_size",COL_DATE_ADDED="date_added",COL_DATE_MODIFIED="date_modified",COL_DATE_TAKEN="datetaken",COL_RELATIVE_PATH="relative_path",COL_BUCKET_DISPLAY_NAME="bucket_display_name",COL_BUCKET_ID="bucket_id",COL_WIDTH="width",COL_HEIGHT="height",COL_DURATION="duration",COL_IS_PENDING="is_pending";
 static String defaultRelativePathForMediaType(int type){return type==3?ROOT_VIDEOS:ROOT_IMAGES;}
}
static class BEnvironment {static File directory;static File getExternalUserDir(int user){return new File(directory,String.valueOf(user));}}
static class Uri {}
static class ContentValues extends HashMap<String,Object> {ContentValues(){}ContentValues(ContentValues source){super(source);}}
static class BlackBoxMediaEntry {final String path;BlackBoxMediaEntry(File file){path=file.getPath();}String getFilePath(){return path;}}
static class BzFileUtils {static String deleted;static void deleteDir(String path){deleted=path;}}
static class ParcelFileDescriptor {static String opened;static int parseMode(String mode){return 0;}static ParcelFileDescriptor open(File file,int mode){opened=file.getPath();return new ParcelFileDescriptor();}}
static class SQLiteDatabase {ContentValues changed;int update(String table,ContentValues values,String selection,String[] args){changed=new ContentValues(values);return 1;}int delete(String table,String selection,String[] args){return 1;}}
static final Object DB_LOCK=new Object();static final SQLiteDatabase database=new SQLiteDatabase();
static BlackBoxMediaEntry entry;static BlackBoxMediaEntry getEntry(int user,long id){return entry;}
static List<BlackBoxMediaEntry> queryEntriesLocked(SQLiteDatabase database,String selection,String[] args,String order){return Arrays.asList(entry);}
static SQLiteDatabase getDatabaseLocked(){return database;}static int resolveMediaType(Uri uri){return 1;}
static String buildSelection(Uri uri,int user,int type,String selection){return "";}static String[] buildSelectionArgs(Uri uri,int user,String[] args){return args;}
static void refreshStoredState(int user,int type){}
${member(media, 'private static String normalizeRelativePath(')}
${member(media, 'public static File getImagesRoot(')}
${member(media, 'public static File getVideosRoot(')}
${member(media, 'private static boolean isManagedMediaPath(')}
${member(media, 'private static File resolveTargetDir(')}
${member(media, 'private static boolean isStoredColumn(')}
${member(media, 'public static int update(')}
${member(media, 'public static int delete(')}
${member(media, 'public static ParcelFileDescriptor openFile(')}
public static void main(String[] args)throws Exception{
 BEnvironment.directory=Files.createTempDirectory("媒体路径边界").toFile();
 for(String relative:new String[]{"DCIM/BlackBoxGallery/../../逃逸/","Movies/BlackBoxGallery/../../../逃逸/","DCIM\\\\BlackBoxGallery\\\\..\\\\..\\\\逃逸\\\\"}){
  String normalized=normalizeRelativePath(relative,1);check(!Arrays.asList(normalized.split("/")).contains(".."),"相对媒体路径保留了穿越段："+relative);
  File target=resolveTargetDir(0,relative,1).getCanonicalFile(),base=BEnvironment.getExternalUserDir(0).getCanonicalFile();
  check(target.getPath().startsWith(base.getPath()+File.separator),"媒体目标目录逃逸到虚拟用户目录外");
 }
 check(normalizeRelativePath("DCIM/BlackBoxGallery/旅行/",1).equals("DCIM/BlackBoxGallery/旅行/"),"正常媒体子目录被改变");
 File ordinary=new File(getImagesRoot(0),"正常.jpg"),outside=new File(BEnvironment.getExternalUserDir(0),"其它文件.jpg");
 check(isManagedMediaPath(0,ordinary,false)&&!isManagedMediaPath(0,outside,false),"文件访问允许图库外路径");
 check(!isManagedMediaPath(1,ordinary,false),"文件访问允许跨虚拟用户目录");
 check(!isManagedMediaPath(0,getImagesRoot(0),false),"文件删除允许直接删除图库根目录");
 outside.getParentFile().mkdirs();Files.write(outside.toPath(),new byte[]{1});entry=new BlackBoxMediaEntry(outside);
 boolean rejected=false;try{openFile(0,new Uri(),"r");}catch(IOException expected){rejected=true;}check(rejected&&ParcelFileDescriptor.opened==null,"旧索引的越界路径仍被文件打开入口访问");
 delete(0,new Uri(),null,null);check(BzFileUtils.deleted==null,"旧索引的越界路径仍被删除入口递归删除");
 ordinary.getParentFile().mkdirs();Files.write(ordinary.toPath(),new byte[]{2});entry=new BlackBoxMediaEntry(ordinary);
 openFile(0,new Uri(),"r");delete(0,new Uri(),null,null);check(ordinary.getPath().equals(ParcelFileDescriptor.opened)&&ordinary.getPath().equals(BzFileUtils.deleted),"正常图库文件无法打开或删除");
 ContentValues values=new ContentValues();for(String column:new String[]{"_id","user_id","media_type","_data","canonical_path","root_path"})values.put(column,"被篡改");values.put("title","新标题");
 update(0,new Uri(),values,null,null);
 for(String column:new String[]{"_id","user_id","media_type","_data","canonical_path","root_path"})check(database.changed==null||!database.changed.containsKey(column),"更新媒体元数据允许改写内部身份或路径："+column);
 check(database.changed!=null&&"新标题".equals(database.changed.get("title")),"普通媒体元数据无法更新");
 check(values.containsKey("_data"),"安全过滤修改了调用方数据");
 ContentValues unknown=new ContentValues();unknown.put("未知元数据列","拒绝");unknown.put("titleAlias","拒绝");
 database.changed=null;check(update(0,new Uri(),unknown,null,null)==0&&database.changed==null,"不认识的元数据键不能进入SQLite列名");
 unknown.put("title","保留正常标题");update(0,new Uri(),unknown,null,null);
 check(database.changed!=null&&database.changed.size()==1&&"保留正常标题".equals(database.changed.get("title")),"过滤未知列后必须保留合法元数据");
 System.out.println("媒体路径边界回归通过：相对目录穿越、内部身份路径保护与普通元数据更新");
}
}`,
  'ProviderIdentityHarness.java': `
public class ProviderIdentityHarness extends ProviderIdentityHarnessBase {
${checks}
@interface NonNull {}@interface Nullable {}
static class Bundle extends java.util.HashMap<String,Object> {void setClassLoader(ClassLoader loader){}AppConfig getParcelable(String key){return (AppConfig)get(key);}}
static class AppConfig {static final String KEY="配置";}
static class Client {int initialized;void initProcess(AppConfig config){initialized++;}}
static class BlackBoxCore {static final Client client=new Client();static Client currentActivityThread(){return client;}}
static class BundleCompat {static void putBinder(Bundle bundle,String key,Client client){bundle.put(key,client);}}
${member(provider, 'public Bundle call(')}
public static void main(String[] args){
 ProviderIdentityHarness provider=new ProviderIdentityHarness();Bundle extras=new Bundle();extras.put(AppConfig.KEY,new AppConfig());
 Bundle result=provider.call("_Black_|_init_process_",null,extras);
 check(result.get("_Black_|_client_")==BlackBoxCore.client&&BlackBoxCore.client.initialized==1,"同宿主UID不能完成正常进程初始化");
 System.out.println("代理提供器回归通过：真实清单限制50个内部入口，生产初始化往返保留");
}
}
class ProviderIdentityHarnessBase {ProviderIdentityHarness.Bundle call(String method,String arg,ProviderIdentityHarness.Bundle extras){return null;}}
`,
  'SelectionHarness.java': `
public class SelectionHarness {
static class TextUtils {static boolean isEmpty(String text){return text==null||text.isEmpty();}}
static class Uri {}
static class MediaStore {static class Files {static class FileColumns {static final int MEDIA_TYPE_NONE=0;}}}
static class BlackBoxMediaContract {static final String COL_USER_ID="user_id",COL_MEDIA_TYPE="media_type",COL_ID="_id";static long getIdFromUri(Uri uri){return 1L;}}
${member(media, 'private static String buildSelection(')}
${member(media, 'private static void validateSelection(')}
public static void main(String[] args){
 String selection=new String(java.util.Base64.getDecoder().decode(args[0]),java.nio.charset.StandardCharsets.UTF_8);
 try{String where=buildSelection(new Uri(),0,1,selection);System.out.print(java.util.Base64.getEncoder().encodeToString(where.getBytes(java.nio.charset.StandardCharsets.UTF_8)));}
 catch(IllegalArgumentException rejected){System.out.print("拒绝");}
}
}`,
  'MediaUriHarness.java': `
import java.util.*;public class MediaUriHarness {
${checks}
static final String USER_ID_QUERY_PARAM="bbx_user_id";static String getPrivateAuthority(){return "宿主.blackbox.MediaProvider";}
static class TextUtils {static boolean isEmpty(String text){return text==null||text.isEmpty();}}
static class Uri {
 final String authority;final List<Map.Entry<String,String>> query;
 Uri(String authority,List<Map.Entry<String,String>> query){this.authority=authority;this.query=new ArrayList<>(query);}
 Set<String> getQueryParameterNames(){Set<String> keys=new LinkedHashSet<>();for(Map.Entry<String,String> pair:query)keys.add(pair.getKey());return keys;}
 List<String> getQueryParameters(String key){List<String> result=new ArrayList<>();for(Map.Entry<String,String> pair:query)if(pair.getKey().equals(key))result.add(pair.getValue());return result;}
 String getQueryParameter(String key){List<String> values=getQueryParameters(key);return values.isEmpty()?null:values.get(0);}
 Builder buildUpon(){return new Builder(this);}
 static class Builder {
  String authority;List<Map.Entry<String,String>> query=new ArrayList<>();
  Builder(Uri uri){authority=uri.authority;query.addAll(uri.query);}
  Builder authority(String value){authority=value;return this;}Builder clearQuery(){query.clear();return this;}
  Builder appendQueryParameter(String key,String value){query.add(new AbstractMap.SimpleImmutableEntry<>(key,value));return this;}
  Uri build(){return new Uri(authority,query);}
 }
}
${member(contract, 'public static Uri toPrivateUri(')}
${member(contract, 'public static int getUserId(')}
public static void main(String[] args){
 Uri original=new Uri("media",Collections.emptyList()).buildUpon().appendQueryParameter("bbx_user_id","9").appendQueryParameter("bbx_user_id","8").appendQueryParameter("limit","10").appendQueryParameter("include","图片").appendQueryParameter("include","视频").build();
 Uri rewritten=toPrivateUri(original,0);
 check(getUserId(rewritten)==0&&rewritten.getQueryParameters("bbx_user_id").equals(Arrays.asList("0")),"旧URI用户参数覆盖当前虚拟用户或保留了重复身份");
 check(rewritten.getQueryParameters("include").equals(Arrays.asList("图片","视频"))&&"10".equals(rewritten.getQueryParameter("limit")),"转换时丢失其它多值参数");
 check(original.getQueryParameters("bbx_user_id").equals(Arrays.asList("9","8")),"转换修改了原始URI");
 check(getUserId(toPrivateUri(rewritten,2))==2,"重定向后的URI不能再次切到可信当前用户");
 System.out.println("媒体URI用户回归通过：清除旧内部用户参数、唯一可信用户与其它多值参数保留");
}
}`,
};
// 生产契约中的表名仅在媒体更新调用中使用。
files['MediaPathHarness.java'] = files['MediaPathHarness.java'].replace(
  'static final String ROOT_IMAGES=', 'static long getIdFromUri(Uri uri){return 1L;}static final String TABLE_MEDIA="media_entries";static final String ROOT_IMAGES=');
const sources = Object.entries(files).map(([name, source]) => {
  const target = path.join(output, name);fs.writeFileSync(target, source, 'utf8');return target;
});
cp.execFileSync('javac', ['-J-Dfile.encoding=UTF-8', '-encoding', 'UTF-8', '-d', path.join(output, 'classes'), ...sources], { stdio: 'inherit' });
for (const name of ['FilePathHarness', 'MediaPathHarness', 'ProviderIdentityHarness', 'MediaUriHarness']) {
  cp.execFileSync('java', ['-Dfile.encoding=UTF-8', '-cp', path.join(output, 'classes'), name], { stdio: 'inherit', timeout: 10000 });
}
cp.execFileSync('python', ['-c', `
import base64,sqlite3,subprocess,sys
if hasattr(sys.stdout,"reconfigure"):sys.stdout.reconfigure(encoding="utf-8")
classes=sys.argv[1]
normal=[
 ("title = ?",["甲;--/*中文'值"]),
 ("title='甲;--/*中文''值'",[]),
 ("(_id IN (?, ?) OR title LIKE ?) AND media_type=?",[1,3,"%中文%",1]),
 ('"title" = ? AND length(title)>0',["甲;--/*中文'值"]),
 ("\`title\` = ?",["甲;--/*中文'值"]),
 ("[title] = ?",["甲;--/*中文'值"]),
 ("title = '右括号)和(左括号' OR title = ?",["甲;--/*中文'值"]),
 ("title = ';--/*' OR (_id=1 AND user_id=0)",[]),
]
attacks=[
 "1) OR user_id=1 --",
 "1) OR 1=1 /*",
 "1); DELETE FROM media_entries --",
 "1) OR user_id=1 AND (1",
 "title = ? --",
 "title = '未闭合",
 "((1)",
 "title = 1; SELECT 1",
]
def selection(text):
 encoded=base64.b64encode(text.encode("utf-8")).decode("ascii")
 result=subprocess.check_output(["java","-Dfile.encoding=UTF-8","-cp",classes,"SelectionHarness",encoded],text=True,encoding="utf-8")
 return None if result=="拒绝" else base64.b64decode(result).decode("utf-8")
def database():
 db=sqlite3.connect(":memory:")
 db.execute("create table media_entries(_id integer,user_id integer,media_type integer,title text)")
 db.executemany("insert into media_entries values(?,?,?,?)",[(1,0,1,"甲;--/*中文'值"),(2,1,1,"其它用户")])
 return db
for text,args in normal:
 where=selection(text);assert where is not None,("正常SQL被误拦",text)
 db=database();rows=db.execute("select _id,user_id from media_entries where "+where,args).fetchall();assert rows==[(1,0)],(text,rows)
 db.execute("update media_entries set title='已更新' where "+where,args)
 assert db.execute("select title from media_entries where user_id=1").fetchone()[0]=="其它用户"
 db=database();db.execute("delete from media_entries where "+where,args)
 assert db.execute("select user_id from media_entries").fetchall()==[(1,)]
for text in attacks:
 where=selection(text)
 if where is not None:
  db=database();rows=db.execute("select _id,user_id from media_entries where "+where).fetchall()
  assert all(user==0 for _,user in rows),("查询越过虚拟用户或item边界",text,rows)
  db.execute("update media_entries set title='被越权更新' where "+where)
  assert db.execute("select title from media_entries where user_id=1").fetchone()[0]=="其它用户"
  db=database();db.execute("delete from media_entries where "+where)
  assert db.execute("select user_id from media_entries where user_id=1").fetchall()==[(1,)]
print("真实SQLite回归通过：8组合法表达式的查询/更新/删除与8组用户边界攻击")
`, path.join(output, 'classes')], { stdio: 'inherit', timeout: 15000 });
