using System.Diagnostics;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace PalmHost;

internal sealed class TrayApp : IDisposable
{
    private readonly ApplicationContext context = new();
    private readonly Icon? palmIcon = LoadIcon();
    private readonly NotifyIcon icon;
    private readonly ContextMenuStrip menu = new();
    private readonly Form window;
    private readonly EventWaitHandle openSignal;
    private readonly RegisteredWaitHandle openWait;
    private readonly Uri origin;

    internal TrayApp(int port)
    {
        origin = Uri.TryCreate(Environment.GetEnvironmentVariable("PALM_DESKTOP_ORIGIN"), UriKind.Absolute, out var web)
            ? web : new Uri("http://127.0.0.1:8787/");
        window = new ConsoleWindow(WindowIcon, () => FindTabletAddress(origin), () => Launch(origin.AbsoluteUri), () => ExitFromTray(port));
        _ = window.Handle;
        window.FormClosing += (_, args) =>
        {
            if (args.CloseReason != CloseReason.UserClosing) return;
            args.Cancel = true;
            window.Hide();
        };
        window.Resize += (_, _) =>
        {
            if (window.WindowState == FormWindowState.Minimized) window.Hide();
        };

        openSignal = new EventWaitHandle(false, EventResetMode.AutoReset, EventName(port));
        openWait = ThreadPool.RegisterWaitForSingleObject(openSignal, (_, _) =>
        {
            try { window.BeginInvoke(ShowWindow); }
            catch (InvalidOperationException) { }
        }, null, Timeout.Infinite, false);
        menu.Items.Add("打开掌上控制台", null, (_, _) => ShowWindow());
        menu.Items.Add("打开网页登录", null, (_, _) => Launch(origin.AbsoluteUri));
        menu.Items.Add("打开日志", null, (_, _) => { if (File.Exists(Log.FilePath)) Launch(Log.FilePath); });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出掌上控制台", null, (_, _) => ExitFromTray(port));
        icon = new NotifyIcon
        {
            Icon = WindowIcon,
            Text = "掌上控制台 · 后台运行",
            ContextMenuStrip = menu,
            Visible = true,
        };
        icon.MouseDoubleClick += (_, args) => { if (args.Button == MouseButtons.Left) ShowWindow(); };
    }

    internal static int RequestWindow(int port)
    {
        try
        {
            if (SignalWindow(port)) return 0;

            var config = File.Exists(TrayPause.BundledConfigPath) ? TrayPause.BundledConfigPath : TrayPause.ConfigPath;
            if (File.Exists(config) && TrayPause.ReadHelperPort(config) == port && StartInstalledTask(config, port))
            {
                var deadline = Stopwatch.StartNew();
                while (deadline.Elapsed < TimeSpan.FromSeconds(10))
                {
                    if (SignalWindow(port)) return 0;
                    Thread.Sleep(140);
                }
            }
            MessageBox.Show("PalmConsole 尚未启动。请检查 PalmConsole 计划任务。",
                "掌上控制台", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 1;
        }
        catch (UnauthorizedAccessException)
        {
            MessageBox.Show("请从任务栏通知区域的 PalmConsole 图标打开窗口。",
                "掌上控制台", MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 1;
        }
        catch (Exception error)
        {
            Log.Error(error);
            MessageBox.Show("无法启动 PalmConsole，请查看本机日志。", "掌上控制台",
                MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 1;
        }
    }

    private static bool StartInstalledTask(string config, int port)
    {
        var schedulerType = Type.GetTypeFromProgID("Schedule.Service", throwOnError: true)!;
        dynamic service = Activator.CreateInstance(schedulerType)!;
        service.Connect();
        dynamic task = service.GetFolder(@"\").GetTask("PalmConsole");
        dynamic actions = task.Definition.Actions;
        if (actions.Count != 1) return false;
        string taskRoot = actions.Item(1).WorkingDirectory;
        var project = Path.GetDirectoryName(config)!;
        if (!string.Equals(Path.GetFullPath(taskRoot), project, StringComparison.OrdinalIgnoreCase)) return false;
        TrayPause.Resume(port);
        task.Run(null);
        return true;
    }

    private static bool SignalWindow(int port)
    {
        try
        {
            using var signal = EventWaitHandle.OpenExisting(EventName(port));
            return signal.Set();
        }
        catch (WaitHandleCannotBeOpenedException) { return false; }
    }

    private void ExitFromTray(int port)
    {
        var result = MessageBox.Show("退出后，正在连接的平板会断开。双击桌面快捷方式可以重新启动。",
            "退出掌上控制台", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
        if (result != DialogResult.Yes) return;

        try
        {
            TrayPause.Pause(port);
            Console.WriteLine("PALM-TRAY-EXIT");
            Console.Out.Flush();
            window.Hide();
        }
        catch (Exception error)
        {
            Log.Error(error);
            MessageBox.Show("无法保存退出状态，请查看本机日志。", "掌上控制台",
                MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }

    internal void Run() => Application.Run(context);

    private Icon WindowIcon => palmIcon ?? SystemIcons.Application;

    private static Icon? LoadIcon()
    {
        using var source = typeof(TrayApp).Assembly.GetManifestResourceStream("PalmHost.PalmConsole.ico");
        if (source is null) return null;
        using var brand = new Icon(source);
        return (Icon)brand.Clone();
    }

    private static string EventName(int port) => $@"Local\PalmConsole.OpenWindow.{port}";

    private void ShowWindow()
    {
        if (window.IsDisposed) return;
        window.WindowState = FormWindowState.Normal;
        window.Show();
        window.Activate();
    }

    private static Uri? FindTabletAddress(Uri local)
    {
        // HTTPS 证书未必覆盖网卡的 IP，保留管理员配置的地址。
        if (local.Scheme == "https" || Environment.GetEnvironmentVariable("PALM_DESKTOP_LISTEN_ALL") != "1")
            return local.IsLoopback ? null : local;
        try
        {
            var address = NetworkInterface.GetAllNetworkInterfaces()
                .Where(adapter => adapter.OperationalStatus == OperationalStatus.Up &&
                    adapter.NetworkInterfaceType is NetworkInterfaceType.Wireless80211 or NetworkInterfaceType.Ethernet)
                .OrderByDescending(adapter => adapter.NetworkInterfaceType == NetworkInterfaceType.Wireless80211)
                .SelectMany(adapter => adapter.GetIPProperties().UnicastAddresses)
                .FirstOrDefault(item => item.Address.AddressFamily == AddressFamily.InterNetwork &&
                    !item.Address.ToString().StartsWith("169.254.", StringComparison.Ordinal));
            return address is null ? null : new UriBuilder(local) { Host = address.Address.ToString() }.Uri;
        }
        catch (NetworkInformationException error) { Log.Error(error); return null; }
    }

    private static void Launch(string destination)
    {
        try { Process.Start(new ProcessStartInfo(destination) { UseShellExecute = true }); }
        catch (Exception error) { Log.Error(error); }
    }

    public void Dispose()
    {
        openWait.Unregister(null);
        openSignal.Dispose();
        icon.Visible = false;
        icon.Dispose();
        menu.Dispose();
        window.Dispose();
        palmIcon?.Dispose();
        context.Dispose();
    }
}
