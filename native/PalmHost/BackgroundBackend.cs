using System.Diagnostics;
using System.Text;

namespace PalmHost;

internal static class BackgroundBackend
{
    internal static int Run(string[] args)
    {
        if (args.Length < 2 || !File.Exists(args[0]) || !File.Exists(args[1])) return 2;

        try
        {
            var helperPort = TrayPause.ReadHelperPort(TrayPause.ConfigPath);
            if (TrayPause.IsPaused(helperPort)) return 0;

            // 任务计划程序停止启动器时，Windows 同时清理属于这次启动的后端及助手。
            using var job = new ProcessJob();
            var settings = new ProcessStartInfo(args[0])
            {
                WorkingDirectory = Environment.CurrentDirectory,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8,
                StandardErrorEncoding = Encoding.UTF8,
            };
            foreach (var argument in args.Skip(1)) settings.ArgumentList.Add(argument);

            using var process = new Process { StartInfo = settings };
            process.OutputDataReceived += (_, line) => { if (line.Data is not null) Log.Info(line.Data); };
            process.ErrorDataReceived += (_, line) => { if (line.Data is not null) Log.Info(line.Data); };
            if (!process.Start()) return 1;
            try { job.Attach(process.SafeHandle); }
            catch
            {
                if (!process.HasExited) process.Kill(entireProcessTree: true);
                throw;
            }
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            process.WaitForExit();
            return process.ExitCode;
        }
        catch (Exception error)
        {
            Log.Error(error);
            return 1;
        }
    }
}
