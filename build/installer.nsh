; AWLAD SELIM v3.0.0 - NSIS Installer Custom Hooks
; Compatible with electron-builder v26.18.0 (assistedInstaller / multiUser / uninstaller)
;
; Guarantees:
; 1. Adds Windows Firewall rule "AWLAD SELIM Central Server (TCP 3000)" idempotently (no duplicates).
; 2. Preserves %ProgramData%\AWLAD SELIM, %APPDATA%\AWLAD SELIM, and all PostgreSQL data/databases
;    across installs, upgrades, and uninstalls without ever removing user or database directories.
; 4. Supports launching Smart Setup (--smart-setup) when needed while keeping AWLAD_SELIM_Central_Server intact.

!macro customInstall
  ; Ensure non-secret ProgramData container directories exist without altering ACLs or secrets
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM"
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM\config"
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM\logs"
  CreateDirectory "$COMMONAPPDATA\AWLAD SELIM\cache"

  ; Configure Windows Firewall for TCP 3000 on Private/Domain profiles only (never port 5432),
  ; deleting any prior matching rule first so repeated installs/upgrades never create duplicates.
  nsExec::Exec `"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"`
  Pop $0
  nsExec::Exec `"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes`
  Pop $0

  ; Launch Smart Setup Wizard on interactive installation when initial provisioning is needed
  ; or when explicitly requested; preserve existing AWLAD_SELIM_Central_Server and PostgreSQL DB on upgrades.
  ${IfNot} ${Silent}
    ${IfNot} ${FileExists} "$COMMONAPPDATA\AWLAD SELIM\install-manifest.json"
      Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup'
    ${Else}
      ; On upgrade/reinstall with existing manifest, re-verify task registration silently if needed,
      ; or launch normally if AWLAD_SELIM_Central_Server is already active.
      nsExec::Exec `"$SYSDIR\schtasks.exe" /Query /TN "AWLAD_SELIM_Central_Server"`
      Pop $1
      ${If} $1 != 0
        Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup'
      ${Else}
        Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}"'
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ; During upgrades (${isUpdated}), NEVER stop/remove AWLAD_SELIM_Central_Server, firewall rules,
  ; ProgramData secrets, PostgreSQL, or user data.
  ${ifNot} ${isUpdated}
    ; Remove only the scheduled service launcher task and firewall rule created by AWLAD SELIM.
    ; NEVER delete PostgreSQL, %ProgramData%\AWLAD SELIM, or %APPDATA%\AWLAD SELIM.
    nsExec::Exec `"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"`
    Pop $0
    nsExec::Exec `"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F`
    Pop $0
    nsExec::Exec `"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"`
    Pop $0
  ${endif}
!macroend
