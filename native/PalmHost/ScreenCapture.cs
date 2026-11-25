using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace PalmHost;

// 抓虚拟桌面 → 等比缩放 → JPEG。3fps 下 GDI+ 不是线程安全的，整个流程串行化最省心。
internal sealed class ScreenCapture : IDisposable
{
    private const int StatsWindowMs = 5000;
    private const int MinWidth = 320;

    private static readonly ImageCodecInfo JpegCodec =
        ImageCodecInfo.GetImageEncoders().First(codec => codec.FormatID == ImageFormat.Jpeg.Guid);

    private readonly object gate = new();
    private readonly List<long> rendersAtMs = new();

    private Bitmap? canvas;
    private Bitmap? target;

    internal byte[] CaptureJpeg(int requestedWidth, int quality)
    {
        lock (gate)
        {
            var area = SystemInformation.VirtualScreen;

            var picture = EnsureCanvas(area);
            using (var graphics = Graphics.FromImage(picture))
            {
                graphics.CopyFromScreen(area.Left, area.Top, 0, 0, area.Size, CopyPixelOperation.SourceCopy);
                DrawCursor(graphics, area);
            }

            var width = Math.Clamp(requestedWidth, MinWidth, area.Width);
            var height = Math.Max(1, (int)Math.Round(area.Height * (width / (double)area.Width)));
            byte[] bytes;
            if (width == area.Width && height == area.Height)
            {
                // 请求的是原始分辨率时直接编码。GDI+ 把 32bpp 桌面缩到 24bpp 目标
                // 要 30ms 以上，比抓屏本身还贵；跳过缩放比缩到 1536 快近一倍。
                bytes = EncodeJpeg(picture, quality);
            }
            else
            {
                var scaled = EnsureTarget(width, height);
                using (var graphics = Graphics.FromImage(scaled))
                {
                    // 双线性够用：1280 宽下与三次卷积肉眼无差，但省一半以上 CPU。
                    graphics.InterpolationMode = InterpolationMode.HighQualityBilinear;
                    graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    graphics.DrawImage(picture, 0, 0, width, height);
                }

                bytes = EncodeJpeg(scaled, quality);
            }
            RecordRender();
            return bytes;
        }
    }

    // 前端按 2~3fps 拉流，真正有意义的是“近 5 秒实际出图多少次”，
    // 用单帧耗时倒数会报出远高于用户所见帧率的数字，也会让空闲后的第一帧跳到 20 以上。
    internal double Fps
    {
        get
        {
            lock (gate)
            {
                var now = Environment.TickCount64;
                var cutoff = now - StatsWindowMs;
                rendersAtMs.RemoveAll(at => at < cutoff);
                if (rendersAtMs.Count == 0) return 0;

                // 窗口还没占满时按真实跨度算，否则刚启动的几帧会被 5 秒分母稀释成接近 0。
                var span = Math.Max(1000L, Math.Min(StatsWindowMs, now - rendersAtMs[0]));
                return Math.Round(rendersAtMs.Count * 1000.0 / span, 1);
            }
        }
    }

    private Bitmap EnsureCanvas(Rectangle area)
    {
        if (canvas is not null && canvas.Width == area.Width && canvas.Height == area.Height) return canvas;
        canvas?.Dispose();
        canvas = new Bitmap(area.Width, area.Height, PixelFormat.Format32bppArgb);
        return canvas;
    }

    private Bitmap EnsureTarget(int width, int height)
    {
        if (target is not null && target.Width == width && target.Height == height) return target;
        target?.Dispose();
        target = new Bitmap(width, height, PixelFormat.Format24bppRgb);
        return target;
    }

    // 光标不属于桌面位图，必须自己叠上去，否则平板端只能看到“没有指针的桌面”。
    private static void DrawCursor(Graphics graphics, Rectangle area)
    {
        var info = new NativeMethods.CURSORINFO { cbSize = Marshal.SizeOf<NativeMethods.CURSORINFO>() };
        if (!NativeMethods.GetCursorInfo(ref info) ||
            (info.flags & NativeMethods.CURSOR_SHOWING) == 0 ||
            info.hCursor == IntPtr.Zero)
        {
            return;
        }

        if (!NativeMethods.GetIconInfo(info.hCursor, out var icon)) return;
        try
        {
            // 热点在图标左上角之外时坐标要减掉，否则指针会整体偏移。
            var x = info.ptScreenPos.X - area.Left - icon.xHotspot;
            var y = info.ptScreenPos.Y - area.Top - icon.yHotspot;

            var hdc = graphics.GetHdc();
            try
            {
                NativeMethods.DrawIconEx(hdc, x, y, info.hCursor, 0, 0, 0, IntPtr.Zero, NativeMethods.DI_NORMAL);
            }
            finally
            {
                graphics.ReleaseHdc(hdc);
            }
        }
        finally
        {
            if (icon.hbmMask != IntPtr.Zero) NativeMethods.DeleteObject(icon.hbmMask);
            if (icon.hbmColor != IntPtr.Zero) NativeMethods.DeleteObject(icon.hbmColor);
        }
    }

    private static byte[] EncodeJpeg(Bitmap image, int quality)
    {
        using var parameters = new EncoderParameters(1);
        parameters.Param[0] = new EncoderParameter(Encoder.Quality, (long)Math.Clamp(quality, 1, 100));

        using var buffer = new MemoryStream(256 * 1024);
        image.Save(buffer, JpegCodec, parameters);
        return buffer.ToArray();
    }

    private void RecordRender()
    {
        var now = Environment.TickCount64;
        rendersAtMs.Add(now);
        var cutoff = now - StatsWindowMs;
        rendersAtMs.RemoveAll(at => at < cutoff);
    }

    public void Dispose()
    {
        lock (gate)
        {
            canvas?.Dispose();
            target?.Dispose();
            canvas = null;
            target = null;
        }
    }
}
