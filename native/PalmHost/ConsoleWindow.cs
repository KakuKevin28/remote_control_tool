using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace PalmHost;

internal sealed class ConsoleWindow : Form
{
    private static readonly Color Canvas = Color.FromArgb(239, 244, 252);
    private static readonly Color Ink = Color.FromArgb(23, 40, 69);
    private static readonly Color Muted = Color.FromArgb(82, 100, 127);
    private static readonly Color Cobalt = Color.FromArgb(31, 76, 199);
    private static readonly Color Border = Color.FromArgb(211, 223, 244);

    internal ConsoleWindow(Icon brand, Func<Uri?> tabletAddress, Action openWeb, Action exit)
    {
        Text = "掌上控制台";
        Icon = brand;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(602, 382);
        MinimumSize = new Size(550, 410);
        BackColor = Canvas;
        ForeColor = Ink;
        Font = new Font("Microsoft YaHei UI", 10);
        AutoScaleMode = AutoScaleMode.Dpi;
        MaximizeBox = false;

        var layout = new TableLayoutPanel
        {
            ColumnCount = 1, RowCount = 4, Dock = DockStyle.Fill, Padding = new Padding(24, 22, 24, 16),
        };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        layout.Controls.Add(Header(brand), 0, 0);
        layout.Controls.Add(ConnectionCard(tabletAddress), 0, 1);

        var actions = new FlowLayoutPanel
        {
            AutoSize = true, Dock = DockStyle.Top, WrapContents = true, Margin = new Padding(0, 17, 0, 0),
        };
        actions.Controls.Add(ActionButton("打开网页登录", openWeb, primary: true));
        var password = ActionButton("设置访问口令", () =>
        {
            using var dialog = new PasswordDialog { Icon = brand };
            dialog.ShowDialog(this);
        });
        password.Enabled = PasswordDialog.CanSetPassword;
        actions.Controls.Add(password);
        actions.Controls.Add(ActionButton("最小化到托盘", Hide));
        layout.Controls.Add(actions, 0, 2);
        layout.Controls.Add(Footer(exit), 0, 3);
        Controls.Add(layout);
    }

    private static Control Footer(Action exit)
    {
        var footer = new TableLayoutPanel
        {
            ColumnCount = 2, AutoSize = true, Dock = DockStyle.Top, Margin = new Padding(0, 10, 0, 0),
        };
        footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        footer.Controls.Add(new Label { Text = "关闭窗口后，远控仍会运行。", ForeColor = Muted, AutoSize = true, Margin = Padding.Empty }, 0, 0);
        var close = new LinkLabel
        {
            Text = "退出软件", LinkColor = Color.FromArgb(150, 43, 49), ActiveLinkColor = Color.Firebrick,
            Anchor = AnchorStyles.Right, AutoSize = true, Margin = Padding.Empty,
        };
        close.LinkClicked += (_, _) => exit();
        footer.Controls.Add(close, 1, 0);
        return footer;
    }

    private Control Header(Icon brand)
    {
        var row = new TableLayoutPanel
        {
            ColumnCount = 3, AutoSize = true, Dock = DockStyle.Top, Margin = new Padding(0, 0, 0, 18),
        };
        row.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        row.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        row.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        var iconImage = brand.ToBitmap();
        var picture = new PictureBox
        {
            Image = iconImage, SizeMode = PictureBoxSizeMode.Zoom, Size = new Size(54, 54),
            Margin = new Padding(0, 0, 11, 0), TabStop = false,
        };
        picture.Disposed += (_, _) => iconImage.Dispose();
        row.Controls.Add(picture, 0, 0);
        var heading = new Label
        {
            Text = "掌上控制台", Font = new Font(Font.FontFamily, 20, FontStyle.Bold),
            Anchor = AnchorStyles.Left, AutoSize = true, Margin = Padding.Empty,
        };
        row.Controls.Add(heading, 1, 0);
        var status = new Label
        {
            Text = "●  服务在线", AutoSize = true, Anchor = AnchorStyles.Right,
            Padding = new Padding(11, 7, 11, 7), Margin = Padding.Empty,
            BackColor = Color.FromArgb(218, 246, 232), ForeColor = Color.FromArgb(15, 100, 67),
        };
        row.Controls.Add(status, 2, 0);
        return row;
    }

