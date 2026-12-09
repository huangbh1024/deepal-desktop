package com.flynn.launcher;

import android.annotation.SuppressLint;
import android.content.Intent;
import android.os.SystemClock;
import android.view.InputDevice;
import android.view.MotionEvent;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.lang.reflect.Method;

/** 跨进程保留完整指针集合、指针编号和动作索引的触摸帧。 */
final class TouchPacket {
    static final int MAGIC = 0x46545031;
    static final int MAX_POINTERS = 16;
    private static final int STRIDE = 10;
    private static final Method SET_DISPLAY_ID = findDisplaySetter();
    final int displayId, action, metaState, buttonState, deviceId, edgeFlags, source, flags;
    final long downTime, eventTime;
    final float xPrecision, yPrecision;
    final int[] ids, tools;
    // 每指依次保存：横纵坐标、压力、大小、方向、触点长短轴、工具长短轴、倾斜角。
    final float[] values;

    // 副屏兼容入口仅尽力探测；普通进程被系统限制时返回空，不能让多指帧构造失败。
    @SuppressLint("BlockedPrivateApi")
    private static Method findDisplaySetter() {
        try {
            Method method = android.view.InputEvent.class.getDeclaredMethod("setDisplayId", int.class);
            method.setAccessible(true);
            return method;
        } catch (Exception ignored) {
            return null;
        }
    }

    private TouchPacket(int displayId, int action, long downTime, long eventTime,
                        int metaState, int buttonState, int deviceId, int edgeFlags,
                        int source, int flags, float xPrecision, float yPrecision,
                        int[] ids, int[] tools, float[] values) {
        this.displayId = displayId;
        this.action = action;
        this.downTime = downTime;
        this.eventTime = eventTime;
        this.metaState = metaState;
        this.buttonState = buttonState;
        this.deviceId = deviceId;
        this.edgeFlags = edgeFlags;
        this.source = source;
        this.flags = flags;
        this.xPrecision = xPrecision;
        this.yPrecision = yPrecision;
        this.ids = ids;
        this.tools = tools;
        this.values = values;
        validate();
    }

    static TouchPacket from(MotionEvent event, int displayId, float sx, float sy) {
        int count = event.getPointerCount();
        int[] ids = new int[count], tools = new int[count];
        float[] values = new float[count * STRIDE];
        for (int i = 0; i < count; i++) {
            ids[i] = event.getPointerId(i);
            tools[i] = event.getToolType(i);
            int b = i * STRIDE;
            values[b] = event.getX(i) * sx;
            values[b + 1] = event.getY(i) * sy;
            values[b + 2] = event.getPressure(i);
            values[b + 3] = event.getSize(i);
            values[b + 4] = event.getOrientation(i);
            values[b + 5] = event.getTouchMajor(i) * Math.max(sx, sy);
            values[b + 6] = event.getTouchMinor(i) * Math.min(sx, sy);
            values[b + 7] = event.getToolMajor(i) * Math.max(sx, sy);
            values[b + 8] = event.getToolMinor(i) * Math.min(sx, sy);
            values[b + 9] = event.getAxisValue(MotionEvent.AXIS_TILT, i);
        }
        return new TouchPacket(displayId, event.getAction(), event.getDownTime(), event.getEventTime(),
                event.getMetaState(), event.getButtonState(), event.getDeviceId(), event.getEdgeFlags(),
                InputDevice.SOURCE_TOUCHSCREEN, event.getFlags(),
                event.getXPrecision() * sx, event.getYPrecision() * sy, ids, tools, values);
    }

    int maskedAction() {
        return action & MotionEvent.ACTION_MASK;
    }

    int actionIndex() {
        return (action & MotionEvent.ACTION_POINTER_INDEX_MASK) >> MotionEvent.ACTION_POINTER_INDEX_SHIFT;
    }

    float x(int index) { return values[index * STRIDE]; }
    float y(int index) { return values[index * STRIDE + 1]; }

