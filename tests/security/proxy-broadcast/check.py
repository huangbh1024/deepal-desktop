"""解析真实清单，并编译生产广播入口验证静态、动态权限与内部载荷流。"""

import argparse
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET


ROOT = pathlib.Path(__file__).resolve().parents[3]
ANDROID = "{http://schemas.android.com/apk/res/android}"
RECEIVER = "top.niunaijun.blackbox.proxy.ProxyBroadcastReceiver"
APPLICATION_ID = "com.flynn.launcher"
PERMISSION = APPLICATION_ID + ".permission.INTERNAL"
LIBRARY = ROOT / "third_party/blackbox/Bcore/src/main"
MERGED = None


def parse_manifest(path):
    return ET.parse(path).getroot()


def name(node):
    return node.get(ANDROID + "name", "").replace("${applicationId}", APPLICATION_ID)


def receiver_node(manifest, namespace):
    application = manifest.find("application")
    if application is None:
        raise AssertionError("清单没有 application 节点")
    matches = []
    for receiver in application.findall("receiver"):
        component = name(receiver)
        if component.startswith("."):
            component = namespace + component
        elif "." not in component:
            component = namespace + "." + component
        if component == RECEIVER:
            matches.append(receiver)
    if len(matches) != 1:
        raise AssertionError("代理广播入口数量不是 1：" + str(len(matches)))
    return matches[0]


def java_tool(tool):
    suffix = ".exe" if os.name == "nt" else ""
    if os.environ.get("JAVA_HOME"):
        candidate = pathlib.Path(os.environ["JAVA_HOME"]) / "bin" / (tool + suffix)
        if candidate.is_file():
            return str(candidate)
    candidate = shutil.which(tool)
    if candidate:
        return candidate
    raise RuntimeError("找不到 JDK 工具，请配置 JAVA_HOME：" + tool)


