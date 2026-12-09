# WebView JS 桥：注解方法名必须保留
-keepclassmembers class com.flynn.launcher.** {
    @android.webkit.JavascriptInterface <methods>;
}

# BlackBox 反射运行时（Bcore consumer-rules 已 keep blackbox/jnihook/mirror，
# 但 blackreflection 注解与运行时只在 Bcore 自身规则里，app 侧需补齐）
-keep class top.niunaijun.blackreflection.** { *; }
-keep @top.niunaijun.blackreflection.annotation.BClass class * { *; }
-keep @top.niunaijun.blackreflection.annotation.BClassName class * { *; }
-keep @top.niunaijun.blackreflection.annotation.BClassNameNotProcess class * { *; }
-keepclasseswithmembernames class * {
    @top.niunaijun.blackreflection.annotation.BField <methods>;
    @top.niunaijun.blackreflection.annotation.BFieldNotProcess <methods>;
    @top.niunaijun.blackreflection.annotation.BFieldSetNotProcess <methods>;
    @top.niunaijun.blackreflection.annotation.BFieldCheckNotProcess <methods>;
    @top.niunaijun.blackreflection.annotation.BMethod <methods>;
    @top.niunaijun.blackreflection.annotation.BStaticField <methods>;
    @top.niunaijun.blackreflection.annotation.BStaticMethod <methods>;
    @top.niunaijun.blackreflection.annotation.BMethodCheckNotProcess <methods>;
    @top.niunaijun.blackreflection.annotation.BConstructor <methods>;
    @top.niunaijun.blackreflection.annotation.BConstructorNotProcess <methods>;
}

-keepclasseswithmembernames class * {
    native <methods>;
}

# 反射目标为框架隐藏 API，编译期不可见
-dontwarn android.car.**
-dontwarn android.**
-dontwarn com.android.**
-dontwarn top.niunaijun.**

# 本机 ADB 通过 app_process 按类名启动多点触控助手，入口及协议类不能混淆。
-keep class com.flynn.launcher.MultiTouchShell { *; }
-keep class com.flynn.launcher.TouchPacket { *; }
