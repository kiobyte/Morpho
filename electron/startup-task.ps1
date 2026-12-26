# Reads or changes whether Windows opens the Store version at login. Only works when started by Mutabo itself: the task belongs to
# the package, and a program started from it counts as part of it.
param([ValidateSet('read', 'on', 'off')][string]$Mode = 'read')

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.ApplicationModel.StartupTask, Windows.ApplicationModel, ContentType = WindowsRuntime]

$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Wait-Operation($Operation, $ResultType) {
  $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  $task.Wait()
  return $task.Result
}

$startup = Wait-Operation ([Windows.ApplicationModel.StartupTask]::GetAsync('MutaboStartup')) ([Windows.ApplicationModel.StartupTask])
if ($Mode -eq 'on') { $null = Wait-Operation ($startup.RequestEnableAsync()) ([Windows.ApplicationModel.StartupTaskState]) }
if ($Mode -eq 'off') { $startup.Disable() }
[Console]::Out.WriteLine([string]$startup.State)
