param([Parameter(Mandatory=$true)][string]$Destination)
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$speech = $null
$stream = $null
$reader = $null
$file = $null
try {
    $text = [Console]::In.ReadToEnd().Normalize([Text.NormalizationForm]::FormC).Trim()
    if (-not $text -or $text.Length -gt 240) { throw 'Invalid text' }
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
    $null = [Windows.Media.SpeechSynthesis.SpeechSynthesisStream,Windows.Media.SpeechSynthesis,ContentType=WindowsRuntime]
    $voice = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices | Where-Object {$_.Language -eq 'vi-VN'} | Sort-Object @{Expression={if($_.Gender -eq 'Male'){0}else{1}}} | Select-Object -First 1
    if (-not $voice) { throw 'Vietnamese voice unavailable' }
    $speech = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
    $speech.Voice = $voice
    $speech.Options.SpeakingRate = 0.92
    $speech.Options.AudioPitch = 0.9
    $operation = $speech.SynthesizeTextToStreamAsync($text)
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {$_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'} | Select-Object -First 1
    $task = $asTask.MakeGenericMethod([Windows.Media.SpeechSynthesis.SpeechSynthesisStream]).Invoke($null,@($operation))
    if (-not $task.Wait(10000)) { throw 'Speech timeout' }
    $stream = $task.Result
    $reader = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($stream)
    $file = [IO.File]::Create([IO.Path]::GetFullPath($Destination))
    $reader.CopyTo($file)
    $file.Dispose(); $file = $null
    $bytes = [IO.File]::ReadAllBytes($Destination)
    if ($bytes.Length -lt 2048 -or [Text.Encoding]::ASCII.GetString($bytes,0,4) -ne 'RIFF') { throw 'Invalid wave' }
    $byteRate = [BitConverter]::ToUInt32($bytes,28)
    if (-not $byteRate) { throw 'Invalid wave rate' }
    $duration = [Math]::Round(($bytes.Length - 44) * 1000.0 / $byteRate)
    @{durationMs=$duration;voice=$voice.DisplayName;provider='windows'} | ConvertTo-Json -Compress
    exit 0
} catch {
    if ($file) {$file.Dispose(); $file=$null}
    if (Test-Path -LiteralPath $Destination) {Remove-Item -LiteralPath $Destination -Force -ErrorAction SilentlyContinue}
    [Console]::Error.WriteLine('Local Vietnamese voice unavailable')
    exit 1
} finally {
    if ($file) {$file.Dispose()}
    if ($reader) {$reader.Dispose()}
    if ($stream) {$stream.Dispose()}
    if ($speech) {$speech.Dispose()}
}
