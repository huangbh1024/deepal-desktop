import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;

import java.util.ArrayList;
import java.util.List;

import top.niunaijun.blackbox.BlackBoxCore;
import top.niunaijun.blackbox.core.system.am.BActivityManagerService;
import top.niunaijun.blackbox.core.system.am.BroadcastManager;
import top.niunaijun.blackbox.core.system.pm.BPackage;
import top.niunaijun.blackbox.core.system.pm.BPackageManagerService;
import top.niunaijun.blackbox.entity.am.PendingResultData;
import top.niunaijun.blackbox.proxy.ProxyBroadcastReceiver;
import top.niunaijun.blackbox.proxy.record.ProxyBroadcastRecord;

/** 编译真实生产注册器、接收器与载荷类；只用桩模拟 Android 的权限投递边界。 */
public final class ProxySecurityHarness {
    private static final int HOST_UID = 10001;
    private static int assertions;

    private static void check(boolean condition, String message) {
        assertions++;
        if (!condition) throw new AssertionError(message);
    }

    private static final class Registration {
        final BroadcastReceiver receiver;
        final String permission;

        Registration(BroadcastReceiver receiver, String permission) {
            this.receiver = receiver;
            this.permission = permission;
        }
    }

    private static final class HostContext extends Context {
        final List<Registration> registrations = new ArrayList<>();
        final String declaredPermission;
        boolean lookupFails;
        BroadcastManager manager;

        HostContext(String permission) { declaredPermission = permission; }

        @Override public String getPackageName() { return "com.flynn.launcher"; }

        @Override public PackageManager getPackageManager() {
            return new PackageManager() {
                @Override public ActivityInfo getReceiverInfo(ComponentName component, int flags)
                        throws NameNotFoundException {
                    check("com.flynn.launcher".equals(component.packageName), "查询真实宿主包名");
                    check(ProxyBroadcastReceiver.class.getName().equals(component.className),
                            "查询生产代理入口，不能读取其他接收器权限");
                    if (lookupFails) throw new NameNotFoundException();
                    ActivityInfo info = new ActivityInfo();
                    info.permission = declaredPermission;
                    return info;
                }
            };
        }

        private Intent remember(BroadcastReceiver receiver, String permission) {
            registrations.add(new Registration(receiver, permission));
            return null;
        }

        @Override public Intent registerReceiver(BroadcastReceiver r, IntentFilter f, String p, Handler h) {
            return remember(r, p);
        }
        @Override public Intent registerReceiver(BroadcastReceiver r, IntentFilter f, String p, Handler h, int flags) {
            return remember(r, p);
        }
        @Override public Intent registerReceiver(BroadcastReceiver r, IntentFilter f) { return remember(r, null); }
        @Override public Intent registerReceiver(BroadcastReceiver r, IntentFilter f, int flags) { return remember(r, null); }
        @Override public void unregisterReceiver(BroadcastReceiver receiver) {
            check(registrations.removeIf(registration -> registration.receiver == receiver),
                    "注销的接收器必须仍在平台注册");
        }

        boolean deliver(Registration registration, int senderUid, boolean hasSignaturePermission, Intent intent) {
            // 模拟平台入口权限检查；同 UID/系统身份及持签名权限的调用可到达生产接收器。
            if (senderUid != HOST_UID && senderUid != 0 && senderUid != 1000
                    && registration.permission != null && !hasSignaturePermission) return false;
            registration.receiver.onReceive(this, intent);
            return true;
        }
    }

    private static HostContext register(int sdk, String permission, boolean failLookup) {
        Build.VERSION.SDK_INT = sdk;
        HostContext context = new HostContext(permission);
        context.lookupFails = failLookup;
        BlackBoxCore.context = context;
        BPackageManagerService packages = new BPackageManagerService();
        BPackage.Activity receiver = new BPackage.Activity();
        receiver.intents.add(new BPackage.ActivityIntentInfo());
        packages.settings.pkg.receivers.add(receiver);
        BroadcastManager manager = new BroadcastManager(new BActivityManagerService(), packages);
        context.manager = manager;
        manager.startup();
        return context;
    }

