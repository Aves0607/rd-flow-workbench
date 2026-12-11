using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace RdFlowLauncher;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        LauncherSettings.Load();
        if (args.Length > 0 && args[0] == "--test-frontends")
        {
            string report = args.Length > 1 ? args[1] : DefaultSupportFile();
            try { return FrontendProbe.Run(report); }
            catch (Exception ex) { FrontendProbe.WriteFailure(report, ex); return 1; }
        }

        string file = Path.GetFileNameWithoutExtension(Environment.ProcessPath ?? Application.ExecutablePath);
        string? direct = args.FirstOrDefault(argument => argument.StartsWith("--launch="))?.Split('=', 2)[1];
        direct ??= file.Contains("WebView2", StringComparison.OrdinalIgnoreCase) ? "webview2" :
            file.Contains("WebUI", StringComparison.OrdinalIgnoreCase) ? "webui" : null;
        try
        {
            if (direct is not null) FrontendHost.Start(direct);
            else
            {
                if (!FrontendSupport.HasCompleteReport()) Application.Run(new SupportCheckForm());
                string? modeToLaunch = null;
                using (var launcher = new LauncherForm())
                {
                    if (launcher.ShowDialog() == DialogResult.OK)
                        modeToLaunch = launcher.ModeToLaunch;
                }
                if (modeToLaunch is not null) FrontendHost.Start(modeToLaunch);
            }
            return 0;
        }
        catch (Exception ex)
        {
            MessageBox.Show(ex.Message, "RD Flow Workbench", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    internal static string Desktop => Path.GetDirectoryName(Environment.ProcessPath ?? Application.ExecutablePath)!;
    internal static string AppRoot => Path.Combine(Desktop, "resources", "app");
    internal static string LocalData => Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RD Flow Workbench");
    internal static string DefaultSupportFile() => Path.Combine(LocalData, "frontend-support.json");
    internal static string Engine => Path.Combine(Desktop, "RD Flow 64 Workbench.exe");
    internal static string WebViewProfile => Path.Combine(LocalData, "WebView2");

    internal static string FindModelRoot()
    {
        string? configured = Environment.GetEnvironmentVariable("RD_FLOW_HOME");
        if (!string.IsNullOrWhiteSpace(configured) && File.Exists(Path.Combine(configured, "rdflow", "pipeline.py")))
            return Path.GetFullPath(configured);
        for (var directory = new DirectoryInfo(Desktop); directory is not null; directory = directory.Parent)
        {
            foreach (string candidate in new[] { directory.FullName, Path.Combine(directory.FullName, "rd-flow-64") })
                if (File.Exists(Path.Combine(candidate, "rdflow", "pipeline.py"))) return candidate;
        }
        throw new DirectoryNotFoundException(L10n.T("找不到 RD Flow 推理源码。请先运行 install_requirements_and_test_environment.cmd，或设置 RD_FLOW_HOME。", "RD Flow source not found. Run install_requirements_and_test_environment.cmd first, or set RD_FLOW_HOME."));
    }

    internal static string FindServicePython(string modelRoot)
    {
        string[] environments = [".venv", ".venv-cuda", ".venv-cuda-legacy", ".venv-xpu", ".venv-rocm"];
        foreach (string environment in environments)
        {
            string python = Path.Combine(modelRoot, environment, "Scripts", "python.exe");
            if (File.Exists(python)) return python;
        }
        throw new FileNotFoundException(L10n.T("找不到本机 Python 运行环境。请先运行 install_requirements_and_test_environment.cmd。", "No local Python environment found. Run install_requirements_and_test_environment.cmd first."));
    }
}

internal sealed class SupportCheckForm : Form
{
    public SupportCheckForm()
    {
        Text = L10n.T("RD Flow Workbench · 兼容性检查", "RD Flow Workbench · Compatibility check");
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false; MinimizeBox = false; ControlBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(480, 150);
        BackColor = Color.FromArgb(29, 30, 34); ForeColor = Color.FromArgb(238, 238, 242);
        Font = new Font("Segoe UI", 10F);
        Controls.Add(new Label { Text = L10n.T("正在检查本机启动方式", "Checking how the workbench can start"), Font = new Font("Segoe UI Semibold", 14F),
            AutoSize = true, Location = new Point(26, 24), ForeColor = Color.White });
        Controls.Add(new Label { Text = L10n.T("会依次启动检测 Electron、WebView2 和默认浏览器。", "Electron, WebView2 and the default browser are each tested in turn."), AutoSize = true,
            Location = new Point(28, 62), ForeColor = Color.FromArgb(174, 177, 187) });
        Controls.Add(new ProgressBar { Style = ProgressBarStyle.Marquee, MarqueeAnimationSpeed = 24,
            Location = new Point(28, 104), Size = new Size(424, 12) });
        Shown += (_, _) =>
        {
            var worker = new Thread(() =>
            {
                try { FrontendProbe.Run(Program.DefaultSupportFile()); }
                catch (Exception ex) { FrontendProbe.WriteFailure(Program.DefaultSupportFile(), ex); }
                try { BeginInvoke(new Action(Close)); } catch { }
            }) { IsBackground = true, Name = "RD Flow frontend checks" };
            worker.SetApartmentState(ApartmentState.STA);
            worker.Start();
        };
    }
}

internal enum Frontend { Electron, WebView2, WebUI }

// Probe results are cached on disk and outlive a language switch, so every
// message keeps both renderings and the UI picks one when it draws.
internal readonly struct Msg
{
    public Msg(string zh, string en) { Zh = zh; En = en; }
    public string Zh { get; }
    public string En { get; }
    public static implicit operator Msg(string text) => new(text, text);
}

internal sealed class ModeStatus
{
    [JsonPropertyName("supported")] public bool Supported { get; set; }
    [JsonPropertyName("message")] public string Message { get; set; } = "";
    [JsonPropertyName("messageEn")] public string MessageEn { get; set; } = "";
    [JsonIgnore] public string Text => L10n.Chinese || string.IsNullOrWhiteSpace(MessageEn) ? Message : MessageEn;
    [JsonPropertyName("noSandbox")] public bool NoSandbox { get; set; }
    // True when the check itself could not run (for example the local service
    // was missing). Such a result is not a capability verdict: the option must
    // stay selectable so a stale/failed probe cannot hard-disable a frontend.
    [JsonPropertyName("unknown")] public bool Unknown { get; set; }
}

internal sealed class SupportReport
{
    [JsonPropertyName("schema")] public int Schema { get; set; } = 2;
    [JsonPropertyName("checkedAt")] public DateTime CheckedAt { get; set; } = DateTime.Now;
    [JsonPropertyName("deployment")] public string Deployment { get; set; } = "";
    [JsonPropertyName("modes")] public Dictionary<string, ModeStatus> Modes { get; set; } = new();
}

internal static class FrontendSupport
{
    private static readonly JsonSerializerOptions JsonOptions = new() { WriteIndented = true };
    public static SupportReport Read()
    {
        try { return JsonSerializer.Deserialize<SupportReport>(File.ReadAllText(Program.DefaultSupportFile())) ?? new(); }
        catch { return new(); }
    }

    public static ModeStatus? Get(string key) => Read().Modes.TryGetValue(key, out var item) ? item : null;
    public static string DeploymentSignature()
    {
        string service = Path.Combine(Program.AppRoot, "backend", "web_server.py");
        static string Stamp(string file)
        {
            try { var info = new FileInfo(file); return info.Exists ? info.Length + ":" + info.LastWriteTimeUtc.Ticks : "missing"; }
            catch { return "unknown"; }
        }
        return string.Join("|", Stamp(Program.Engine), Stamp(service));
    }

    public static bool IsCurrent(SupportReport report)
    {
        return report.Schema == 2 && string.Equals(report.Deployment, DeploymentSignature(), StringComparison.Ordinal)
            && (DateTime.UtcNow - report.CheckedAt.ToUniversalTime()).TotalDays < 30;
    }

    public static bool HasCompleteReport()
    {
        var report = Read();
        return IsCurrent(report) && report.Modes.ContainsKey("electron") && report.Modes.ContainsKey("webview2") && report.Modes.ContainsKey("webui");
    }
    public static void Write(string file, SupportReport report)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(file))!);
        string temp = file + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(report, JsonOptions));
        File.Move(temp, file, true);
    }
}

