using PalmHost;

CheckInputLeases();
CheckPowerCancellation();
Console.WriteLine("Native regression checks passed.");

static void CheckInputLeases()
{
    long now = 0;
    var events = new List<string>();
    using var lease = new InputLease(
        (key, up) => events.Add($"{key}:{(up ? "up" : "down")}"),
        flags => events.Add($"mouse:{flags}"),
        () => now);

    lease.HoldKey("first", 17, down: true);
    lease.HoldKey("second", 17, down: true);
    lease.HoldButton("first", 2, 4, down: true);
    now = 3000;
    lease.Renew("second");
    now = 5000;
    lease.Expire();
    Require(events.SequenceEqual(["17:down", "mouse:2", "mouse:4"]), "Only the unrenewed mouse hold should expire.");

    now = 8000;
    lease.Renew("second");
    lease.Expire();
    Require(events.Last() == "17:up", "A late heartbeat should not renew an expired key.");
    lease.HoldKey("second", 16, down: true);
    lease.Release("first");
    Require(events.Last() == "16:down", "One controller should not release another controller's key.");
    lease.Release("second");
    Require(events.Last() == "16:up", "Explicit release should release the current controller's key.");
}

static void CheckPowerCancellation()
{
    var directory = Directory.CreateTempSubdirectory("palm-power-test-");
    var statePath = Path.Combine(directory.FullName, "pending.json");
    var commands = new List<string>();
    int exitCode = 0;
    int Run(string command)
    {
        commands.Add(command.Split(' ')[0]);
        return exitCode;
    }

    try
    {
        using (var first = new PowerManager(statePath, Run))
        {
            first.Schedule("shutdown", 60);
        }
        using var next = new PowerManager(statePath, Run);
        Require(next.Pending?.Action == "shutdown", "The pending shutdown should survive helper restart.");
        exitCode = 5;
        try
        {
            next.Cancel();
            throw new Exception("An unconfirmed cancellation should fail.");
        }
        catch (InvalidOperationException) { }
        Require(next.Pending is not null, "A failed cancellation should remain retryable.");

        exitCode = 0;
        Require(next.Cancel(), "The shutdown should cancel after restarting the helper.");
        Require(!File.Exists(statePath), "The confirmed cancellation should clear the saved state.");
        Require(!next.Cancel(), "No pending action should return false.");
        Require(commands.SequenceEqual(["/s", "/a", "/a"]), "The helper should only cancel a tracked shutdown.");

        next.Schedule("restart", 60);
        exitCode = 1116;
        Require(!next.Cancel() && next.Pending is null, "Windows may report that the shutdown is already gone.");
        next.Schedule("sleep", 60);
        Require(next.Cancel(), "Sleep should cancel without calling Windows shutdown.");
    }
    finally
    {
        directory.Delete(recursive: true);
    }
}

static void Require(bool condition, string message)
{
    if (!condition) throw new Exception(message);
}

// The regression harness injects shutdown calls and never invokes workstation or suspend actions.
namespace PalmHost
{
    internal sealed class BadInputException(string message) : Exception(message);
    internal static class Log
    {
        internal static void Error(Exception error) => throw new Exception("Unexpected native error.", error);
    }
    internal static class NativeMethods
    {
        internal static bool LockWorkStation() => throw new NotSupportedException();
        internal static bool SetSuspendState(bool hibernate, bool force, bool disableWake) => throw new NotSupportedException();
    }
}
