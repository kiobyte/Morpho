param(
  [ValidateSet("probe", "recognize")]
  [string]$Mode = "probe",
  [string]$ImagePath = "",
  [string]$Language = "auto"
)

$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Write-JsonResult([hashtable]$Obj) {
  $json = $Obj | ConvertTo-Json -Compress -Depth 6
  [Console]::Out.WriteLine($json)
}

try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Storage.StorageFile, Windows.Foundation, ContentType = WindowsRuntime]
  $null = [Windows.Globalization.Language, Windows.Foundation, ContentType = WindowsRuntime]

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and
    $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]

  function Await-WinRtOp($WinRtTask, $ResultType) {
    $netTask = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
  }

  $langs = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })

  if ($Mode -eq "probe") {
    Write-JsonResult @{
      ok = $true
      available = ($langs.Count -gt 0)
      engine = "Windows.Media.Ocr"
      languages = $langs
    }
    exit 0
  }

  if (-not $ImagePath -or -not (Test-Path -LiteralPath $ImagePath)) {
    Write-JsonResult @{ ok = $false; error = "Image file not found" }
    exit 1
  }

  if ($langs.Count -eq 0) {
    Write-JsonResult @{ ok = $false; error = "No Windows OCR language packs installed" }
    exit 1
  }

  $engine = $null
  $selectedTag = ""

  if ($Language -and $Language -ne "auto") {
    $candidates = @()
    switch ($Language) {
      "zh-Hans" { $candidates = @("zh-Hans-CN", "zh-CN", "zh-Hans", "zh-SG") }
      "zh-Hant" { $candidates = @("zh-Hant-TW", "zh-Hant-HK", "zh-TW", "zh-Hant") }
      "zh+en"   { $candidates = @("zh-Hans-CN", "zh-CN", "zh-Hans", "en-US", "en-GB") }
      "en"      { $candidates = @("en-US", "en-GB", "en") }
      "ja"      { $candidates = @("ja-JP", "ja") }
      default   { $candidates = @($Language) }
    }
    foreach ($cand in $candidates) {
      $matchedTag = $langs | Where-Object { $_ -ieq $cand -or $_.StartsWith($cand, [System.StringComparison]::OrdinalIgnoreCase) } | Select-Object -First 1
      if ($matchedTag) {
        $langObj = [Windows.Globalization.Language]::new($matchedTag)
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langObj)
        if ($null -ne $engine) {
          $selectedTag = $matchedTag
          break
        }
      }
    }
  }

  if ($null -eq $engine) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    if ($null -ne $engine) {
      $selectedTag = $engine.RecognizerLanguage.LanguageTag
    }
  }

  if ($null -eq $engine) {
    $firstTag = $langs[0]
    $langObj = [Windows.Globalization.Language]::new($firstTag)
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langObj)
    $selectedTag = $firstTag
  }

  if ($null -eq $engine) {
    Write-JsonResult @{ ok = $false; error = "Failed to initialize Windows.Media.Ocr engine" }
    exit 1
  }

  $fullPath = (Resolve-Path -LiteralPath $ImagePath).Path
  $storageFile = Await-WinRtOp ([Windows.Storage.StorageFile]::GetFileFromPathAsync($fullPath)) ([Windows.Storage.StorageFile])
  $stream = Await-WinRtOp ($storageFile.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Await-WinRtOp ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await-WinRtOp ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocrResult = Await-WinRtOp ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @($ocrResult.Lines | ForEach-Object { $_.Text })
    Write-JsonResult @{
      ok = $true
      engine = "Windows.Media.Ocr"
      language = $selectedTag
      text = ($lines -join "`n")
      lines = $lines
    }
  } finally {
    if ($null -ne $stream) { $stream.Dispose() }
  }
} catch {
  Write-JsonResult @{
    ok = $false
    available = $false
    error = $_.Exception.Message
  }
  exit 1
}
