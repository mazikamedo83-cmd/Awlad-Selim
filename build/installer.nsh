; =============================================================================
; AWLAD SELIM v3.0.0 — NSIS Custom Installer & Uninstaller Hooks
; =============================================================================
; Safety Rules:
;  1. NEVER delete %ProgramData%\AWLAD SELIM, %APPDATA%\AWLAD SELIM, or PostgreSQL data.
;  2. Keep per-machine elevation & ProgramData paths consistent.
;  3. Avoid unescaped dollar-underscore tokens (makensis /WX warning 6000 compatibility).
; =============================================================================

!macro preInit
  SetShellVarContext all
!macroend

!macro customInit
  SetShellVarContext all
  ; Gracefully stop prior background service / desktop process before upgrading files
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog 'taskkill.exe /F /IM "AWLAD SELIM.exe" /T'
  Sleep 500
!macroend

!macro customInstall
  SetShellVarContext all

  ; Ensure shared ProgramData directories exist before Smart Setup runs
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM"
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM\config"
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM\secrets"
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM\logs"
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM\cache"
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM\backups"
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM\bin"

  ; Ensure Windows Firewall rule placeholder name is clean before Smart Setup configures it
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'

  ; Launch AWLAD SELIM Smart Setup as elevated installer helper
  IfSilent 0 +3
    nsExec::ExecToLog '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --silent --installer'
    Goto _awlad_install_done
  ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer'
  _awlad_install_done:
!macroend

!macro customUnInstall
  SetShellVarContext all

  ; Stop and unregister ONLY the app background task & app process (preserve ALL user & DB data)
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  nsExec::ExecToLog 'taskkill.exe /F /IM "AWLAD SELIM.exe" /T'
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
!macroend