    private void validate() {
        int count = ids == null ? 0 : ids.length;
        if (displayId < 0 || count < 1 || count > MAX_POINTERS || tools == null
                || tools.length != count || values == null || values.length != count * STRIDE
                || downTime < 0 || eventTime < downTime) {
            throw new IllegalArgumentException("触摸帧字段无效");
        }
        int seen = 0;
        for (int i = 0; i < count; i++) {
            if (ids[i] < 0 || ids[i] > 31 || (seen & (1 << ids[i])) != 0) {
                throw new IllegalArgumentException("触摸指针编号无效");
            }
            seen |= 1 << ids[i];
            if (tools[i] < MotionEvent.TOOL_TYPE_UNKNOWN || tools[i] > MotionEvent.TOOL_TYPE_ERASER) {
                throw new IllegalArgumentException("触摸工具类型无效");
            }
        }
        for (float value : values) {
            if (Float.isNaN(value) || Float.isInfinite(value)) {
                throw new IllegalArgumentException("触摸坐标无效");
            }
        }
        if (Float.isNaN(xPrecision) || Float.isInfinite(xPrecision) || xPrecision <= 0
                || Float.isNaN(yPrecision) || Float.isInfinite(yPrecision) || yPrecision <= 0) {
            throw new IllegalArgumentException("触摸精度无效");
        }
        int masked = maskedAction();
        if (masked != MotionEvent.ACTION_DOWN && masked != MotionEvent.ACTION_UP
                && masked != MotionEvent.ACTION_MOVE && masked != MotionEvent.ACTION_CANCEL
                && masked != MotionEvent.ACTION_POINTER_DOWN && masked != MotionEvent.ACTION_POINTER_UP) {
            throw new IllegalArgumentException("触摸动作无效");
        }
        if (actionIndex() >= count || ((masked == MotionEvent.ACTION_DOWN || masked == MotionEvent.ACTION_UP)
                && count != 1) || ((masked == MotionEvent.ACTION_POINTER_DOWN || masked == MotionEvent.ACTION_POINTER_UP)
                && count < 2)) {
            throw new IllegalArgumentException("触摸动作索引无效");
        }
    }

    /** 校验手势边界，拒绝把重连后的半段手势拼到另一段手势上。 */
    boolean follows(TouchPacket previous) {
        int masked = maskedAction();
        if (masked == MotionEvent.ACTION_DOWN) return ids.length == 1;
        if (previous == null || displayId != previous.displayId || downTime != previous.downTime
                || eventTime < previous.eventTime) return false;
        if (masked == MotionEvent.ACTION_CANCEL) {
            return ids.length == previous.ids.length && sameIds(previous, -1, -1);
        }
        if (masked == MotionEvent.ACTION_POINTER_DOWN) {
            return ids.length == previous.ids.length + 1 && sameIds(previous, actionIndex(), -1);
        }
        return ids.length == previous.ids.length && sameIds(previous, -1, -1);
    }

    private boolean sameIds(TouchPacket other, int skipThis, int skipOther) {
        for (int i = 0; i < ids.length; i++) {
            if (i == skipThis) continue;
            boolean found = false;
            for (int j = 0; j < other.ids.length; j++) {
                if (j != skipOther && ids[i] == other.ids[j]) { found = true; break; }
            }
            if (!found) return false;
        }
        return true;
    }

    TouchPacket cancel() {
        return new TouchPacket(displayId, MotionEvent.ACTION_CANCEL, downTime,
                Math.max(eventTime, SystemClock.uptimeMillis()), metaState, buttonState, deviceId,
                edgeFlags, source, flags, xPrecision, yPrecision, ids, tools, values);
    }

    /** POINTER_UP 帧包含刚抬起的指针；其后的活动集合必须去掉该指针。 */
    TouchPacket afterEvent() {
        int masked = maskedAction();
        if (masked == MotionEvent.ACTION_UP || masked == MotionEvent.ACTION_CANCEL) return null;
        if (masked != MotionEvent.ACTION_POINTER_UP) return this;
        int count = ids.length - 1, skip = actionIndex();
        int[] nextIds = new int[count], nextTools = new int[count];
        float[] nextValues = new float[count * STRIDE];
        for (int i = 0, j = 0; i < ids.length; i++) {
            if (i == skip) continue;
            nextIds[j] = ids[i];
            nextTools[j] = tools[i];
            System.arraycopy(values, i * STRIDE, nextValues, j * STRIDE, STRIDE);
            j++;
        }
        return new TouchPacket(displayId, MotionEvent.ACTION_MOVE, downTime, eventTime,
                metaState, buttonState, deviceId, edgeFlags, source, flags,
                xPrecision, yPrecision, nextIds, nextTools, nextValues);
    }

