; AWLAD SELIM v3.0.0 - NSIS Installer Custom Hooks
; Preserves PostgreSQL databases, %ProgramData%\AWLAD SELIM, and %APPDATA%\AWLAD SELIM across upgrades & uninstalls.

!macro preInit
  ; Safely pause any running background server task or desktop instance prior to binary upgrade
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog 'taskkill.exe /F /IM "AWLAD SELIM.exe" /T'
!macroend

!macro customInstall
  ; Ensure Windows Firewall allows inbound LAN access on TCP 3000 (Private/Domain) while keeping PostgreSQL 5432 local-only
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'

  ; Launch Smart Setup Wizard in installer mode unless running silent (/S)
  IfSilent +2 0
    ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer'
!macroend

!macro customUnInstall
  ; Stop background scheduled task cleanly on uninstall without touching PostgreSQL or accounting ledgers
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  ; Data protection: %APPDATA%\AWLAD SELIM, %ProgramData%\AWLAD SELIM, and PostgreSQL data are intentionally preserved.
!macroend