internal sealed class LauncherForm : Form
{
    private readonly ComboBox select = new();
    private readonly Label info = new();
    private readonly Label modeLabel = new();
    private readonly Panel statusPanel = new();
    private readonly Panel statusAccent = new();
    private readonly Button start = new();
    private readonly Label sub = new();
    private readonly Button cancel = new();
    private readonly ComboBox language = new();
    private readonly Label languageLabel = new();
    private readonly Frontend[] options = [Frontend.Electron, Frontend.WebView2, Frontend.WebUI];
    public string? ModeToLaunch { get; private set; }

    public LauncherForm()
    {
        Text = "RD Flow Workbench";
        Icon = TryIcon();
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        MinimizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(720, 448);
        BackColor = Color.FromArgb(29, 30, 34);
        ForeColor = Color.FromArgb(238, 238, 242);
        Font = new Font("Segoe UI", 10F);

        var accent = new Panel { Dock = DockStyle.Top, Height = 4, BackColor = Color.FromArgb(244, 190, 108) };
        Controls.Add(accent);
        var heading = new Label { Text = "RD Flow", Font = new Font("Segoe UI Semibold", 24F), AutoSize = true,
            Location = new Point(36, 34), ForeColor = Color.White };
        sub = new Label { Text = L10n.T("选择工作台的启动方式", "Choose how the workbench opens"), AutoSize = false,
            Location = new Point(38, 91), Size = new Size(470, 30), TextAlign = ContentAlignment.MiddleLeft,
            ForeColor = Color.FromArgb(174, 177, 187) };
        Controls.Add(heading); Controls.Add(sub);

        languageLabel.Text = L10n.T("语言", "Language");
        languageLabel.AutoSize = false;
        languageLabel.TextAlign = ContentAlignment.MiddleLeft;
        languageLabel.Padding = new Padding(24, 0, 0, 0);
        languageLabel.ForeColor = Color.FromArgb(174, 177, 187);
        languageLabel.BackColor = Color.Transparent;
        languageLabel.Paint += (_, e) =>
        {
            e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            float y = (languageLabel.ClientSize.Height - 14) / 2F;
            using var pen = new Pen(Color.FromArgb(174, 177, 187), 1.35F);
            e.Graphics.DrawEllipse(pen, 2, y, 14, 14);
            e.Graphics.DrawEllipse(pen, 5.5F, y, 7, 14);
            e.Graphics.DrawLine(pen, 3, y + 5, 15, y + 5);
            e.Graphics.DrawLine(pen, 3, y + 9, 15, y + 9);
        };
        Controls.Add(languageLabel);
        select.DropDownStyle = ComboBoxStyle.DropDownList;
        select.DrawMode = DrawMode.OwnerDrawFixed;
        select.ItemHeight = 42;
        select.Font = new Font("Segoe UI", 12F);
        select.FlatStyle = FlatStyle.Flat;
        select.BackColor = Color.FromArgb(38, 39, 44);
        select.ForeColor = ForeColor;
        select.DropDownHeight = 190;
        select.IntegralHeight = false;
        select.Location = new Point(38, 177);
        select.Size = new Size(644, 48);
        select.DrawItem += DrawOption;
        foreach (var option in options) select.Items.Add(option);
        select.SelectedIndexChanged += (_, _) => RenderSelection();
        Controls.Add(select);

        modeLabel.Text = L10n.T("启动方式", "Startup mode");
        modeLabel.AutoSize = true;
        modeLabel.Location = new Point(38, 145);
        modeLabel.ForeColor = Color.FromArgb(218, 219, 224);
        modeLabel.Font = new Font("Segoe UI Semibold", 10F);
        Controls.Add(modeLabel);

        statusPanel.Location = new Point(38, 247);
        statusPanel.Size = new Size(644, 66);
        statusPanel.BackColor = Color.FromArgb(38, 39, 44);
        statusPanel.BorderStyle = BorderStyle.FixedSingle;
        Controls.Add(statusPanel);
        statusAccent.Location = new Point(0, 0);
        statusAccent.Size = new Size(3, 66);
        statusAccent.BackColor = Color.FromArgb(244, 190, 108);
        statusPanel.Controls.Add(statusAccent);
        info.Location = new Point(19, 10);
        info.Size = new Size(605, 44);
        info.ForeColor = Color.FromArgb(174, 177, 187);
        info.AutoEllipsis = true;
        info.Anchor = AnchorStyles.Top | AnchorStyles.Bottom | AnchorStyles.Left | AnchorStyles.Right;
        statusPanel.Controls.Add(info);

        var footerLine = new Panel { Location = new Point(38, 363), Size = new Size(644, 1), BackColor = Color.FromArgb(57, 58, 64) };
        Controls.Add(footerLine);

        cancel = new Button { Text = L10n.T("取消", "Cancel"), DialogResult = DialogResult.Cancel, FlatStyle = FlatStyle.Flat,
            Location = new Point(450, 381), Size = new Size(110, 44), BackColor = Color.FromArgb(43, 44, 49), ForeColor = ForeColor };
        // Application.Run(new LauncherForm()) does not honour DialogResult on its
        // own; without an explicit Close() the Cancel button appears dead.
        cancel.Click += (_, _) => Close();
        start.Text = L10n.T("启动", "Start");
        start.FlatStyle = FlatStyle.Flat;
        start.Location = new Point(572, 381);
        start.Size = new Size(110, 44);
        start.BackColor = Color.FromArgb(244, 190, 108);
        start.ForeColor = Color.FromArgb(35, 29, 22);
        start.Font = new Font("Segoe UI Semibold", 11F);
        start.Click += (_, _) => LaunchSelected();
        cancel.FlatAppearance.BorderColor = Color.FromArgb(65, 66, 72);
        cancel.FlatAppearance.BorderSize = 1;
        start.FlatAppearance.BorderSize = 0;
        Controls.Add(cancel); Controls.Add(start);

        language.DropDownStyle = ComboBoxStyle.DropDownList;
        language.FlatStyle = FlatStyle.Flat;
        language.Font = new Font("Segoe UI", 10F);
        language.BackColor = Color.FromArgb(38, 39, 44);
        language.ForeColor = ForeColor;
        language.Size = new Size(150, 34);
        language.Location = new Point(ClientSize.Width - 38 - language.Width, 38);
        foreach (string item in new[] { "System", "中文", "English" }) language.Items.Add(item);
        language.SelectedIndexChanged += (_, _) =>
        {
            var chosen = language.SelectedIndex switch { 1 => UiLanguage.Chinese, 2 => UiLanguage.English, _ => UiLanguage.System };
            LauncherSettings.Language = chosen;
            L10n.Setting = chosen;
            LauncherSettings.Save();
            ApplyLanguage();
        };
        Controls.Add(language);

        AcceptButton = start; CancelButton = cancel;

        int previous = Array.FindIndex(options, value => Key(value) == LauncherSettings.LastFrontend);
        select.SelectedIndex = previous < 0 ? 0 : previous;
        language.SelectedIndex = (int)LauncherSettings.Language;
        ApplyLanguage();
    }