    private static void protectedFlow(int sdk, String permission) {
        HostContext context = register(sdk, permission, false);
        check(context.registrations.size() == 1, "动态入口正常注册");
        Registration dynamic = context.registrations.get(0);
        check(permission.equals(dynamic.permission), "动态入口必须继承真实清单的签名权限");
        // 显式静态入口由真实 XML 测试确认此权限；用同一生产接收器继续验证载荷流。
        Registration manifest = new Registration(new ProxyBroadcastReceiver(), permission);
        Intent target = new Intent();
        Intent wrapped = new Intent();
        ProxyBroadcastRecord.saveStub(wrapped, target, 7);
        for (Registration entry : new Registration[] {dynamic, manifest}) {
            int before = BlackBoxCore.manager.scheduled;
            check(!context.deliver(entry, 2000, false, wrapped), "拒绝 shell 伪造嵌套载荷");
            check(!context.deliver(entry, 12001, false, wrapped), "拒绝无签名外部应用伪造嵌套载荷");
            check(BlackBoxCore.manager.scheduled == before, "未授权载荷不能到达虚拟调度");
            check(context.deliver(entry, HOST_UID, false, wrapped), "保留同宿主真实 UID 的分身广播");
            check(context.deliver(entry, 1000, false, wrapped), "保留系统身份回调");
            check(context.deliver(entry, 12002, true, wrapped), "保留获同签名权限的可信发送者");
            check(BlackBoxCore.manager.scheduled == before + 3, "可信广播继续进入真实生产接收器");
            check(BlackBoxCore.manager.target == target && BlackBoxCore.manager.user == 7,
                    "真实 ProxyBroadcastRecord 保留目标 Intent 与虚拟用户");
        }
    }

    private static void registrationLifecycle(String permission) {
        HostContext context = register(35, permission, false);
        for (int update = 0; update < 5; update++) {
            context.manager.onPackageInstalled("com.flynn.securityprobe", update % 2);
            check(context.registrations.size() == 1, "重复安装或新增虚拟用户不能遗留旧动态入口");
            check(permission.equals(context.registrations.get(0).permission), "重注册仍继承签名权限");
        }
        context.manager.onPackageUninstalled("com.flynn.securityprobe", false, 1);
        check(context.registrations.size() == 1, "仍有其它用户安装时保留动态入口");
        context.manager.onPackageUninstalled("com.flynn.securityprobe", true, 0);
        check(context.registrations.isEmpty(), "最终卸载必须注销全部动态入口");
    }

    @SuppressWarnings("unchecked")
    private static void pendingLifecycle(String permission) throws Exception {
        HostContext context = register(35, permission, false);
        java.lang.reflect.Field pendingField = BroadcastManager.class.getDeclaredField("mReceiversData");
        pendingField.setAccessible(true);
        java.util.Map<String, PendingResultData> pending =
                (java.util.Map<String, PendingResultData>) pendingField.get(context.manager);
        java.lang.reflect.Field handlerField = BroadcastManager.class.getDeclaredField("mHandler");
        handlerField.setAccessible(true);
        Handler handler = (Handler) handlerField.get(context.manager);
        PendingResultData completed = new PendingResultData(new BroadcastReceiver.PendingResult());
        BroadcastReceiver.PendingResult timeoutResult = new BroadcastReceiver.PendingResult();
        PendingResultData timedOut = new PendingResultData(timeoutResult);
        context.manager.sendBroadcast(completed);
        context.manager.sendBroadcast(timedOut);
        check(pending.size() == 2 && handler.messages.size() == 2, "两条广播独立保留超时保护");
        context.manager.finishBroadcast(completed);
        check(!pending.containsKey(completed.mBToken) && pending.size() == 1,
                "广播正常完成后必须释放载荷和待完成记录");
        context.manager.finishBroadcast(completed);
        context.manager.finishBroadcast(new PendingResultData(new BroadcastReceiver.PendingResult()));
        check(handler.messages.size() == 1 && handler.messages.get(0).obj == timedOut,
                "重复或未知完成回调不能取消其它广播的超时保护");
        handler.dispatchTimeouts();
        check(timeoutResult.finishes == 1 && pending.isEmpty(), "超时完成后必须释放载荷且仅结束一次");
        handler.handleMessage(android.os.Message.obtain(handler, BroadcastManager.MSG_TIME_OUT, timedOut));
        check(timeoutResult.finishes == 1, "迟到超时消息不能重复结束已完成广播");
    }

    public static void main(String[] args) throws Exception {
        String permission = args[0];
        check(permission.endsWith(".permission.INTERNAL"), "测试权限来自宿主真实清单");
        protectedFlow(35, permission);
        protectedFlow(26, permission);
        protectedFlow(25, permission);
        HostContext unspecified = register(35, null, false);
        check(unspecified.registrations.size() == 1 && unspecified.registrations.get(0).permission == null,
                "通用库宿主未声明权限时保留原契约");
        HostContext failed = register(35, permission, true);
        check(failed.registrations.isEmpty(), "权限查询失败时不得降级创建无保护入口");
        registrationLifecycle(permission);
        pendingLifecycle(permission);
        System.out.println("代理广播生产调用链回归通过：" + assertions + " 项断言");
    }
}
