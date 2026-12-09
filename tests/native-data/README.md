# 原生数据与订阅回归

```powershell
python tests/native-data/run.py
```

脚本编译当前生产的 `VehicleBridge`、`LyricLookup` 和 `J` 完整源码。Android Context、CarService、时钟和网络只在依赖边界替换为受控桩；JSON 使用实际 `org.json` 库，不重新实现协议或业务判断。

JDK 从 `JAVA_HOME` 或 PATH 查找；JSON 库从 `GRADLE_USER_HOME`（默认 `~/.gradle`）的现有缓存查找，也可用 `--json-jar /路径/json.jar` 指定。测试不会调用 Gradle、联网、ADB 或操作设备，临时编译产物自动清理。

覆盖：

- CarPropertyValue 的可用状态、缺失/过期/未来时间戳、非有限速度、读取异常、便捷 getter 默认零；同时保留有效零速、标准车型与 C518 原单位。
- 停车零速例外仍需新鲜链路和快照：断连、缓存超时、缺失或未来的属性时间戳不能把旧 P 挡零速标为实时有效，真正静止且新鲜的快照继续显示零速。
- - - - - - - - - 在真实生产歌词缓存查询中验证前奏、首句预读边界、末句和封面。
- 
这些测试验证自研处理逻辑；真实车速属性权限、厂商 VHAL 和模拟器网络端到端仍由整体验收覆盖。