    private static Icon TryIcon()
    {
        try { return new Icon(Path.Combine(Program.Desktop, "rd-icon.ico")); }
        catch { return SystemIcons.Application; }
    }

    private void DrawOption(object? sender, DrawItemEventArgs e)
    {
        if (e.Index < 0) return;
        var option = options[e.Index];
        var status = FrontendSupport.Get(Key(option));
        bool disabled = status is { Supported: false, Unknown: false };
        e.DrawBackground();
        using var brush = new SolidBrush(disabled ? Color.FromArgb(135, 137, 145) : ForeColor);
        string label = FrontendName(option) + (status is null ? L10n.T("  ·  尚未检测", "  ·  not checked") : status.Supported ? L10n.T("  ·  可用", "  ·  available") : status.Unknown ? L10n.T("  ·  待检测", "  ·  pending") : L10n.T("  ·  不支持", "  ·  unsupported"));
        TextRenderer.DrawText(e.Graphics, label, select.Font,
            new Rectangle(e.Bounds.X + 14, e.Bounds.Y, e.Bounds.Width - 26, e.Bounds.Height),
            brush.Color, TextFormatFlags.Left | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix);
        e.DrawFocusRectangle();
    }

    private void RenderSelection()
    {
        if (select.SelectedIndex < 0) return;
        var option = options[select.SelectedIndex];
        var status = FrontendSupport.Get(Key(option));
        start.Enabled = status?.Supported == true || status?.Unknown == true;
        start.BackColor = start.Enabled ? Color.FromArgb(244, 190, 108) : Color.FromArgb(74, 68, 61);
        info.ForeColor = status is { Supported: false, Unknown: false } ? Color.FromArgb(231, 139, 143) : Color.FromArgb(174, 177, 187);
        statusAccent.BackColor = status is { Supported: false, Unknown: false } ? Color.FromArgb(231, 139, 143) : Color.FromArgb(244, 190, 108);
        info.Text = status?.Supported == true
            ? select.SelectedIndex switch
            {
                0 => L10n.T("在 Electron 桌面窗口中打开工作台。", "Open the workbench in an Electron desktop window."),
                1 => L10n.T("在独立应用窗口中打开工作台。", "Open the workbench in its own app window."),
                _ => L10n.T("在默认浏览器中打开；后端服务窗口会保持运行。", "Opens in your default browser; the backend console stays open.")
            }
            : status?.Text ?? L10n.T("尚未检测启动兼容性。请先运行 install_requirements_and_test_environment.cmd。", "Startup compatibility has not been checked yet. Run install_requirements_and_test_environment.cmd first.");
        select.Invalidate();
    }