STUBS = {
    "android/content/ComponentName.java": """
package android.content;
public final class ComponentName {
    public final String packageName, className;
    public ComponentName(String p,String c){packageName=p;className=c;}
}
""",
    "android/content/Intent.java": """
package android.content;
public class Intent {
    private final java.util.Map<String,Object> extras=new java.util.HashMap<>();
    public Intent putExtra(String k,Intent v){extras.put(k,v);return this;}
    public Intent putExtra(String k,int v){extras.put(k,v);return this;}
    public Intent getParcelableExtra(String k){return (Intent)extras.get(k);}
    public int getIntExtra(String k,int d){Object v=extras.get(k);return v==null?d:(Integer)v;}
    public void setExtrasClassLoader(ClassLoader loader){}
}
""",
    "android/content/IntentFilter.java": """
package android.content;
public final class IntentFilter {}
""",
    "android/content/BroadcastReceiver.java": """
package android.content;
public abstract class BroadcastReceiver {
    public static class PendingResult {public int finishes;public void finish(){finishes++;}}
    public PendingResult goAsync(){return new PendingResult();}
    public abstract void onReceive(Context c,Intent i);
}
""",
    "android/content/Context.java": """
package android.content;
public abstract class Context {
    public static final int RECEIVER_EXPORTED=2;
    public abstract String getPackageName();
    public abstract android.content.pm.PackageManager getPackageManager();
    public ClassLoader getClassLoader(){return getClass().getClassLoader();}
    public abstract Intent registerReceiver(BroadcastReceiver r,IntentFilter f,String p,android.os.Handler h);
    public abstract Intent registerReceiver(BroadcastReceiver r,IntentFilter f,String p,android.os.Handler h,int flags);
    public abstract Intent registerReceiver(BroadcastReceiver r,IntentFilter f);
    public abstract Intent registerReceiver(BroadcastReceiver r,IntentFilter f,int flags);
    public abstract void unregisterReceiver(BroadcastReceiver r);
}
""",
    "android/content/pm/ActivityInfo.java": """
package android.content.pm;
public class ActivityInfo {public String permission;}
""",
    "android/content/pm/PackageManager.java": """
package android.content.pm;
public abstract class PackageManager {
    public static class NameNotFoundException extends Exception {}
    public abstract ActivityInfo getReceiverInfo(android.content.ComponentName c,int flags)throws NameNotFoundException;
}
""",
    "android/os/Build.java": """
package android.os;
public final class Build {
    public static class VERSION {public static int SDK_INT=35;}
    public static class VERSION_CODES {public static final int O=26;}
}
""",
    "android/os/Looper.java": """
package android.os;
public final class Looper {public static Looper getMainLooper(){return new Looper();}}
""",
    "android/os/Handler.java": """
package android.os;
public class Handler {
    public final java.util.List<Message> messages=new java.util.ArrayList<>();
    public Handler(Looper l){}
    public void handleMessage(Message m){}
    public boolean sendMessageDelayed(Message m,long ms){messages.add(m);return true;}
    public void removeMessages(int what,Object token){messages.removeIf(m->m.what==what&&(token==null||m.obj==token));}
    public void dispatchTimeouts(){for(Message message:new java.util.ArrayList<Message>(messages)){messages.remove(message);handleMessage(message);}}
}
""",
    "android/os/Message.java": """
package android.os;
public final class Message {
    public int what;public Object obj;
    public static Message obtain(Handler h,int w,Object o){Message m=new Message();m.what=w;m.obj=o;return m;}
}
""",
    "android/os/RemoteException.java": """
package android.os;
public class RemoteException extends Exception {}
""",
    "top/niunaijun/blackbox/BlackBoxCore.java": """
package top.niunaijun.blackbox;
public final class BlackBoxCore {
    public static android.content.Context context;
    public static final top.niunaijun.blackbox.fake.frameworks.BActivityManager manager=
        new top.niunaijun.blackbox.fake.frameworks.BActivityManager();
    public static android.content.Context getContext(){return context;}
    public static top.niunaijun.blackbox.fake.frameworks.BActivityManager getBActivityManager(){return manager;}
}
""",
    "top/niunaijun/blackbox/fake/frameworks/BActivityManager.java": """
package top.niunaijun.blackbox.fake.frameworks;
public final class BActivityManager {
    public int scheduled;public android.content.Intent target;public int user;
    public void scheduleBroadcastReceiver(android.content.Intent i,
            top.niunaijun.blackbox.entity.am.PendingResultData d,int u)throws android.os.RemoteException{
        scheduled++;target=i;user=u;
    }
}
""",
    "top/niunaijun/blackbox/core/system/am/BActivityManagerService.java": """
package top.niunaijun.blackbox.core.system.am;
public final class BActivityManagerService {}
""",
    "top/niunaijun/blackbox/core/system/pm/BPackage.java": """
package top.niunaijun.blackbox.core.system.pm;
public final class BPackage {
    public String packageName="com.flynn.securityprobe";
    public java.util.List<Activity> receivers=new java.util.ArrayList<>();
    public static class Activity {public java.util.List<ActivityIntentInfo> intents=new java.util.ArrayList<>();}
    public static class ActivityIntentInfo {public android.content.IntentFilter intentFilter=new android.content.IntentFilter();}
}
""",
    "top/niunaijun/blackbox/core/system/pm/BPackageSettings.java": """
package top.niunaijun.blackbox.core.system.pm;
public final class BPackageSettings {public BPackage pkg=new BPackage();}
""",
    "top/niunaijun/blackbox/core/system/pm/PackageMonitor.java": """
package top.niunaijun.blackbox.core.system.pm;
public interface PackageMonitor {
    void onPackageUninstalled(String p,boolean remove,int user);
    void onPackageInstalled(String p,int user);
}
""",
    "top/niunaijun/blackbox/core/system/pm/BPackageManagerService.java": """
package top.niunaijun.blackbox.core.system.pm;
public final class BPackageManagerService {
    public final BPackageSettings settings=new BPackageSettings();
    public void addPackageMonitor(PackageMonitor p){}
    public java.util.List<BPackageSettings> getBPackageSettings(){return java.util.Collections.singletonList(settings);}
    public BPackageSettings getBPackageSetting(String p){return settings;}
}
""",
    "top/niunaijun/blackbox/entity/am/PendingResultData.java": """
package top.niunaijun.blackbox.entity.am;
public final class PendingResultData {
    public final String mBToken=java.util.UUID.randomUUID().toString();
    private final android.content.BroadcastReceiver.PendingResult result;
    public PendingResultData(android.content.BroadcastReceiver.PendingResult r){result=r;}
    public android.content.BroadcastReceiver.PendingResult build(){return result;}
}
""",
    "top/niunaijun/blackbox/utils/Slog.java": """
package top.niunaijun.blackbox.utils;
public final class Slog {
    public static int d(String tag,String msg){return 0;}
    public static int e(String tag,String msg,Throwable error){return 0;}
}
""",
}


