using System;
using System.Runtime.InteropServices;

static class TestTabs {
    static object Match(long active, params long[] tabs) {
        return ExplorerSelection.Match(tabs, 10, active, t => 10, t => (long)t);
    }

    static void Reject(Action test) {
        try { test(); }
        catch (InvalidOperationException) { return; }
        throw new Exception("Accepted an ambiguous or stale selection");
    }

    static void Main() {
        if ((long)Match(2, 1, 2) != 2 || (long)Match(0, 1) != 1) throw new Exception("Wrong tab");
        Reject(() => Match(3, 1, 2));
        Reject(() => Match(0, 1, 2));
        Reject(() => Match(1, 1, 1));
        int attempts = 0;
        bool live = true;
        Reject(() => ExplorerSelection.Read(() => live, () => { live = false; return "stale"; }, () => {}));
        int good = ExplorerSelection.Read(() => true, () => {
            if (++attempts == 1) throw new COMException();
            return 42;
        }, () => {});
        if (good != 42 || attempts != 2) throw new Exception("No fresh snapshot");
        attempts = 0;
        try {
            ExplorerSelection.Read<int>(() => true, () => { attempts++; throw new COMException(); }, () => {});
        } catch (COMException) {
            if (attempts == 2) return;
        }
        throw new Exception("Lost COM error");
    }
}
