; AWLAD SELIM Enterprise Windows NSIS Custom Installer Script
; Safe install, upgrade, scheduled-service lifecycle, firewall rule management, and data-preserving uninstall.

!macro preInit
  SetRegView 64
!macroend

!macro customInit
  ; Stop central background service gracefully during upgrade so updated files are not locked
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
!macroend

!macro customInstall
  ; Idempotently ensure LAN TCP 3000 Windows Firewall rule (Private & Domain profiles only; PostgreSQL 5432 remains closed)
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'

  ; Create Start Menu repair/provisioning shortcut invoking --smart-setup
  CreateDirectory "$SMPROGRAMS\AWLAD SELIM"
  CreateShortCut "$SMPROGRAMS\AWLAD SELIM\AWLAD SELIM Smart Setup.lnk" "$INSTDIR\AWLAD SELIM.exe" "--smart-setup" "$INSTDIR\AWLAD SELIM.exe" 0

  ; Distinguish upgrade of provisioned system vs clean first-time install without wiping any data
  IfFileExists "$COMMONPROGRAMDATA\AWLAD SELIM\install-manifest.json" 0 +3
    nsExec::ExecToLog 'schtasks.exe /Run /TN "AWLAD_SELIM_Central_Server"'
    Goto awlad_install_done

  IfSilent awlad_silent_setup
    Exec '"$INSTDIR\AWLAD SELIM.exe" --smart-setup'
    Goto awlad_install_done

  awlad_silent_setup:
    ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --silent'

  awlad_install_done:
!macroend

!macro customUnInstall
  ; Stop and unregister central background service task without touching database or backup files
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "AWLAD_SELIM_Central_Server" /F'

  ; Remove application firewall exception cleanly
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'

  ; Remove Start Menu Smart Setup shortcut safely (preserve all application data directories)
  Delete "$SMPROGRAMS\AWLAD SELIM\AWLAD SELIM Smart Setup.lnk"
  Delete "$SMPROGRAMS\AWLAD SELIM\AWLAD SELIM.lnk"
  RMDir "$SMPROGRAMS\AWLAD SELIM"
!macroend
