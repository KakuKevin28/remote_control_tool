using System.Runtime.InteropServices;
using System.Text.Json;
using static PalmHost.NativeMethods;

namespace PalmHost;

// 客户端参数不合法时抛这个，HTTP 层据此回 400 + "bad input: ..."，不要 500。
internal sealed class BadInputException(string message) : Exception(message);

// 实现 docs/CONTRACT.md §二 的输入消息，坐标一律 0..1 归一化。
internal sealed class InputInjector : IDisposable
{
    private const int WheelDelta = 120;
    private const int MaxTextUnits = 2000;
    private const int MaxBatch = 64;
    private readonly TouchInjector touch = new();
    private readonly InputLease lease;

    internal InputInjector()
    {
        lease = new InputLease((key, up) => SendKey((ushort)key, up),
            flags => SendMouse(flags), tickTouch: touch.Available ? touch.Tick : null);
    }

    internal bool TouchAvailable => touch.Available;

    // 这些键必须带 EXTENDEDKEY，否则方向键、小键盘除号会被识别成数字键盘上的键。
    private static readonly HashSet<ushort> ExtendedKeys =
    [
        0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, // PageUp..Down 与四个方向键
        0x2C, 0x2D, 0x2E,                               // PrintScreen / Insert / Delete
        0x5B, 0x5C, 0x5D,                               // 左右 Win 与菜单键
        0x6F, 0x90, 0xA3, 0xA5,                         // 小键盘除号 / NumLock / 右 Ctrl / 右 Alt
    ];

    internal void Apply(JsonElement body, string controller)
    {
        lock (lease.Gate)
        {
            switch (body.ValueKind)
            {
                case JsonValueKind.Object:
                    ApplySingle(body, controller);
                    return;
                case JsonValueKind.Array:
                    if (body.GetArrayLength() is 0 or > MaxBatch) throw new BadInputException($"batch size must be 1..{MaxBatch}");
                    foreach (var message in body.EnumerateArray()) ApplySingle(message, controller);
                    return;
                default:
                    throw new BadInputException("body must be an object or an array of objects");
            }
        }
    }

    internal void ReleaseAll()
    {
        lock (lease.Gate)
        {
            lease.ReleaseAll();
            touch.CancelAll();
        }
    }

    public void Dispose()
    {
        lock (lease.Gate)
        {
            lease.Dispose();
            touch.CancelAll();
        }
    }

    private void ApplySingle(JsonElement message, string controller)
    {
        if (message.ValueKind != JsonValueKind.Object) throw new BadInputException("each message must be a JSON object");

        var kind = RequiredString(message, "kind");
        if (kind != "release")
        {
            lease.Renew(controller);
            touch.Renew(controller);
        }
        switch (kind)
        {
            case "heartbeat":
                return;
            case "release":
                lease.Release(controller);
                touch.Release(controller);
                return;
            case "touch":
                var phase = RequiredString(message, "phase");
                if (phase is not ("down" or "move" or "up" or "cancel"))
                    throw new BadInputException("touch phase must be down, move, up or cancel");
                touch.Apply(controller, Integer(message, "id", 1, TouchInjector.MaxContacts), phase,
                    Coordinate(message, "x"), Coordinate(message, "y"));
                return;
            case "move":
                MoveTo(AbsolutePoint(Coordinate(message, "x"), Coordinate(message, "y")));
                return;
            case "click":
                Click(message);
                return;
            case "down":
                HoldButton(message, controller, down: true);
                return;
            case "up":
                HoldButton(message, controller, down: false);
                return;
            case "scroll":
                Scroll(message);
                return;
            case "key":
                Key(message);
                return;
            // 外接键盘需要真实的按下/抬起，才能连发、Shift 组合和快捷键；key 是“点一下”。
            case "keydown":
                lease.HoldKey(controller, HoldVk(message), down: true);
                return;
            case "keyup":
                lease.HoldKey(controller, HoldVk(message), down: false);
                return;
            case "combo":
                Combo(message);
                return;
            case "text":
                Text(message);
                return;
            default:
                throw new BadInputException($"unknown kind \"{kind}\"");
        }
    }

