; AWLAD SELIM - NSIS Installer & Safe Uninstaller Hooks
; Compatible with electron-builder v26+ perMachine / allowElevation setup.
; Preserves all PostgreSQL databases, %ProgramData%\AWLAD SELIM, and %APPDATA% user data.

!macro customInstall
  IfSilent +3 0
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup'
    Goto +2
  ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup --silent'
!macroend

!macro customUnInstall
  ; Stop and unregister only the AWLAD SELIM scheduled task and TCP 3000 LAN firewall rule.
  ; NEVER delete ProgramData, APPDATA, or PostgreSQL installation/data directories.
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
!macroend
