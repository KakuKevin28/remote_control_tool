using System.Runtime.InteropServices;

namespace PalmHost;

// 平板正在拉画面或发输入时，别让电脑自动黑屏、睡眠：Windows 黑屏后会连带锁屏，
// 一旦锁上助手就抓不到桌面，平板只剩最后一帧。
// SetThreadExecutionState 按线程生效，所以固定一条后台线程维持，并定期续期；
// 停止请求 2 分钟没有动静就归还，平板只是放着时不该一直拦着电脑省电。
internal static class AwakeKeeper
{
    private const long IdleReleaseMs = 120_000;
    private const int TickMs = 15_000;

    private static readonly object Gate = new();
    private static readonly AutoResetEvent Wake = new(false);

    private static Thread? worker;
    private static long lastActivity;
    private static volatile bool running;
    private static bool active;

    internal static bool Active
    {
        get { lock (Gate) return active; }
    }

    internal static void Start()
    {
        lock (Gate)
        {
            if (worker is not null) return;
            running = true;
            worker = new Thread(Loop) { IsBackground = true, Name = "palm-awake" };
            worker.Start();
        }
    }

    // 每个 /screen、/input 请求都调一次；只记时间，真正的 Win32 调用留给后台线程。
    internal static void Touch()
    {
        Interlocked.Exchange(ref lastActivity, Environment.TickCount64);
        if (!Active) Wake.Set();
    }

    internal static void Stop()
    {
        lock (Gate)
        {
            running = false;
            worker = null;
        }

        Wake.Set();
    }

    private static void Loop()
    {
        while (running)
        {
            var idle = Environment.TickCount64 - Interlocked.Read(ref lastActivity);
            Apply(idle < IdleReleaseMs);
            Wake.WaitOne(TickMs);
        }

        Apply(false);
    }

    private static void Apply(bool wanted)
    {
        var flags = wanted
            ? NativeMethods.ES_CONTINUOUS | NativeMethods.ES_SYSTEM_REQUIRED | NativeMethods.ES_DISPLAY_REQUIRED
            : NativeMethods.ES_CONTINUOUS;

        if (NativeMethods.SetThreadExecutionState(flags) == 0)
        {
            Log.Error(new InvalidOperationException(
                $"SetThreadExecutionState(0x{flags:X}) failed, win32 error {Marshal.GetLastWin32Error()}"));
        }

        lock (Gate)
        {
            if (active == wanted) return;
            active = wanted;
        }

        Log.Info(wanted ? "保持唤醒：平板正在使用" : "释放唤醒保持：2 分钟没有画面或输入请求");
    }
}