    private static void Click(JsonElement message)
    {
        var (down, up) = ButtonFlags(message);
        var point = AbsolutePoint(Coordinate(message, "x"), Coordinate(message, "y"));
        var isDouble = false;

        if (message.TryGetProperty("double", out var flag))
        {
            if (flag.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            {
                throw new BadInputException("double must be a boolean");
            }

            isDouble = flag.GetBoolean();
        }

        MoveTo(point);
        SendMouse(down);
        SendMouse(up);

        if (isDouble)
        {
            // 间隔太短会被当成两次单击、太长又超出双击阈值，30ms 落在系统默认 500ms 窗口里最稳。
            Thread.Sleep(30);
            SendMouse(down);
            SendMouse(up);
        }
    }

    private void HoldButton(JsonElement message, string controller, bool down)
    {
        var (downFlag, upFlag) = ButtonFlags(message);
        lease.HoldButton(controller, downFlag, upFlag, down);
    }

    private static void Scroll(JsonElement message)
    {
        // 契约：dy 正数向上；一格 = 1，对应 Win32 的 WHEEL_DELTA。
        var dy = Integer(message, "dy", -100, 100, 0);
        var dx = Integer(message, "dx", -100, 100, 0);
        if (dy == 0 && dx == 0) throw new BadInputException("dx or dy must be non-zero");

        if (dy != 0) SendMouse(MOUSEEVENTF_WHEEL, unchecked((uint)(dy * WheelDelta)));
        if (dx != 0) SendMouse(MOUSEEVENTF_HWHEEL, unchecked((uint)(dx * WheelDelta)));
    }

    private static void Key(JsonElement message)
    {
        var vk = (ushort)Integer(message, "vk", 1, 254);
        SendKey(vk, up: false);
        SendKey(vk, up: true);
    }

    private static ushort HoldVk(JsonElement message)
    {
        return (ushort)Integer(message, "vk", 1, 254);
    }

    private static void Combo(JsonElement message)
    {
        var value = Required(message, "keys");
        if (value.ValueKind != JsonValueKind.Array) throw new BadInputException("keys must be an array");

        var keys = new List<ushort>();
        foreach (var item in value.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Number || !item.TryGetInt32(out var vk) || vk is < 1 or > 254)
            {
                throw new BadInputException("keys must contain virtual key codes 1..254");
            }

            keys.Add((ushort)vk);
        }

        if (keys.Count is 0 or > 8) throw new BadInputException("keys must contain 1..8 virtual key codes");

        // 中途失败也必须把已按下的修饰键松开，否则整台电脑的键盘会“粘住”。
        var pressed = 0;
        try
        {
            foreach (var vk in keys)
            {
                SendKey(vk, up: false);
                pressed++;
            }
        }
        finally
        {
            for (var index = pressed - 1; index >= 0; index--) SendKey(keys[index], up: true);
        }
    }

    private static void Text(JsonElement message)
    {
        var value = Required(message, "text");
        if (value.ValueKind != JsonValueKind.String) throw new BadInputException("text must be a string");

        var text = value.GetString() ?? "";
        if (text.Length == 0) throw new BadInputException("text must not be empty");
        if (text.Length > MaxTextUnits) throw new BadInputException($"text must be at most {MaxTextUnits} UTF-16 units");

        // 逐 UTF-16 单元发送：中文走同一路径，emoji 的代理对会被目标控件自己拼回去。
        foreach (var unit in text) SendUnicode(unit);
    }

