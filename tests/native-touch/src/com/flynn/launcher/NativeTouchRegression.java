package com.flynn.launcher;

import android.content.Intent;
import android.os.Parcel;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.util.Arrays;

/** 在真实 Android 运行时验证生产 TouchPacket，不向任何窗口或显示屏注入事件。 */
public final class NativeTouchRegression {
    private static final int DISPLAY = 11;
    private static long baseTime;
    private static int assertions;
    private static int groups;

    private static void check(boolean condition, String message) {
        assertions++;
        if (!condition) throw new AssertionError(message);
    }

    private static void equal(long expected, long actual, String message) {
        check(expected == actual, message + "；预期 " + expected + "，实际 " + actual);
    }

    private static void close(float expected, float actual, String message) {
        check(Math.abs(expected - actual) <= 0.0002f,
                message + "；预期 " + expected + "，实际 " + actual);
    }

    private static void passed(String message) {
        groups++;
        System.out.println("通过：" + message);
    }

    private static MotionEvent event(int action, int[] ids, float[] xs, float[] ys,
                                     long downTime, long eventTime) {
        MotionEvent.PointerProperties[] properties = new MotionEvent.PointerProperties[ids.length];
        MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[ids.length];
        for (int i = 0; i < ids.length; i++) {
            properties[i] = new MotionEvent.PointerProperties();
            properties[i].id = ids[i];
            properties[i].toolType = MotionEvent.TOOL_TYPE_FINGER;
            MotionEvent.PointerCoords coord = new MotionEvent.PointerCoords();
            coord.x = xs[i];
            coord.y = ys[i];
            coord.pressure = 0.7f + 0.1f * i;
            coord.size = 0.2f + 0.1f * i;
            coord.orientation = 0.1f + 0.1f * i;
            coord.touchMajor = 8f + i;
            coord.touchMinor = 4f + i;
            coord.toolMajor = 10f + i;
            coord.toolMinor = 5f + i;
            coord.setAxisValue(MotionEvent.AXIS_TILT, 0.3f + 0.1f * i);
            coords[i] = coord;
        }
        return MotionEvent.obtain(downTime, eventTime, action, ids.length, properties, coords,
                2, 1, 0.5f, 0.25f, 23, MotionEvent.EDGE_LEFT,
                InputDevice.SOURCE_TOUCHSCREEN, MotionEvent.FLAG_WINDOW_IS_OBSCURED);
    }

    private static TouchPacket packet(int action, int[] ids, int tick) {
        return packet(action, ids, tick, baseTime, DISPLAY);
    }

    private static TouchPacket packet(int action, int[] ids, int tick, long downTime, int displayId) {
        float[] xs = new float[ids.length], ys = new float[ids.length];
        for (int i = 0; i < ids.length; i++) {
            xs[i] = 10.25f + 30f * i + tick;
            ys[i] = 20.5f + 15f * i + tick;
        }
        MotionEvent input = event(action, ids, xs, ys, downTime, baseTime + tick);
        try { return TouchPacket.from(input, displayId, 2f, 3f); }
        finally { input.recycle(); }
    }

