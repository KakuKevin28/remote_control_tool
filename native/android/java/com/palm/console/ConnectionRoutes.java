package com.palm.console;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.net.wifi.WifiInfo;
import android.net.wifi.WifiManager;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

import org.json.JSONException;
import org.json.JSONObject;

final class ConnectionRoutes {
    private ConnectionRoutes() {}

    static boolean canReadWifi(Context context) {
        return context.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    static String currentWifi(Context context) {
        if (!canReadWifi(context)) {
            return "";
        }
        WifiManager manager = context.getApplicationContext().getSystemService(WifiManager.class);
        WifiInfo info = manager == null ? null : manager.getConnectionInfo();
        String ssid = info == null ? null : info.getSSID();
        if (ssid == null || WifiManager.UNKNOWN_SSID.equals(ssid) || info.getNetworkId() < 0) {
            return "";
        }
        // 系统保存的网络 ID 能区分外面碰巧同名的 Wi-Fi，也允许家里的不同接入点。
        return info.getNetworkId() + ":" + ssid;
    }

    static boolean isHomeWifi(String current, String home) {
        return !home.isEmpty() && home.equals(current);
    }

    static String normalize(String raw, boolean remote) {
        String value = raw.trim();
        if (value.isEmpty()) {
            return "";
        }
        if (!value.contains("://")) {
            value = (remote ? "https://" : "http://") + value;
        }
        URI address = URI.create(value);
        String scheme = address.getScheme();
        String host = address.getHost();
        if (host == null || address.getUserInfo() != null || address.getFragment() != null ||
                (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme))) {
            throw new IllegalArgumentException();
        }
        if (remote && (!"https".equalsIgnoreCase(scheme) ||
                !host.toLowerCase(Locale.ROOT).endsWith(".ts.net"))) {
            throw new IllegalArgumentException();
        }
        Uri uri = Uri.parse(value);
        String shell = uri.getQueryParameter("app");
        if (shell == null) {
            return uri.buildUpon().appendQueryParameter("app", "1").build().toString();
        }
        if (!"1".equals(shell)) {
            throw new IllegalArgumentException();
        }
        return uri.toString();
    }

    static boolean sameOrigin(String requested, String loaded) {
        if (requested == null || loaded == null) {
            return false;
        }
        Uri first = Uri.parse(requested);
        Uri second = Uri.parse(loaded);
        return first.getScheme() != null && first.getHost() != null &&
                first.getScheme().equalsIgnoreCase(second.getScheme()) &&
                first.getHost().equalsIgnoreCase(second.getHost()) && port(first) == port(second);
    }

    private static int port(Uri uri) {
        if (uri.getPort() != -1) {
            return uri.getPort();
        }
        return "https".equalsIgnoreCase(uri.getScheme()) ? 443 : 80;
    }

    static boolean lanAvailable(String address) {
        HttpURLConnection connection = null;
        try {
            URL probe = new URL(new URL(address), "/healthz");
            connection = (HttpURLConnection) probe.openConnection(java.net.Proxy.NO_PROXY);
            connection.setInstanceFollowRedirects(false);
            connection.setUseCaches(false);
            connection.setConnectTimeout(850);
            connection.setReadTimeout(850);
            if (connection.getResponseCode() != 200) {
                return false;
            }
            try (InputStream body = connection.getInputStream()) {
                ByteArrayOutputStream bytes = new ByteArrayOutputStream(64);
                byte[] block = new byte[64];
                while (bytes.size() < 256) {
                    int count = body.read(block);
                    if (count == -1) {
                        String result = new String(bytes.toByteArray(), StandardCharsets.UTF_8);
                        return new JSONObject(result).optBoolean("ok", false);
                    }
                    bytes.write(block, 0, count);
                }
            }
        } catch (IOException | JSONException ignored) {
            // 在家里地址也可能暂时离线，此时由调用者试异地地址。
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
        return false;
    }
}
