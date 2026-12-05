; AWLAD SELIM v3.0.0 - Hardened NSIS Installer & Uninstaller Hooks
; Guarantees:
; 1. Zero unescaped NSIS "$" variables (zero makensis warning 6000)
; 2. Zero recursive deletion of AppData, ProgramData, or PostgreSQL databases
; 3. Clean service/task shutdown prior to upgrade & automatic --smart-setup --installer provisioning

!macro awladStopBackgroundProcesses
  ; Stop central background service scheduled task cleanly if registered
  nsExec::ExecToStack '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  Pop $1

  ; Close active desktop executable tree cleanly
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM "AWLAD SELIM.exe" /T'
  Pop $0
  Pop $1

  ; Close any detached serviceHost.cjs Node worker without touching PostgreSQL services
  ; Uses escaped PowerShell $$PSItem.ProcessId so NSIS emits zero warning 6000 alerts
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object { $$PSItem.CommandLine -and $$PSItem.CommandLine -like $\'*serviceHost.cjs*$\' } | ForEach-Object { Stop-Process -Id $$PSItem.ProcessId -Force -ErrorAction SilentlyContinue }"'
  Pop $0
  Pop $1
!macroend

!macro preInit
  SetShellVarContext all
  !insertmacro awladStopBackgroundProcesses
!macroend

!macro customInstall
  SetShellVarContext all

  ; Refresh Windows Firewall rule idempotently for LAN / Android companion connectivity
  nsExec::ExecToStack '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  Pop $1
  nsExec::ExecToStack '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain'
  Pop $0
  Pop $1

  ; Run Smart Setup & PostgreSQL Provisioning Wizard during installer completion
  !define _AWLAD_UNIQ "${__LINE__}"
  IfSilent _awlad_silent_setup_${_AWLAD_UNIQ} _awlad_gui_setup_${_AWLAD_UNIQ}

  _awlad_silent_setup_${_AWLAD_UNIQ}:
    nsExec::ExecToLog '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer --silent'
    Pop $0
    Goto _awlad_setup_done_${_AWLAD_UNIQ}

  _awlad_gui_setup_${_AWLAD_UNIQ}:
    ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer' $0

  _awlad_setup_done_${_AWLAD_UNIQ}:
  !undef _AWLAD_UNIQ
!macroend

!macro customUnInstall
  SetShellVarContext all

  ; Stop running app processes and remove only the AWLAD SELIM scheduled task & firewall rule
  !insertmacro awladStopBackgroundProcesses

  nsExec::ExecToStack '"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  Pop $0
  Pop $1

  nsExec::ExecToStack '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  Pop $1

  ; Preserve all PostgreSQL databases, %ProgramData%\AWLAD SELIM, and %APPDATA%\AWLAD SELIM data intact
!macroend