    private static (uint Down, uint Up) ButtonFlags(JsonElement message)
    {
        var button = "left";
        if (message.TryGetProperty("button", out var value))
        {
            if (value.ValueKind != JsonValueKind.String) throw new BadInputException("button must be a string");
            button = value.GetString() ?? "";
        }

        return button switch
        {
            "left" => (MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
            "right" => (MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
            "middle" => (MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
            _ => throw new BadInputException("button must be left, right or middle"),
        };
    }

    // 归一化坐标按虚拟桌面宽高换算成 0..65535 的绝对坐标，必须带 VIRTUALDESK，否则多屏时只落主屏。
    private static (int X, int Y) AbsolutePoint(double x, double y)
    {
        var area = SystemInformation.VirtualScreen;
        var width = Math.Max(1, area.Width - 1);
        var height = Math.Max(1, area.Height - 1);
        var pixelX = (int)Math.Round(x * width);
        var pixelY = (int)Math.Round(y * height);
        return ((int)Math.Round(pixelX * 65535.0 / width), (int)Math.Round(pixelY * 65535.0 / height));
    }

    private static void MoveTo((int X, int Y) point) =>
        SendMouse(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0, point.X, point.Y);

    private static void SendMouse(uint flags, uint data = 0, int dx = 0, int dy = 0)
    {
        var input = new INPUT { type = INPUT_MOUSE };
        input.data.mi = new MOUSEINPUT { dx = dx, dy = dy, mouseData = data, dwFlags = flags };
        Send(input);
    }

    private static void SendKey(ushort vk, bool up)
    {
        var scan = (ushort)MapVirtualKeyW(vk, MAPVK_VK_TO_VSC);
        var flags = up ? KEYEVENTF_KEYUP : 0u;
        if (ExtendedKeys.Contains(vk)) flags |= KEYEVENTF_EXTENDEDKEY;

        var input = new INPUT { type = INPUT_KEYBOARD };
        input.data.ki = new KEYBDINPUT { wVk = vk, wScan = scan, dwFlags = flags };
        Send(input);
    }

    private static void SendUnicode(char unit)
    {
        var down = new INPUT { type = INPUT_KEYBOARD };
        down.data.ki = new KEYBDINPUT { wVk = 0, wScan = unit, dwFlags = KEYEVENTF_UNICODE };

        var up = new INPUT { type = INPUT_KEYBOARD };
        up.data.ki = new KEYBDINPUT { wVk = 0, wScan = unit, dwFlags = KEYEVENTF_UNICODE | KEYEVENTF_KEYUP };

        Send(down, up);
    }

    // SendInput 被 UIPI 拦下时返回 0；当成失败上报，别让前端以为字已经打进去了。
    private static void Send(params INPUT[] inputs)
    {
        var sent = SendInput((uint)inputs.Length, inputs, Marshal.SizeOf<INPUT>());
        if (sent != inputs.Length)
        {
            throw new InvalidOperationException(
                $"SendInput injected {sent}/{inputs.Length} events, win32 error {Marshal.GetLastWin32Error()}");
        }
    }

    private static JsonElement Required(JsonElement message, string name)
    {
        if (!message.TryGetProperty(name, out var value)) throw new BadInputException($"{name} is required");
        return value;
    }

    private static string RequiredString(JsonElement message, string name)
    {
        var value = Required(message, name);
        if (value.ValueKind != JsonValueKind.String) throw new BadInputException($"{name} must be a string");
        return value.GetString() ?? "";
    }

    private static double Coordinate(JsonElement message, string name)
    {
        var value = Required(message, name);
        if (value.ValueKind != JsonValueKind.Number || !value.TryGetDouble(out var number) ||
            double.IsNaN(number) || number is < 0 or > 1)
        {
            throw new BadInputException($"{name} must be a number in 0..1");
        }

        return number;
    }

    private static int Integer(JsonElement message, string name, int min, int max, int? fallback = null)
    {
        if (!message.TryGetProperty(name, out var value))
        {
            if (fallback is { } preset) return preset;
            throw new BadInputException($"{name} is required");
        }

        if (value.ValueKind != JsonValueKind.Number || !value.TryGetInt32(out var number) || number < min || number > max)
        {
            throw new BadInputException($"{name} must be an integer in {min}..{max}");
        }

        return number;
    }
}
