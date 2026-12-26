// Reads or changes whether Windows opens the Store version at login, and prints the state. Windows only lets programs from inside
// the package reach its startup task: PowerShell, which the app uses elsewhere, is not one of them.
using System;
using System.Threading;
using Windows.ApplicationModel;
using Windows.Foundation;

static class Program
{
    static int Main(string[] args)
    {
        try
        {
            StartupTask task = Wait(StartupTask.GetAsync("MutaboStartup"));
            string mode = args.Length > 0 ? args[0] : "read";
            if (mode == "on") Wait(task.RequestEnableAsync());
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

    static T Wait<T>(IAsyncOperation<T> operation)
    {
        while (operation.Status == AsyncStatus.Started) Thread.Sleep(10);
        return operation.GetResults();
    }
}
