using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace PalmHost;

internal sealed class PowerManager : IDisposable
{
    private const int DefaultDelaySec = 60;
    private const int MaxDelaySec = 24 * 3600;
    private const int NoShutdownInProgress = 1116;
    private const int ShutdownToolTimeoutMs = 5000;

    private readonly object gate = new();
    private readonly string statePath;
    private readonly Func<string, int> runShutdown;
    private System.Threading.Timer? timer;
    private PendingPower? pending;

    internal sealed record PendingPower(string Action, long ExecuteAt);

    internal PowerManager(string statePath, Func<string, int>? runShutdown = null)
    {
        this.statePath = statePath;
        this.runShutdown = runShutdown ?? RunShutdownTool;
        try
        {
            var entry = JsonSerializer.Deserialize<PendingPower>(File.ReadAllText(statePath));
            var remaining = entry?.ExecuteAt - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if (entry is { Action: "shutdown" or "restart" } && remaining is > 0 and <= MaxDelaySec * 1000L + ShutdownToolTimeoutMs)
            {
                lock (gate) Track(entry, remaining.Value);
            }
            else
            {
                DeleteSavedState();
            }
        }
        catch (FileNotFoundException) { }
        catch (DirectoryNotFoundException) { }
        catch (Exception error) { Log.Error(error); }
    }

    internal PendingPower? Pending
    {
        get
        {
            lock (gate) return pending;
        }
    }

    internal void Lock()
    {
        lock (gate)
        {
            // 锁屏前撤销倒计时，避免屏幕锁住后用户来不及取消。
            Cancel();
            if (!NativeMethods.LockWorkStation())
            {
                throw new InvalidOperationException($"LockWorkStation failed, win32 error {Marshal.GetLastWin32Error()}");
            }
        }
    }

    internal PendingPower Schedule(string action, int? delaySec)
    {
        var delay = delaySec ?? DefaultDelaySec;
        if (delay is < 0 or > MaxDelaySec) throw new BadInputException($"delaySec must be 0..{MaxDelaySec}");

        lock (gate)
        {
            Cancel();
            var delayMs = delay * 1000L;
            var entry = new PendingPower(action, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + delayMs);
            if (action is "shutdown" or "restart")
            {
                // Windows 的倒计时会跨过助手重启，请求发给 Windows 前先记下取消所需的状态。
                var provisional = entry with { ExecuteAt = entry.ExecuteAt + ShutdownToolTimeoutMs };
                SaveState(provisional);
                Track(provisional, delayMs + ShutdownToolTimeoutMs);

                var flag = action == "shutdown" ? "/s" : "/r";
                var comment = action == "shutdown" ? "掌上控制台：电脑将关机" : "掌上控制台：电脑将重启";
                var exitCode = runShutdown($"{flag} /t {delay} /c \"{comment}\"");
                if (exitCode != 0)
                {
                    ClearPending();
                    throw new InvalidOperationException($"shutdown.exe could not schedule {action}: {exitCode}");
                }

                entry = entry with { ExecuteAt = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + delayMs };
                try { SaveState(entry); }
                catch (Exception error) { Log.Error(error); }
            }

            Track(entry, delayMs);
            return entry;
        }
    }

    internal bool Cancel()
    {
        lock (gate)
        {
            if (pending is null) return false;

            if (pending.Action is "shutdown" or "restart")
            {
                var exitCode = runShutdown("/a");
                if (exitCode is not (0 or NoShutdownInProgress))
                {
                    // Windows 未确认取消，保留记录及重试机会。
                    throw new InvalidOperationException($"shutdown.exe could not cancel the countdown: {exitCode}");
                }
                ClearPending();
                return exitCode == 0;
            }

            ClearPending();
            return true;
        }
    }

    private void Track(PendingPower entry, long delayMs)
    {
        timer?.Dispose();
        pending = entry;
        timer = new System.Threading.Timer(_ => Fire(entry), null, delayMs, Timeout.Infinite);
    }

    private void ClearPending()
    {
        if (pending?.Action is "shutdown" or "restart") DeleteSavedState();
        pending = null;
        timer?.Dispose();
        timer = null;
    }

    private void SaveState(PendingPower entry)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(statePath)!);
        var temporary = statePath + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(entry));
        File.Move(temporary, statePath, overwrite: true);
    }

    private void DeleteSavedState()
    {
        try { File.Delete(statePath); }
        catch (DirectoryNotFoundException) { }
        catch (Exception error) { Log.Error(error); }
    }

    private void Fire(PendingPower entry)
    {
        lock (gate)
        {
            // 已排队的旧计时回调不能清掉之后安排的电源动作。
            if (!ReferenceEquals(pending, entry)) return;
            ClearPending();
            if (entry.Action != "sleep") return;
        }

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

    private static int RunShutdownTool(string arguments)
    {
        using var process = Process.Start(new ProcessStartInfo(
            Path.Combine(Environment.SystemDirectory, "shutdown.exe"), arguments)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
        }) ?? throw new InvalidOperationException("failed to start shutdown.exe");

        if (!process.WaitForExit(ShutdownToolTimeoutMs)) throw new InvalidOperationException("shutdown.exe did not exit within 5s");
        return process.ExitCode;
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
