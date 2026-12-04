; AWLAD SELIM v3.0.0 — Enterprise Windows Installer NSIS Hooks
; Non-destructive service lifecycle management & Smart Setup handoff

!macro preInit
  ; Stop running background service task cleanly before replacing application binaries (never delete data or PostgreSQL)
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog 'taskkill.exe /F /IM "AWLAD SELIM.exe" /T'
!macroend

!macro customInstall
  ; Invoke integrated Smart Setup Wizard (PostgreSQL check/provision + strict migrations + service + firewall)
  IfSilent +3 0
    DetailPrint "Starting AWLAD SELIM Smart Setup & PostgreSQL Migration Wizard..."
    ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer' $0
!macroend

!macro customUnInstall
  ; Remove only scheduled task and TCP 3000 firewall rule; preserve all user data, ProgramData vault, backups, and PostgreSQL
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
!macroend