    private void ApplyLanguage()
    {
        sub.Text = L10n.T("选择工作台的启动方式", "Choose how the workbench opens");
        modeLabel.Text = L10n.T("启动方式", "Startup mode");
        cancel.Text = L10n.T("取消", "Cancel");
        start.Text = L10n.T("启动", "Start");
        languageLabel.Text = L10n.T("语言", "Language");
        languageLabel.Size = new Size(TextRenderer.MeasureText(languageLabel.Text, languageLabel.Font).Width + 28, language.Height);
        languageLabel.Location = new Point(language.Left - languageLabel.Width - 10, language.Top);
        languageLabel.Invalidate();
        select.Invalidate();
        RenderSelection();
    }

    private void LaunchSelected()
    {
        if (select.SelectedIndex < 0) return;
        var mode = options[select.SelectedIndex];
        var status = FrontendSupport.Get(Key(mode));
        // Unknown means the previous check could not run (e.g. the service was
        // missing). Let the user try anyway; FrontendHost.Start will surface a
        // real error if the frontend is genuinely unavailable.
        if (status is not null && status.Supported == false && status.Unknown == false) return;
        LauncherSettings.LastFrontend = Key(mode);
        LauncherSettings.Save();
        ModeToLaunch = Key(mode);
        DialogResult = DialogResult.OK;
        Close();
    }

    internal static string Key(Frontend value) => value switch { Frontend.Electron => "electron", Frontend.WebView2 => "webview2", _ => "webui" };
    internal static string FrontendName(Frontend value) => value switch { Frontend.Electron => "Electron", Frontend.WebView2 => "WebView2", _ => L10n.T("WebUI（默认浏览器）", "WebUI (default browser)") };
    internal static string FrontendName(string value) => value switch { "electron" => "Electron", "webview2" => "WebView2", _ => L10n.T("WebUI（默认浏览器）", "WebUI (default browser)") };
}

internal sealed class LocalService : IDisposable
{
    private readonly Process process;
    public string Url { get; }
    public string Token { get; }
    public string ReadyFile { get; }
    public bool HasExited
    {
        get
        {
            try { return process.HasExited; }
            catch (InvalidOperationException) { return true; }
        }
    }

