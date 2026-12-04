; =============================================================================
; AWLAD SELIM v3.0.0 — Custom NSIS Installer & Upgrade/Uninstall Safety Script
; Compatible with electron-builder v26.x (perMachine: true, assisted installer)
; =============================================================================
; Core guarantees:
;   1. Preserves existing PostgreSQL databases, .env files, runtime.env,
;      Windows DPAPI credential vaults, encryption keys, and %APPDATA% data
;      across upgrades, reinstalls, and uninstalls.
;   2. Idempotently configures Windows Firewall rule:
;      "AWLAD SELIM Central Server (TCP 3000)" without creating duplicates.
;   3. Delegates 10-stage PostgreSQL provisioning, migration, and background
;      service registration ("AWLAD_SELIM_Central_Server") to Smart Setup
;      via "--smart-setup --installer".
; =============================================================================

!macro preInit
  SetRegView 64
  SetShellVarContext all
!macroend

!macro customInstall
  SetRegView 64
  SetShellVarContext all

  ; Ensure %ProgramData%\AWLAD SELIM (mapped to $APPDATA via SetShellVarContext all)
  ; container directories exist without modifying or overwriting any existing
  ; runtime.env, DPAPI vault, .env, or DB files.
  CreateDirectory "$APPDATA\AWLAD SELIM"
  CreateDirectory "$APPDATA\AWLAD SELIM\config"
  CreateDirectory "$APPDATA\AWLAD SELIM\secrets"
  CreateDirectory "$APPDATA\AWLAD SELIM\logs"
  CreateDirectory "$APPDATA\AWLAD SELIM\backups"
  CreateDirectory "$APPDATA\AWLAD SELIM\cache"

  ; Idempotent Windows Defender Firewall rules (delete existing rule with same
  ; name before adding so reinstalls/upgrades never accumulate duplicates).
  ; PostgreSQL TCP 5432 is intentionally NEVER opened in Windows Firewall.
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'

  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server LAN Subnet (TCP 3000)"'
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM Central Server LAN Subnet (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 remoteip=localsubnet profile=public enable=yes'

  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM LAN Discovery (UDP 41234)"'
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM LAN Discovery (UDP 41234)" dir=in action=allow protocol=UDP localport=41234 remoteip=localsubnet profile=private,domain,public enable=yes'

  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM mDNS Discovery (UDP 5353)"'
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM mDNS Discovery (UDP 5353)" dir=in action=allow protocol=UDP localport=5353 remoteip=localsubnet profile=private,domain,public enable=yes'

  ; Launch AWLAD SELIM Smart Setup to provision/verify PostgreSQL 16,
  ; DPAPI vault, schema migrations (with pre-migration backup), and the
  ; "AWLAD_SELIM_Central_Server" Windows Scheduled Task.
  ; On upgrade/reinstall, Smart Setup detects existing credentials & DB and
  ; preserves all production data, .env configs, and encryption keys intact.
  ${If} ${Silent}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup --silent --installer' $0
  ${Else}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup --installer' $0
  ${EndIf}
!macroend

!macro customUnInstall
  SetRegView 64
  SetShellVarContext all

  ; Gracefully stop the background central server task and any lingering
  ; serviceHost.cjs process inside $INSTDIR so binaries can be replaced or
  ; uninstalled without file-lock errors.
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter 'CommandLine LIKE ''%serviceHost.cjs%''' | Invoke-CimMethod -MethodName Terminate -ErrorAction SilentlyContinue | Out-Null"`

  ${If} ${isUpdated}
    ; Upgrade/reinstall path: preserve scheduled task registration, firewall
    ; rules, PostgreSQL service/data, .env files, DPAPI vault, and user data.
    DetailPrint "AWLAD SELIM upgrade detected: preserving existing database, configuration, and security keys."
  ${Else}
    ; Full uninstall path: remove only the scheduled task pointing to the
    ; removed application executable. NEVER delete PostgreSQL, databases,
    ; .env files, DPAPI credential vaults, encryption keys, or user data
    ; stored under ProgramData or AppData.
    nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F'
    DetailPrint "AWLAD SELIM uninstalled: database, .env configuration, DPAPI secrets, and user data were preserved."
  ${EndIf}
!macroend
