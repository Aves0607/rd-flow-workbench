using System.Globalization;
using System.Text.Json;

namespace RdFlowLauncher;

internal enum UiLanguage { System, Chinese, English }

internal static class L10n
{
    internal static UiLanguage Setting { get; set; } = UiLanguage.System;

    internal static bool Chinese => Setting switch
    {
        UiLanguage.Chinese => true,
        UiLanguage.English => false,
        _ => CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"
    };

    internal static string T(string chinese, string english) => Chinese ? chinese : english;

    internal static string Key(UiLanguage value) => value switch
    {
        UiLanguage.Chinese => "zh",
        UiLanguage.English => "en",
        _ => "system"
    };

    internal static UiLanguage Parse(string? value) => value switch
    {
        "zh" => UiLanguage.Chinese,
        "en" => UiLanguage.English,
        _ => UiLanguage.System
    };
}

internal static class LauncherSettings
{
    internal static string LastFrontend = "electron";
    internal static UiLanguage Language = UiLanguage.System;

    private static string Path_ => System.IO.Path.Combine(Program.LocalData, "launcher.json");

    internal static void Load()
    {
        try
        {
            using var doc = JsonDocument.Parse(System.IO.File.ReadAllText(Path_));
            var root = doc.RootElement;
            if (root.TryGetProperty("lastFrontend", out var mode) && mode.GetString() is { Length: > 0 } key)
                LastFrontend = key;
            if (root.TryGetProperty("language", out var language))
                Language = L10n.Parse(language.GetString());
        }
        catch { }
        L10n.Setting = Language;
    }

    internal static void Save()
    {
        try
        {
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(Path_)!);
            System.IO.File.WriteAllText(Path_, JsonSerializer.Serialize(new { lastFrontend = LastFrontend, language = L10n.Key(Language) }));
        }
        catch { }
    }
}