    private LocalService(Process child, string url, string token, string readyFile)
    { process = child; process.EnableRaisingEvents = true; Url = url; Token = token; ReadyFile = readyFile; }

    /// <param name="visibleConsole">
    /// Run the service in its own visible console window instead of hidden.
    /// The user closes that window to stop the backend, so this mode is paired
    /// with Detach(): the launcher must not outlive or kill the window.
    /// </param>
    public static async Task<LocalService> Start(string mode, string? readyOverride = null, bool visibleConsole = false)
    {
        string modelRoot = Program.FindModelRoot();
        string python = Program.FindServicePython(modelRoot);
        string serviceScript = Path.Combine(Program.AppRoot, "backend", "web_server.py");
        if (!File.Exists(serviceScript)) throw new FileNotFoundException(L10n.T("找不到独立本机服务程序。", "The standalone local service script is missing."), serviceScript);
        Directory.CreateDirectory(Path.Combine(Program.LocalData, "service"));
        string ready = readyOverride ?? Path.Combine(Program.LocalData, "service", Guid.NewGuid().ToString("N") + ".json");
        File.Delete(ready); File.Delete(ready + ".client");
        int port;
        using (var listener = new TcpListener(IPAddress.Loopback, 0)) { listener.Start(); port = ((IPEndPoint)listener.LocalEndpoint).Port; }
        string token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
        // The launcher is a WinExe, so it owns no console. Leaving CreateNoWindow
        // off therefore makes Windows allocate a fresh console for the service,
        // which is the window the user closes to stop the backend. The hidden
        // path keeps CreateNoWindow on and shows nothing.
        var info = new ProcessStartInfo(python) { UseShellExecute = false,
            CreateNoWindow = !visibleConsole,
            WindowStyle = visibleConsole ? ProcessWindowStyle.Normal : ProcessWindowStyle.Hidden,
            WorkingDirectory = modelRoot };
        foreach (string arg in new[] { "-B", serviceScript, "--app-root", Program.AppRoot,
            "--model-root", modelRoot, "--ready-file", ready, "--port", port.ToString(), "--token", token })
            info.ArgumentList.Add(arg);
        Process child = Process.Start(info) ?? throw new InvalidOperationException(L10n.T("无法启动本机工作台服务。", "The local workbench service could not start."));
        try
        {
            var until = DateTime.UtcNow.AddSeconds(50);
            while (DateTime.UtcNow < until)
            {
                if (child.HasExited) throw new InvalidOperationException(L10n.T("工作台服务提前退出，退出码 ", "The workbench service exited early with code ") + child.ExitCode + "。");
                if (File.Exists(ready))
                {
                    using var doc = JsonDocument.Parse(await File.ReadAllTextAsync(ready));
                    string url = doc.RootElement.GetProperty("url").GetString()!;
                    using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(4) };
                    client.DefaultRequestHeaders.Add("X-RD-Flow-Token", token);
                    var response = await client.GetAsync(new Uri(new Uri(url), "/api/health"));
                    response.EnsureSuccessStatusCode();
                    return new LocalService(child, url, token, ready);
                }
                await Task.Delay(250);
            }
            throw new TimeoutException(L10n.T("等待工作台本机服务启动超时。", "Timed out waiting for the local workbench service to start."));
        }
        catch { try { child.Kill(true); } catch { } throw; }
    }

    public async Task WaitForClientAsync(TimeSpan timeout)
    {
        var until = DateTime.UtcNow + timeout;
        while (DateTime.UtcNow < until)
        {
            if (File.Exists(ReadyFile + ".client")) return;
            if (process.HasExited) throw new InvalidOperationException(L10n.T("工作台服务已退出。", "The workbench service has exited."));
            await Task.Delay(150);
        }
        throw new TimeoutException(L10n.T("前端没有完成本机页面连接。", "The frontend did not finish connecting to the local page."));
    }

    // Hand the child over to Windows so closing the launcher cannot take the
    // visible console down with it, and stop tracking its lifetime.
    public void Detach() => process.Dispose();

    public void Dispose()
    {
        // An update can replace the original Electron service while the host
        // window remains open. Stop whichever process currently owns this
        // loopback port, rather than only killing the original child process.
        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(1) };
            using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(new Uri(Url), "/api/shutdown"));
            request.Headers.Add("X-RD-Flow-Token", Token);
            request.Headers.Add("Origin", new Uri(Url).GetLeftPart(UriPartial.Authority));
            request.Content = new ByteArrayContent([]);
            client.Send(request);
        }
        catch { }
        try
        {
            if (!process.HasExited && !process.WaitForExit(1800)) process.Kill(true);
        }
        catch { }
        try { File.Delete(ReadyFile); File.Delete(ReadyFile + ".client"); } catch { }
        process.Dispose();
    }
}

