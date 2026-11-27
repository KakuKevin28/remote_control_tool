using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace PalmHost;

// 只监听 127.0.0.1，鉴权靠启动时注入的随机令牌；每个请求独立处理，坏一个不影响进程。
internal sealed class HttpApi : IDisposable
{
    private const int MaxBodyBytes = 64 * 1024;

    private readonly HttpListener listener = new();
    private readonly byte[] tokenHash;
    private readonly int port;
    private readonly ScreenCapture screen;
    private readonly InputInjector input;
    private readonly PowerManager power;

    internal HttpApi(int port, string token, ScreenCapture screen, InputInjector input, PowerManager power)
    {
        this.port = port;
        this.screen = screen;
        this.input = input;
        this.power = power;
        tokenHash = Hash(token);
        listener.Prefixes.Add($"http://127.0.0.1:{port}/");
        listener.IgnoreWriteExceptions = true;
    }

    // 先 Start 再打印，端口占用之类的错误能直接抛给调用方；PALM-READY 必须在监听成功之后。
    internal void Start()
    {
        listener.Start();
        Console.WriteLine($"PALM-READY {port}");
        Console.Out.Flush();
        _ = Task.Run(AcceptLoopAsync);
    }

    private async Task AcceptLoopAsync()
    {
        while (listener.IsListening)
        {
            try
            {
                var context = await listener.GetContextAsync().ConfigureAwait(false);
                _ = Task.Run(() => HandleAsync(context));
            }
            catch (HttpListenerException) when (!listener.IsListening)
            {
                return;
            }
            catch (ObjectDisposedException)
            {
                return;
            }
            catch (Exception error)
            {
                Log.Error(error);
            }
        }
    }

    private async Task HandleAsync(HttpListenerContext context)
    {
        var response = context.Response;
        try
        {
            if (!Authorized(context.Request))
            {
                await JsonAsync(response, 401, new { ok = false, error = "unauthorized" });
                return;
            }

            switch (context.Request.HttpMethod, context.Request.Url?.AbsolutePath)
            {
                case ("GET", "/health"):
                    await JsonAsync(response, 200, new
                    {
                        ok = true,
                        ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
                        pid = Environment.ProcessId,
                        awake = AwakeKeeper.Active,
                        inputLease = true,
                        touchInput = input.TouchAvailable,
                    });
                    return;

                case ("GET", "/display"):
                    await JsonAsync(response, 200, Display());
                    return;

                case ("GET", "/system"):
                    await JsonAsync(response, 200, SystemState());
                    return;

                case ("GET", "/screen"):
                    await ScreenAsync(context);
                    return;

                case ("POST", "/input"):
                    await InputAsync(context);
                    return;

                case ("POST", "/input/release-all"):
                    input.ReleaseAll();
                    await JsonAsync(response, 200, new { ok = true });
                    return;

                case ("POST", "/power"):
                    await PowerAsync(context);
                    return;

                default:
                    await JsonAsync(response, 404, new { ok = false, error = "not found" });
                    return;
            }
        }
        catch (BadInputException error)
        {
            await JsonAsync(response, 400, new { ok = false, error = "bad input: " + error.Message });
        }
        catch (Exception error)
        {
            Log.Error(error);
            try
            {
                await JsonAsync(response, 500, new { ok = false, error = "internal error" });
            }
            catch (Exception failure)
            {
                Log.Error(failure);
            }
        }
        finally
        {
            try { response.Close(); }
            catch (Exception failure) { Log.Error(failure); }
        }
    }

    private async Task ScreenAsync(HttpListenerContext context)
    {
        AwakeKeeper.Touch();

        var query = context.Request.QueryString;
        var width = ParseInt(query["w"], 1280, 320, 7680);
        var quality = ParseInt(query["q"], 55, 1, 100);

        var jpeg = screen.CaptureJpeg(width, quality);
        var response = context.Response;
        response.StatusCode = 200;
        response.ContentType = "image/jpeg";
        response.ContentLength64 = jpeg.Length;
        response.AddHeader("Cache-Control", "no-store");
        await response.OutputStream.WriteAsync(jpeg);
    }

    private async Task InputAsync(HttpListenerContext context)
    {
        AwakeKeeper.Touch();

        var body = await ReadBodyAsync(context.Request);
        using var document = ParseJson(body);
        var controller = context.Request.Headers["X-Palm-Controller"];
        if (controller is not null && (controller.Length != 64 || !controller.All(Uri.IsHexDigit)))
        {
            throw new BadInputException("invalid input controller");
        }
        input.Apply(document.RootElement, controller ?? "local");
        await JsonAsync(context.Response, 200, new { ok = true });
    }

