package com.palm.console;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.hardware.input.InputManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.text.InputType;
import android.util.Log;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.PointerIcon;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 平板上的独立壳：全屏 WebView 打开掌上控制台网页，隐藏系统栏、常亮、物理返回键交给页面处理。
 * 家里优先使用局域网地址，异地连接走已配置的 Tailscale 地址。
 */
public class MainActivity extends Activity {
    private static final String PREFS = "palm";
    private static final String KEY_URL = "url";
    private static final String KEY_REMOTE_URL = "remote_url";
    private static final String KEY_HOME_WIFI = "home_wifi";
    // 永久地址：Tailscale 的 MagicDNS 名。局域网 IP 会跟着 DHCP 换，这个名字不会。
    // 页面会通过 PalmNative.rememberStable() 把服务端算出来的名字写进来。
    private static final String KEY_STABLE = "stable_url";
    // 不再写死 IP：电脑的局域网地址由 DHCP 分配，换网段就会变（就发生过 192.168.1.100 -> 192.168.3.16）。
    // 空串表示“还没地址”，连接前先自动发现，发现不到再让用户手填。
    private static final String DEFAULT_URL = "";
    // 新装的 App 还没有从服务端学到名字时的兜底，正常情况会被 rememberStable() 覆盖。
    private static final String DEFAULT_STABLE = "https://laptop-6a5or7vj.tail926619.ts.net/";
    private static final int HOME_WIFI_PERMISSION = 1;

