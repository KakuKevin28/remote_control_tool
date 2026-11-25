using System.Diagnostics;
using System.Runtime.InteropServices;

namespace PalmHost;

// 电源动作分两类：锁屏立即生效；关机/重启/睡眠排队等 delaySec 秒，期间可被 cancel 撤销。
internal sealed class PowerManager : IDisposable
{
    private const int DefaultDelaySec = 60;
    private const int MaxDelaySec = 24 * 3600;

    private readonly object gate = new();
    private System.Threading.Timer? timer;
    private PendingPower? pending;

    internal sealed record PendingPower(string Action, long ExecuteAt);

    internal PendingPower? Pending
    {
        get
        {
            lock (gate) return pending;
        }
    }

    internal void Lock()
    {
        // 先撤掉排队中的关机：锁屏后屏幕是黑的，用户来不及取消。
        Cancel();
        if (!NativeMethods.LockWorkStation())
        {
            throw new InvalidOperationException($"LockWorkStation failed, win32 error {Marshal.GetLastWin32Error()}");
        }
    }

    internal PendingPower Schedule(string action, int? delaySec)
    {
        var delay = delaySec ?? DefaultDelaySec;
        if (delay is < 0 or > MaxDelaySec) throw new BadInputException($"delaySec must be 0..{MaxDelaySec}");

        // 同一时刻只允许一个待执行动作；新请求顶掉旧的，状态才不会互相覆盖。
        Cancel();

        var executeAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + delay * 1000L;
        var entry = new PendingPower(action, executeAt);

        if (action is "shutdown" or "restart")
        {
            // 交给系统的 shutdown.exe 计时，这样即使助手进程退出，倒计时也照常生效。
            var flag = action == "shutdown" ? "/s" : "/r";
            var comment = action == "shutdown" ? "掌上控制台：电脑将关机" : "掌上控制台：电脑将重启";
            RunShutdownTool($"{flag} /t {delay} /c \"{comment}\"", requireSuccess: true);
        }

        lock (gate)
        {
            pending = entry;
            // 只用来在到期时清空 pendingPower；睡眠的实际动作在 Fire 里做。
            timer = new System.Threading.Timer(static state => ((PowerManager)state!).Fire(), this, (long)delay * 1000, Timeout.Infinite);
        }

        return entry;
    }

    internal bool Cancel()
    {
        PendingPower? previous;
        lock (gate)
        {
            previous = pending;
            pending = null;
            timer?.Dispose();
            timer = null;
        }

        if (previous is null) return false;

        // 睡眠没有系统级倒计时，撤掉计时器即可；关机/重启还要叫停 shutdown.exe。
        if (previous.Action is "shutdown" or "restart") RunShutdownTool("/a", requireSuccess: false);
        return true;
    }

    private void Fire()
    {
        PendingPower? due;
        lock (gate)
        {
            due = pending;
            pending = null;
            timer?.Dispose();
            timer = null;
        }

        if (due is null || due.Action != "sleep") return;

        try
        {
            if (!NativeMethods.SetSuspendState(false, false, false))
            {
                Log.Error(new InvalidOperationException($"SetSuspendState failed, win32 error {Marshal.GetLastWin32Error()}"));
            }
        }
        catch (Exception error)
        {
            Log.Error(error);
        }
    }

    private static void RunShutdownTool(string arguments, bool requireSuccess)
    {
        using var process = Process.Start(new ProcessStartInfo("shutdown.exe", arguments)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
        }) ?? throw new InvalidOperationException($"failed to start shutdown.exe {arguments}");

        if (!process.WaitForExit(5000)) throw new InvalidOperationException("shutdown.exe did not exit within 5s");

        // 1190 = 已有待执行的关机，1116 = 没有可取消的任务；后者的失败在 cancel 场景下属于正常。
        if (requireSuccess && process.ExitCode != 0)
        {
            throw new InvalidOperationException($"shutdown.exe {arguments} exited with {process.ExitCode}");
        }

        if (!requireSuccess && process.ExitCode is not (0 or 1116))
        {
            Log.Error(new InvalidOperationException($"shutdown.exe {arguments} exited with {process.ExitCode}"));
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            timer?.Dispose();
            timer = null;
            pending = null;
        }
    }
}
