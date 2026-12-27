// Only bundled with the desktop distribution. No elevation, HKLM access or shell interpreter.
using System;
using System.IO;
using System.Text;
using Microsoft.Win32;

static class InstalledMenu {
    private const string Key = @"Software\Classes\*\shell\Mutabo";

    static string Read() {
        using (var command = Registry.CurrentUser.OpenSubKey(Key + @"\command"))
            return command == null ? null : (string)command.GetValue("");
    }

    static int Main(string[] args) {
        var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        try {
            if (args.Length == 1 && args[0] == "read") {
                output.WriteLine(String.IsNullOrEmpty(Read()) ? "off" : "on");
                return 0;
            }
            if (args.Length == 1 && args[0] == "off") {
                Registry.CurrentUser.DeleteSubKeyTree(Key, false);
                if (Read() != null) throw new InvalidOperationException();
                output.WriteLine("off");
                return 0;
            }
            if (args.Length != 4 || args[0] != "on") return 2;
            var value = "\"" + args[1] + "\" \"%1\"";
            using (var entry = Registry.CurrentUser.CreateSubKey(Key)) {
                entry.SetValue("MUIVerb", args[2]);
                entry.SetValue("Icon", "\"" + args[1] + "\",0");
                entry.SetValue("MultiSelectModel", "Player");
                entry.SetValue("AppliesTo", args[3]);
                using (var command = entry.CreateSubKey("command")) command.SetValue("", value);
            }
            if (Read() != value) throw new InvalidOperationException();
            output.WriteLine("on");
            return 0;
        } catch (Exception error) {
            Console.Error.WriteLine(error.GetType().Name);
            return 1;
        }
    }
}
