<#
.SYNOPSIS
  모비노예 Apps Script 편집기(기본) 또는 스프레드시트(-Sheet)를 브라우저로 연다.
.DESCRIPTION
  - apps-script\.clasp.json의 scriptId(편집기)·parentId(스프레드시트)를 읽는다. ID는 화면에 출력하지 않는다.
  - 실행: powershell -ExecutionPolicy Bypass -File tools\open-editor.ps1 [-Sheet]
#>
[CmdletBinding()]
param(
  [switch]$Sheet
)
$ErrorActionPreference = 'Stop'

$path = Join-Path (Split-Path -Parent $PSScriptRoot) 'apps-script\.clasp.json'
if (-not (Test-Path -LiteralPath $path)) {
  Write-Host 'apps-script\.clasp.json이 없어요. 먼저 clasp로 스프레드시트 스크립트를 만들어 주세요.' -ForegroundColor Yellow
  exit 1
}

$cfg = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json

function Get-ClaspValue([object]$obj, [string]$key) {
  $p = $obj.PSObject.Properties[$key]
  if (-not $p) { return $null }
  $v = $p.Value
  # 예전 clasp는 parentId를 배열로 저장했다
  if ($v -is [System.Array]) { if ($v.Length -gt 0) { $v = $v[0] } else { $v = $null } }
  if ($null -eq $v) { return $null }
  return [string]$v
}

if ($Sheet) {
  $id = Get-ClaspValue $cfg 'parentId'
  $what = '스프레드시트'
  $base = 'https://docs.google.com/spreadsheets/d/'
} else {
  $id = Get-ClaspValue $cfg 'scriptId'
  $what = 'Apps Script 편집기'
  $base = 'https://script.google.com/home/projects/'
}

if (-not $id) {
  if ($Sheet) {
    Write-Host '.clasp.json에 스프레드시트 ID(parentId)가 없어요. 편집기를 열고 왼쪽 위 개요에서 스프레드시트로 가세요.' -ForegroundColor Yellow
  } else {
    Write-Host '.clasp.json에 scriptId가 없어요.' -ForegroundColor Yellow
  }
  exit 1
}
if ($id -notmatch '^[A-Za-z0-9_-]{20,}$') {
  Write-Host '.clasp.json의 ID 모양이 이상해요. 파일을 확인해 주세요.' -ForegroundColor Yellow
  exit 1
}

Start-Process ($base + $id + '/edit')
Write-Host ($what + '를 브라우저로 열었어요.')
