# 代理广播入口权限回归

```powershell
python tests/security/proxy-broadcast/check.py
```

脚本解析宿主及库的真实 XML，验证 INTERNAL 为签名权限、宿主声明使用权限、宿主覆盖的代理接收器引用该权限，同时保持库的通用声明。随后直接编译当前生产 `BroadcastManager`、`ProxyBroadcastReceiver` 和 `ProxyBroadcastRecord`，在 Android 最小桩下验证：

- 动态注册沿用宿主实际 `receiverInfo.permission`，覆盖新旧注册重载。
- 无权限 shell/外部应用的嵌套载荷被入口权限挡住，同宿主 UID、系统身份和持有签名权限的发送者继续进入生产接收器。
- 内部目标 Intent、虚拟用户号不被改写。
- 库宿主没有指定权限时保留原契约；权限查询失败时不创建无保护动态入口。
- 重复安装先注销旧入口，最终卸载不留旧接收器；正常及超时完成释放待完成载荷，重复完成不取消其它广播的超时保护。

这些检查验证真实生产代码的注册与载荷路径；桩模拟权限投递，不能替代 Android 系统实际拒绝验证。脚本不调用 ADB、不安装 APK、不操作设备。

最终构建后，必须再验证实际合并产物（debug/release 各一次）：

合并产物检查同时确认 50 个内部进程提供器为非导出。文件和媒体路径及最小模拟器步骤见相邻 `bcore-boundaries/README.md`。

```powershell
python tests/security/proxy-broadcast/check.py --merged-manifest app/build/intermediates/merged_manifests/debug/processDebugManifest/AndroidManifest.xml
python tests/security/proxy-broadcast/check.py --merged-manifest app/build/intermediates/merged_manifests/release/processReleaseManifest/AndroidManifest.xml
```

## 模拟器最终验收建议

仅在明确指定的 `emulator-5554` 上由构建负责人执行。使用独立测试 APK，定义自定义 action，例如 `com.flynn.securityprobe.PROXY`；该 APK 内部接收器设置 `exported=false`，接到广播后向私有文件追加计数。将此 APK 导入 BlackBox 并打开，以触发 `BroadcastManager` 的动态注册。宿主和测试分身均使用 `com.flynn.launcher` 的真实 UID 执行系统调用。

无签名的攻击测试 APK 发出两个包含 `ProxyBroadcastRecord` 同等载荷的广播：

1. 显式组件：宿主 `top.niunaijun.blackbox.proxy.ProxyBroadcastReceiver`。
2. 动态入口：`setPackage("com.flynn.launcher")`、`setAction("com.flynn.securityprobe.PROXY")`。

两者均设置 Parcelable 嵌套 Intent `_B_|_target_`，该 Intent 显式指向分身内部接收器，整型 `_B_|_user_id_` 为 0。发送方声明使用 `com.flynn.launcher.permission.INTERNAL` 但签名不同，也应因签名权限不可获授而被拒绝；检查 ActivityManager 拒绝日志及分身计数不变。`adb shell am broadcast` 不能表达 Parcelable 嵌套 Intent，单用它只适合检查入口的 shell 权限拒绝，不足以作为完整攻击回归。

随后在分身内部发送相同自定义 action，或从宿主同 UID 发出相同载荷，确认内部接收器计数增加。再验证正常静态代理入口、动态代理入口和日常分身广播没有回退。测试 action 由测试 APK 的 receiver intent-filter 声明，不需要修改生产清单。

此修复收紧宿主对外代理入口，没有重写同宿主 UID 内所有虚拟应用之间的 exported/permission 模型。