internal static class FrontendHost
{
    public static void Start(string mode)
    {
        var status = FrontendSupport.Get(mode);
        if (status?.Supported != true && status?.Unknown != true)
            throw new InvalidOperationException(status?.Text ?? L10n.T("尚未检测此启动方式。请先运行 install_requirements_and_test_environment.cmd。", "This launch mode has not been checked yet. Run install_requirements_and_test_environment.cmd first."));
        if (mode == "electron")
        {
            Process.Start(new ProcessStartInfo(Program.Engine) { UseShellExecute = true, WorkingDirectory = Program.Desktop,
                Arguments = "--rd-flow-mode=electron" });
            return;
        }
        // WebUI keeps the backend in a real console window so the service is
        // visible and the user stops it by closing that window. The launcher
        // hands the child over (Detach) instead of owning its lifetime, then
        // exits; closing the console sends CTRL_CLOSE and ends Python.
        if (mode == "webui")
        {
            // Start() is async, and the launcher runs this from the UI thread. Waiting for it
            // there deadlocks: every continuation of the method needs the same message loop that
            // the wait has blocked. Start it on the pool instead and only wait for the result.
            var browserService = Task.Run(() => LocalService.Start(mode, visibleConsole: true)).GetAwaiter().GetResult();
            string browserUrl = browserService.Url;
            browserService.Detach();
            Process.Start(new ProcessStartInfo(browserUrl) { UseShellExecute = true });
            return;
        }
        // WebView2 hosts the page in-process, so the window owns the service.
        using var service = Task.Run(() => LocalService.Start(mode)).GetAwaiter().GetResult();
        // The WebView2 bridge reads its access token from the URL query string.
        // Without it /api/client-ready returns 403 and the launcher never sees
        // the client marker, so the mode looks "unsupported".
        // service.Url already carries ?token=... (see web_server.py ready payload).
        Application.Run(new WebViewWindow(service, service.Url));
    }
}

