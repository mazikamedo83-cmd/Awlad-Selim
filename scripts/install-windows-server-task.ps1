# TEJARTY STORE (تجارتي ستور) - إعداد السيرفر المركزي والتشغيل التلقائي وجدار الحماية على Windows 10/11
# يجب تشغيل PowerShell بصلاحية المسؤول (Run as Administrator)

param(
  [int]$Port = 3000,
  [string]$DataDir = ""
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$NodeExe = (Get-Command node -ErrorAction Stop).Source

Write-Host "=== TEJARTY STORE Central Server Setup ===" -ForegroundColor Cyan
Write-Host "Project Root : $ProjectRoot"
Write-Host "Node Binary  : $NodeExe"
Write-Host "ListeningPort: $Port"

# 1. فتح منفذ جدار الحماية (Windows Defender Firewall) لشبكة المحل LAN
$RuleName = "TEJARTY STORE Central Server (TCP $Port)"
$ExistingRule = Get-NetFirewallRule -DisplayName $RuleName -ErrorAction SilentlyContinue
if (-not $ExistingRule) {
  New-NetFirewallRule `
    -DisplayName $RuleName `
    -Direction Inbound `
    -Action Allow `
    -Protocol TCP `
    -LocalPort $Port `
    -Profile Private,Domain `
    -Description "Allow TEJARTY STORE mobile apps on local shop Wi-Fi/LAN to connect to Laptop Central Server" | Out-Null
  Write-Host "[OK] تم فتح المنفذ $Port في جدار الحماية لشبكات Private/Domain." -ForegroundColor Green
} else {
  Write-Host "[OK] قاعدة جدار الحماية موجودة بالفعل: $RuleName" -ForegroundColor Green
}

# 2. تحديد مجلد البيانات المركزي وبيئة PostgreSQL الإنتاجية
if ([string]::IsNullOrWhiteSpace($DataDir)) {
  $TejartyAppDataDir = Join-Path $env:APPDATA "TEJARTY STORE\data"
  $LegacyAppDataDir = Join-Path $env:APPDATA "AWLAD SELIM\data"
  if (Test-Path $TejartyAppDataDir) {
    $DataDir = $TejartyAppDataDir
  } elseif (Test-Path $LegacyAppDataDir) {
    $DataDir = $LegacyAppDataDir
  } else {
    $DataDir = Join-Path $ProjectRoot "server\data"
  }
}
Write-Host "Data Dir     : $DataDir" -ForegroundColor Yellow

$PgService = Get-Service -Name "postgresql-x64-*" -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1
if ($PgService) {
  Write-Host "[OK] خدمة PostgreSQL المكتشفة: $($PgService.Name) ($($PgService.Status))" -ForegroundColor Green
  if ($PgService.Status -ne "Running") {
    Start-Service -Name $PgService.Name -ErrorAction SilentlyContinue
  }
} else {
  Write-Host "[WARN] لم يتم العثور على خدمة postgresql-x64-* محلياً." -ForegroundColor Yellow
}

# 3. إزالة المهمة المجدولة القديمة إن وجدت لمنع تضارب المنفذ 3000 ثم تسجيل المهمة الجديدة
$LegacyTaskName = "AWLAD_SELIM_Central_Server"
$ExistingLegacyTask = Get-ScheduledTask -TaskName $LegacyTaskName -ErrorAction SilentlyContinue
if ($ExistingLegacyTask) {
  Stop-ScheduledTask -TaskName $LegacyTaskName -ErrorAction SilentlyContinue | Out-Null
  Unregister-ScheduledTask -TaskName $LegacyTaskName -Confirm:$false -ErrorAction SilentlyContinue | Out-Null
  Write-Host "[OK] تم إيقاف وإزالة المهمة القديمة ($LegacyTaskName) لمنع التكرار." -ForegroundColor Yellow
}

$TaskName = "TEJARTY_STORE_Central_Server"
$BatPath = Join-Path $ProjectRoot "scripts\start-central-server.bat"

$Action = New-ScheduledTaskAction `
  -Execute "cmd.exe" `
  -Argument "/c `"set NODE_ENV=production&& set TEJARTY_REQUIRE_POSTGRES=true&& set AWLAD_REQUIRE_POSTGRES=true&& set PORT=$Port&& set TEJARTY_DATA_DIR=$DataDir&& set AWLAD_DATA_DIR=$DataDir&& `"$BatPath`"`"" `
  -WorkingDirectory $ProjectRoot

$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -ExecutionTimeLimit ([TimeSpan]::Zero)

Register-ScheduledTask `
  -TaskName $TaskName `
  -Action $Action `
  -Trigger $Trigger `
  -Settings $Settings `
  -Description "تشغيل السيرفر المركزي لنظام تجارتي ستور تلقائياً لاستقبال طلبات الموبايل والأجهزة" `
  -Force | Out-Null

Write-Host "[OK] تم تسجيل مهمة التشغيل التلقائي ($TaskName) بنجاح." -ForegroundColor Green
Write-Host "لعرض عناوين الشبكة المحلية المتاحة:" -ForegroundColor Cyan
Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.InterfaceAlias -notlike "*Loopback*" -and $_.IPAddress -notlike "169.254.*" } | ForEach-Object {
  Write-Host "  -> http://$($_.IPAddress):$Port" -ForegroundColor White
}
