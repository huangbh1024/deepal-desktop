# 项目交接（双仓库）

最后核对：2026-12-03。

## 仓库与版本

| 项目 | 主仓 | 声浪仓 |
| --- | --- | --- |
| 本地目录 | D:/flynn/zhuomian-cheji | D:/flynn/zhuomian-cheji-sound |
| 远端 | gitee.com/flynn5965/flynn-translate | gitee.com/flynn5965/flynn-sound |
| 分支 | master | master |
| 当前版本 | 4.8 / versionCode 18 | 4.9 / versionCode 19 |
| 随包车型 | 20 | 28 |
| 新增专属录音 | 0 组 | 8 组、82 个采样文件 |

## 最新同步边界

以用户 2026-12-03 的最终澄清为准：功能代码允许共享，声浪仓新增的八组录音车型和采样文件不进入主仓。此前“声浪新增功能只能进声浪仓”的限制已被本次明确说明替代。

两仓共享桌面、乐高主题、SR 相机手势、多指输入，以及声浪的 300% 音量、本地导入、采样解码和排序等功能。主仓保留原有 20 个车型、原有录音和合成音源；不将全部录音功能删除。

只在声浪仓保留以下目录及对应 rec-* 车型：amg-gt3、camaro-zl1、dodge-hellcat、ferarri-fxx-k、ferarri-v6、mustang-gt-500、nissan-gtr、spooky-halloweenq。截图中的 local-dodge-hellcat 来自设备外部 flynn-sounds 目录，不写入任一仓库的随包清单。主仓通过 profiles.json 顶层 excludedLocalPacks 精确排除这八组外部包，其他自定义包仍可导入；声浪仓允许全部外部包。代码同步不复制设备外部音频。

主仓原有 nissan-gt-r 与专属 rec-nissan-gtr 是不同的车型和文件目录，不得因名称相近误删原有音源。

app/sound-distribution.json 是各仓库独立的分发配置，不能相互覆盖。tools/verify-sound-distribution.mjs 在资源压缩前校验车型数量、专属车型、音源目录及文件引用；主仓存在专属目录即阻止打包。profiles.json、八组专属目录及 SOUND_ASSETS.md 的相应素材说明属于保留差异。

## 当前共享功能

- custom-sr 的 flynn 分支 342c4ec 乐高主题：场景写实／积木、本车实车／乐高分别全局保存，与日夜主题独立。43 个模型，181 个网格；资产来源和格式见 app/assets/www/sr/lego/SOURCE.md。
- 应用卡片 ADB 和分身均转发完整多指事件，保留指针编号、动作索引、手势时间和所有坐标。ADB 通过带本机鉴权的常驻 app_process 助手，新增入口有 R8 保留规则。
- SR 支持单指旋转、双指缩放、双击和按钮复位；普通和放大卡片均支持，各卡片视角独立。原生、WebGL 和软件后备统一相机语义。
- 分屏落定后按帧恢复原生纹理，避免暖层延迟和错位裁切。原生资源和窗口生命周期按槽位管理。

## 构建与验证

根目录执行 gradlew.bat :app:assembleDebug 或 :app:assembleRelease。Debug 提供 WebView 调试口，Release 使用 R8、无调试口。最终 APK 位于 app/build/outputs/apk/release/，交付副本放 output/。

版本以根 build.gradle 为准，launcher.js、settings.js、stub.js 的浏览器版本展示同步更新。AndroidManifest 不重复声明版本，由 Gradle 合并生成。

签名文件 work/flynn.keystore 与本地 local.properties 已有本机副本；不要把密码或本地敏感配置写进文档、提交信息和聊天。导出器的独立 Unity 项目在忽略目录 work/，不修改参考源仓。

自动回归：node --test tests/*.test.cjs。原生协议测试：powershell -File tests/native-touch/run.ps1 -Serial emulator-5554；必须显式指定设备。音源隔离检查：node tools/verify-sound-distribution.mjs。乐高资产检查：node tools/export-sr-lego.mjs。

## 审查与验证边界

本次全量审查记录放 docs/代码审查-2026-12-03.md。报告区分仍存在、已修复与仅建议项，不能把“已审查”写成“全部缺陷已修复”。真实厂商车况、音频热插拔、导航 HUD 与车机 GPU 仍需目标车机验证。

模拟器仅使用 emulator-5554，禁止将安装、触摸或清理操作自动发往实车。车辆 ADB 保持只读，除非用户对具体操作明确授权；既有卡片导航 force-stop 例外按原会话授权执行。

曾有一次 Debug 覆盖安装后冷启动 ANR，堆栈位于既有 BlackBox 初始化；未确认根因，不宣称已彻底修复。记录在声浪仓 work/touch-preview/。

## 持续协作

继续工作前检查两仓 git status、当前分支和远端状态，保留已有未提交改动。两仓共享功能应保持一致，同时始终校验音源分发配置、原有车型清单和八组录音目录的边界。不要从声浪仓整体覆盖主仓资源树或 profiles.json。
