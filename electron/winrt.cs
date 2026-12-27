using System.Threading;
using Windows.Foundation;

// The in-box compiler reads individual WinMetadata files. AsTask requires the SDK's combined Windows.winmd.
// These single-purpose processes are bounded by their parent and run on a non-UI thread.
static class WinRt {
    public static T Wait<T>(IAsyncOperation<T> operation) {
        while (operation.Status == AsyncStatus.Started) Thread.Sleep(10);
        return operation.GetResults();
    }
}
