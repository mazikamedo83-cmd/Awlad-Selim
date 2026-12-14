; NSIS Custom Installer Hooks for TEJARTY STORE (v3.0.0)
; Strict NSIS 3.04 compatibility (-WX safe: built-in constants only, zero data deletion)

!macro preInit
  ; Always operate in All-Users (Per-Machine) context so $APPDATA resolves to C:\ProgramData
  SetShellVarContext all
  ; Check for previous installation directory without modifying existing databases or user data
  ClearErrors
  ReadRegStr $R0 HKLM "Software\TEJARTY STORE" "InstallLocation"
  ${If} $R0 == ""
    ReadRegStr $R0 HKLM "Software\AWLAD SELIM" "InstallLocation"
  ${EndIf}
  ; Ensure root ProgramData application container exists prior to upgrade/install
  CreateDirectory "$APPDATA\AWLAD SELIM"
!macroend

!macro customInit
  ; Non-destructive initialization hook: keep all user data, PostgreSQL clusters, and DPAPI secrets intact
  SetShellVarContext all
  CreateDirectory "$APPDATA\AWLAD SELIM"
!macroend

!macro customInstall
  ; IMPORTANT: SetShellVarContext all MUST precede every $APPDATA\AWLAD SELIM operation
  ; so NSIS resolves $APPDATA to C:\ProgramData instead of per-user Roaming AppData.
  SetShellVarContext all

  DetailPrint "TEJARTY STORE: Preparing protected ProgramData directories..."
  CreateDirectory "$APPDATA\AWLAD SELIM"
  CreateDirectory "$APPDATA\AWLAD SELIM\config"
  CreateDirectory "$APPDATA\AWLAD SELIM\secrets"
  CreateDirectory "$APPDATA\AWLAD SELIM\logs"
  CreateDirectory "$APPDATA\AWLAD SELIM\cache"
  CreateDirectory "$APPDATA\AWLAD SELIM\backups"
  CreateDirectory "$APPDATA\AWLAD SELIM\bin"

  ; Record install location for deterministic upgrades
  WriteRegStr HKLM "Software\TEJARTY STORE" "InstallLocation" "$INSTDIR"

  ; Ensure Windows Firewall rule for Central LAN Server (TCP 3000 Private/Domain) via built-in netsh
  DetailPrint "TEJARTY STORE: Configuring Windows Firewall (AWLAD SELIM Central Server (TCP 3000))..."
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'

  ; Launch Smart Setup automatically in elevated installer context to detect/install PostgreSQL 16/18,
  ; provision DPAPI-protected database credentials, run safe pre-backup migrations, and start
  ; the central background service (AWLAD_SELIM_Central_Server).
  DetailPrint "TEJARTY STORE: Running Smart Setup PostgreSQL & Service Provisioner..."
  ${If} ${FileExists} "$INSTDIR\TEJARTY STORE.exe"
    ExecWait '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer' $0
  ${ElseIf} ${FileExists} "$INSTDIR\AWLAD SELIM.exe"
    ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer' $0
  ${EndIf}

  ${If} $0 != 0
    DetailPrint "TEJARTY STORE Smart Setup exited with code $0 (wizard can resume on next launch)."
  ${EndIf}
!macroend

!macro customUnInstall
  ; STRICT DATA PROTECTION ON UNINSTALL:
  ; NEVER delete C:\ProgramData\AWLAD SELIM, user AppData, DPAPI secrets, backups, or PostgreSQL data.
  SetShellVarContext all
  DetailPrint "TEJARTY STORE: Stopping background service AWLAD_SELIM_Central_Server while preserving all PostgreSQL & accounting data..."
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  DeleteRegKey HKLM "Software\TEJARTY STORE"
!macroend
