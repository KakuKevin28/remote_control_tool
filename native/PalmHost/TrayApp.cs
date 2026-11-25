using System.Diagnostics;

namespace PalmHost;

// 助手是常驻后台进程，用托盘图标当唯一可见入口；不建主窗口，避免误关。
internal sealed class TrayApp : IDisposable
{
    private readonly ApplicationContext context = new();
    private readonly NotifyIcon icon;
    private readonly ContextMenuStrip menu;

    internal TrayApp(string logPath)
    {
        menu = new ContextMenuStrip();
        menu.Items.Add("打开日志", null, (_, _) => OpenLog(logPath));
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出", null, (_, _) => context.ExitThread());

        icon = new NotifyIcon
        {
            Icon = SystemIcons.Application,
            Text = "掌上控制台 Palm Console",
            Visible = true,
            ContextMenuStrip = menu,
        };
    }

    internal void Run() => Application.Run(context);

    private static void OpenLog(string logPath)
    {
        try
        {
            if (File.Exists(logPath))
            {
                Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{logPath}\"") { UseShellExecute = true });
                return;
            }

            var folder = Path.GetDirectoryName(logPath);
            if (folder is not null && Directory.Exists(folder))
            {
                Process.Start(new ProcessStartInfo("explorer.exe", $"\"{folder}\"") { UseShellExecute = true });
            }
        }
        catch (Exception error)
        {
            Log.Error(error);
        }
    }

    public void Dispose()
    {
        // 先隐藏再释放，否则图标会残留在通知区直到鼠标划过。
        icon.Visible = false;
        icon.Dispose();
        menu.Dispose();
        context.Dispose();
    }
}
