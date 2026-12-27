// Reads or changes whether Windows opens the Store version at login, and prints the state. Windows only lets programs from inside
// the package reach its startup task.
using System;
using Windows.ApplicationModel;

static class Program
{
    static int Main(string[] args)
    {
        try
        {
            StartupTask task = WinRt.Wait(StartupTask.GetAsync("MutaboStartup"));
            string mode = args.Length > 0 ? args[0] : "read";
            if (mode == "on") WinRt.Wait(task.RequestEnableAsync());
            if (mode == "off") task.Disable();
            Console.WriteLine(task.State);
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
