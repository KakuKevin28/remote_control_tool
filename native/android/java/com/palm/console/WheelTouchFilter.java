package com.palm.console;

import android.app.Activity;
import android.os.SystemClock;
import android.util.Log;
import android.view.InputDevice;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.webkit.WebView;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.function.BooleanSupplier;

/**
 * 华为平板把鼠标滚轮改写成一次约 64dp 的触摸滑动（MouseWheelSynthesizer），
 * Activity 收不到 ACTION_SCROLL，WebView 也没有 DOM wheel。
 *
 * 这个过滤器只在壳 App 的沉浸融合模式下工作：接住鼠标来源的 DOWN/MOVE/UP，
 * 先缓冲，确认是纵向大幅拖动就转成页面已有的 window.palmNativeScroll；
 * 小位移/带按键/横向拖动原样回放给 WebView，避免吞掉真实点击、拖拽和手指触控板。
 */
final class WheelTouchFilter {
    interface Listener {
        void onWheelSteps(int signedSteps, float rawX, float rawY);
    }

    private static final String TAG_TOUCH = "PalmTouch";
    private static final String TAG_WHEEL = "PalmWheel";

    private static final long DOWN_TIMEOUT_MS = 120L;
    private static final int MAX_BUFFER = 60;
    private static final int MAX_STEPS = 6;
    private static final long MOUSE_SCAN_MS = 2000L;

    // 页面约定：palmNativeScroll 正数=向上滚、负数=向下滚。
    // 先假设“滚轮向下”合成的是手指向上滑（totalDy < 0），所以页面方向和 totalDy 同号。
    // 真机日志确认方向相反时，把它改成 -1 再构建即可。
    private static final int WHEEL_TOUCH_SIGN = 1;

    private final Activity activity;
    private final WebView web;
    private final BooleanSupplier active;
    private final Listener listener;
    private final float minScrollPx;
    private final float stepPx;
    private final int[] webLoc = new int[2];

    private final List<MotionEvent> buffered = new ArrayList<>();

    private boolean tracking;
    private boolean passthrough;
    private boolean wheel;
    private float downRawX;
    private float downRawY;
    private long mouseScanAt;
    private boolean mousePresent;
    private int wheelLogCount;
    private int touchLogCount;

    private final Runnable downTimeout = new Runnable() {
        @Override
        public void run() {
            if (!tracking || wheel || passthrough) {
                return;
            }
            // 没有达到滚动阈值：把按住的 down 还给 WebView，后面继续按普通触摸处理。
            log("timeout -> replay " + buffered.size());
            flushBuffered();
            passthrough = true;
        }
    };

    WheelTouchFilter(Activity activity, WebView web, BooleanSupplier active, Listener listener) {
        this.activity = activity;
        this.web = web;
        this.active = active;
        this.listener = listener;
        float density = activity.getResources().getDisplayMetrics().density;
        if (density <= 0f) {
            density = 1f;
        }
        int slop = ViewConfiguration.get(activity).getScaledTouchSlop();
        minScrollPx = Math.max(24f * density, 2f * slop);
        stepPx = 64f * density;
    }

    /**
     * @return true 表示事件已经被消费，Activity 不要再分发给 WebView。
     */
    boolean handle(MotionEvent ev) {
        if (ev == null) {
            return false;
        }
        if (!isActive()) {
            reset();
            return false;
        }
        if (handleAxis(ev)) {
            return true;
        }

        int action = ev.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
            reset();
            if (ev.getPointerCount() != 1 || ev.getButtonState() != 0 || !isMouseDerived(ev)) {
                return false;
            }
            tracking = true;
            downRawX = ev.getRawX();
            downRawY = ev.getRawY();
            remember(ev);
            web.postDelayed(downTimeout, DOWN_TIMEOUT_MS);
            log("down dev=" + ev.getDeviceId() + " src=0x" + Integer.toHexString(ev.getSource())
                    + " tool=" + toolType(ev));
            return true;
        }

        if (!tracking) {
            return false;
        }

        if (ev.getPointerCount() != 1) {
            // 第二根手指出现：这不是滚轮。已缓冲的 down 先补发，后续交给正常触摸。
            if (!wheel) {
                flushBuffered();
                passthrough = true;
            } else {
                reset();
            }
            return false;
        }

