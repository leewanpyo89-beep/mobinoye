<#
.SYNOPSIS
  모비노예 비밀 토큰을 만들어 사용자 환경변수 MOBINOYE_TOKEN에 저장하고 클립보드에 복사한다.
.DESCRIPTION
  - 이미 있으면 새로 만들지 않고 그 값을 클립보드에 복사만 한다(-Force면 새로 만든다).
  - 토큰은 화면에 출력하지 않는다.
  - 실행: powershell -ExecutionPolicy Bypass -File tools\new-token.ps1 [-Force]
#>
[CmdletBinding()]
param(
  [switch]$Force
)
$ErrorActionPreference = 'Stop'

$name = 'MOBINOYE_TOKEN'
$existing = [Environment]::GetEnvironmentVariable($name, 'User')

# 클립보드 복사(다른 프로그램이 잠깐 잡고 있으면 몇 번 다시 시도). 실패하면 안내만 하고 멈춘다.
function Copy-Secret([string]$value) {
  for ($i = 0; $i -lt 5; $i++) {
    try { Set-Clipboard -Value $value -ErrorAction Stop; return } catch { Start-Sleep -Milliseconds 400 }
  }
  Write-Host '클립보드에 복사하지 못했어요. 시작 메뉴에서 직접 연 PowerShell 창에서 이 명령을 다시 실행해 주세요. (토큰은 저장돼 있어요)' -ForegroundColor Yellow
  exit 1
}

if ($existing -and -not $Force) {
  Copy-Secret $existing
  Write-Host '이미 만든 토큰이 있어서 그 값을 클립보드에 복사했어요. (새로 만들려면 -Force)'
} else {
  # 32바이트 암호학적 난수 → base64url (43자)
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
  $token = [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
  [Environment]::SetEnvironmentVariable($name, $token, 'User')
  Copy-Secret $token
  $token = $null
  [Array]::Clear($bytes, 0, $bytes.Length)
  Write-Host '새 토큰을 만들어 사용자 환경변수 MOBINOYE_TOKEN에 저장하고 클립보드에 복사했어요.'
  if ($existing) {
    Write-Host '주의: 토큰을 바꿨어요. 서버의 SECRET_TOKEN도 새 값으로 바꾸고, 폰·PC 화면은 다시 연결해야 해요.' -ForegroundColor Yellow
  }
}

Write-Host ''
Write-Host '다음 할 일:'
Write-Host '  1. Apps Script 편집기 열기: powershell -ExecutionPolicy Bypass -File tools\open-editor.ps1'
Write-Host '  2. 왼쪽 톱니바퀴(프로젝트 설정) > 맨 아래 [스크립트 속성] > [스크립트 속성 추가](이미 있으면 [수정])'
Write-Host '  3. 속성 이름 SECRET_TOKEN, 값 칸에 Ctrl+V로 붙여넣고 [스크립트 속성 저장]'
Write-Host '  4. 붙여넣은 뒤에는 다른 글자를 복사해 클립보드를 덮어써 두세요.'
Write-Host '  (환경변수는 새로 여는 터미널부터 보여요.)'
