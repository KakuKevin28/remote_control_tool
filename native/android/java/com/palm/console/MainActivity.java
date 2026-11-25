package com.palm.console;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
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
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;

/**
 * 平板上的独立壳：全屏 WebView 打开掌上控制台网页，隐藏系统栏、常亮、物理返回键交给页面处理。
 * 地址存在 SharedPreferences，打不开电脑时弹框让用户改，不用重新装包。
 */
public class MainActivity extends Activity {
    private static final String PREFS = "palm";
    private static final String KEY_URL = "url";
    private static final String DEFAULT_URL = "http://192.168.1.100:8787/?app=1";

    private WebView web;
    private boolean askUrl;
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
                askUrl = false;
                hideSystemBars();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req != null && req.isForMainFrame()) {
                    showUrlDialog();
                }
            }
        });
        web.setWebChromeClient(new WebChromeClient());
        web.addJavascriptInterface(new PalmBridge(), "PalmNative");
        setContentView(web);
        hideSystemBars();
        web.loadUrl(prefs().getString(KEY_URL, DEFAULT_URL));
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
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

    private void showUrlDialog() {
        if (askUrl || isFinishing()) {
            return;
        }
        askUrl = true;
        final EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        input.setText(prefs().getString(KEY_URL, DEFAULT_URL));
        new AlertDialog.Builder(this)
                .setTitle("连不上电脑")
                .setMessage("填电脑的地址，例如 192.168.1.100:8787")
                .setView(input)
                .setPositiveButton("连接", (d, w) -> {
                    String url = normalize(input.getText().toString());
                    prefs().edit().putString(KEY_URL, url).apply();
                    askUrl = false;
                    web.loadUrl(url);
                })
                .setNegativeButton("取消", (d, w) -> askUrl = false)
                .show();
        hideSystemBars();
    }

    private static String normalize(String raw) {
        String url = raw == null ? "" : raw.trim();
        if (url.isEmpty()) {
            return DEFAULT_URL;
        }
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            url = "http://" + url;
        }
        if (url.indexOf("app=1") < 0) {
            url += (url.indexOf('?') < 0 ? "?" : "&") + "app=1";
        }
        return url;
    }

    /** 页面通过 window.PalmNative 控制原生悬停桥；方法名不会被 D8 混淆。 */
    private final class PalmBridge {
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
        if (web != null) {
            web.onResume();
            // 从后台回来时把界面重新收成纯画面（返回键退过一次全屏的话，这里自动回到沉浸）
            web.evaluateJavascript(
                    "(function(){var c=document.getElementById('view-console');"
                            + "if(c && !c.hidden && window.palmImmersive){window.palmImmersive(true);}return '1';})()",
                    null);
        }
        hideSystemBars();
    }

    @Override
    protected void onPause() {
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
