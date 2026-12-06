; AWLAD SELIM Enterprise Accounting System - NSIS Custom Installer Script
; Protects PostgreSQL databases, .env configs, DPAPI vaults, and user data across installs, upgrades, and uninstalls.

!macro preInit
  SetShellVarContext all
  ; Gracefully stop any running AWLAD SELIM Electron window before upgrade/reinstall
  nsExec::ExecToLog 'taskkill /F /IM "AWLAD SELIM.exe" /T'
  Sleep 500
!macroend

!macro customInstall
  SetShellVarContext all
  ; Ensure Windows Firewall rule for Central Server LAN Sync (TCP 3000) is configured safely
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain'

  ; Run Smart Setup orchestration in non-blocking installer mode (provisions/verifies PostgreSQL + DPAPI vault)
  IfFileExists "$INSTDIR\AWLAD SELIM.exe" 0 +2
    ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer'
!macroend

!macro customUnInstall
  SetShellVarContext all
  ; Cleanly stop app and unregister scheduled server task & firewall rule ONLY.
  ; NEVER delete $APPDATA, $ProgramData, PostgreSQL data directory, .env files, or DPAPI encryption vaults.
  nsExec::ExecToLog 'taskkill /F /IM "AWLAD SELIM.exe" /T'
  nsExec::ExecToLog 'schtasks /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
!macroend
