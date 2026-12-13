; TEJARTY STORE (تجارتي ستور) - Production NSIS Installer Script
; Target: NSIS 3.04 Unicode (-WX strict warnings-as-errors safe)
; Preserves PostgreSQL data, ProgramData/AppData directories, and existing ERP settings on upgrade & uninstall.

!macro preInit
  SetRegView 64
  SetShellVarContext all
!macroend

!macro customInit
  SetShellVarContext all
!macroend

!macro customInstall
  SetShellVarContext all

  ; Gracefully stop previous central backend scheduled task and background process prior to file replacement
  nsExec::ExecToStack 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'taskkill.exe /F /IM "TEJARTY STORE.exe"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'taskkill.exe /F /IM "AWLAD SELIM.exe"'
  Pop $0
  Pop $1

  ; Ensure all shared ProgramData runtime directories exist under C:\ProgramData\AWLAD SELIM
  CreateDirectory "$APPDATA\AWLAD SELIM"
  CreateDirectory "$APPDATA\AWLAD SELIM\config"
  CreateDirectory "$APPDATA\AWLAD SELIM\secrets"
  CreateDirectory "$APPDATA\AWLAD SELIM\logs"
  CreateDirectory "$APPDATA\AWLAD SELIM\cache"
  CreateDirectory "$APPDATA\AWLAD SELIM\backups"
  CreateDirectory "$APPDATA\AWLAD SELIM\bin"

  ; Open Windows Firewall for Central Server HTTP API (TCP 3000) and LAN Auto-Discovery (UDP 41234 / 5353)
  nsExec::ExecToStack 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'
  Pop $0
  Pop $1

  nsExec::ExecToStack 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server LAN Subnet (TCP 3000)"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM Central Server LAN Subnet (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 remoteip=localsubnet profile=public enable=yes'
  Pop $0
  Pop $1

  nsExec::ExecToStack 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM LAN Discovery (UDP 41234)"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM LAN Discovery (UDP 41234)" dir=in action=allow protocol=UDP localport=41234 remoteip=localsubnet profile=private,domain,public enable=yes'
  Pop $0
  Pop $1

  nsExec::ExecToStack 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM mDNS Discovery (UDP 5353)"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'netsh.exe advfirewall firewall add rule name="AWLAD SELIM mDNS Discovery (UDP 5353)" dir=in action=allow protocol=UDP localport=5353 remoteip=localsubnet profile=private,domain,public enable=yes'
  Pop $0
  Pop $1

  ; Run elevated Smart Setup Wizard (auto-discovers or installs PostgreSQL 16, runs migrations, seals DPAPI vault, registers background service)
  IfSilent +4 0
  IfFileExists "$INSTDIR\TEJARTY STORE.exe" 0 +3
  ExecWait '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer' $0
  Goto +3
  IfFileExists "$INSTDIR\AWLAD SELIM.exe" 0 +2
  ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer' $0
!macroend

!macro customUnInstall
  SetShellVarContext all

  ; Stop background task cleanly during uninstall while NEVER deleting PostgreSQL databases, backups, or AppData/ProgramData
  nsExec::ExecToStack 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'schtasks.exe /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'taskkill.exe /F /IM "TEJARTY STORE.exe"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'taskkill.exe /F /IM "AWLAD SELIM.exe"'
  Pop $0
  Pop $1

  ; Remove firewall exceptions added by the installer
  nsExec::ExecToStack 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM Central Server LAN Subnet (TCP 3000)"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM LAN Discovery (UDP 41234)"'
  Pop $0
  Pop $1
  nsExec::ExecToStack 'netsh.exe advfirewall firewall delete rule name="AWLAD SELIM mDNS Discovery (UDP 5353)"'
  Pop $0
  Pop $1

  ; Remove branded desktop / start-menu shortcuts if present
  Delete "$DESKTOP\تجارتي ستور.lnk"
  Delete "$SMPROGRAMS\تجارتي ستور\تجارتي ستور.lnk"
  RMDir "$SMPROGRAMS\تجارتي ستور"
  Delete "$DESKTOP\شركة المستقبل لتجارة الجملة.lnk"
  Delete "$SMPROGRAMS\شركة المستقبل لتجارة الجملة\شركة المستقبل لتجارة الجملة.lnk"
  RMDir "$SMPROGRAMS\شركة المستقبل لتجارة الجملة"
!macroend
