package com.flynn.launcher;

import android.content.Context;
import android.os.SystemClock;
import android.view.MotionEvent;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.security.SecureRandom;

/** 只在触摸工作线程运行；常驻连接避免逐帧启动 input 子进程的延迟。 */
final class LocalTouchClient {
    private Socket socket;
    private DataInputStream in;
    private DataOutputStream out;

    boolean send(Context context, TouchPacket packet) {
        try {
            if (socket == null) {
                // 重连必须从新的 DOWN 开始，绝不能向目标应用投递半段多指手势。
                if (packet.maskedAction() != MotionEvent.ACTION_DOWN) return false;
                connect(context);
            }
            packet.write(out);
            out.flush();
            if (!in.readBoolean()) throw new IOException("目标拒绝了触摸帧");
            return true;
        } catch (Exception error) {
            close();
            android.util.Log.w("FlynnTouch", "多点触控链路异常：" + error.getClass().getSimpleName());
            return false;
        }
    }

    void prepare(Context context) {
        if (socket != null) return;
        try { connect(context); } catch (Exception error) {
            close();
            android.util.Log.w("FlynnTouch", "多点触控连接预热失败：" + error.getClass().getSimpleName());
        }
    }

    private void connect(Context context) throws Exception {
        close();
        int port;
        try (ServerSocket reservation = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            port = reservation.getLocalPort();
        }
        byte[] secret = new byte[32];
        new SecureRandom().nextBytes(secret);
        StringBuilder tokenBuilder = new StringBuilder(64);
        for (byte value : secret) tokenBuilder.append(String.format(java.util.Locale.US, "%02x", value & 0xff));
        String token = tokenBuilder.toString();
        String apk = context.getApplicationInfo().sourceDir;
        String command = "(CLASSPATH=" + quote(apk) + " FLYNN_TOUCH_TOKEN=" + quote(token)
                + " app_process / com.flynn.launcher.MultiTouchShell --serve " + port
                + " >/dev/null 2>&1 </dev/null &)";
        LocalAdbShell.exec(context, command, 4000L);
        long deadline = SystemClock.uptimeMillis() + 3500L;
        Exception last = null;
        while (SystemClock.uptimeMillis() < deadline) {
            Socket candidate = new Socket();
            try {
                candidate.connect(new InetSocketAddress("127.0.0.1", port), 250);
                candidate.setTcpNoDelay(true);
                candidate.setSoTimeout(2000);
                DataInputStream candidateIn = new DataInputStream(candidate.getInputStream());
                DataOutputStream candidateOut = new DataOutputStream(candidate.getOutputStream());
                candidateOut.writeUTF(token);
                candidateOut.flush();
                if (candidateIn.readInt() != TouchPacket.MAGIC) throw new IOException("触摸助手握手失败");
                socket = candidate;
                in = candidateIn;
                out = candidateOut;
                return;
            } catch (Exception error) {
                last = error;
                try { candidate.close(); } catch (IOException ignored) {}
                Thread.sleep(60L);
            }
        }
        throw new IOException("触摸助手连接超时", last);
    }

    private static String quote(String value) {
        return "'" + value.replace("'", "'\\''") + "'";
    }

    void close() {
        Socket old = socket;
        socket = null;
        in = null;
        out = null;
        if (old != null) try { old.close(); } catch (IOException ignored) {}
    }
}
