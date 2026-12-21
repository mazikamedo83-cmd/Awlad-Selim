; TEJARTY STORE — Windows NSIS Smart Installer Hooks (NSIS 3.04 strict -WX safe)
; Preserves all user data, DPAPI secrets, backups, logs, and PostgreSQL databases across upgrades & uninstall.

!macro preInit
  SetShellVarContext all
  SetRegView 64
!macroend

!macro customInit
  SetShellVarContext all
  SetRegView 64
!macroend

!macro customInstall
  ; Resolve $APPDATA to C:\ProgramData for per-machine shared runtime layout
  SetShellVarContext all
  SetRegView 64

  CreateDirectory "$APPDATA\TEJARTY STORE"
  CreateDirectory "$APPDATA\TEJARTY STORE\config"
  CreateDirectory "$APPDATA\TEJARTY STORE\secrets"
  CreateDirectory "$APPDATA\TEJARTY STORE\logs"
  CreateDirectory "$APPDATA\TEJARTY STORE\cache"
  CreateDirectory "$APPDATA\TEJARTY STORE\backups"
  CreateDirectory "$APPDATA\TEJARTY STORE\bin"

  ; Idempotently configure inbound firewall rule for Central Server on TCP 3000
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="TEJARTY STORE Central Server (TCP 3000)"'
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="TEJARTY STORE Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'

  ; Non-blocking handoff to Smart Setup wizard (auto-recovery task: TEJARTY_STORE_Central_Server)
  IfFileExists "$INSTDIR\TEJARTY STORE.exe" 0 +2
    Exec '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer'
!macroend

!macro customUnInstall
  SetShellVarContext all
  SetRegView 64

  ; Clean up scheduled auto-recovery task and firewall rule only.
  ; Never remove $APPDATA\TEJARTY STORE, backups, secrets, logs, or PostgreSQL databases.
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "TEJARTY_STORE_Central_Server" /F'
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="TEJARTY STORE Central Server (TCP 3000)"'
!macroend