    private Control ConnectionCard(Func<Uri?> getTabletAddress)
    {
        var card = new CardSurface
        {
            Dock = DockStyle.Top, AutoSize = true, Padding = new Padding(18, 16, 18, 16), Margin = Padding.Empty,
        };
        var rows = new TableLayoutPanel
        {
            Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, BackColor = Color.White,
            Margin = Padding.Empty, Padding = Padding.Empty,
        };
        rows.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        rows.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
        var title = new Label
        {
            Text = "平板连接地址", AutoSize = true, Font = new Font(Font.FontFamily, 12, FontStyle.Bold),
            Margin = new Padding(0, 0, 0, 9),
        };
        rows.Controls.Add(title, 0, 0);
        rows.SetColumnSpan(title, 2);

        var address = new TextBox
        {
            ReadOnly = true, TabStop = false, Dock = DockStyle.Fill, AccessibleName = "平板连接地址",
            Font = new Font("Segoe UI", 14), BackColor = Canvas, ForeColor = Ink,
            Margin = new Padding(0, 6, 9, 11),
        };
        rows.Controls.Add(address, 0, 1);
        var copyNote = new Label
        {
            AutoSize = true, ForeColor = Muted, Text = "让平板和电脑连接同一局域网。",
            Margin = new Padding(0, 1, 0, 0),
        };
        var copy = ActionButton("复制地址", () =>
        {
            try
            {
                Clipboard.SetText(address.Text);
                copyNote.Text = "地址已复制。在平板浏览器中打开即可连接。";
            }
            catch (ExternalException)
            {
                copyNote.Text = "剪贴板暂时不可用，可选中地址手动复制。";
            }
        });
        copy.Margin = new Padding(0, 1, 0, 8);
        rows.Controls.Add(copy, 1, 1);
        rows.Controls.Add(copyNote, 0, 2);
        rows.SetColumnSpan(copyNote, 2);
        card.Controls.Add(rows);
        VisibleChanged += (_, _) =>
        {
            if (!Visible) return;
            var uri = getTabletAddress();
            address.Text = uri?.AbsoluteUri ?? "当前没有可用地址";
            copy.Enabled = uri is not null;
            copyNote.Text = uri is null ? "请检查电脑的局域网连接。" : "让平板和电脑连接同一局域网。";
        };
        return card;
    }

    private static Button ActionButton(string text, Action action, bool primary = false)
    {
        var button = new Button
        {
            Text = text, AutoSize = true, FlatStyle = FlatStyle.Flat, UseVisualStyleBackColor = false,
            Padding = new Padding(11, 5, 11, 5), Margin = new Padding(0, 0, 9, 8),
            BackColor = primary ? Cobalt : Color.White, ForeColor = primary ? Color.White : Ink,
        };
        button.FlatAppearance.BorderColor = primary ? Cobalt : Border;
        button.FlatAppearance.MouseOverBackColor = primary ? Color.FromArgb(23, 58, 154) : Color.FromArgb(230, 239, 254);
        button.FlatAppearance.MouseDownBackColor = primary ? Color.FromArgb(18, 47, 133) : Border;
        button.Click += (_, _) => action();
        return button;
    }

    private sealed class CardSurface : Panel
    {
        internal CardSurface() => SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);

        protected override void OnPaint(PaintEventArgs args)
        {
            base.OnPaint(args);
            if (Width < 3 || Height < 3) return;
            var radius = Math.Min(DeviceDpi / 96f * 16, Math.Min(Width - 2, Height - 2));
            var right = Width - 1f;
            var bottom = Height - 1f;
            using var outline = new GraphicsPath();
            outline.AddArc(0.5f, 0.5f, radius, radius, 180, 90);
            outline.AddArc(right - radius, 0.5f, radius, radius, 270, 90);
            outline.AddArc(right - radius, bottom - radius, radius, radius, 0, 90);
            outline.AddArc(0.5f, bottom - radius, radius, radius, 90, 90);
            outline.CloseFigure();
            args.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            args.Graphics.FillPath(Brushes.White, outline);
            using var line = new Pen(Border);
            args.Graphics.DrawPath(line, outline);
        }
    }
}
