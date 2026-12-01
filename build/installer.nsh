; AWLAD SELIM v3.0.0 - NSIS Installer & Uninstaller Lifecycle Script
; Compatible with electron-builder v26+ (NsisMultiUser / perMachine: true)
;
; CRITICAL DATA SAFETY INVARIANTS:
; - NEVER delete %APPDATA%\AWLAD SELIM
; - NEVER delete %ProgramData%\AWLAD SELIM
; - NEVER delete PostgreSQL installations or data directories
; - NEVER recursively remove %APPDATA%\AWLAD SELIM, %ProgramData%\AWLAD SELIM, or PostgreSQL folders

!include "LogicLib.nsh"

!macro customInit
  ; Ensure we never accidentally trigger app-data deletion on upgrade or uninstall
  SetShellVarContext all
!macroend

!macro customInstall
  SetShellVarContext all

  ; 1. Idempotently configure Windows Firewall rule for TCP 3000 (Private/Domain LAN only)
  ;    Delete any prior rule with the exact name first so reinstalls/upgrades never create duplicates.
  ;    Port 5432 (PostgreSQL) is NEVER exposed through Windows Firewall.
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'

  ; 2. Check whether this machine already has a provisioned installation & scheduled service (AWLAD_SELIM_Central_Server)
  Var /GLOBAL awladNeedsSmartSetup
  StrCpy $awladNeedsSmartSetup "0"

  ; Explicit /SMARTSETUP flag always invokes Smart Setup
  ${GetParameters} $R0
  ${GetOptions} $R0 "/SMARTSETUP" $R1
  ${IfNot} ${Errors}
    StrCpy $awladNeedsSmartSetup "1"
  ${EndIf}

  ; Fresh install or missing DPAPI vault / install manifest requires Smart Setup
  ${IfNot} ${FileExists} "$PROGRAMDATA\AWLAD SELIM\install-manifest.json"
    StrCpy $awladNeedsSmartSetup "1"
  ${EndIf}
  ${IfNot} ${FileExists} "$PROGRAMDATA\AWLAD SELIM\secrets\db.credentials.dpapi"
    StrCpy $awladNeedsSmartSetup "1"
  ${EndIf}

  ; Verify existing central service task AWLAD_SELIM_Central_Server without stopping a healthy running service unnecessarily
  nsExec::ExecToStack 'schtasks /Query /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  Pop $1
  ${If} $0 != 0
    StrCpy $awladNeedsSmartSetup "1"
  ${EndIf}

  ; 3. Launch Smart Setup (--smart-setup) only when needed; preserve existing DB & running service on clean upgrades
  ${If} $awladNeedsSmartSetup == "1"
    ${If} ${Silent}
      ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup --silent'
    ${Else}
      Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup'
    ${EndIf}
  ${Else}
    ; Existing installation preserved: ensure AWLAD_SELIM_Central_Server starts if currently stopped, without recreating DB
    nsExec::ExecToLog 'schtasks /Run /TN "AWLAD_SELIM_Central_Server"'
  ${EndIf}
!macroend

!macro customUnInstall
  SetShellVarContext all

  ; Preserve AWLAD_SELIM_Central_Server, firewall rules, %ProgramData%\AWLAD SELIM, %APPDATA%\AWLAD SELIM,
  ; and PostgreSQL databases completely intact during upgrades (${isUpdated}).
  ${IfNot} ${isUpdated}
    ; On full uninstall only: unregister the scheduled task pointing to the removed EXE
    ; and remove the app-specific firewall rule, while preserving ALL user data, ProgramData,
    ; %APPDATA%\AWLAD SELIM, DPAPI secrets, backups, and PostgreSQL data untouched.
    nsExec::ExecToLog 'schtasks /End /TN "AWLAD_SELIM_Central_Server"'
    nsExec::ExecToLog 'schtasks /Delete /TN "AWLAD_SELIM_Central_Server" /F'
    nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  ${EndIf}
!macroend
