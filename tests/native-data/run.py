"""编译真实车况与歌词类，在受控 Android 桩下验证数据和生命周期。"""

import argparse
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile


ROOT = pathlib.Path(__file__).resolve().parents[2]
STUBS = {
    "android/content/Context.java": """
package android.content;
public class Context {
    public static final String WIFI_SERVICE="wifi";
    public final android.net.wifi.WifiManager wifi=new android.net.wifi.WifiManager();
    public Context getApplicationContext(){return this;}
    public Object getSystemService(String key){return wifi;}
}
""",
    "android/content/ComponentName.java": "package android.content; public class ComponentName {}",
    "android/content/ServiceConnection.java": """
package android.content;
public interface ServiceConnection {
    void onServiceConnected(ComponentName name,android.os.IBinder binder);
    void onServiceDisconnected(ComponentName name);
}
""",
    "android/os/IBinder.java": "package android.os; public interface IBinder {}",
    "android/os/DeadObjectException.java": "package android.os; public class DeadObjectException extends Exception {}",
    "android/os/Build.java": """
package android.os;
public final class Build {
    public static String MODEL="测试设备",PRODUCT="测试产品",DEVICE="测试硬件";
}
""",
    "android/os/SystemClock.java": """
package android.os;
public final class SystemClock {
    public static volatile long overrideMs=-1;
    public static long elapsedRealtime(){return overrideMs>=0?overrideMs:System.nanoTime()/1000000L;}
    public static long elapsedRealtimeNanos(){return overrideMs>=0?overrideMs*1000000L:System.nanoTime();}
}
""",
    "android/net/wifi/WifiManager.java": """
package android.net.wifi;
public final class WifiManager {
    public final MulticastLock lock=new MulticastLock();
    public MulticastLock createMulticastLock(String name){return lock;}
    public static final class MulticastLock {
        public volatile boolean held;public int acquired,released;
        public void setReferenceCounted(boolean value){}
        public synchronized boolean isHeld(){return held;}
        public synchronized void acquire(){held=true;acquired++;}
        public synchronized void release(){held=false;released++;}
    }
}
""",
    "android/util/LruCache.java": """
package android.util;
public class LruCache<K,V> {
    private final java.util.LinkedHashMap<K,V> values=new java.util.LinkedHashMap<>();
    public LruCache(int size){}
    public synchronized V get(K key){return values.get(key);}
    public synchronized V put(K key,V value){return values.put(key,value);}
    public synchronized V remove(K key){return values.remove(key);}
    public synchronized void evictAll(){values.clear();}
}
""",
    "android/util/Base64.java": """
package android.util;
public final class Base64 {
    public static final int DEFAULT=0,NO_WRAP=2;
    public static byte[] decode(String value,int flags){return java.util.Base64.getMimeDecoder().decode(value);}
    public static String encodeToString(byte[] value,int flags){return java.util.Base64.getEncoder().encodeToString(value);}
}
""",
    "android/car/Car.java": """
package android.car;
public final class Car {
    public static Object manager;
    public static Car createCar(android.content.Context context){return manager==null?null:new Car();}
    public boolean isConnected(){return true;}
    public Object getCarManager(String name){return manager;}
    public void disconnect(){}
}
""",
    "com/flynn/launcher/LocalAdbShell.java": """
package com.flynn.launcher;
public final class LocalAdbShell {
    public static boolean connected;
    public static String dump;
    public static boolean isConnected(){return connected;}
    public static String execIfConnectedLowPriority(android.content.Context c,String command,long timeout){return dump;}
}
""",
}


def tool(name):
    suffix = ".exe" if os.name == "nt" else ""
    if os.environ.get("JAVA_HOME"):
        path = pathlib.Path(os.environ["JAVA_HOME"]) / "bin" / (name + suffix)
        if path.is_file():
            return str(path)
    found = shutil.which(name)
    if found:
        return found
    raise RuntimeError("请配置包含 java/javac 的 JAVA_HOME。")


def json_jar(argument):
    if argument:
        return argument.resolve(strict=True)
    gradle = pathlib.Path(os.environ.get("GRADLE_USER_HOME", pathlib.Path.home() / ".gradle"))
    directory = gradle / "caches/modules-2/files-2.1/org.json/json"
    candidates = sorted(directory.glob("*/*/*.jar"), reverse=True)
    if candidates:
        return candidates[0]
    raise RuntimeError("未找到 org.json 运行时；请用 --json-jar 指定 JSON Java 库。")


def main():
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="原生数据正确性回归；不运行 Gradle 或 ADB。")
    parser.add_argument("--json-jar", type=pathlib.Path)
    args = parser.parse_args()
    library = json_jar(args.json_jar)
    with tempfile.TemporaryDirectory(prefix="flynn-native-data-") as directory:
        folder = pathlib.Path(directory)
        sources = []
        for relative, source in STUBS.items():
            path = folder / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(source, encoding="utf-8")
            sources.append(str(path))
        sources += [str(ROOT / "app/src/com/flynn/launcher" / (name + ".java"))
                    for name in ("J", "VehicleBridge", "LyricLookup", "WeatherLookup")]
        sources.append(str(pathlib.Path(__file__).parent / "NativeDataRegression.java"))
        classes = folder / "classes"
        classes.mkdir()
        subprocess.run([tool("javac"), "-J-Dfile.encoding=UTF-8", "-encoding", "UTF-8", "-cp", str(library),
                        "-d", str(classes), *sources], check=True)
        subprocess.run([tool("java"), "-Dfile.encoding=UTF-8", "-cp",
                        str(classes) + os.pathsep + str(library),
                        "com.flynn.launcher.NativeDataRegression"], check=True)


if __name__ == "__main__":
    main()