    private static void coordinateAndMetadata() {
        int action = MotionEvent.ACTION_POINTER_DOWN | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT);
        MotionEvent input = event(action, new int[] {3, 7},
                new float[] {10.25f, 40.5f}, new float[] {20.5f, 35.25f}, baseTime, baseTime + 10L);
        TouchPacket packet;
        try {
            packet = TouchPacket.from(input, DISPLAY, 2f, 3f);
            equal(3, packet.ids[0], "第一指编号保持为 3");
            equal(7, packet.ids[1], "第二指编号保持为 7");
            equal(action, packet.action, "完整动作和指针索引保持不变");
            equal(1, packet.actionIndex(), "第二指按下的索引为 1");
            equal(baseTime, packet.downTime, "按下时间保持不变");
            equal(baseTime + 10L, packet.eventTime, "事件时间保持不变");
            close(20.5f, packet.x(0), "第一指横坐标独立缩放");
            close(61.5f, packet.y(0), "第一指纵坐标独立缩放");
            close(81f, packet.x(1), "第二指横坐标独立缩放");
            close(105.75f, packet.y(1), "第二指纵坐标独立缩放");
            close(1f, packet.xPrecision, "横向精度独立缩放");
            close(0.75f, packet.yPrecision, "纵向精度独立缩放");
            equal(input.getMetaState(), packet.metaState, "修饰键状态保持不变");
            equal(input.getButtonState(), packet.buttonState, "按钮状态保持不变");
            equal(input.getDeviceId(), packet.deviceId, "设备编号保持不变");
            equal(input.getEdgeFlags(), packet.edgeFlags, "边缘标志保持不变");
            equal(input.getFlags(), packet.flags, "事件标志保持不变");
            equal(InputDevice.SOURCE_TOUCHSCREEN, packet.source, "触摸来源为触摸屏");
            input.offsetLocation(1000f, 1000f);
            close(20.5f, packet.x(0), "数据包不引用可变的原始事件");
        } finally {
            input.recycle();
        }
        MotionEvent rebuilt = packet.toMotionEvent(5f, 7f);
        try {
            equal(2, rebuilt.getPointerCount(), "重建事件保留全部手指");
            equal(3, rebuilt.getPointerId(0), "重建事件保留第一指编号");
            equal(7, rebuilt.getPointerId(1), "重建事件保留第二指编号");
            equal(MotionEvent.ACTION_POINTER_DOWN, rebuilt.getActionMasked(), "重建事件保留按下动作");
            equal(1, rebuilt.getActionIndex(), "重建事件保留动作索引");
            equal(baseTime, rebuilt.getDownTime(), "重建事件保留按下时间");
            close(15.5f, rebuilt.getX(0), "第一指减去窗口横向原点");
            close(54.5f, rebuilt.getY(0), "第一指减去窗口纵向原点");
            close(76f, rebuilt.getX(1), "第二指减去相同窗口横向原点");
            close(98.75f, rebuilt.getY(1), "第二指减去相同窗口纵向原点");
            close(0.7f, rebuilt.getPressure(0), "第一指压力保持不变");
            close(0.8f, rebuilt.getPressure(1), "第二指压力保持不变");
            close(0.2f, rebuilt.getSize(0), "触点大小保持不变");
            close(0.1f, rebuilt.getOrientation(0), "触点方向保持不变");
            close(24f, rebuilt.getTouchMajor(0), "触点长轴按较大比例缩放");
            close(8f, rebuilt.getTouchMinor(0), "触点短轴按较小比例缩放");
            close(30f, rebuilt.getToolMajor(0), "工具长轴按较大比例缩放");
            close(10f, rebuilt.getToolMinor(0), "工具短轴按较小比例缩放");
            close(0.3f, rebuilt.getAxisValue(MotionEvent.AXIS_TILT, 0), "倾斜角保持不变");
            equal(MotionEvent.TOOL_TYPE_FINGER, rebuilt.getToolType(1), "工具类型保持不变");
        } finally {
            rebuilt.recycle();
        }
        passed("真实 MotionEvent 的双指坐标、时间、动作索引和元数据");
    }

    private static void completeSequence() {
        TouchPacket down = packet(MotionEvent.ACTION_DOWN, new int[] {3}, 0);
        check(down.follows(null), "新手势可从单指按下开始");
        TouchPacket active = down.afterEvent();
        TouchPacket second = packet(MotionEvent.ACTION_POINTER_DOWN | (1 << 8), new int[] {3, 7}, 10);
        check(second.follows(active), "第二指按下可接续第一指");
        equal(1, second.actionIndex(), "第二指按下索引保持为 1");
        active = second.afterEvent();
        TouchPacket move = packet(MotionEvent.ACTION_MOVE, new int[] {3, 7}, 20);
        check(move.follows(active), "双指移动可接续双指按下");
        active = move.afterEvent();
        TouchPacket primaryUp = packet(MotionEvent.ACTION_POINTER_UP, new int[] {3, 7}, 30);
        check(primaryUp.follows(active), "主指抬起可接续双指移动");
        equal(0, primaryUp.actionIndex(), "主指抬起索引保持为 0");
        equal(2, primaryUp.ids.length, "抬起帧仍包含刚抬起的指针");
        active = primaryUp.afterEvent();
        equal(1, active.ids.length, "抬起后的活动集合移除主指");
        equal(7, active.ids[0], "剩余指针编号保持为 7");
        equal(MotionEvent.ACTION_MOVE, active.maskedAction(), "活动快照不重复抬起动作");
        close(primaryUp.x(1), active.x(0), "剩余指针横坐标不串到主指");
        close(primaryUp.y(1), active.y(0), "剩余指针纵坐标不串到主指");
        TouchPacket singleMove = packet(MotionEvent.ACTION_MOVE, new int[] {7}, 40);
        check(singleMove.follows(active), "余指编号 7 可继续移动");
        TouchPacket up = packet(MotionEvent.ACTION_UP, new int[] {7}, 50);
        check(up.follows(singleMove.afterEvent()), "余指编号 7 可正常抬起");
        check(up.afterEvent() == null, "最后一指抬起后活动集合为空");
        for (TouchPacket frame : new TouchPacket[] {down, second, move, primaryUp, singleMove, up}) {
            equal(baseTime, frame.downTime, "完整手势沿用同一个按下时间");
        }
        TouchPacket secondaryUp = packet(MotionEvent.ACTION_POINTER_UP | (1 << 8), new int[] {3, 7}, 30);
        check(secondaryUp.follows(move.afterEvent()), "也允许先抬第二指");
        equal(3, secondaryUp.afterEvent().ids[0], "先抬第二指时保留编号 3");
        passed("双指完整序列、先抬主指及活动指针集合收缩");
    }

    private static void rejectedSequences() {
        TouchPacket down = packet(MotionEvent.ACTION_DOWN, new int[] {3}, 0);
        TouchPacket two = packet(MotionEvent.ACTION_POINTER_DOWN | (1 << 8), new int[] {3, 7}, 10);
        TouchPacket active = two.afterEvent();
        check(!packet(MotionEvent.ACTION_MOVE, new int[] {3}, 20).follows(null),
                "拒绝没有按下起点的移动");
        check(!packet(MotionEvent.ACTION_MOVE, new int[] {3}, 20).follows(active),
                "拒绝未发抬起动作就丢失一指");
        check(!packet(MotionEvent.ACTION_MOVE, new int[] {3, 9}, 20).follows(active),
                "拒绝移动时替换指针编号");
        check(!packet(MotionEvent.ACTION_POINTER_DOWN, new int[] {3, 7}, 20).follows(down.afterEvent()),
                "拒绝新增指针与动作索引不匹配");
        check(!packet(MotionEvent.ACTION_POINTER_DOWN | (1 << 8), new int[] {3, 7}, 20).follows(active),
                "拒绝按下动作没有新增指针");
        check(!packet(MotionEvent.ACTION_MOVE, new int[] {3, 7}, 20, baseTime + 1L, DISPLAY).follows(active),
                "拒绝手势中途改变按下时间");
        check(!packet(MotionEvent.ACTION_MOVE, new int[] {3, 7}, 20, baseTime, DISPLAY + 1).follows(active),
                "拒绝手势中途切换目标显示屏");
        check(!packet(MotionEvent.ACTION_MOVE, new int[] {3, 7}, 5).follows(active),
                "拒绝事件时间倒退");
        check(!packet(MotionEvent.ACTION_CANCEL, new int[] {3}, 20).follows(active),
                "拒绝取消动作漏掉活动指针");
        passed("断线半段手势、指针串接、错误索引和时间倒退拒绝");
    }

    private static Intent intent(TouchPacket packet) {
        Intent intent = new Intent("com.flynn.launcher.原生触控协议测试");
        packet.putInto(intent);
        return intent;
    }

    private static void samePacket(TouchPacket expected, TouchPacket actual, String label) {
        check(actual != null, label + "成功解析");
        equal(expected.displayId, actual.displayId, label + "显示屏");
        equal(expected.action, actual.action, label + "完整动作");
        equal(expected.downTime, actual.downTime, label + "按下时间");
        equal(expected.eventTime, actual.eventTime, label + "事件时间");
        equal(expected.metaState, actual.metaState, label + "修饰键");
        equal(expected.buttonState, actual.buttonState, label + "按钮状态");
        equal(expected.deviceId, actual.deviceId, label + "设备编号");
        equal(expected.edgeFlags, actual.edgeFlags, label + "边缘标志");
        equal(expected.source, actual.source, label + "来源");
        equal(expected.flags, actual.flags, label + "标志");
        close(expected.xPrecision, actual.xPrecision, label + "横向精度");
        close(expected.yPrecision, actual.yPrecision, label + "纵向精度");
        check(Arrays.equals(expected.ids, actual.ids), label + "全部指针编号");
        check(Arrays.equals(expected.tools, actual.tools), label + "全部工具类型");
        check(Arrays.equals(expected.values, actual.values), label + "全部指针坐标和轴值");
    }

    private static void intentRoundtrip() {
        TouchPacket expected = packet(MotionEvent.ACTION_POINTER_DOWN | (1 << 8), new int[] {3, 7}, 10);
        samePacket(expected, TouchPacket.from(intent(expected)), "普通 Intent 往返：");
        Parcel writer = Parcel.obtain();
        Parcel reader = Parcel.obtain();
        try {
            intent(expected).writeToParcel(writer, 0);
            byte[] encoded = writer.marshall();
            reader.unmarshall(encoded, 0, encoded.length);
            reader.setDataPosition(0);
            Intent transported = Intent.CREATOR.createFromParcel(reader);
            samePacket(expected, TouchPacket.from(transported), "Parcel 后的 Intent 往返：");
        } finally {
            writer.recycle();
            reader.recycle();
        }
        passed("Intent 数组传输及真实 Parcel 序列化往返");
    }

    private static byte[] encode(TouchPacket... packets) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream output = new DataOutputStream(bytes);
        for (TouchPacket packet : packets) packet.write(output);
        output.flush();
        return bytes.toByteArray();
    }

    private static void binaryRoundtrip() throws IOException {
        TouchPacket expected = packet(MotionEvent.ACTION_POINTER_DOWN | (1 << 8), new int[] {3, 7}, 10);
        TouchPacket cancel = expected.afterEvent().cancel();
        DataInputStream input = new DataInputStream(new ByteArrayInputStream(encode(expected, cancel)));
        samePacket(expected, TouchPacket.read(input), "二进制双指帧往返：");
        samePacket(cancel, TouchPacket.read(input), "二进制取消帧往返：");
        equal(0, input.available(), "连续两帧读取后没有错位或残留字节");
        passed("二进制完整帧、连续帧边界及取消帧往返");
    }

    private static void invalidPayloads() throws IOException {
        TouchPacket good = packet(MotionEvent.ACTION_POINTER_DOWN | (1 << 8), new int[] {3, 7}, 10);
        Intent invalid = intent(good);
        invalid.putExtra("pointerIds", new int[] {3, 3});
        check(TouchPacket.from(invalid) == null, "拒绝重复指针编号");
        invalid = intent(good);
        invalid.putExtra("pointerIds", new int[] {3, 32});
        check(TouchPacket.from(invalid) == null, "拒绝越界指针编号");
        invalid = intent(good);
        int[] wrongAction = invalid.getIntArrayExtra("touchInts").clone();
        wrongAction[0] = MotionEvent.ACTION_POINTER_UP | (2 << 8);
        invalid.putExtra("touchInts", wrongAction);
        check(TouchPacket.from(invalid) == null, "拒绝超出指针数量的动作索引");
        invalid = intent(good);
        invalid.putExtra("pointerValues", new float[] {1f});
        check(TouchPacket.from(invalid) == null, "拒绝指针数据长度不匹配");
        invalid = intent(good);
        float[] badValues = invalid.getFloatArrayExtra("pointerValues").clone();
        badValues[0] = Float.NaN;
        invalid.putExtra("pointerValues", badValues);
        check(TouchPacket.from(invalid) == null, "拒绝非有限坐标");
        invalid = intent(good);
        invalid.putExtra("touchPrecision", new float[] {0f, 1f});
        check(TouchPacket.from(invalid) == null, "拒绝无效触摸精度");
        invalid = intent(good);
        invalid.putExtra("touchVersion", 0);
        check(TouchPacket.from(invalid) == null, "拒绝错误 Intent 协议版本");
        byte[] bytes = encode(good);
        bytes[0] ^= 0x01;
        boolean rejected = false;
        try { TouchPacket.read(new DataInputStream(new ByteArrayInputStream(bytes))); }
        catch (IOException expected) { rejected = true; }
        check(rejected, "拒绝错误二进制协议标记");
        bytes = encode(good);
        rejected = false;
        try {
            TouchPacket.read(new DataInputStream(new ByteArrayInputStream(
                    Arrays.copyOf(bytes, bytes.length - 1))));
        } catch (IOException expected) {
            rejected = true;
        }
        check(rejected, "拒绝截断的二进制指针帧");
        passed("非法指针、动作索引、坐标、版本及截断数据拒绝");
    }

    private static void cancellation() {
        TouchPacket active = packet(MotionEvent.ACTION_MOVE, new int[] {3, 7}, 20);
        TouchPacket cancel = active.cancel();
        equal(MotionEvent.ACTION_CANCEL, cancel.maskedAction(), "活动快照生成真正取消动作");
        equal(0, cancel.actionIndex(), "取消动作不保留指针抬起索引");
        equal(baseTime, cancel.downTime, "取消动作沿用原按下时间");
        check(cancel.eventTime >= active.eventTime, "取消时间不会早于最后活动帧");
        check(Arrays.equals(active.ids, cancel.ids), "取消动作保留所有活动指针编号");
        check(Arrays.equals(active.values, cancel.values), "取消使用已映射坐标，避免混入全屏坐标");
        check(cancel.follows(active), "取消动作可接续完整活动集合");
        check(cancel.afterEvent() == null, "取消后活动集合为空");
        TouchPacket primaryUp = packet(MotionEvent.ACTION_POINTER_UP, new int[] {3, 7}, 30);
        TouchPacket remaining = primaryUp.afterEvent();
        TouchPacket remainingCancel = remaining.cancel();
        equal(1, remainingCancel.ids.length, "主指抬起后的取消只保留余指");
        equal(7, remainingCancel.ids[0], "余指取消仍保留编号 7");
        close(primaryUp.x(1), remainingCancel.x(0), "余指取消保留正确横坐标");
        close(primaryUp.y(1), remainingCancel.y(0), "余指取消保留正确纵坐标");
        passed("双指取消、已缩放坐标保留及主指抬起后的余指取消");
    }

    public static void main(String[] args) throws Exception {
        baseTime = Math.max(1L, SystemClock.uptimeMillis() - 1000L);
        coordinateAndMetadata();
        completeSequence();
        rejectedSequences();
        intentRoundtrip();
        binaryRoundtrip();
        invalidPayloads();
        cancellation();
        System.out.println("原生触控协议回归通过：" + groups + " 组，" + assertions + " 项断言");
    }
}
