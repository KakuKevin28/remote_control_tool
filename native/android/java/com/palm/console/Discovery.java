package com.palm.console;

import android.content.Context;
import android.net.DhcpInfo;
import android.net.wifi.WifiManager;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.SocketTimeoutException;
import java.util.LinkedHashSet;
import java.util.Set;

/**
 * 局域网自动发现：向 UDP 8788 广播一句探测，电脑上的后端收到后回包告诉平板自己的地址。
 *
 * 为什么需要它：电脑的局域网 IP 由路由器 DHCP 分配，换网段或续租都会变
 * （就发生过 192.168.1.100 -> 192.168.3.16）。以前地址写死在平板里，IP 一漂就连不上；
 * 现在每次连接前问一句，电脑换到哪个 IP 都能找到。
 */
final class Discovery {
    private static final String TAG = "PalmDiscovery";
    private static final int PORT = 8788;
    private static final String PROBE = "PALM-DISCOVER/1";
    private static final int SOCKET_TIMEOUT_MS = 400;
    private static final long DEADLINE_MS = 1800;

    private Discovery() { }

    /** 返回 "http://ip:port/?app=1"，找不到电脑返回 null。必须在后台线程调用。 */
    static String discover(Context context) {
        DatagramSocket socket = null;
        try {
            socket = new DatagramSocket();
            socket.setBroadcast(true);
            socket.setSoTimeout(SOCKET_TIMEOUT_MS);
            byte[] probe = PROBE.getBytes("UTF-8");
            for (InetAddress target : targets(context)) {
                try {
                    socket.send(new DatagramPacket(probe, probe.length, target, PORT));
                } catch (Exception error) {
                    Log.w(TAG, "send to " + target + " failed: " + error);
                }
            }
            // 电脑上可能同时挂着 VPN 虚拟网卡（回包源地址可能不是局域网 IP），
            // 所以先按“和平板同一个 /24”筛一遍回包里的地址，选不中才用包源地址
            String localPrefix = localPrefix(context);
            byte[] buffer = new byte[1024];
            long deadline = System.currentTimeMillis() + DEADLINE_MS;
            while (System.currentTimeMillis() < deadline) {
                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                try {
                    socket.receive(packet);
                } catch (SocketTimeoutException timeout) {
                    continue;
                }
                String body = new String(packet.getData(), 0, packet.getLength(), "UTF-8");
                String url = parse(body, packet.getAddress().getHostAddress(), localPrefix);
                if (url != null) {
                    Log.i(TAG, "found " + url);
                    return url;
                }
            }
        } catch (Exception error) {
            Log.w(TAG, "discover failed: " + error);
        } finally {
            if (socket != null) {
                socket.close();
            }
        }
        return null;
    }

    /**
     * 广播目标要发两个：255.255.255.255 有的路由器不转发，
     * 本网段的定向广播（由 DHCP 掩码算出）通常一定能到。
     */
    private static Set<InetAddress> targets(Context context) {
        Set<InetAddress> list = new LinkedHashSet<>();
        try {
            list.add(InetAddress.getByName("255.255.255.255"));
        } catch (Exception error) {
            Log.w(TAG, "broadcast address unavailable: " + error);
        }
        try {
            WifiManager wifi = (WifiManager) context.getApplicationContext()
                    .getSystemService(Context.WIFI_SERVICE);
            if (wifi != null) {
                DhcpInfo info = wifi.getDhcpInfo();
                if (info != null && info.ipAddress != 0 && info.netmask != 0) {
                    list.add(address(info.ipAddress | ~info.netmask));
                }
            }
        } catch (Exception error) {
            Log.w(TAG, "dhcp info unavailable: " + error);
        }
        return list;
    }

    /** DHCP 里的地址是网络字节序的 int，按小端还原成 4 字节地址。 */
    private static InetAddress address(int host) throws Exception {
        byte[] bytes = new byte[] {
                (byte) (host & 0xff),
                (byte) ((host >> 8) & 0xff),
                (byte) ((host >> 16) & 0xff),
                (byte) ((host >> 24) & 0xff)
        };
        return InetAddress.getByAddress(bytes);
    }

    /** 本机 Wi-Fi 所在 /24 的前缀，如 "192.168.3."；拿不到返回 null。 */
    private static String localPrefix(Context context) {
        try {
            WifiManager wifi = (WifiManager) context.getApplicationContext()
                    .getSystemService(Context.WIFI_SERVICE);
            if (wifi == null) {
                return null;
            }
            DhcpInfo info = wifi.getDhcpInfo();
            if (info == null || info.ipAddress == 0) {
                return null;
            }
            byte[] bytes = new byte[] {
                    (byte) (info.ipAddress & 0xff),
                    (byte) ((info.ipAddress >> 8) & 0xff),
                    (byte) ((info.ipAddress >> 16) & 0xff),
                    (byte) ((info.ipAddress >> 24) & 0xff)
            };
            return (bytes[0] & 0xff) + "." + (bytes[1] & 0xff) + "." + (bytes[2] & 0xff) + ".";
        } catch (Exception error) {
            return null;
        }
    }

    private static String parse(String body, String from, String localPrefix) {
        try {
            JSONObject json = new JSONObject(body);
            if (!"console".equals(json.optString("palm"))) {
                return null;
            }
            int port = json.optInt("port", 0);
            if (port <= 0) {
                return null;
            }
            String scheme = json.optString("scheme", "http");
            String host = from;
            JSONArray addresses = json.optJSONArray("addresses");
            if (localPrefix != null && addresses != null) {
                for (int i = 0; i < addresses.length(); i++) {
                    String candidate = addresses.optString(i, "");
                    if (candidate.startsWith(localPrefix)) {
                        host = candidate;
                        break;
                    }
                }
            }
            return scheme + "://" + host + ":" + port + "/?app=1";
        } catch (Exception error) {
            return null;
        }
    }
}
