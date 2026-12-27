// Windows OCR is a WinRT API. Keep the same JSON protocol for installed and packaged copies.
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Web.Script.Serialization;
using Windows.Globalization;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage;

static class Program {
    private const string Engine = "Windows.Media.Ocr";

    private static object Probe() {
        var languages = OcrEngine.AvailableRecognizerLanguages.Select(language => language.LanguageTag).ToArray();
        var user = OcrEngine.TryCreateFromUserProfileLanguages();
        return new {
            ok = true, engine = Engine, available = languages.Length > 0, languages,
            defaultLanguage = user == null ? "" : user.RecognizerLanguage.LanguageTag,
            maxDimension = OcrEngine.MaxImageDimension
        };
    }

    private static object Recognize(string path, string language) {
        var engine = OcrEngine.TryCreateFromLanguage(new Language(language));
        if (engine == null) throw new InvalidOperationException("No recognizer for language " + language);
        var file = StorageFile.GetFileFromPathAsync(Path.GetFullPath(path)).AsTask().GetAwaiter().GetResult();
        using (var stream = file.OpenAsync(FileAccessMode.Read).AsTask().GetAwaiter().GetResult()) {
            var decoder = BitmapDecoder.CreateAsync(stream).AsTask().GetAwaiter().GetResult();
            using (var bitmap = decoder.GetSoftwareBitmapAsync().AsTask().GetAwaiter().GetResult()) {
                var result = engine.RecognizeAsync(bitmap).AsTask().GetAwaiter().GetResult();
                var lines = result.Lines.Select(line => line.Text).ToArray();
                return new { ok = true, engine = Engine, language, lines, text = String.Join("\n", lines) };
            }
        }
    }

    static int Main(string[] args) {
        var json = new JavaScriptSerializer();
        var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        try {
            object reply;
            if (args.Length == 1 && args[0] == "probe") reply = Probe();
            else if (args.Length == 3 && args[0] == "recognize") reply = Recognize(args[1], args[2]);
            else throw new ArgumentException("Expected probe or recognize <image> <language>");
            output.WriteLine(json.Serialize(reply));
            return 0;
        } catch (Exception error) {
            output.WriteLine(json.Serialize(new { ok = false, available = false, error = error.Message }));
            return 1;
        }
    }
}
