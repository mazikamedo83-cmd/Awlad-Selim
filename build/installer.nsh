; AWLAD SELIM v3.0.0 - Non-Destructive Enterprise Windows NSIS Installer Hooks

!macro preInit
  SetShellVarContext all
  SetRegView 64
  ; Stop previous app window gracefully before upgrading binaries without touching ProgramData/AppData/PostgreSQL
  nsExec::ExecToLog 'taskkill /IM "AWLAD SELIM.exe" /F'
  Pop $0
!macroend

!macro customInstall
  ; Allow Windows Firewall inbound LAN access on TCP 3000 for central server sync
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain'
  Pop $0

  ; Launch Smart Setup wizard (automated PostgreSQL + DPAPI + AWLAD_SELIM_Central_Server service setup)
  IfSilent 0 +4
    ExecWait '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer --silent' $0
    Goto doneSmartSetup
  Exec '"$INSTDIR\AWLAD SELIM.exe" --smart-setup --installer'
  doneSmartSetup:
!macroend

!macro customUnInstall
  ; Stop central background service/task cleanly on uninstall while strictly preserving all database & user data
  nsExec::ExecToLog 'schtasks /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  nsExec::ExecToLog 'taskkill /IM "AWLAD SELIM.exe" /F'
  Pop $0
!macroend