    private async Task PowerAsync(HttpListenerContext context)
    {
        var body = await ReadBodyAsync(context.Request);
        using var document = ParseJson(body);
        var message = document.RootElement;
        if (message.ValueKind != JsonValueKind.Object) throw new BadInputException("body must be a JSON object");

        var action = RequiredString(message, "action");
        int? delay = null;
        if (message.TryGetProperty("delaySec", out var delayValue))
        {
            if (delayValue.ValueKind != JsonValueKind.Number || !delayValue.TryGetInt32(out var seconds))
            {
                throw new BadInputException("delaySec must be an integer");
            }

            delay = seconds;
        }

        switch (action)
        {
            case "lock":
                power.Lock();
                await JsonAsync(context.Response, 200, new { ok = true });
                return;

            case "shutdown":
            case "restart":
            case "sleep":
                var entry = power.Schedule(action, delay);
                await JsonAsync(context.Response, 200, new
                {
                    ok = true,
                    pendingPower = new { action = entry.Action, executeAt = entry.ExecuteAt },
                });
                return;

            case "cancel":
                var cancelled = power.Cancel();
                await JsonAsync(context.Response, 200, new { ok = true, cancelled });
                return;

            default:
                throw new BadInputException($"unknown action \"{action}\"");
        }
    }

    private bool Authorized(HttpListenerRequest request)
    {
        // 两侧都先哈希再定长比较：避免按前缀提前返回泄漏 token 长度与内容。
        var provided = Hash(request.Headers["X-Palm-Token"] ?? "");
        return CryptographicOperations.FixedTimeEquals(tokenHash, provided);
    }

    private static object Display()
    {
        static object Bounds(Rectangle area) => new { x = area.X, y = area.Y, w = area.Width, h = area.Height };

        return new
        {
            ok = true,
            scale = NativeMethods.GetDpiForSystem() / 96.0,
            monitors = Screen.AllScreens.Select(screen => new
            {
                x = screen.Bounds.X,
                y = screen.Bounds.Y,
                w = screen.Bounds.Width,
                h = screen.Bounds.Height,
                primary = screen.Primary,
            }).ToArray(),
            @virtual = Bounds(SystemInformation.VirtualScreen),
        };
    }

    private object SystemState()
    {
        var status = SystemInformation.PowerStatus;
        var charge = status.BatteryChargeStatus;
        int? batteryPercent = charge.HasFlag(BatteryChargeStatus.NoSystemBattery) ||
            charge == BatteryChargeStatus.Unknown
            ? null
            : (int)Math.Round(status.BatteryLifePercent * 100);

        var pending = power.Pending;
        object? pendingPower = pending is null
            ? null
            : new { action = pending.Action, executeAt = pending.ExecuteAt };

        return new
        {
            ok = true,
            hostName = Environment.MachineName,
            userName = Environment.UserName,
            foregroundTitle = NativeMethods.ForegroundTitle(),
            batteryPercent,
            charging = status.PowerLineStatus == PowerLineStatus.Online,
            uptimeSec = Environment.TickCount64 / 1000,
            sessionLocked = NativeMethods.IsSessionLocked(),
            pendingPower,
            captureFps = screen.Fps,
        };
    }

    private static async Task<string> ReadBodyAsync(HttpListenerRequest request)
    {
        if (request.ContentLength64 > MaxBodyBytes) throw new BadInputException("body is too large");

        using var buffer = new MemoryStream();
        var chunk = new byte[8192];
        int read;
        while ((read = await request.InputStream.ReadAsync(chunk)) > 0)
        {
            buffer.Write(chunk, 0, read);
            if (buffer.Length > MaxBodyBytes) throw new BadInputException("body is too large");
        }

        return Encoding.UTF8.GetString(buffer.GetBuffer(), 0, (int)buffer.Length);
    }

    private static JsonDocument ParseJson(string body)
    {
        if (body.Length == 0) throw new BadInputException("body is empty");
        try
        {
            return JsonDocument.Parse(body);
        }
        catch (JsonException error)
        {
            throw new BadInputException($"invalid json ({error.Message})");
        }
    }

    private static string RequiredString(JsonElement message, string name)
    {
        if (!message.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.String)
        {
            throw new BadInputException($"{name} must be a string");
        }

        return value.GetString() ?? "";
    }

    private static int ParseInt(string? text, int fallback, int min, int max) =>
        int.TryParse(text, out var value) ? Math.Clamp(value, min, max) : fallback;

    private static byte[] Hash(string value) => SHA256.HashData(Encoding.UTF8.GetBytes(value));

    private static async Task JsonAsync(HttpListenerResponse response, int status, object value)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(value);
        response.StatusCode = status;
        response.ContentType = "application/json; charset=utf-8";
        response.ContentLength64 = bytes.Length;
        response.AddHeader("Cache-Control", "no-store");
        await response.OutputStream.WriteAsync(bytes);
    }

    public void Dispose()
    {
        try { listener.Close(); }
        catch (Exception error) { Log.Error(error); }
    }
}
