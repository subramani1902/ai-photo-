param([switch]$InstallTask, [switch]$Run)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$studioPython = Join-Path $PSScriptRoot 'venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $studioPython)) { throw 'The project Python environment is missing.' }

if ($InstallTask) {
    $taskName = 'SM Photography Studio Gateway'
    $studioUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $windowsShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $taskArguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Run' -f $PSCommandPath
    $action = New-ScheduledTaskAction -Execute $windowsShell -Argument $taskArguments -WorkingDirectory $PSScriptRoot
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $studioUser
    $principal = New-ScheduledTaskPrincipal -UserId $studioUser -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Recovers the authenticated studio gateway and temporary tunnel without changing photo indexing.' -Force | Out-Null
    Start-ScheduledTask -TaskName $taskName
    Write-Output 'Studio connection recovery is installed and started for this Windows account.'
    return
}

if ($Run) {
    & $studioPython -u -B -m utilities.studio_gateway_supervisor
    exit $LASTEXITCODE
}

$studioLog = Join-Path $PSScriptRoot '.phase2-deps\studio-supervisor'
Start-Process -FilePath $studioPython -ArgumentList @('-u','-B','-m','utilities.studio_gateway_supervisor') -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput ($studioLog + '.stdout.log') -RedirectStandardError ($studioLog + '.stderr.log') | Out-Null
Write-Output 'Studio connection recovery started. Use -InstallTask to start it automatically at Windows sign-in.'
