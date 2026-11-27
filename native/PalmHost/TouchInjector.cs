using System.ComponentModel;
using System.Runtime.InteropServices;

namespace PalmHost;

// A Windows touch frame contains every active contact, even when only one finger moved.
// InputInjector serializes all calls with the other remote input.
internal sealed class TouchInjector
{
    internal const int MaxContacts = 5;
    private const int ErrorNotReady = 21;
    private const int ErrorInvalidParameter = 87;
    private const uint InContact = 0x0002 | 0x0004; // INRANGE | INCONTACT
    private const uint Cancelled = 0x8000;
    private const uint Down = 0x10000;
    private const uint Update = 0x20000;
    private const uint Up = 0x40000;

    private readonly Dictionary<int, Point> contacts = new();
    private string? owner;
    private long deadline;
    private long lastFrameAt;
    private long retryAt;

    internal TouchInjector()
    {
        const uint noTouchFeedback = 3;
        Available = InitializeTouchInjection(MaxContacts, noTouchFeedback);
        if (!Available) Log.Error(new Win32Exception(Marshal.GetLastPInvokeError(), "InitializeTouchInjection failed"));
    }

    internal bool Available { get; }

    internal void Apply(string controller, int id, string phase, double x, double y)
    {
        if (!Available) throw new BadInputException("touch input unavailable");
        var now = Environment.TickCount64;
        if (owner != null && deadline <= now)
        {
            CancelAll();
            if (owner != null)
            {
                if (phase == "down") throw new BadInputException("previous touch is still being released");
                return;
            }
        }
        if (owner != null && controller != owner)
        {
            if (phase == "down") throw new BadInputException("another controller is using touch input");
            return;
        }

        if (phase == "down" && contacts.ContainsKey(id)) throw new BadInputException("touch contact is already down");
        if (phase != "down" && !contacts.TryGetValue(id, out _)) return;

        if (phase is "up" or "cancel")
        {
            // Win32 requires UP at the last injected pixel, including for a cancelled contact.
            SendFrame(id, contacts[id], phase == "up" ? Up : Up | Cancelled);
            contacts.Remove(id);
            if (contacts.Count == 0) owner = null;
            return;
        }

        var area = SystemInformation.VirtualScreen;
        var point = new Point(
            area.Left + (int)Math.Round(x * (area.Width - 1)),
            area.Top + (int)Math.Round(y * (area.Height - 1)));
        SendFrame(id, point, InContact | (phase == "down" ? Down : Update));
        contacts[id] = point;
        owner = controller;
        deadline = now + InputLease.HoldLeaseMs;
    }

    internal void Renew(string controller)
    {
        var now = Environment.TickCount64;
        if (owner == controller && deadline > now) deadline = now + InputLease.HoldLeaseMs;
    }

    internal void Release(string controller)
    {
        if (owner == controller) CancelAll();
    }

    internal void CancelAll()
    {
        if (contacts.Count == 0) return;
        deadline = 0;
        if (Environment.TickCount64 < retryAt) return;
        var frame = contacts.Select(contact => Contact(contact.Key, contact.Value, Up | Cancelled)).ToArray();
        if (TryInject(frame)) Clear();
    }

    internal void Tick(long now)
    {
        if (contacts.Count == 0 || now < retryAt) return;
        if (deadline <= now)
        {
            CancelAll();
            return;
        }
        if (now - lastFrameAt >= 100)
        {
            // Windows needs UPDATE frames to keep a stationary finger down for long-press.
            var frame = contacts.Select(contact => Contact(contact.Key, contact.Value, InContact | Update)).ToArray();
            TryInject(frame);
        }
    }

    private void SendFrame(int id, Point point, uint flags)
    {
        var frame = new List<PointerTouchInfo>(contacts.Count + 1);
        foreach (var contact in contacts)
        {
            if (contact.Key != id) frame.Add(Contact(contact.Key, contact.Value, InContact | Update));
        }
        frame.Add(Contact(id, point, flags));
        if (!TryInject(frame.ToArray())) throw new BadInputException("Windows could not apply the touch event");
    }

    private bool TryInject(PointerTouchInfo[] frame)
    {
        for (var attempt = 0; ; attempt++)
        {
            if (InjectTouchInput((uint)frame.Length, frame))
            {
                lastFrameAt = Environment.TickCount64;
                retryAt = 0;
                return true;
            }
            var error = Marshal.GetLastPInvokeError();
            if (error == ErrorNotReady && attempt < 2)
            {
                Thread.Sleep(1);
                continue;
            }
            // Windows can cancel all contacts itself, for example when the display layout changes.
            if (error == ErrorInvalidParameter) Clear();
            Log.Error(new Win32Exception(error, "InjectTouchInput failed"));
            retryAt = Environment.TickCount64 + 1000;
            return false;
        }
    }

    private void Clear()
    {
        contacts.Clear();
        owner = null;
    }

    private static PointerTouchInfo Contact(int id, Point point, uint flags) => new()
    {
        PointerInfo = new PointerInfo { Type = 2, Id = (uint)id, Flags = flags, PixelLocation = point }
    };

    [StructLayout(LayoutKind.Sequential)]
    private struct PointerInfo
    {
        public uint Type, Id, FrameId, Flags;
        public nint SourceDevice, Window;
        public Point PixelLocation, HimetricLocation, PixelLocationRaw, HimetricLocationRaw;
        public uint Time, HistoryCount;
        public int InputData;
        public uint KeyStates;
        public ulong PerformanceCount;
        public uint ButtonChangeType;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect
    {
        public int Left, Top, Right, Bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct PointerTouchInfo
    {
        public PointerInfo PointerInfo;
        public uint TouchFlags, TouchMask;
        public NativeRect ContactArea, RawContactArea;
        public uint Orientation, Pressure;
    }

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool InitializeTouchInjection(uint maxCount, uint feedbackMode);

    [DllImport("user32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool InjectTouchInput(uint count, [In] PointerTouchInfo[] contacts);
}