        switch (action) {
            case MotionEvent.ACTION_MOVE:
                return onMove(ev);
            case MotionEvent.ACTION_UP:
                return onUp(ev);
            case MotionEvent.ACTION_CANCEL:
                return onCancel(ev);
            default:
                return false;
        }
    }

    void reset() {
        if (web != null) {
            web.removeCallbacks(downTimeout);
        }
        recycleBuffered();
        tracking = false;
        passthrough = false;
        wheel = false;
    }

    private boolean isActive() {
        return active != null && active.getAsBoolean() && web != null;
    }

    private boolean onMove(MotionEvent ev) {
        if (wheel) {
            return true;
        }
        if (passthrough) {
            dispatchToWeb(ev);
            return true;
        }
        if (ev.getButtonState() != 0) {
            // 按下任何鼠标键就不是滚轮手势，立刻把已缓冲的按下还给页面。
            flushBuffered();
            passthrough = true;
            dispatchToWeb(ev);
            return true;
        }
        remember(ev);
        float dy = ev.getRawY() - downRawY;
        float dx = ev.getRawX() - downRawX;
        if (isWheelGesture(dy, dx)) {
            wheel = true;
            web.removeCallbacks(downTimeout);
            recycleBuffered();
            log("move -> wheel dy=" + dy + " dx=" + dx);
            return true;
        }
        if (Math.abs(dx) >= minScrollPx && Math.abs(dx) > 1.2f * Math.abs(dy)) {
            // 横向拖动不是滚轮，交还给页面。
            flushBuffered();
            passthrough = true;
            return true;
        }
        return true;
    }

    private boolean onUp(MotionEvent ev) {
        web.removeCallbacks(downTimeout);
        if (wheel) {
            finishWheel(ev.getRawY() - downRawY);
            reset();
            return true;
        }
        if (passthrough) {
            dispatchToWeb(ev);
            reset();
            return true;
        }
        remember(ev);
        float dy = ev.getRawY() - downRawY;
        float dx = ev.getRawX() - downRawX;
        if (isWheelGesture(dy, dx)) {
            finishWheel(dy);
            reset();
            return true;
        }
        // 位移不够：这是一次点击/长按，把完整 down/move/up 回放给 WebView。
        log("up -> replay click dy=" + dy + " dx=" + dx);
        flushBuffered();
        reset();
        return true;
    }

    private boolean onCancel(MotionEvent ev) {
        web.removeCallbacks(downTimeout);
        if (wheel) {
            reset();
            return true;
        }
        if (passthrough) {
            dispatchToWeb(ev);
            reset();
            return true;
        }
        flushBuffered();
        dispatchToWeb(ev);
        reset();
        return true;
    }

    private boolean isWheelGesture(float dy, float dx) {
        return Math.abs(dy) >= minScrollPx && Math.abs(dy) >= 1.2f * Math.abs(dx);
    }

    private void finishWheel(float totalDy) {
        if (totalDy == 0f || listener == null) {
            return;
        }
        int steps = Math.max(1, Math.min(MAX_STEPS, Math.round(Math.abs(totalDy) / stepPx)));
        int direction = totalDy > 0f ? 1 : -1;
        int signed = direction * WHEEL_TOUCH_SIGN * steps;
        log("wheel steps=" + signed + " totalDy=" + totalDy + " stepPx=" + stepPx);
        listener.onWheelSteps(signed, downRawX, downRawY);
    }

    private boolean handleAxis(MotionEvent ev) {
        float v = ev.getAxisValue(MotionEvent.AXIS_VSCROLL);
        if (v == 0f) {
            return false;
        }
        // 能直接收到轴值就不走触摸手势，立即转发，避免 120ms 延迟。
        int steps = axisSteps(v);
        if (steps != 0 && listener != null) {
            log("axis v=" + v + " steps=" + steps);
            listener.onWheelSteps(steps, ev.getRawX(), ev.getRawY());
        }
        return true;
    }

    private static int axisSteps(float value) {
        if (value > 0f) {
            return Math.max(1, Math.min(MAX_STEPS, Math.round(value)));
        }
        if (value < 0f) {
            return Math.min(-1, Math.max(-MAX_STEPS, Math.round(value)));
        }
        return 0;
    }

    private boolean isMouseDerived(MotionEvent ev) {
        int source = ev.getSource();
        if ((source & InputDevice.SOURCE_MOUSE) == InputDevice.SOURCE_MOUSE
                || (source & InputDevice.SOURCE_MOUSE_RELATIVE) == InputDevice.SOURCE_MOUSE_RELATIVE) {
            return true;
        }
        if (toolType(ev) == MotionEvent.TOOL_TYPE_MOUSE) {
            return true;
        }

        InputDevice device = ev.getDeviceId() >= 0 ? InputDevice.getDevice(ev.getDeviceId()) : null;
        if (device != null) {
            int sources = device.getSources();
            if ((sources & InputDevice.SOURCE_MOUSE) == InputDevice.SOURCE_MOUSE
                    || (sources & InputDevice.SOURCE_MOUSE_RELATIVE) == InputDevice.SOURCE_MOUSE_RELATIVE) {
                return true;
            }
            String name = device.getName();
            if (name != null) {
                String lower = name.toLowerCase(Locale.ROOT);
                if (lower.contains("mouse") || lower.contains("wheel") || lower.contains("virtual")) {
                    return true;
                }
            }
        }

        // 华为合成触摸常见 deviceId=0 或找不到设备；真实触摸屏设备仍然放行。
        if ((source & InputDevice.SOURCE_TOUCHSCREEN) == InputDevice.SOURCE_TOUCHSCREEN) {
            if (device == null || (device.getSources() & InputDevice.SOURCE_TOUCHSCREEN) != InputDevice.SOURCE_TOUCHSCREEN) {
                return hasMouse();
            }
        }
        return false;
    }

    private boolean hasMouse() {
        long now = SystemClock.uptimeMillis();
        if (now - mouseScanAt < MOUSE_SCAN_MS) {
            return mousePresent;
        }
        mouseScanAt = now;
        mousePresent = false;
        for (int id : InputDevice.getDeviceIds()) {
            InputDevice d = InputDevice.getDevice(id);
            if (d == null) {
                continue;
            }
            int sources = d.getSources();
            if ((sources & InputDevice.SOURCE_MOUSE) == InputDevice.SOURCE_MOUSE
                    || (sources & InputDevice.SOURCE_MOUSE_RELATIVE) == InputDevice.SOURCE_MOUSE_RELATIVE) {
                mousePresent = true;
                break;
            }
        }
        return mousePresent;
    }

    private int toolType(MotionEvent ev) {
        return ev.getPointerCount() > 0 ? ev.getToolType(0) : MotionEvent.TOOL_TYPE_UNKNOWN;
    }

    private void remember(MotionEvent ev) {
        if (buffered.size() < MAX_BUFFER) {
            buffered.add(MotionEvent.obtain(ev));
        }
    }

    private void flushBuffered() {
        for (MotionEvent e : buffered) {
            dispatchToWeb(e);
            e.recycle();
        }
        buffered.clear();
    }

    private void recycleBuffered() {
        for (MotionEvent e : buffered) {
            e.recycle();
        }
        buffered.clear();
    }

    private void dispatchToWeb(MotionEvent ev) {
        WebView w = web;
        if (w == null || w.getWidth() <= 0 || w.getHeight() <= 0) {
            return;
        }
        MotionEvent copy = MotionEvent.obtain(ev);
        w.getLocationInWindow(webLoc);
        copy.offsetLocation(-webLoc[0], -webLoc[1]);
        w.dispatchTouchEvent(copy);
        copy.recycle();
    }

    /** 入口诊断：确认华为到底把滚轮改写成了什么事件。 */
    void logRaw(MotionEvent ev, String via) {
        if (touchLogCount++ >= 120) {
            return;
        }
        InputDevice d = ev.getDeviceId() >= 0 ? InputDevice.getDevice(ev.getDeviceId()) : null;
        String name = d == null ? "?" : d.getName();
        Log.i(TAG_TOUCH, "via=" + via
                + " action=" + ev.getActionMasked()
                + " src=0x" + Integer.toHexString(ev.getSource())
                + " tool=" + toolType(ev)
                + " dev=" + ev.getDeviceId() + "(" + name + ")"
                + " btn=" + ev.getButtonState()
                + " raw=" + ev.getRawX() + "," + ev.getRawY()
                + " xy=" + ev.getX() + "," + ev.getY()
                + " v=" + ev.getAxisValue(MotionEvent.AXIS_VSCROLL)
                + " h=" + ev.getAxisValue(MotionEvent.AXIS_HSCROLL)
                + " pres=" + ev.getPressure()
                + " size=" + ev.getSize()
                + " pc=" + ev.getPointerCount()
                + " et=" + ev.getEventTime()
                + " dt=" + ev.getDownTime());
    }

    private void log(String msg) {
        if (wheelLogCount++ < 40) {
            Log.i(TAG_WHEEL, msg);
        }
    }
}
