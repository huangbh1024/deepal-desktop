# 原生触控协议回归

测试在 Android 的 `app_process` 中使用真实 `MotionEvent`、`Intent` 和 `Parcel`，编译并验证当前生产源码 `TouchPacket.java`。无需安装测试 APK，也不向窗口或显示屏注入事件。

运行脚本必须明确传入设备序列号，不会自动选择设备。当前任务只允许使用模拟器：

```powershell
powershell -ExecutionPolicy Bypass -File tests/native-touch/run.ps1 -Serial emulator-5554
```

只编译、不连接设备：

```powershell
powershell -ExecutionPolicy Bypass -File tests/native-touch/run.ps1 -Serial emulator-5554 -CompileOnly
```

脚本从项目 `local.properties` 的 `sdk.dir`、`ANDROID_HOME` 或 `ANDROID_SDK_ROOT` 查找 Android SDK，从 `JAVA_HOME` 或当前 Java 的安装目录查找完整 JDK。构建需要 SDK 平台、build-tools 的 `d8`；运行另需 platform-tools 的 `adb`。编译产物写入当前目录下被仓库规则忽略的 `build/`，设备临时文件在退出时清理。

覆盖范围：

- 每指独立坐标缩放、窗口原点偏移、压力与工具轴值、事件元数据。
- 指针编号 3/7、第二指按下索引 1、主指抬起索引 0、余指继续移动和抬起。
- 整段 `downTime` 保持一致，`afterEvent()` 正确移除抬起的指针，`follows()` 正确连接序列。
- 拒绝缺失起点、指针替换、错误动作索引、时间倒退和中途切换显示屏。
- `Intent` 数组、真实 `Parcel`、二进制连续帧往返及异常数据拒绝。
- 双指及余指取消，取消沿用已缩放坐标和原手势时间。

全部通过时输出 `原生触控协议回归通过：7 组` 及断言数。此测试验证数据协议；宿主容器分发、shell 注入、分身窗口选择及隐藏关闭行为仍需端到端验收。
