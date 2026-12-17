; TEJARTY STORE (AWLAD SELIM) v3.0.0 - NSIS 3.04 Custom Installer Hooks
; Preserves PostgreSQL, %ProgramData%\AWLAD SELIM, and %APPDATA%\AWLAD SELIM across upgrades and uninstall.

!macro preInit
  SetShellVarContext all
!macroend

!macro customInit
  SetShellVarContext all
  ; Gracefully close running desktop instance before upgrading binaries (data remains untouched)
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM "TEJARTY STORE.exe" /T'
  Pop $0
!macroend

!macro customInstall
  SetShellVarContext all

  ; Ensure ProgramData directories exist without overwriting existing configuration or vaults
  CreateDirectory "$APPDATA\AWLAD SELIM"
  CreateDirectory "$APPDATA\AWLAD SELIM\config"
  CreateDirectory "$APPDATA\AWLAD SELIM\secrets"
  CreateDirectory "$APPDATA\AWLAD SELIM\logs"
  CreateDirectory "$APPDATA\AWLAD SELIM\cache"
  CreateDirectory "$APPDATA\AWLAD SELIM\backups"
  CreateDirectory "$APPDATA\AWLAD SELIM\bin"

  ; Open Private/Domain LAN inbound firewall port 3000 idempotently for Mobile/POS clients
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain'
  Pop $0

  ; Stop any previous background task instance cleanly before Smart Setup configures AWLAD_SELIM_Central_Server
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0

  ; Launch Smart Setup wizard (automatically provisions PostgreSQL, DB schema, DPAPI vault & background service)
  IfSilent +3 0
    ExecWait '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer' $0
    Goto +2
    ExecWait '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer --silent' $0
!macroend

!macro customUnInstall
  SetShellVarContext all

  ; Stop app and scheduled central server task cleanly without deleting PostgreSQL or accounting data
  nsExec::ExecToLog '"$SYSDIR\taskkill.exe" /F /IM "TEJARTY STORE.exe" /T'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
!macroend
