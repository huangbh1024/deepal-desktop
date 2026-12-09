# 沙箱边界回归与模拟器冒烟

本目录验证实际生产方法与真实库清单，执行：

```powershell
node tests/security/bcore-boundaries/check.cjs
python tests/security/proxy-broadcast/check.py
```

覆盖范围为历史修改的 `ActivityStack`、`HCallbackProxy`、`IActivityClientProxy`、`IActivityManagerProxy`、`IActivityTaskManagerProxy`、`ILocationManagerProxy`、`ClassInvocationStub`、`BroadcastManager`，以及相连的代理记录、进程提供器、内容提供器转发、文件提供器和媒体文件路径。没有声称逐行审完第三方库全部文件。

新增回归覆盖：

- 共享文件 URI 的正常中文路径、目录根、`../` 穿越与同名前缀兄弟目录。
- 媒体相对路径穿越、索引身份与路径字段更新、旧索引越界路径在实际打开与删除入口被拒绝，以及普通元数据和文件操作保持可用。
- 真实清单中 50 个 `ProxyContentProvider$Pn` 全部为非导出，并验证生产初始化方法正常返回客户端。
- 直接运行生产 `buildSelection`，将其结果交给真实 SQLite，验证 8 组合法表达式的查询、更新、删除及 8 组用户与 item 条件逃逸攻击；引号内的分号、注释字样、括号及双写单引号均保持合法。
- 媒体 URI 清除所有既有内部用户参数，只写当前虚拟进程的唯一可信用户号，同时保留其它多值参数。
- 广播重复安装注销、正常及超时完成释放、重复完成不取消其它广播的定时保护、迟到超时消息幂等；原签名权限用例继续覆盖。

进程提供器使用平台的非导出边界，避免直接比较会被库改写的 Java UID。实际内部链路是 `BProcessManagerService.initAppProcessL` → `ProviderCall.callSafely` → 同宿主 UID 的 `ProxyContentProvider$Pn`。虚拟应用访问其它虚拟包的内容提供器时，`IActivityManagerProxy.GetContentProvider` 先初始化目标进程、取得目标 Binder，再以代理 authority 获取系统 holder；实际进程仍属于宿主 UID。`media` 分支独立转到 `BlackBoxMediaProvider` 并由 `VirtualMediaProviderStub` 转换 URI。文件和媒体提供器的原导出状态、URI 授权规则没有变化。

## 仅供构建负责人执行的最小设备检查

审查代理没有运行以下步骤。只能显式使用 `emulator-5554`，先装本轮 Debug 包，禁止省略设备参数。Release 不支持 `run-as`，以下内部媒体命令只适用于 Debug。

1. 确认真实安装版本，保留前后日志：

   ```powershell
   adb -s emulator-5554 shell dumpsys package com.flynn.launcher
   adb -s emulator-5554 shell am start -n com.flynn.launcher/.MainActivity
   ```

2. 从桌面实际 WebView 的调试控制台读取 `JSON.parse(Android.apps())`，选一个确实已安装且能正常全屏打开的轻量应用；记住其真实包名，不假设模拟器必有某个计算器包。执行 `Android.createClone(包名)`，等待 `Android.listClones()` 包含该包。创建已存在的分身不会重新安装，不能把重复调用此 API 视作广播重注册测试。

3. 必须显式选择沙箱路径，不能用可能转向 ADB 的 `auto` 证明提供器修复：

   ```javascript
   window.onEmbeddedAppState = function (状态) { console.log('窗格状态', 状态); };
   Android.openEmbeddedWithMode('审查冒烟', 实际包名, 40, 100, 600, 400, innerWidth, innerHeight, 'sandbox');
   ```

   期待 `launched`、实际应用首帧及点击响应；在应用内进入第二个页面或弹窗、返回一次。再执行 `Android.setEmbeddedVisible('审查冒烟', false)`、恢复为 `true`，最后 `Android.closeEmbedded('审查冒烟')`，重新打开一次，确认新虚拟进程可初始化。如果 Android 14+ 环境缺少本机 ADB 导致沙箱副屏本身被系统拒绝，记录前置限制，不能把自动降级全屏当作通过。窗口尺寸须落在实际屏幕内。

4. 从外部 shell 检查进程入口的实际平台拒绝：

   ```powershell
   adb -s emulator-5554 shell content call --uri content://com.flynn.launcher.proxy_content_provider_0 --method 审查外部访问
   ```

   shell 应在进入方法前被非导出入口拒绝。无需构造初始化载荷；合法初始化由上一步真实窗格启动覆盖。

5. 用宿主真实 UID 检查媒体提供器内部访问。插入一条唯一测试记录，保存返回的完整 item URI：

   ```powershell
   adb -s emulator-5554 shell run-as com.flynn.launcher content insert --uri content://com.flynn.launcher.blackbox.MediaProvider/external/images/media --bind _display_name:s:审查-边界冒烟.png --bind mime_type:s:image/png --bind relative_path:s:DCIM/BlackBoxGallery/审查/
   ```

   对返回的 item URI 执行同样 `run-as` 下的 `content query`、`content read`、最后 `content delete`。期待普通记录可查询、可取得文件句柄、最终仅删除该测试记录。文件刚插入时为空，`content read` 没有图像字节是正常现象；这里验证 URI 与文件句柄路径。

   部分系统的 `content` 命令固定携带 shell 包归属，即使 `run-as` 也会被平台的调用包校验拒绝；这种情况下记录工具限制，改用已安装图库分身实际保存、打开、删除一张测试图片验证，不能把工具归属错误算作内部提供器回归失败。

6. 再插入唯一名称 `审查-越界冒烟.png`，相对目录使用 `DCIM/BlackBoxGallery/../../../审查逃逸/`。查询返回 item URI 的 `_data`，必须落在虚拟用户的 `DCIM/BlackBoxGallery/` 中。用该 item URI 的 `content update --bind _data:s:/data/data/com.flynn.launcher/files/不应访问`，期待更新 0 条且 `_data` 保持原值。最后按这一条 item URI 删除测试记录。不要使用无 item 限定的 `content delete`。

以上足以覆盖合法虚拟进程启动、跨页窗口、外部入口拒绝和内部媒体路径。完整嵌套广播攻击及接收器计数仍按相邻 `proxy-broadcast/README.md` 的独立测试 APK 方案执行，不能把 shell 无载荷广播等同于完整攻击验证。
