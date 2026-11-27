namespace PalmHost;

// 助手持有按键状态，浏览器失联时仍能释放 Windows 上的鼠标和键盘。
internal sealed class InputLease : IDisposable
{
    internal const long HoldLeaseMs = 5000;

    private readonly record struct Control(bool Keyboard, uint Code);
    private readonly Dictionary<Control, Dictionary<string, long>> held = new();
    private readonly System.Threading.Timer timer;
    private readonly Func<long> now;
    private readonly Action<uint, bool> sendKey;
    private readonly Action<uint> sendButton;
    private readonly Action<long>? tickTouch;
    private long nextExpiryCheck;

    internal object Gate { get; } = new();

    internal InputLease(Action<uint, bool> sendKey, Action<uint> sendButton, Func<long>? now = null,
        Action<long>? tickTouch = null)
    {
        this.sendKey = sendKey;
        this.sendButton = sendButton;
        this.now = now ?? (() => Environment.TickCount64);
        this.tickTouch = tickTouch;
        var interval = tickTouch == null ? 1000 : 100;
        timer = new System.Threading.Timer(_ => Tick(), null, interval, interval);
    }

    internal void HoldKey(string controller, uint key, bool down) =>
        ChangeHold(new Control(true, key), controller, down, () => sendKey(key, false));

    internal void HoldButton(string controller, uint downFlag, uint upFlag, bool down) =>
        ChangeHold(new Control(false, upFlag), controller, down, () => sendButton(downFlag));

    private void ChangeHold(Control control, string controller, bool down, Action press)
    {
        lock (Gate)
        {
            if (!down)
            {
                ReleaseControl(control, (owner, _) => owner == controller);
                return;
            }

            if (!held.TryGetValue(control, out var owners))
            {
                press();
                owners = new Dictionary<string, long>();
                held.Add(control, owners);
            }
            owners[controller] = now() + HoldLeaseMs;
        }
    }

    internal void Renew(string controller)
    {
        lock (Gate)
        {
            var current = now();
            foreach (var owners in held.Values)
            {
                if (owners.TryGetValue(controller, out var deadline) && deadline > current)
                {
                    owners[controller] = current + HoldLeaseMs;
                }
            }
        }
    }

    internal void Expire()
    {
        lock (Gate)
        {
            var current = now();
            ReleaseWhere((_, deadline) => deadline <= current);
        }
    }

    private void Tick()
    {
        lock (Gate)
        {
            var current = now();
            if (current >= nextExpiryCheck)
            {
                Expire();
                nextExpiryCheck = current + 1000;
            }
            tickTouch?.Invoke(current);
        }
    }

    internal void Release(string controller)
    {
        lock (Gate) ReleaseWhere((owner, _) => owner == controller);
    }

    internal void ReleaseAll()
    {
        lock (Gate) ReleaseWhere((_, _) => true);
    }

    private void ReleaseWhere(Func<string, long, bool> shouldRelease)
    {
        foreach (var control in held.Keys.ToArray()) ReleaseControl(control, shouldRelease);
    }

    private void ReleaseControl(Control control, Func<string, long, bool> shouldRelease)
    {
        if (!held.TryGetValue(control, out var owners)) return;
        var releasing = owners.Where(owner => shouldRelease(owner.Key, owner.Value)).Select(owner => owner.Key).ToArray();
        if (releasing.Length == 0) return;

        // 多个页面可以同时持有同一个按键，最后一个离开时才向 Windows 发送抬起。
        if (releasing.Length < owners.Count)
        {
            foreach (var owner in releasing) owners.Remove(owner);
            return;
        }

        try
        {
            if (control.Keyboard) sendKey(control.Code, true);
            else sendButton(control.Code);
            held.Remove(control);
        }
        catch (Exception error)
        {
            // 锁屏等情况暂时不能注入，保持到期状态，由计时器重试。
            Log.Error(error);
            foreach (var owner in releasing) owners[owner] = now();
        }
    }

    public void Dispose()
    {
        timer.Dispose();
        ReleaseAll();
    }
}
