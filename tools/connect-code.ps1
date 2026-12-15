<#
.SYNOPSIS
  모비노예 연결 코드(MBNY1.<base64url(JSON {u, t})>)를 만들어 클립보드에 복사한다.
.DESCRIPTION
  - 사용자 환경변수 MOBINOYE_URL(서버 주소)과 MOBINOYE_TOKEN(토큰)을 읽는다(레지스트리의 사용자 값).
  - 주소·토큰·코드는 화면에 출력하지 않는다.
  - 실행: powershell -ExecutionPolicy Bypass -File tools\connect-code.ps1
#>
[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'

$url = [Environment]::GetEnvironmentVariable('MOBINOYE_URL', 'User')
$token = [Environment]::GetEnvironmentVariable('MOBINOYE_TOKEN', 'User')

if (-not $url) {
  Write-Host '서버 주소(MOBINOYE_URL)가 아직 없어요. 먼저 node apps-script/deploy.mjs "설명" 으로 배포해 주세요.' -ForegroundColor Yellow
  exit 1
}
if (-not $token) {
  Write-Host '토큰(MOBINOYE_TOKEN)이 아직 없어요. 먼저 tools\new-token.ps1 을 실행해 주세요.' -ForegroundColor Yellow
  exit 1
}
if (-not $url.StartsWith('https://script.google.com/macros/s/')) {
  Write-Host '서버 주소 모양이 이상해요(https://script.google.com/macros/s/… 이어야 해요). 다시 배포해 주세요.' -ForegroundColor Yellow
  exit 1
}

$json = [ordered]@{ u = $url; t = $token } | ConvertTo-Json -Compress
$b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)).TrimEnd('=').Replace('+', '-').Replace('/', '_')
$copied = $false
for ($i = 0; $i -lt 5 -and -not $copied; $i++) {
  try { Set-Clipboard -Value ('MBNY1.' + $b64) -ErrorAction Stop; $copied = $true } catch { Start-Sleep -Milliseconds 400 }
}
$json = $null; $b64 = $null; $token = $null
if (-not $copied) {
  Write-Host '클립보드에 복사하지 못했어요. 시작 메뉴에서 직접 연 PowerShell 창에서 이 명령을 다시 실행해 주세요.' -ForegroundColor Yellow
  exit 1
}

Write-Host '연결 코드를 클립보드에 복사했어요. 모비노예 연결 화면에 붙여넣으세요.'
