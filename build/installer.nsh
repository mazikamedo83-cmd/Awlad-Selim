; AWLAD SELIM Enterprise Installer Hooks (NSIS Unicode / electron-builder)
; Preserves all existing PostgreSQL data, %ProgramData%\AWLAD SELIM, and %APPDATA%\AWLAD SELIM on upgrade & uninstall.

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    RequestExecutionLevel admin
  !endif
!macroend

!macro preInit
  ; Early x64 registry & machine-wide directory alignment before electron-builder initializes MultiUser & pages
  !ifndef BUILD_UNINSTALLER
    ${If} ${RunningX64}
      SetRegView 64
    ${EndIf}
    SetShellVarContext all

    ; Ensure %ProgramData%\AWLAD SELIM and logs directory exist without altering existing PostgreSQL or user data
    CreateDirectory "$APPDATA\AWLAD SELIM"
    CreateDirectory "$APPDATA\AWLAD SELIM\logs"

    ; Preserve existing per-machine installation location during upgrades if registered in HKLM
    ClearErrors
    ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    ${If} $0 != ""
      DetailPrint "AWLAD SELIM upgrade detected at $0 — preserving PostgreSQL, ProgramData, and AppData user records."
    ${EndIf}
  !endif
!macroend

!macro customInit
  ; Stop running AWLAD SELIM background service task cleanly before overwriting files on upgrade/reinstall
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  nsExec::ExecToLog 'taskkill.exe /F /IM "AWLAD SELIM.exe" /T'
  Pop $0
!macroend

!macro customInstall
  ; Ensure firewall rules allow TCP 3000 (app/API) and UDP 41234/5353 (LAN/mDNS auto-discovery) for local subnet clients
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server LAN Subnet (TCP 3000)"'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM Central Server LAN Subnet (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 remoteip=localsubnet profile=public enable=yes'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM LAN Discovery (UDP 41234)"'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM LAN Discovery (UDP 41234)" dir=in action=allow protocol=UDP localport=41234 remoteip=localsubnet profile=private,domain,public enable=yes'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM mDNS Discovery (UDP 5353)"'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM mDNS Discovery (UDP 5353)" dir=in action=allow protocol=UDP localport=5353 remoteip=localsubnet profile=private,domain,public enable=yes'
  Pop $0

  ; Trigger Smart Setup Provisioner so PostgreSQL, runtime.env, DPAPI Vault, and Windows Task are verified
  IfSilent 0 +4
    ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer --silent' $1
    Goto done_smart_setup
  ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer' $1
  done_smart_setup:
  ${If} $1 != 0
    DetailPrint "AWLAD SELIM Smart Setup exited with status $1. Check %ProgramData%\AWLAD SELIM\logs for details."
  ${EndIf}
!macroend

!macro customUnInstall
  ; Stop background server task cleanly without deleting PostgreSQL, ProgramData, or APPDATA user records
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  nsExec::ExecToLog 'schtasks.exe /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server LAN Subnet (TCP 3000)"'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM LAN Discovery (UDP 41234)"'
  Pop $0
  nsExec::ExecToLog 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM mDNS Discovery (UDP 5353)"'
  Pop $0
!macroend