    MotionEvent toMotionEvent(float offsetX, float offsetY) {
        MotionEvent.PointerProperties[] properties = new MotionEvent.PointerProperties[ids.length];
        MotionEvent.PointerCoords[] coords = new MotionEvent.PointerCoords[ids.length];
        for (int i = 0; i < ids.length; i++) {
            properties[i] = new MotionEvent.PointerProperties();
            properties[i].id = ids[i];
            properties[i].toolType = tools[i];
            MotionEvent.PointerCoords c = new MotionEvent.PointerCoords();
            int b = i * STRIDE;
            c.x = values[b] - offsetX;
            c.y = values[b + 1] - offsetY;
            c.pressure = values[b + 2];
            c.size = values[b + 3];
            c.orientation = values[b + 4];
            c.touchMajor = values[b + 5];
            c.touchMinor = values[b + 6];
            c.toolMajor = values[b + 7];
            c.toolMinor = values[b + 8];
            c.setAxisValue(MotionEvent.AXIS_TILT, values[b + 9]);
            coords[i] = c;
        }
        MotionEvent event = MotionEvent.obtain(downTime, eventTime, action, ids.length, properties, coords,
                metaState, buttonState, xPrecision, yPrecision, deviceId, edgeFlags, source, flags);
        if (SET_DISPLAY_ID != null) {
            try { SET_DISPLAY_ID.invoke(event, displayId); } catch (Exception ignored) {}
        }
        return event;
    }

    void putInto(Intent intent) {
        intent.putExtra("displayId", displayId);
        intent.putExtra("touchVersion", MAGIC);
        intent.putExtra("touchInts", new int[] { action, metaState, buttonState, deviceId, edgeFlags, source, flags });
        intent.putExtra("touchTimes", new long[] { downTime, eventTime });
        intent.putExtra("touchPrecision", new float[] { xPrecision, yPrecision });
        intent.putExtra("pointerIds", ids);
        intent.putExtra("pointerTools", tools);
        intent.putExtra("pointerValues", values);
    }

    static TouchPacket from(Intent intent) {
        if (intent.getIntExtra("touchVersion", 0) != MAGIC) return null;
        int[] ints = intent.getIntArrayExtra("touchInts");
        long[] times = intent.getLongArrayExtra("touchTimes");
        float[] precision = intent.getFloatArrayExtra("touchPrecision");
        if (ints == null || ints.length != 7 || times == null || times.length != 2
                || precision == null || precision.length != 2) return null;
        try {
            return new TouchPacket(intent.getIntExtra("displayId", -1), ints[0], times[0], times[1],
                    ints[1], ints[2], ints[3], ints[4], ints[5], ints[6], precision[0], precision[1],
                    intent.getIntArrayExtra("pointerIds"), intent.getIntArrayExtra("pointerTools"),
                    intent.getFloatArrayExtra("pointerValues"));
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }

    void write(DataOutputStream out) throws IOException {
        out.writeInt(MAGIC);
        out.writeInt(displayId);
        out.writeInt(action);
        out.writeLong(downTime);
        out.writeLong(eventTime);
        out.writeInt(metaState);
        out.writeInt(buttonState);
        out.writeInt(deviceId);
        out.writeInt(edgeFlags);
        out.writeInt(source);
        out.writeInt(flags);
        out.writeFloat(xPrecision);
        out.writeFloat(yPrecision);
        out.writeInt(ids.length);
        for (int i = 0; i < ids.length; i++) {
            out.writeInt(ids[i]);
            out.writeInt(tools[i]);
            for (int j = 0; j < STRIDE; j++) out.writeFloat(values[i * STRIDE + j]);
        }
    }

    static TouchPacket read(DataInputStream in) throws IOException {
        if (in.readInt() != MAGIC) throw new IOException("触摸协议版本不匹配");
        int displayId = in.readInt(), action = in.readInt();
        long downTime = in.readLong(), eventTime = in.readLong();
        int metaState = in.readInt(), buttonState = in.readInt(), deviceId = in.readInt();
        int edgeFlags = in.readInt(), source = in.readInt(), flags = in.readInt();
        float xp = in.readFloat(), yp = in.readFloat();
        int count = in.readInt();
        if (count < 1 || count > MAX_POINTERS) throw new IOException("触摸指针数量无效");
        int[] ids = new int[count], tools = new int[count];
        float[] values = new float[count * STRIDE];
        for (int i = 0; i < count; i++) {
            ids[i] = in.readInt();
            tools[i] = in.readInt();
            for (int j = 0; j < STRIDE; j++) values[i * STRIDE + j] = in.readFloat();
        }
        try {
            return new TouchPacket(displayId, action, downTime, eventTime, metaState, buttonState,
                    deviceId, edgeFlags, source, flags, xp, yp, ids, tools, values);
        } catch (IllegalArgumentException error) {
            throw new IOException("触摸帧校验失败", error);
        }
    }
}
