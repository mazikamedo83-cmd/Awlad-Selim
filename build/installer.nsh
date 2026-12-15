!macro preInit
  ; Ensure per-machine installation context resolves $APPDATA to shared ProgramData
  SetShellVarContext all
!macroend

!macro customInit
  SetShellVarContext all
!macroend

!macro customInstall
  ; IMPORTANT: SetShellVarContext all must run before any $APPDATA\AWLAD SELIM path
  SetShellVarContext all

  ; Create non-destructive persistent data directories outside installation folder
  CreateDirectory "$APPDATA\AWLAD SELIM"
  CreateDirectory "$APPDATA\AWLAD SELIM\config"
  CreateDirectory "$APPDATA\AWLAD SELIM\secrets"
  CreateDirectory "$APPDATA\AWLAD SELIM\logs"
  CreateDirectory "$APPDATA\AWLAD SELIM\cache"
  CreateDirectory "$APPDATA\AWLAD SELIM\backups"
  CreateDirectory "$APPDATA\AWLAD SELIM\bin"
  CreateDirectory "$APPDATA\AWLAD SELIM\data"
  CreateDirectory "$APPDATA\AWLAD SELIM\local_db"

  ; Ensure LAN firewall rule for TEJARTY STORE central server (TCP 3000) without duplicate rules
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=any'

  ; Run silent Smart Setup provisioning (preserves existing database, secrets, and user data)
  IfFileExists "$INSTDIR\TEJARTY STORE.exe" 0 +3
    ExecWait '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer' $0
    Goto +2
  IfFileExists "$INSTDIR\AWLAD SELIM.exe" 0 +2
    ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer' $0
!macroend

!macro customUnInstall
  ; Stop central background service task gracefully, while strictly preserving all customer/accounting data
  SetShellVarContext all
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F'
!macroend
