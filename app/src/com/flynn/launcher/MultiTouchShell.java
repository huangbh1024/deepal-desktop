package com.flynn.launcher;

import android.os.Process;
import android.view.InputEvent;
import android.view.MotionEvent;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;

/** 由本机 ADB 以 shell 身份启动，仅向本机鉴权连接提供完整多指注入。 */
public final class MultiTouchShell {
    private final Object inputManager;
    private final Method inject;
    private final Method setDisplayId;
    private final Map<Integer, TouchPacket> active = new HashMap<Integer, TouchPacket>();

    private MultiTouchShell() throws Exception {
        Object manager;
        Method injection;
        try {
            // Android 14 的 InputManager 依赖 ActivityThread，独立 app_process 直接调用会空指针。
            Class<?> global = Class.forName("android.hardware.input.InputManagerGlobal");
            manager = global.getDeclaredMethod("getInstance").invoke(null);
            injection = global.getMethod("injectInputEvent", InputEvent.class, int.class);
        } catch (ClassNotFoundException oldVersion) {
            Class<?> legacy = Class.forName("android.hardware.input.InputManager");
            manager = legacy.getDeclaredMethod("getInstance").invoke(null);
            injection = legacy.getMethod("injectInputEvent", InputEvent.class, int.class);
        }
        inputManager = manager;
        inject = injection;
        setDisplayId = InputEvent.class.getMethod("setDisplayId", int.class);
    }

    private boolean inject(TouchPacket packet) throws Exception {
        MotionEvent event = packet.toMotionEvent(0, 0);
        try {
            setDisplayId.invoke(event, packet.displayId);
            Object result = inject.invoke(inputManager, event, 0);
            return Boolean.TRUE.equals(result);
        } finally {
            event.recycle();
        }
    }

    private void cancel(int displayId) {
        TouchPacket previous = active.remove(displayId);
        if (previous == null) return;
        try { inject(previous.cancel()); } catch (Exception ignored) {}
    }

    private boolean accept(TouchPacket packet) throws Exception {
        if (packet.maskedAction() == MotionEvent.ACTION_DOWN) cancel(packet.displayId);
        TouchPacket previous = active.get(packet.displayId);
        if (!packet.follows(previous)) {
            cancel(packet.displayId);
            return false;
        }
        if (!inject(packet)) {
            cancel(packet.displayId);
            return false;
        }
        TouchPacket next = packet.afterEvent();
        if (next == null) active.remove(packet.displayId); else active.put(packet.displayId, next);
        return true;
    }

    private void serve(int port, String token) throws Exception {
        byte[] expected = token.getBytes(StandardCharsets.UTF_8);
        try (ServerSocket listener = new ServerSocket(port, 1, InetAddress.getByName("127.0.0.1"))) {
            listener.setSoTimeout(30000);
            long deadline = android.os.SystemClock.uptimeMillis() + 30000L;
            while (android.os.SystemClock.uptimeMillis() < deadline) {
                boolean authenticated = false;
                try (Socket socket = listener.accept()) {
                    socket.setTcpNoDelay(true);
                    socket.setSoTimeout(3000);
                    DataInputStream in = new DataInputStream(socket.getInputStream());
                    DataOutputStream out = new DataOutputStream(socket.getOutputStream());
                    byte[] supplied = in.readUTF().getBytes(StandardCharsets.UTF_8);
                    if (!MessageDigest.isEqual(expected, supplied)) continue;
                    authenticated = true;
                    out.writeInt(TouchPacket.MAGIC);
                    out.flush();
                    socket.setSoTimeout(0);
                    try {
                        while (true) {
                            TouchPacket packet = TouchPacket.read(in);
                            boolean accepted = accept(packet);
                            out.writeBoolean(accepted);
                            out.flush();
                        }
                    } finally {
                        // EOF、宿主退出、链路异常都必须终止已按下的所有手指。
                        for (Integer displayId : new java.util.ArrayList<Integer>(active.keySet())) cancel(displayId);
                    }
                } catch (java.io.EOFException closed) {
                    if (authenticated) return;
                } catch (java.net.SocketTimeoutException timeout) {
                    // 未鉴权连接不能长期占据唯一监听端口。
                } catch (IOException disconnected) {
                    if (!active.isEmpty()) {
                        for (Integer displayId : new java.util.ArrayList<Integer>(active.keySet())) cancel(displayId);
                    }
                    if (authenticated) return;
                }
            }
        }
    }

    public static void main(String[] args) {
        if (Process.myUid() != 2000 && Process.myUid() != 0) return;
        if (args.length != 2 || !"--serve".equals(args[0])) return;
        String token = System.getenv("FLYNN_TOUCH_TOKEN");
        if (token == null || !token.matches("[0-9a-f]{64}")) return;
        try {
            int port = Integer.parseInt(args[1]);
            if (port < 1024 || port > 65535) return;
            new MultiTouchShell().serve(port, token);
        } catch (Exception ignored) {
            // 调用方根据握手与逐帧回执报告故障，避免输出鉴权或启动参数。
        }
    }
}
