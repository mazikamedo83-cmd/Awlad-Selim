; AL MOSTAKBAL WHOLESALE TRADING (شركة المستقبل لتجارة الجملة) - Windows NSIS Installer Hooks
; Strictly compatible with NSIS 3.04 Unicode + warnings-as-errors (-WX)

!macro preInit
  SetShellVarContext all
  SetRegView 64
!macroend

!macro customInit
  SetShellVarContext all
  SetRegView 64
!macroend

!macro customInstall
  SetShellVarContext all
  SetRegView 64

  ; Ensure machine-wide data container under C:\ProgramData\AWLAD SELIM ($APPDATA with SetShellVarContext all)
  CreateDirectory "$APPDATA\AWLAD SELIM"
  CreateDirectory "$APPDATA\AWLAD SELIM\config"
  CreateDirectory "$APPDATA\AWLAD SELIM\secrets"
  CreateDirectory "$APPDATA\AWLAD SELIM\logs"
  CreateDirectory "$APPDATA\AWLAD SELIM\cache"
  CreateDirectory "$APPDATA\AWLAD SELIM\backups"
  CreateDirectory "$APPDATA\AWLAD SELIM\bin"

  ; Stop previous central server task gracefully during upgrades (non-fatal if absent)
  nsExec::ExecToStack '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  Pop $1

  ; Configure Windows Firewall for LAN synchronization (TCP 3000 Private/Domain only)
  nsExec::ExecToStack '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  Pop $1
  nsExec::ExecToStack '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain'
  Pop $0
  Pop $1

  ; Launch Smart Setup Wizard in non-blocking installer mode (provisions PostgreSQL, schema, DPAPI vault, & central service)
  IfFileExists "$INSTDIR\AWLAD SELIM.exe" 0 +2
    Exec '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer'
!macroend

!macro customUnInstall
  SetShellVarContext all
  SetRegView 64

  ; Stop and unregister central server scheduled task on uninstall without deleting database or ProgramData backups
  nsExec::ExecToStack '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  Pop $1
  nsExec::ExecToStack '"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  Pop $0
  Pop $1

  ; Remove firewall rule created by installer
  nsExec::ExecToStack '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  Pop $1
!macroend
