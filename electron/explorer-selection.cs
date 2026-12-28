using System;
using System.Collections;

// Kept independent of COM so races can be exercised deterministically against the compiled code.
static class ExplorerSelection {
    public static object Match(IEnumerable windows, long hwnd, long active, Func<object, long> owner, Func<object, long> tab) {
        object match = null;
        foreach (object window in windows) {
            if (owner(window) != hwnd) continue;
            if (active != 0 && tab(window) != active) continue;
            if (match != null) throw new InvalidOperationException("Ambiguous Explorer tab");
            match = window;
        }
        if (match == null) throw new InvalidOperationException("No matching Explorer tab");
        return match;
    }

    public static T Read<T>(Func<bool> stillActive, Func<T> read, Action reset) {
        for (int attempt = 0; ; attempt++) {
            if (!stillActive()) throw new InvalidOperationException("Explorer selection changed");
            try {
                T snapshot = read();
                if (!stillActive()) throw new InvalidOperationException("Explorer selection changed");
                return snapshot;
            } catch {
                reset();
                if (attempt != 0) throw;
            }
        }
    }
}