    private WebView web;
    private AlertDialog connectionDialog;
    private boolean connectionErrorDialog;
    private final Handler routeHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService lanProbe = Executors.newSingleThreadExecutor();
    private ConnectivityManager connectivity;
    private InputManager inputManager;
    private final InputManager.InputDeviceListener keyboardDevices = new InputManager.InputDeviceListener() {
        @Override public void onInputDeviceAdded(int id) { notifyPhysicalKeyboard(); }
        @Override public void onInputDeviceRemoved(int id) { notifyPhysicalKeyboard(); }
        @Override public void onInputDeviceChanged(int id) { notifyPhysicalKeyboard(); }
    };
    private boolean resumed;
    private boolean pageFailed;
    private String requestedUrl;
    private int routeVersion;
    // 记住哪个地址已经试过自动发现，避免同一个失败地址来回重试
    private String discoveryTriedFor;
    // 永久地址这一级也只需试一次，避免"局域网失败→永久地址失败→再回局域网"的死循环
    private String stableTriedFor;
    private final Runnable checkRoute = () -> chooseConnection(false);
    private final ConnectivityManager.NetworkCallback wifiChanges = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) { scheduleConnection(); }
        @Override public void onLost(Network network) { scheduleConnection(); }
    };
    private final ConnectivityManager.NetworkCallback defaultNetworkChanges = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network network) { scheduleConnection(); }
        @Override public void onLost(Network network) { scheduleConnection(); }
    };
    // 平板系统把蓝牙鼠标的“不按键移动”拦在 WebView 外面（见 README），
    // 壳在这里先接住 ACTION_HOVER_MOVE，再归一化交给页面。
    private volatile boolean hoverForward;
    private boolean hoverPending;
    private long hoverLastAt;
    private float hoverX;
    private float hoverY;
    private int hoverLogCount;
    private int scrollLogCount;
    private PointerIcon hiddenPointer;
    private WheelTouchFilter wheelFilter;

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // Debugging the embedded page is only reachable over adb (chrome://inspect),
        // which is how the web UI gets inspected on the tablet.
        WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(Color.BLACK);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        wheelFilter = new WheelTouchFilter(this, web, () -> hoverForward, this::forwardWheel);
        logDevices();
        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                // 重载/跳转时页面状态全没了，原生侧必须同步收回悬停和透明指针
                hoverForward = false;
                hoverPending = false;
                if (wheelFilter != null) {
                    wheelFilter.reset();
                }
                if (web != null) {
                    web.removeCallbacks(hoverSend);
                    applyCursorHidden(false);
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                // 加载成功说明地址有效，下次再失败时允许重新发现
                discoveryTriedFor = null;
                hideSystemBars();
                notifyPhysicalKeyboard();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req != null && req.isForMainFrame() &&
                        ConnectionRoutes.sameOrigin(requestedUrl, req.getUrl().toString())) {
                    pageFailed = true;
                    scheduleConnection();
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient());
        // 页面里的安装包链接是附件下载，WebView 内核自己下不了；转给系统浏览器，
        // 下载完成后由系统安装器接管（不用存储权限，也不必让 App 持有安装包）。
        web.setDownloadListener(new DownloadListener() {
            @Override public void onDownloadStart(String url, String userAgent, String disposition,
                                                  String mimeType, long contentLength) {
                openInBrowser(url);
            }
        });
        web.addJavascriptInterface(new PalmBridge(), "PalmNative");
        setContentView(web);
        inputManager = getSystemService(InputManager.class);
        if (inputManager != null) {
            inputManager.registerInputDeviceListener(keyboardDevices, routeHandler);
        }
        hideSystemBars();
        connectivity = getSystemService(ConnectivityManager.class);
        if (connectivity != null) {
            connectivity.registerNetworkCallback(new NetworkRequest.Builder()
                    .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                    .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
                    .build(), wifiChanges);
            connectivity.registerDefaultNetworkCallback(defaultNetworkChanges);
        }
    }

    /** 下载交给系统浏览器：WebView 只负责渲染页面，装 App 得走系统的下载和安装流程。 */
    private void openInBrowser(String url) {
        if (url == null || url.isEmpty() || isFinishing()) {
            return;
        }
        try {
            Intent view = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            view.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(view);
        } catch (Throwable error) {
            Log.w("PalmDev", "no activity for download: " + url, error);
            Toast.makeText(this, "没有可用的浏览器，请用平板浏览器打开 " + url, Toast.LENGTH_LONG).show();
        }
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    private static boolean hasExternalKeyboard() {
        for (int id : InputDevice.getDeviceIds()) {
            InputDevice device = InputDevice.getDevice(id);
            if (device != null && !device.isVirtual()
                    && (Build.VERSION.SDK_INT < 29 || device.isExternal())
                    && device.supportsSource(InputDevice.SOURCE_KEYBOARD)
                    && device.getKeyboardType() == InputDevice.KEYBOARD_TYPE_ALPHABETIC) {
                return true;
            }
        }
        return false;
    }

    private void notifyPhysicalKeyboard() {
        if (resumed && web != null) {
            web.evaluateJavascript("window.palmPhysicalKeyboardChanged&&window.palmPhysicalKeyboardChanged("
                    + hasExternalKeyboard() + ")", null);
        }
    }

    /** 启动时把输入设备打出来，用来判断华为合成触摸用的是哪个 deviceId。 */
    private void logDevices() {
        try {
            for (int id : InputDevice.getDeviceIds()) {
                InputDevice d = InputDevice.getDevice(id);
                if (d == null) { continue; }
                Log.i("PalmDev", "id=" + id + " name=" + d.getName()
                        + " src=0x" + Integer.toHexString(d.getSources()));
            }
        } catch (Throwable t) {
            Log.w("PalmDev", "enumerate failed: " + t);
        }
    }

    private void scheduleConnection() {
        routeHandler.removeCallbacks(checkRoute);
        routeHandler.postDelayed(checkRoute, 600);
    }

    /**
     * 选一个地址去连。顺序固定为：异地地址（不在家时）→ 局域网探测（在家时最快）→ 永久地址兜底。
     * 永久地址是 Tailscale 的 MagicDNS 名，跟着这台电脑走而不是跟着 IP 走，
     * 所以电脑换网段、重装系统都不再需要改平板上的设置。
     */
    private void chooseConnection(boolean force) {
        if (!resumed || web == null || (connectionDialog != null && !connectionErrorDialog)) {
            return;
        }
        int version = ++routeVersion;
        // 每次重新选路（换 Wi-Fi、回到前台）都重新给降级链机会
        stableTriedFor = null;
        discoveryTriedFor = null;
        SharedPreferences settings = prefs();
        String lan = settings.getString(KEY_URL, DEFAULT_URL);
        String remote = settings.getString(KEY_REMOTE_URL, "");
        String stable = settings.getString(KEY_STABLE, DEFAULT_STABLE);
        if (!remote.isEmpty() && !ConnectionRoutes.isHomeWifi(ConnectionRoutes.currentWifi(this),
                settings.getString(KEY_HOME_WIFI, ""))) {
            loadConnection(remote, force);
            return;
        }
        String fallback = stable.isEmpty() ? remote : stable;
        if (lan.isEmpty()) {
            // 还没地址：先问一句局域网里谁在跑掌上控制台，找不到就用永久地址
            autoDiscover(version, fallback);
            return;
        }
        final String homeFallback = fallback;
        lanProbe.execute(() -> {
            boolean available = ConnectionRoutes.lanAvailable(lan);
            routeHandler.post(() -> {
                if (version == routeVersion && resumed && (connectionDialog == null || connectionErrorDialog)) {
                    loadConnection(available || homeFallback.isEmpty() ? lan : homeFallback, force);
                }
            });
        });
    }

    /**
     * 在局域网里问一句“电脑在哪”：找到就存下地址并直连，找不到再退回异地地址或让用户手填。
     * 这样电脑换了 IP 也不用改平板上的设置。
     */
    private void autoDiscover(int version, String fallback) {
        lanProbe.execute(() -> {
            String found = Discovery.discover(this);
            routeHandler.post(() -> {
                if (version != routeVersion || !resumed || web == null) {
                    return;
                }
                if (found != null) {
                    prefs().edit().putString(KEY_URL, found).apply();
                    discoveryTriedFor = found;
                    loadConnection(found, true);
                    return;
                }
                if (!fallback.isEmpty()) {
                    loadConnection(fallback, true);
                    return;
                }
                showConnectionDialog(true);
            });
        });
    }

    private void loadConnection(String url, boolean force) {
        if (web == null) {
            return;
        }
        if (!force && url.equals(requestedUrl)) {
            if (pageFailed) {
                // 连不上就逐级降级：先换永久地址（最可靠，不依赖局域网广播），
                // 再自动发现局域网里的新地址，最后才让用户手填。每级只试一次。
                String stable = prefs().getString(KEY_STABLE, DEFAULT_STABLE);
                if (!stable.isEmpty() && !stable.equals(url) && !stable.equals(stableTriedFor)) {
                    stableTriedFor = stable;
                    loadConnection(stable, true);
                    return;
                }
                if (!url.equals(discoveryTriedFor)) {
                    discoveryTriedFor = url;
                    autoDiscover(routeVersion, "");
                    return;
                }
                showConnectionDialog(true);
            }
            return;
        }
        if (connectionErrorDialog && connectionDialog != null) {
            connectionDialog.dismiss();
        }
        requestedUrl = url;
        pageFailed = false;
        web.stopLoading();
        web.loadUrl(url);
    }

    private EditText addAddress(LinearLayout form, String label, String url, String hint) {
        TextView name = new TextView(this);
        name.setText(label);
        form.addView(name);
        EditText address = new EditText(this);
        address.setSingleLine(true);
        address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(url.replaceFirst("[?&]app=1$", ""));
        address.setHint(hint);
        form.addView(address);
        return address;
    }

    private void showConnectionDialog(boolean failed) {
        if (connectionDialog != null || isFinishing()) {
            return;
        }
        SharedPreferences settings = prefs();
        LinearLayout form = new LinearLayout(this);
        form.setOrientation(LinearLayout.VERTICAL);
        int inset = Math.round(24 * getResources().getDisplayMetrics().density);
        form.setPadding(inset, 0, inset, 0);
        EditText lan = addAddress(form, "局域网地址", settings.getString(KEY_URL, DEFAULT_URL),
                "只在本机局域网内有效；点“自动发现”或手填 192.168.x.x:8787");
        // 永久地址已经内置在 App 里了，这里直接预填，用户点一次"连接"就记下来；
        // 以后电脑换网段也只是局域网那一栏失效，这一栏不用动。
        String savedRemote = settings.getString(KEY_REMOTE_URL, "");
        String stable = settings.getString(KEY_STABLE, DEFAULT_STABLE);
        EditText remote = addAddress(form, "永久地址（异地）",
                savedRemote.isEmpty() ? stable : savedRemote,
                "https://电脑名.网络名.ts.net — 这个不用改，局域网连不上时自动用它");
        CheckBox home = new CheckBox(this);
        home.setText("将当前 Wi-Fi 设为家里网络");
        home.setChecked(settings.getString(KEY_HOME_WIFI, "").isEmpty());
        form.addView(home);
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle(failed ? "连不上电脑" : "连接地址")
                .setView(form)
                .setPositiveButton("连接", null)
                .setNegativeButton("取消", null)
                .setNeutralButton("自动发现", null)
                .create();
        connectionDialog = dialog;
        connectionErrorDialog = failed;
        dialog.setOnDismissListener(ignored -> {
            if (connectionDialog == dialog) {
                connectionDialog = null;
                connectionErrorDialog = false;
            }
            hideSystemBars();
        });
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(ignored -> {
            // 手动触发一次发现：换了 Wi-Fi 或电脑换了 IP 时不用自己查地址
            dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setEnabled(false);
            lanProbe.execute(() -> {
                String found = Discovery.discover(this);
                routeHandler.post(() -> {
                    if (connectionDialog != dialog) {
                        return;
                    }
                    dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setEnabled(true);
                    if (found != null) {
                        lan.setText(found.replaceFirst("[?&]app=1$", ""));
                        Toast.makeText(this, "已找到电脑:" + found, Toast.LENGTH_SHORT).show();
                    } else {
                        Toast.makeText(this,
                                "没发现电脑。确认平板和电脑连的是同一个 Wi-Fi，且电脑上的掌上控制台正在运行。",
                                Toast.LENGTH_LONG).show();
                    }
                });
            });
        });
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(ignored -> {
            String lanUrl = readAddress(lan, false);
            String remoteUrl = readAddress(remote, true);
            if (lanUrl == null || remoteUrl == null) {
                return;
            }
            settings.edit().putString(KEY_URL, lanUrl.isEmpty() ? DEFAULT_URL : lanUrl)
                    .putString(KEY_REMOTE_URL, remoteUrl).apply();
            closeConnectionDialog();
            if (!remoteUrl.isEmpty() && home.isChecked()) {
                if (!ConnectionRoutes.canReadWifi(this)) {
                    requestPermissions(new String[] {
                            Manifest.permission.ACCESS_COARSE_LOCATION,
                            Manifest.permission.ACCESS_FINE_LOCATION
                    }, HOME_WIFI_PERMISSION);
                    return;
                }
                rememberHomeWifi();
            }
            chooseConnection(true);
        });
        hideSystemBars();
    }

    private void closeConnectionDialog() {
        AlertDialog dialog = connectionDialog;
        connectionDialog = null;
        connectionErrorDialog = false;
        if (dialog != null) {
            dialog.dismiss();
        }
    }

    private static String readAddress(EditText field, boolean remote) {
        try {
            return ConnectionRoutes.normalize(field.getText().toString(), remote);
        } catch (IllegalArgumentException error) {
            field.setError(remote ? "请输入 Tailscale 的 HTTPS 地址" : "请输入电脑地址");
            return null;
        }
    }

    private void rememberHomeWifi() {
        String current = ConnectionRoutes.currentWifi(this);
        if (current.isEmpty()) {
            Toast.makeText(this, "要识别家里的 Wi-Fi，请连接后开启定位，再保存一次。", Toast.LENGTH_LONG).show();
            return;
        }
        prefs().edit().putString(KEY_HOME_WIFI, current).apply();
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == HOME_WIFI_PERMISSION) {
            rememberHomeWifi();
            chooseConnection(true);
        }
    }

    /** 页面通过 window.PalmNative 控制原生悬停桥；方法名不会被 D8 混淆。 */
    private final class PalmBridge {
        @JavascriptInterface
        public boolean hasPhysicalKeyboard() {
            return hasExternalKeyboard();
        }

        /**
         * 页面把服务端算出的永久地址交给原生保存。这样即使以后换了电脑、
         * 换了 Tailscale 网络，App 也不用重新手填地址。
         */
        @JavascriptInterface
        public void rememberStable(String url) {
            if (url == null) {
                return;
            }
            final String value = url.trim();
            if (!value.startsWith("http://") && !value.startsWith("https://")) {
                return;
            }
            prefs().edit().putString(KEY_STABLE, value).apply();
        }

        @JavascriptInterface
        public void showConnections() {
            routeHandler.post(() -> showConnectionDialog(false));
        }

        @JavascriptInterface
        public void setHoverMode(final boolean on) {
            hoverForward = on;
            if (web == null) { return; }
            web.post(() -> {
                web.removeCallbacks(hoverSend);
                hoverPending = false;
                if (on) {
                    hoverLastAt = 0;
                } else {
                    applyCursorHidden(false);
                    if (wheelFilter != null) {
                        wheelFilter.reset();
                    }
                }
            });
        }

        @JavascriptInterface
        public void setCursorHidden(final boolean hidden) {
            if (web == null) { return; }
            web.post(() -> applyCursorHidden(hidden));
        }
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (wheelFilter != null) {
            wheelFilter.logRaw(ev, "touch");
            if (wheelFilter.handle(ev)) {
                return true;
            }
        }
        return super.dispatchTouchEvent(ev);
    }

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent ev) {
        if (wheelFilter != null) {
            wheelFilter.logRaw(ev, "generic");
            if (wheelFilter.handle(ev)) {
                return true;
            }
        }
        int motionAction = ev.getActionMasked();
        float motionV = ev.getAxisValue(MotionEvent.AXIS_VSCROLL);
        float motionH = ev.getAxisValue(MotionEvent.AXIS_HSCROLL);
        // 诊断滚轮：先确认事件有没有到 Activity，以及 ROM 给的是什么 source/action。
        if (motionAction == MotionEvent.ACTION_SCROLL || motionV != 0f || motionH != 0f) {
            Log.i("PalmMotion", "action=" + motionAction + " src=0x" + Integer.toHexString(ev.getSource())
                    + " v=" + motionV + " h=" + motionH + " raw=" + ev.getRawX() + "," + ev.getRawY());
        }
        boolean mouseSource = (ev.getSource() & InputDevice.SOURCE_MOUSE) == InputDevice.SOURCE_MOUSE
                || (ev.getSource() & InputDevice.SOURCE_MOUSE_RELATIVE) == InputDevice.SOURCE_MOUSE_RELATIVE;
        if (hoverForward && web != null && mouseSource) {
            int action = motionAction;
            if (action == MotionEvent.ACTION_SCROLL) {
                // WebView 在部分 ROM 上不把鼠标滚轮派发成 DOM wheel；这里读原始轴值兜底。
                float v = ev.getAxisValue(MotionEvent.AXIS_VSCROLL);
                float h = ev.getAxisValue(MotionEvent.AXIS_HSCROLL);
                if (v != 0f) {
                    forwardScroll(v, h, ev.getRawX(), ev.getRawY());
                }
            } else if (action == MotionEvent.ACTION_HOVER_ENTER || action == MotionEvent.ACTION_HOVER_MOVE) {
                int[] loc = new int[2];
                web.getLocationOnScreen(loc);
                int w = web.getWidth();
                int h = web.getHeight();
                if (w > 0 && h > 0) {
                    float nx = (ev.getRawX() - loc[0]) / w;
                    float ny = (ev.getRawY() - loc[1]) / h;
                    queueHover(clamp01(nx), clamp01(ny));
                    return true;
                }
            } else if (action == MotionEvent.ACTION_HOVER_EXIT) {
                // 出窗口就让页面恢复箭头，别让用户在外面临时操作时找不到指针
                queueHover(-1f, -1f);
                return true;
            }
        }
        return super.dispatchGenericMotionEvent(ev);
    }

    // 页面侧的 window.palmNativeScroll 会按时间戳和 DOM wheel 去重。
    private void forwardScroll(float v, float h, float rawX, float rawY) {
        WebView w = web;
        if (w == null || w.getWidth() <= 0 || w.getHeight() <= 0) { return; }
        int[] loc = new int[2];
        w.getLocationOnScreen(loc);
        float nx = clamp01((rawX - loc[0]) / w.getWidth());
        float ny = clamp01((rawY - loc[1]) / w.getHeight());
        int dy = scrollSteps(v);
        if (dy == 0) { return; }
        if (scrollLogCount++ < 20) {
            Log.i("PalmScroll", "dy=" + dy + " v=" + v + " h=" + h + " at " + nx + "," + ny);
        }
        final int sdy = dy;
        final float snx = nx;
        final float sny = ny;
        w.postDelayed(() -> {
            if (!hoverForward || web == null) { return; }
            web.evaluateJavascript("window.palmNativeScroll&&window.palmNativeScroll(" + sdy + "," + snx + "," + sny + ")", null);
        }, 120);
    }

    private void forwardWheel(int signedSteps, float rawX, float rawY) {
        WebView w = web;
        if (w == null || w.getWidth() <= 0 || w.getHeight() <= 0) { return; }
        int steps = Math.max(-6, Math.min(6, signedSteps));
        if (steps == 0) { return; }
        int[] loc = new int[2];
        w.getLocationOnScreen(loc);
        float nx = clamp01((rawX - loc[0]) / w.getWidth());
        float ny = clamp01((rawY - loc[1]) / w.getHeight());
        Log.i("PalmWheel", "forward steps=" + steps + " at " + nx + "," + ny);
        w.evaluateJavascript("window.palmNativeScroll&&window.palmNativeScroll("
                + steps + "," + nx + "," + ny + ")", null);
    }

    private static int scrollSteps(float value) {
        if (value > 0f) { return Math.max(1, Math.min(6, Math.round(value))); }
        if (value < 0f) { return Math.min(-1, Math.max(-6, Math.round(value))); }
        return 0;
    }

    private static float clamp01(float v) {
        return v < 0f ? 0f : (v > 1f ? 1f : v);
    }

    private void queueHover(float x, float y) {
        hoverX = x;
        hoverY = y;
        if (hoverPending) { return; }
        long now = SystemClock.uptimeMillis();
        long delay = hoverLastAt == 0 ? 0 : Math.max(0, 16 - (now - hoverLastAt));
        hoverPending = true;
        web.postDelayed(hoverSend, delay);
    }

    private final Runnable hoverSend = new Runnable() {
        @Override
        public void run() {
            hoverPending = false;
            hoverLastAt = SystemClock.uptimeMillis();
            WebView w = web;
            if (!hoverForward || w == null) { return; }
            w.evaluateJavascript("window.palmHover&&window.palmHover(" + hoverX + "," + hoverY + ")", null);
            if (hoverLogCount++ % 60 == 0) {
                Log.i("PalmHover", "hover #" + hoverLogCount + " at " + hoverX + "," + hoverY);
            }
        }
    };

    private void applyCursorHidden(boolean hidden) {
        if (web == null) { return; }
        if (hidden) {
            if (hiddenPointer == null) {
                Bitmap blank = Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
                hiddenPointer = PointerIcon.create(blank, 0, 0);
            }
            web.setPointerIcon(hiddenPointer);
        } else {
            web.setPointerIcon(null);
        }
    }

    private void hideSystemBars() {
        View decor = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= 30) {
            getWindow().setDecorFitsSystemWindows(false);
            WindowInsetsController c = getWindow().getInsetsController();
            if (c != null) {
                c.hide(WindowInsets.Type.systemBars());
                c.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            }
        } else {
            decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                    | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_FULLSCREEN);
        }
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) {
            hideSystemBars();
        }
    }

    /** 返回键先让页面退出全屏；页面说它没在全屏时把 App 收到后台，不直接杀进程。 */
    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.palmBack && window.palmBack()) ? '1' : '0'", value -> {
            if (value == null || !value.contains("1")) {
                moveTaskToBack(true);
            }
        });
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        if (web != null) {
            web.onResume();
            notifyPhysicalKeyboard();
            // 从后台回来时把界面重新收成纯画面（返回键退过一次全屏的话，这里自动回到沉浸）
            web.evaluateJavascript(
                    "(function(){var c=document.getElementById('view-console');"
                            + "if(c && !c.hidden && window.palmImmersive){window.palmImmersive(true);}return '1';})()",
                    null);
        }
        scheduleConnection();
        hideSystemBars();
    }

    @Override
    protected void onPause() {
        resumed = false;
        routeVersion++;
        routeHandler.removeCallbacks(checkRoute);
        hoverForward = false;
        hoverPending = false;
        if (wheelFilter != null) {
            wheelFilter.reset();
        }
        if (web != null) {
            web.removeCallbacks(hoverSend);
            applyCursorHidden(false);
            web.onPause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (inputManager != null) {
            inputManager.unregisterInputDeviceListener(keyboardDevices);
        }
        if (connectivity != null) {
            connectivity.unregisterNetworkCallback(wifiChanges);
            connectivity.unregisterNetworkCallback(defaultNetworkChanges);
        }
        routeHandler.removeCallbacksAndMessages(null);
        lanProbe.shutdownNow();
        closeConnectionDialog();
        if (wheelFilter != null) {
            wheelFilter.reset();
        }
        if (web != null) {
            web.removeCallbacks(hoverSend);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