internal sealed class WebViewWindow : Form
{
    private readonly LocalService service;
    private readonly WebView2 webView = new() { Dock = DockStyle.Fill };
    private readonly System.Windows.Forms.Timer serviceMonitor = new() { Interval = 500 };
    private bool closing;
    private readonly string pageUrl;
    public WebViewWindow(LocalService activeService, string url)
    {
        service = activeService;
        pageUrl = url;
        Text = "RD Flow Workbench · WebView2";
        Icon = TryIcon();
        BackColor = Color.FromArgb(29, 30, 34); Controls.Add(webView);
        Shown += async (_, _) => await LoadWorkbench();
        FormClosing += (_, _) => closing = true;
        serviceMonitor.Tick += (_, _) => { if (!closing && service.HasExited) Close(); };
        serviceMonitor.Start();
        FormClosed += (_, _) => { serviceMonitor.Stop(); serviceMonitor.Dispose(); };
    }
    // Electron's BrowserWindow width/height are device-independent pixels, while a
    // WinForms Form.Width is physical pixels. Scale by the monitor DPI so both
    // frontends open at the same visual size (1140x820, min 580x500).
    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        float scale = DeviceDpi / 96f;
        MinimumSize = new Size((int)Math.Round(580 * scale), (int)Math.Round(500 * scale));
        Size = new Size((int)Math.Round(1140 * scale), (int)Math.Round(820 * scale));
    }
    private static Icon TryIcon() { try { return new Icon(Path.Combine(Program.Desktop, "rd-icon.ico")); } catch { return SystemIcons.Application; } }
    private async Task LoadWorkbench()
    {
        try
        {
            Directory.CreateDirectory(Program.WebViewProfile);
            var environment = await CoreWebView2Environment.CreateAsync(null, Program.WebViewProfile);
            await webView.EnsureCoreWebView2Async(environment);
            webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
            webView.CoreWebView2.Settings.AreDevToolsEnabled = false;
            webView.Source = new Uri(pageUrl);
            await service.WaitForClientAsync(TimeSpan.FromSeconds(25));
        }
        catch (Exception ex)
        {
            if (!closing) MessageBox.Show(L10n.T("WebView2 启动失败：\n", "WebView2 failed to start:\n") + ex.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }
}

internal static class FrontendProbe
{
    public static void WriteFailure(string output, Exception error)
    {
        try
        {
            var report = new SupportReport();
            report.Deployment = FrontendSupport.DeploymentSignature();
            string detail = "兼容性检查未能完成：" + error.Message;
            string detailEn = "The compatibility check could not finish: " + error.Message;
            foreach (string key in new[] { "electron", "webview2", "webui" })
                report.Modes[key] = new ModeStatus { Supported = false, Unknown = true, Message = detail, MessageEn = detailEn };
            FrontendSupport.Write(output, report);
        }
        catch { }
    }

    public static int Run(string output)
    {
        Directory.CreateDirectory(Program.LocalData);
        try { File.Delete(output); } catch { }
        var report = new SupportReport { Deployment = FrontendSupport.DeploymentSignature() };
        var electron = ProbeElectron();
        report.Modes["electron"] = electron;

        var service = ProbeService("webui");
        if (!service.ok)
        {
            // A missing local service is a deployment/setup problem, not a
            // verdict that WebUI or WebView2 is unsupported. Mark unknown so
            // the selector stays usable and a later probe can re-check.
            report.Modes["webui"] = new ModeStatus
            {
                Supported = false, Unknown = true,
                Message = "本机工作台服务未能启动，WebUI 暂未检测。" + service.message.Zh,
                MessageEn = "The local workbench service did not start, so WebUI was not checked. " + service.message.En
            };
            report.Modes["webview2"] = new ModeStatus
            {
                Supported = false, Unknown = true,
                Message = "本机工作台服务未能启动，WebView2 暂未检测。" + service.message.Zh,
                MessageEn = "The local workbench service did not start, so WebView2 was not checked. " + service.message.En
            };
            FrontendSupport.Write(output, report);
            return 0;
        }

        using (service.service!)
        {
            var browser = ProbeBrowser(service.service!, "webui");
            report.Modes["webui"] = new ModeStatus { Supported = browser.ok,
                Message = browser.message.Zh, MessageEn = browser.message.En };
            var embedded = ProbeWebView(service.service!);
            report.Modes["webview2"] = new ModeStatus { Supported = embedded.ok,
                Message = embedded.message.Zh, MessageEn = embedded.message.En };
        }
        FrontendSupport.Write(output, report);
        return 0;
    }

    private static ModeStatus ProbeElectron()
    {
        var first = RunElectronWindowProbe(false);
        if (first.ok) return new() { Supported = true,
            Message = "Electron 窗口和工作台页面已通过启动检查。",
            MessageEn = "The Electron window and workbench page passed the startup check." };
        var fallback = RunElectronWindowProbe(true);
        if (fallback.ok) return new() { Supported = true, NoSandbox = true,
            Message = "Electron 需要兼容启动参数才能打开窗口；已验证该启动方式。",
            MessageEn = "Electron needs compatibility flags to open its window; that launch mode was verified." };
        return new() { Supported = false,
            Message = "Electron 未能打开工作台窗口（默认和兼容启动方式均失败）。" + fallback.message.Zh,
            MessageEn = "Electron could not open the workbench window (both the default and compatibility launch failed). " + fallback.message.En };
    }

    private static (bool ok, Msg message) RunElectronWindowProbe(bool noSandbox)
    {
        string folder = Path.Combine(Program.LocalData, "frontend-probe", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        string marker = Path.Combine(folder, "electron.json");
        try
        {
            var info = new ProcessStartInfo(Program.Engine) { UseShellExecute = false, CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden, WorkingDirectory = Program.Desktop };
            info.ArgumentList.Add("--rd-flow-probe-file=" + marker);
            // Exercise the same writable LocalAppData profile the installed app uses.
            info.ArgumentList.Add("--rd-flow-user-data=" + Program.LocalData);
            if (noSandbox) info.ArgumentList.Add("--no-sandbox");
            using var process = Process.Start(info);
            if (process is null) return (false, new Msg("无法创建 Electron 进程。", "The Electron process could not be created."));
            // The workbench writes its probe marker as soon as the page loads;
            // 12s is ample and avoids two 30s stalls on first launch.
            var until = DateTime.UtcNow.AddSeconds(12);
            while (DateTime.UtcNow < until)
            {
                if (File.Exists(marker))
                {
                    using var doc = JsonDocument.Parse(File.ReadAllText(marker));
                    bool ok = doc.RootElement.GetProperty("ok").GetBoolean();
                    if (!process.WaitForExit(5000)) { try { process.Kill(true); } catch { } }
                    return (ok, ok
                        ? new Msg("Electron 页面已加载。", "The Electron page loaded.")
                        : new Msg(doc.RootElement.GetProperty("error").GetString() ?? "页面加载失败。", "The page failed to load."));
                }
                if (process.HasExited) return (false, new Msg("Electron 进程退出码 " + process.ExitCode + "。", "The Electron process exited with code " + process.ExitCode + "."));
                Thread.Sleep(150);
            }
            try { process.Kill(true); } catch { }
            return (false, new Msg("Electron 页面启动超时。", "The Electron page timed out while starting."));
        }
        catch (Exception ex) { return (false, ex.Message); }
        finally { try { Directory.Delete(folder, true); } catch { } }
    }

    private static (bool ok, bool noSandbox, Msg message, LocalService? service) ProbeService(string mode)
    {
        LocalService? service = null;
        try
        {
            service = LocalService.Start(mode,
                Path.Combine(Program.LocalData, "frontend-probe", mode + "-" + Guid.NewGuid().ToString("N") + ".json"))
                .GetAwaiter().GetResult();
            return (true, false, new Msg("独立 Python 本机服务已启动。", "The standalone Python local service started."), service);
        }
        catch (Exception ex) { service?.Dispose(); return (false, false, ex.Message, null); }
    }

    private static (bool ok, Msg message) ProbeBrowser(LocalService service, string mode)
    {
        string browser = FindDefaultBrowser();
        string profile = Path.Combine(Program.LocalData, "frontend-probe", "browser-" + Guid.NewGuid().ToString("N"));
        if (string.IsNullOrWhiteSpace(browser) || !File.Exists(browser))
            return (false, new Msg("Windows 没有可自动测试的默认浏览器。请设置 Edge、Chrome 或 Firefox 为默认浏览器。", "Windows has no default browser that can be tested automatically. Set Edge, Chrome or Firefox as the default browser."));
        Process? process = null;
        try
        {
            Directory.CreateDirectory(profile);
            string url = service.Url;
            var info = new ProcessStartInfo(browser) { UseShellExecute = false, CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden };
            string name = Path.GetFileName(browser).ToLowerInvariant();
            if (name.Contains("msedge") || name.Contains("chrome") || name.Contains("brave") ||
                name.Contains("vivaldi") || name.Contains("opera") || name.Contains("chromium"))
            {
                info.ArgumentList.Add("--headless=new"); info.ArgumentList.Add("--disable-gpu");
                info.ArgumentList.Add("--no-first-run"); info.ArgumentList.Add("--no-default-browser-check");
                info.ArgumentList.Add("--user-data-dir=" + profile); info.ArgumentList.Add("--dump-dom"); info.ArgumentList.Add(url);
            }
            else if (name.Contains("firefox"))
            {
                info.ArgumentList.Add("-headless"); info.ArgumentList.Add("-no-remote");
                info.ArgumentList.Add("-profile"); info.ArgumentList.Add(profile); info.ArgumentList.Add(url);
            }
            else return (false, new Msg("检测到的默认浏览器暂不支持静默兼容性探测：" + name, "The detected default browser does not support silent probing: " + name));
            process = Process.Start(info);
            if (process is null) return (false, new Msg("无法启动默认浏览器进行本机页面检查。", "The default browser could not be started for the local page check."));
            try { service.WaitForClientAsync(TimeSpan.FromSeconds(25)).GetAwaiter().GetResult(); }
            catch
            {
                return (false, new Msg("默认浏览器未能加载工作台页面并连接本机服务。", "The default browser did not load the workbench page and connect to the local service."));
            }
            return (true, new Msg("已使用默认浏览器加载工作台，并确认页面连通本机服务。", "The workbench loaded in the default browser and the page reached the local service."));
        }
        catch (Exception ex) { return (false, new Msg("浏览器页面检查失败：" + ex.Message, "The browser page check failed: " + ex.Message)); }
        finally
        {
            try { if (process is { HasExited: false }) process.Kill(true); } catch { }
            try { process?.WaitForExit(3000); } catch { }
            process?.Dispose();
            try { Directory.Delete(profile, true); } catch { }
        }
    }

    private static string FindDefaultBrowser()
    {
        try
        {
            using var userChoice = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice");
            string? progId = userChoice?.GetValue("ProgId") as string;
            if (string.IsNullOrEmpty(progId)) return "";
            using var command = Registry.ClassesRoot.OpenSubKey(progId + @"\shell\open\command");
            string? raw = command?.GetValue(null) as string;
            if (string.IsNullOrWhiteSpace(raw)) return "";
            raw = Environment.ExpandEnvironmentVariables(raw.Trim());
            if (raw.StartsWith('"'))
            {
                int end = raw.IndexOf('"', 1);
                return end > 1 ? raw[1..end] : "";
            }
            int space = raw.IndexOf(' ');
            string path = space < 0 ? raw : raw[..space];
            return path.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? path : "";
        }
        catch { return ""; }
    }

    private static (bool ok, Msg message) ProbeWebView(LocalService service)
    {
        try
        {
            string marker = service.ReadyFile + ".client";
            File.Delete(marker);
            RunHiddenWebView(service.Url, marker);
            service.WaitForClientAsync(TimeSpan.FromSeconds(25)).GetAwaiter().GetResult();
            return (true, new Msg("WebView2 Runtime 已创建控件，工作台页面也已连通本机服务。", "The WebView2 runtime created the control and the workbench page reached the local service."));
        }
        catch (Exception ex) { return (false, new Msg("WebView2 启动检查失败：" + ex.Message, "The WebView2 startup check failed: " + ex.Message)); }
    }

    private static void RunHiddenWebView(string url, string readyMarker)
    {
        using var form = new Form { Text = "RD Flow WebView2 check", Width = 900, Height = 700,
            ShowInTaskbar = false, StartPosition = FormStartPosition.Manual, Location = new Point(-2000, -2000), Opacity = 0.01 };
        var view = new WebView2 { Dock = DockStyle.Fill };
        form.Controls.Add(view);
        var timer = new System.Windows.Forms.Timer { Interval = 125 };
        timer.Tick += (_, _) => { if (File.Exists(readyMarker)) form.Close(); };
        timer.Start();
        form.FormClosed += (_, _) => timer.Dispose();
        form.Shown += async (_, _) =>
        {
            try
            {
                Directory.CreateDirectory(Program.WebViewProfile);
                var environment = await CoreWebView2Environment.CreateAsync(null, Program.WebViewProfile);
                await view.EnsureCoreWebView2Async(environment);
                view.Source = new Uri(url);
                var until = DateTime.UtcNow.AddSeconds(22);
                while (!File.Exists(readyMarker) && DateTime.UtcNow < until && !form.IsDisposed)
                    await Task.Delay(100);
            }
            catch { }
            if (!form.IsDisposed) form.Close();
        };
        Application.Run(form);
    }
}
