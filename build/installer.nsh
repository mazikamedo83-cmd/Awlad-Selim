; =============================================================================
; TEJARTY STORE - Windows NSIS Custom Installer Hooks (NSIS 3.04 -WX safe)
; =============================================================================
; Guarantees:
;   - Uses ONLY built-in NSIS 3.04 variables/constants.
;   - Calls `SetShellVarContext all` before every `$APPDATA\TEJARTY STORE`
;     access so it resolves consistently to `C:\ProgramData\TEJARTY STORE`.
;   - Non-destructive on upgrade and uninstall: never deletes PostgreSQL data,
;     backups, config, or `$APPDATA\TEJARTY STORE`.
;   - Stops scheduled tasks cleanly via schtasks without forced process termination.
; =============================================================================

!macro preInit
  SetShellVarContext all
  SetRegView 64
  StrCpy $INSTDIR "$PROGRAMFILES64\TEJARTY STORE"
!macroend

!macro customInit
  SetShellVarContext all
  SetRegView 64
  ; Stop current and legacy central server scheduled tasks cleanly before updating files
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "TEJARTY_STORE_Central_Server"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  Sleep 800
!macroend

!macro customInstall
  SetShellVarContext all
  SetRegView 64

  ; Ensure shared ProgramData directories exist without overwriting existing files
  CreateDirectory "$APPDATA\TEJARTY STORE"
  CreateDirectory "$APPDATA\TEJARTY STORE\config"
  CreateDirectory "$APPDATA\TEJARTY STORE\secrets"
  CreateDirectory "$APPDATA\TEJARTY STORE\logs"
  CreateDirectory "$APPDATA\TEJARTY STORE\cache"
  CreateDirectory "$APPDATA\TEJARTY STORE\backups"
  CreateDirectory "$APPDATA\TEJARTY STORE\bin"

  ; Apply least-privilege ACLs: keep secrets strictly restricted to SYSTEM and Administrators
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$APPDATA\TEJARTY STORE" /grant "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" /T /C'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$APPDATA\TEJARTY STORE\secrets" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" /C'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$APPDATA\TEJARTY STORE\config" /grant "*S-1-5-32-545:(OI)(CI)R" /C'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$APPDATA\TEJARTY STORE\logs" /grant "*S-1-5-32-545:(OI)(CI)M" /C'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\icacls.exe" "$APPDATA\TEJARTY STORE\cache" /grant "*S-1-5-32-545:(OI)(CI)M" /C'
  Pop $0

  ; Clean up legacy central server task name during upgrades from AWLAD SELIM
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  Pop $0

  ; Refresh Windows Firewall rule for the central server on Private and Domain networks
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="TEJARTY STORE Central Server (TCP 3000)"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="TEJARTY STORE Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain'
  Pop $0

  ; Launch Smart Setup wizard in interactive installs (package.json sets runAfterFinish: false)
  ${IfNot} ${Silent}
    Exec '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer'
  ${EndIf}
!macroend

!macro customUnInstall
  SetShellVarContext all
  SetRegView 64

  ; Stop and unregister central server tasks cleanly; preserve all user data, config, backups, and PostgreSQL DB
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "TEJARTY_STORE_Central_Server"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "TEJARTY_STORE_Central_Server" /F'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  Pop $0

  ; Remove the inbound TCP 3000 firewall rule created by this installer
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="TEJARTY STORE Central Server (TCP 3000)"'
  Pop $0

  ; Intentionally preserve "$APPDATA\TEJARTY STORE" (config, secrets, logs, backups) and PostgreSQL data
!macroend
