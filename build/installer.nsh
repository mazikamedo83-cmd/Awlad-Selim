; =============================================================================
; AWLAD SELIM v3.0.0 - NSIS Custom Installer & Uninstaller Hooks
; =============================================================================
; Safety Rules:
;  1. NEVER delete ProgramData\AWLAD SELIM, AppData\AWLAD SELIM, or PostgreSQL data.
;  2. Under SetShellVarContext all, NSIS $APPDATA resolves to C:\ProgramData
;     (CSIDL_COMMON_APPDATA), which is valid across NSIS 3.04+ with -WX enabled.
;  3. Avoid undefined NSIS shell constants or unescaped dollar-underscore tokens.
;  4. Keep Treat Warnings As Errors (-WX) compatibility with zero NSIS warnings.
; =============================================================================

!macro _awladEnsureSafeDir DIR_PATH
  ClearErrors
  ${IfNot} ${FileExists} "${DIR_PATH}\*.*"
    CreateDirectory "${DIR_PATH}"
  ${EndIf}
  ClearErrors
!macroend

!macro preInit
  SetShellVarContext all
!macroend

!macro customInit
  SetShellVarContext all
  ; Gracefully stop prior background service / desktop process before upgrading files
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  nsExec::ExecToLog 'taskkill.exe /F /IM "AWLAD SELIM.exe" /T'
  Pop $0
  Sleep 500
!macroend

!macro customInstall
  ; SetShellVarContext all maps $APPDATA -> C:\ProgramData (CSIDL_COMMON_APPDATA)
  SetShellVarContext all

  ; Ensure shared ProgramData directories exist safely without deleting or altering existing data
  !insertmacro _awladEnsureSafeDir "$APPDATA\AWLAD SELIM"
  !insertmacro _awladEnsureSafeDir "$APPDATA\AWLAD SELIM\config"
  !insertmacro _awladEnsureSafeDir "$APPDATA\AWLAD SELIM\secrets"
  !insertmacro _awladEnsureSafeDir "$APPDATA\AWLAD SELIM\logs"
  !insertmacro _awladEnsureSafeDir "$APPDATA\AWLAD SELIM\cache"
  !insertmacro _awladEnsureSafeDir "$APPDATA\AWLAD SELIM\backups"
  !insertmacro _awladEnsureSafeDir "$APPDATA\AWLAD SELIM\bin"

  ; Ensure Windows Firewall rule for Shop LAN Mobile Sync (TCP 3000)
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'
  Pop $0

  ; Launch AWLAD SELIM Smart Setup as elevated installer helper
  ${If} ${Silent}
    nsExec::ExecToLog '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --silent --installer'
    Pop $0
  ${Else}
    ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer'
  ${EndIf}
!macroend

!macro customUnInstall
  SetShellVarContext all

  ; Stop and unregister ONLY the app background task & app process (preserve ALL user & DB data)
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  Pop $0
  nsExec::ExecToLog 'taskkill.exe /F /IM "AWLAD SELIM.exe" /T'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
!macroend
