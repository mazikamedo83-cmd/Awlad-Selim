; TEJARTY STORE v3.0.0 - NSIS Installer Custom Hooks (NSIS 3.04+ strict -WX compatible)
; Preserves PostgreSQL databases and shared ProgramData/AppData directories across upgrades & uninstalls.

!macro preInit
  ; Safely stop background scheduled server tasks prior to binary upgrade (never kill PostgreSQL or user data)
  nsExec::ExecToLog 'schtasks.exe /End /TN "TEJARTY_STORE_Central_Server"'
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
!macroend

!macro customInit
  ; Reserve hook for upgrade compatibility checks without touching existing data or credentials
!macroend

!macro customInstall
  ; Ensure shared all-users ProgramData directories exist (SetShellVarContext all maps $APPDATA -> C:\ProgramData)
  SetShellVarContext all
  CreateDirectory "$APPDATA\TEJARTY STORE"
  CreateDirectory "$APPDATA\TEJARTY STORE\config"
  CreateDirectory "$APPDATA\TEJARTY STORE\secrets"
  CreateDirectory "$APPDATA\TEJARTY STORE\logs"
  CreateDirectory "$APPDATA\TEJARTY STORE\cache"
  CreateDirectory "$APPDATA\TEJARTY STORE\backups"
  CreateDirectory "$APPDATA\TEJARTY STORE\bin"

  ; Allow inbound LAN access on TCP 3000 (Private/Domain) while keeping PostgreSQL 5432 restricted to localhost
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="TEJARTY STORE Central Server (TCP 3000)"'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall add rule name="TEJARTY STORE Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'

  ; Launch Smart Setup Wizard in installer mode unless running silent (/S)
  ${ifNot} ${Silent}
    ExecWait '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer'
  ${endIf}
!macroend

!macro customUnInstall
  ; Stop and unregister background scheduled tasks cleanly without touching PostgreSQL or user accounting data
  nsExec::ExecToLog 'schtasks.exe /End /TN "TEJARTY_STORE_Central_Server"'
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "TEJARTY_STORE_Central_Server" /F'
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="TEJARTY STORE Central Server (TCP 3000)"'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  ; Data protection: $APPDATA\TEJARTY STORE and PostgreSQL data are intentionally preserved.
!macroend
