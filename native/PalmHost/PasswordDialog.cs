using System.Diagnostics;
using System.Text;

namespace PalmHost;

internal sealed class PasswordDialog : Form
{
    private readonly TextBox first = new() { UseSystemPasswordChar = true, Dock = DockStyle.Fill };
    private readonly TextBox second = new() { UseSystemPasswordChar = true, Dock = DockStyle.Fill };
    private readonly Button submit = new() { Text = "保存新口令", AutoSize = true };
    private readonly Button cancel = new() { Text = "取消", DialogResult = DialogResult.Cancel, AutoSize = true };
    private readonly Label feedback = new() { AutoSize = true, ForeColor = Color.Firebrick };
    private bool saving;

    internal static bool CanSetPassword =>
        File.Exists(Environment.GetEnvironmentVariable("PALM_DESKTOP_NODE")) &&
        File.Exists(Environment.GetEnvironmentVariable("PALM_DESKTOP_PASSWORD_SCRIPT")) &&
        !string.IsNullOrEmpty(Environment.GetEnvironmentVariable("PALM_CONFIG"));

    internal PasswordDialog()
    {
        Text = "设置访问口令";
        StartPosition = FormStartPosition.CenterParent;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        ShowInTaskbar = false;
        ClientSize = new Size(405, 254);
        Font = SystemFonts.MessageBoxFont!;
        AutoScaleMode = AutoScaleMode.Dpi;
        AcceptButton = submit;
        CancelButton = cancel;

        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, AutoSize = true, Padding = new Padding(17) };
        layout.Controls.Add(new Label { Text = "保存后旧会话会失效，平板需要重新登录。", AutoSize = true, Margin = new Padding(0, 0, 0, 12) });
        layout.Controls.Add(new Label { Text = "新访问口令", AutoSize = true });
        first.AccessibleName = "新访问口令";
        layout.Controls.Add(first);
        layout.Controls.Add(new Label { Text = "再次输入", AutoSize = true });
        second.AccessibleName = "再次输入新口令";
        layout.Controls.Add(second);
        layout.Controls.Add(feedback);
        var actions = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill };
        actions.Controls.Add(cancel);
        actions.Controls.Add(submit);
        layout.Controls.Add(actions);
        Controls.Add(layout);
        submit.Click += SaveClicked;
        FormClosing += (_, args) => { if (saving && args.CloseReason == CloseReason.UserClosing) args.Cancel = true; };
    }

    private async void SaveClicked(object? sender, EventArgs args)
    {
        var password = first.Text;
        if (password.Length == 0) { feedback.Text = "请输入新口令。"; first.Focus(); return; }
        if (!string.Equals(password, second.Text, StringComparison.Ordinal))
        {
            feedback.Text = "两次输入的口令不一致。";
            second.Focus();
            return;
        }

        saving = true;
        submit.Enabled = cancel.Enabled = false;
        first.Clear();
        second.Clear();
        feedback.Text = "正在保存……";
        try
        {
            await SavePassword(password);
            Console.WriteLine("PALM-PASSWORD-CHANGED");
            Console.Out.Flush();
            MessageBox.Show(this, "新口令已保存。请在平板上重新登录。", "掌上控制台",
                MessageBoxButtons.OK, MessageBoxIcon.Information);
            saving = false;
            DialogResult = DialogResult.OK;
        }
        catch (Exception error)
        {
            Log.Error(error);
            feedback.Text = "保存失败，请检查日志后重试。";
        }
        finally
        {
            saving = false;
            submit.Enabled = cancel.Enabled = true;
        }
    }

    private static async Task SavePassword(string password)
    {
        if (!CanSetPassword) throw new InvalidOperationException("The desktop password configuration is unavailable.");
        var start = new ProcessStartInfo(Environment.GetEnvironmentVariable("PALM_DESKTOP_NODE")!)
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        start.ArgumentList.Add(Environment.GetEnvironmentVariable("PALM_DESKTOP_PASSWORD_SCRIPT")!);
        start.ArgumentList.Add("--stdin-base64");
        using var child = Process.Start(start) ?? throw new InvalidOperationException("Could not start the password writer.");
        var output = child.StandardOutput.ReadToEndAsync();
        var errors = child.StandardError.ReadToEndAsync();
        var bytes = Encoding.UTF8.GetBytes(password);
        try { await child.StandardInput.WriteLineAsync(Convert.ToBase64String(bytes)); }
        finally { Array.Clear(bytes); child.StandardInput.Close(); }
        await child.WaitForExitAsync();
        await Task.WhenAll(output, errors);
        if (child.ExitCode != 0) throw new InvalidOperationException("The password writer returned " + child.ExitCode);
    }
}
