using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

internal static class ModeStub
{
    [STAThread]
    private static void Main()
    {
#if RD_FLOW_WEBVIEW2
        const string mode = "webview2";
#else
        const string mode = "webui";
#endif
        try
        {
            string folder = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
            string launcher = Path.Combine(folder, "RD Flow 64 Launcher.exe");
            if (!File.Exists(launcher)) throw new FileNotFoundException("找不到 RD Flow 启动器。", launcher);
            Process.Start(new ProcessStartInfo(launcher, "--launch=" + mode)
            { UseShellExecute = true, WorkingDirectory = folder });
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "RD Flow Workbench", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
