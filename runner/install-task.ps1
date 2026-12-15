# 모비노예 실행기를 Windows 작업 스케줄러에 등록한다(로그인할 때 숨김으로 켜짐).
# 실행: tools\install-runner.cmd 더블클릭 (또는 powershell -ExecutionPolicy Bypass -File runner\install-task.ps1)
# 지우기: powershell -ExecutionPolicy Bypass -File runner\install-task.ps1 -Remove
# - 로그인할 때 + 5분마다 '켜져 있나' 확인(이미 켜져 있으면 새로 안 켬, 꺼졌으면 다시 켬)
# - 배터리에서도 실행, 시간 제한 없음, 관리자 권한 없음(내 계정 권한)
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$name = 'Mobinoye Runner'

if ($Remove) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
  Write-Host '모비노예 실행기 등록을 지웠어요.'
  exit 0
}

$node = (Get-Command node -ErrorAction Stop).Source
$script = Join-Path $PSScriptRoot 'index.mjs'
if (-not (Test-Path $script)) { throw "실행기 파일이 없어요: $script" }

# conhost --headless: 검은 창 없이 실행
$action = New-ScheduledTaskAction -Execute "$env:WINDIR\System32\conhost.exe" -Argument ('--headless "' + $node + '" "' + $script + '"') -WorkingDirectory $PSScriptRoot
$logon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$every = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $name -Action $action -Trigger @($logon, $every) -Settings $settings -Principal $principal -Description '모비노예: 마비노기 모바일 숙제 확인 실행기' -Force | Out-Null
Start-ScheduledTask -TaskName $name
Write-Host '모비노예 실행기를 등록하고 켰어요. (작업 스케줄러: Mobinoye Runner)'
