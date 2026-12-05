; AWLAD SELIM Enterprise v3.0.0 - Custom NSIS Installer & Uninstaller Macros
; Compiled with makensis -WX (warnings as errors): all PowerShell variables use double-dollar escaping and no unescaped pipeline variable references.
; Non-destructive install/upgrade/uninstall: never removes user data, backups, database storage, DPAPI vaults, or PostgreSQL.

!macro preInit
  !ifndef BUILD_UNINSTALLER
    ; Stop running central background task and lingering application processes prior to file upgrade/replacement
    nsExec::ExecToLog `"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"`
    Pop $0
    nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command "foreach ($$proc in (Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) { if (($$proc.Name -ieq '${APP_EXECUTABLE_FILENAME}') -or ($$proc.CommandLine -like '*serviceHost.cjs*')) { Stop-Process -Id $$proc.ProcessId -Force -ErrorAction SilentlyContinue } }"`
    Pop $0
    Sleep 500
  !endif
!macroend

!macro customInstall
  ; Run Smart Setup Wizard in installer mode (or headless --silent during silent /S installs)
  ${If} ${Silent}
    ExecWait `"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup --silent` $0
    DetailPrint "AWLAD SELIM Smart Setup (silent) exited with code: $0"
  ${Else}
    ExecWait `"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup --installer` $0
    DetailPrint "AWLAD SELIM Smart Setup (installer) exited with code: $0"
  ${EndIf}
!macroend

!macro customUnInstall
  ; Gracefully stop scheduled task and running desktop/service processes before removing $INSTDIR binaries
  nsExec::ExecToLog `"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"`
  Pop $0
  nsExec::ExecToLog `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -Command "foreach ($$proc in (Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)) { if (($$proc.Name -ieq '${APP_EXECUTABLE_FILENAME}') -or ($$proc.CommandLine -like '*serviceHost.cjs*')) { Stop-Process -Id $$proc.ProcessId -Force -ErrorAction SilentlyContinue } }"`
  Pop $0
  Sleep 500

  ; Remove background scheduled task and firewall rules only on actual uninstall (keep intact on upgrades)
  ${IfNot} ${isUpdated}
    nsExec::ExecToLog `"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F`
    Pop $0
    nsExec::ExecToLog `"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"`
    Pop $0
    nsExec::ExecToLog `"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server LAN Subnet (TCP 3000)"`
    Pop $0
    nsExec::ExecToLog `"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM LAN Discovery (UDP 41234)"`
    Pop $0
    nsExec::ExecToLog `"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM mDNS Discovery (UDP 5353)"`
    Pop $0
  ${EndIf}
!macroend
