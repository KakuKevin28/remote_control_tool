using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace PalmHost;

internal static class TrayPause
{
    private const int DefaultHelperPort = 8731;

    internal static string ConfigPath =>
        Environment.GetEnvironmentVariable("PALM_CONFIG") ?? Path.Combine(Environment.CurrentDirectory, "config.json");

    internal static string BundledConfigPath => Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "config.json"));

    internal static int ReadHelperPort(string path)
    {
        try
        {
            using var document = JsonDocument.Parse(File.ReadAllText(path));
            if (document.RootElement.TryGetProperty("helper", out var helper) && helper.ValueKind == JsonValueKind.Object &&
                helper.TryGetProperty("port", out var port) && int.TryParse(port.ToString(), out var value) && value is > 0 and <= 65535)
                return value;
        }
        catch (IOException) { }
        catch (JsonException) { }
        return DefaultHelperPort;
    }

    internal static void Pause(int port)
    {
        var logon = CurrentLogon() ?? throw new InvalidOperationException("Unable to identify the current Windows logon.");
        Directory.CreateDirectory(Path.GetDirectoryName(Log.FilePath)!);
        File.WriteAllText(Marker(port), logon.ToString(CultureInfo.InvariantCulture));
    }

    internal static bool IsPaused(int port)
    {
        var marker = Marker(port);
        if (!File.Exists(marker)) return false;
        var logon = CurrentLogon();
        if (logon is null) return false;
        try { return File.ReadAllText(marker) == logon.Value.ToString(CultureInfo.InvariantCulture); }
        catch (FileNotFoundException) { return false; }
        catch (DirectoryNotFoundException) { return false; }
    }

    internal static void Resume(int port)
    {
        var marker = Marker(port);
        if (File.Exists(marker)) File.Delete(marker);
    }

    private static string Marker(int port) =>
        Path.Combine(Path.GetDirectoryName(Log.FilePath)!, $"tray-paused-{port}.txt");

    // 只持久化本次交互式登录的标识。下次登录的时间不同，开机自启照常。
    private static long? CurrentLogon()
    {
        if (!NativeMethods.WTSQuerySessionInformationW(IntPtr.Zero, NativeMethods.WTS_CURRENT_SESSION,
                NativeMethods.WTSSessionInfoEx, out var buffer, out var bytes) || buffer == IntPtr.Zero) return null;
        try
        {
            var offset = (int)Marshal.OffsetOf<SessionInfoPrefix>(nameof(SessionInfoPrefix.LogonTime));
            if (bytes < offset + sizeof(long) || Marshal.ReadInt32(buffer) != 1) return null;
            var result = Marshal.ReadInt64(buffer, offset);
            return result > 0 ? result : null;
        }
        finally { NativeMethods.WTSFreeMemory(buffer); }
    }

    // WTSINFOEXW contains a level field followed by its eight-byte aligned level-one data.
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct SessionInfoPrefix
    {
        internal int Level;
        // Padding before the level-one union.
        internal int Reserved;
        internal int SessionId;
        internal int SessionState;
        internal int SessionFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 33)] internal string WinStationName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 21)] internal string UserName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 18)] internal string DomainName;
        internal long LogonTime;
    }
}
