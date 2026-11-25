namespace PalmHost;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (!TryParse(args, out var port, out var token))
        {
            Console.Error.WriteLine("Usage: PalmHost --port <port> --token <token>");
            return 2;
        }

        AwakeKeeper.Start();
        try
        {
            using var power = new PowerManager();
            using var screen = new ScreenCapture();
            using var api = new HttpApi(port, token, screen, new InputInjector(), power);

            // 先起 HTTP，再进消息循环：托盘只是外壳，按钮和接口都不依赖它。
            api.Start();

            using var tray = new TrayApp(Log.FilePath);
            tray.Run();
            return 0;
        }
        catch (Exception error)
        {
            Log.Error(error);
            return 1;
        }
        finally
        {
            AwakeKeeper.Stop();
        }
    }

    private static bool TryParse(string[] args, out int port, out string token)
    {
        port = 0;
        token = "";

        for (var index = 0; index < args.Length - 1; index++)
        {
            switch (args[index])
            {
                case "--port":
                    if (!int.TryParse(args[index + 1], out port) || port is < 1 or > 65535) return false;
                    index++;
                    break;
                case "--token":
                    token = args[index + 1];
                    index++;
                    break;
            }
        }

        return port != 0 && !string.IsNullOrWhiteSpace(token);
    }
}