class ProxyBroadcastSecurity(unittest.TestCase):
    def test_source_manifest_signature_gate(self):
        app = parse_manifest(ROOT / "app/AndroidManifest.xml")
        library = parse_manifest(LIBRARY / "AndroidManifest.xml")
        declarations = [p for p in app.findall("permission") if name(p) == PERMISSION]
        self.assertEqual(len(declarations), 1, "内部权限必须恰好声明一次")
        self.assertEqual(declarations[0].get(ANDROID + "protectionLevel"), "signature")
        self.assertTrue(any(name(p) == PERMISSION for p in app.findall("uses-permission")))
        receiver = receiver_node(app, APPLICATION_ID)
        self.assertEqual(name_permission(receiver), PERMISSION)
        inherited = receiver_node(library, "top.niunaijun.blackbox")
        self.assertEqual(inherited.get(ANDROID + "exported"), "true")
        self.assertIsNone(inherited.get(ANDROID + "permission"), "通用库不应硬编码宿主权限")
        self.assertIsNotNone(inherited.find("intent-filter"), "保留系统/宿主入口过滤器")

    def test_production_dynamic_registration_and_internal_payload(self):
        app = parse_manifest(ROOT / "app/AndroidManifest.xml")
        permission = name_permission(receiver_node(app, APPLICATION_ID))
        with tempfile.TemporaryDirectory(prefix="proxy-security-") as temporary:
            folder = pathlib.Path(temporary)
            sources = []
            for relative, source in STUBS.items():
                path = folder / relative
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(source, encoding="utf-8")
                sources.append(str(path))
            harness = folder / "ProxySecurityHarness.java"
            harness.write_text((pathlib.Path(__file__).parent / "ProxySecurityHarness.java").read_text(
                encoding="utf-8"), encoding="utf-8")
            sources.append(str(harness))
            for relative in (
                "core/system/am/BroadcastManager.java",
                "proxy/ProxyBroadcastReceiver.java",
                "proxy/record/ProxyBroadcastRecord.java",
            ):
                sources.append(str(LIBRARY / "java/top/niunaijun/blackbox" / relative))
            classes = folder / "classes"
            classes.mkdir()
            subprocess.run([java_tool("javac"), "-encoding", "UTF-8", "-d", str(classes), *sources],
                           check=True)
            result = subprocess.run([java_tool("java"), "-Dfile.encoding=UTF-8", "-cp", str(classes),
                                     "ProxySecurityHarness", permission],
                                    capture_output=True, text=True, encoding="utf-8")
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            print(result.stdout.strip())
            self.assertIn("代理广播生产调用链回归通过", result.stdout)

    def test_actual_merged_manifest(self):
        if MERGED is None:
            self.skipTest("未指定最终合并清单；构建后用 --merged-manifest 再验")
        merged = parse_manifest(MERGED)
        package = merged.get("package")
        self.assertEqual(package, APPLICATION_ID)
        receiver = receiver_node(merged, package)
        self.assertEqual(receiver.get(ANDROID + "permission"), PERMISSION)
        self.assertEqual(receiver.get(ANDROID + "exported"), "true")
        permissions = [p for p in merged.findall("permission") if name(p) == PERMISSION]
        self.assertEqual(len(permissions), 1)
        self.assertEqual(permissions[0].get(ANDROID + "protectionLevel"), "signature")
        self.assertTrue(any(name(p) == PERMISSION for p in merged.findall("uses-permission")))
        internal_providers = [
            provider for provider in merged.find("application").findall("provider")
            if "ProxyContentProvider$P" in name(provider)
        ]
        self.assertEqual(len(internal_providers), 50, "实际合并产物必须保留50个内部进程提供器")
        for provider in internal_providers:
            self.assertEqual(provider.get(ANDROID + "exported"), "false",
                             "实际进程提供器不得导出：" + name(provider))


def name_permission(node):
    return node.get(ANDROID + "permission", "").replace("${applicationId}", APPLICATION_ID)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="代理广播入口权限回归；不操作设备。")
    parser.add_argument("--merged-manifest", type=pathlib.Path, help="构建后实际合并清单的路径")
    args, remaining = parser.parse_known_args()
    MERGED = args.merged_manifest
    if remaining:
        parser.error("不支持的参数：" + " ".join(remaining))
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(ProxyBroadcastSecurity)
    result = unittest.TestResult()
    suite.run(result)
    labels = {
        "test_source_manifest_signature_gate": "真实宿主与库清单的签名入口",
        "test_production_dynamic_registration_and_internal_payload": "生产动态注册与内部载荷流",
        "test_actual_merged_manifest": "最终实际合并清单",
    }
    unsuccessful = {test.id() for test, _ in result.failures + result.errors}
    skipped = {test.id() for test, _ in result.skipped}
    for method, label in labels.items():
        identity = "__main__.ProxyBroadcastSecurity." + method
        status = "失败" if identity in unsuccessful else "跳过" if identity in skipped else "通过"
        print(status + "：" + label)
    for _, reason in result.skipped:
        print("跳过原因：" + reason)
    for _, details in result.failures + result.errors:
        print("失败详情：" + details)
    print("代理广播安全回归：" + str(result.testsRun - len(skipped) - len(unsuccessful))
          + " 项通过，" + str(len(skipped)) + " 项跳过，" + str(len(unsuccessful)) + " 项失败")
    sys.exit(0 if result.wasSuccessful() else 1)
