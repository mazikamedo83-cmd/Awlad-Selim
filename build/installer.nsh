; TEJARTY STORE (AWLAD SELIM) v3.0.0 - NSIS 3.04 Safe Enterprise Smart Setup Script
; Strict NSIS 3.04 (-WX) compatible: uses only built-in constants ($INSTDIR, $APPDATA, $SYSDIR, $0)
; Never deletes ProgramData, AppData, or PostgreSQL databases on upgrade/uninstall.

!macro preInit
  SetRegView 64
!macroend

!macro customInit
  SetShellVarContext all
!macroend

!macro customInstall
  SetShellVarContext all

  ; Ensure shared ProgramData directories exist before Smart Setup runs
  CreateDirectory "$APPDATA\AWLAD SELIM"
  CreateDirectory "$APPDATA\AWLAD SELIM\config"
  CreateDirectory "$APPDATA\AWLAD SELIM\secrets"
  CreateDirectory "$APPDATA\AWLAD SELIM\logs"
  CreateDirectory "$APPDATA\AWLAD SELIM\cache"
  CreateDirectory "$APPDATA\AWLAD SELIM\backups"
  CreateDirectory "$APPDATA\AWLAD SELIM\bin"

  ; Grant Users modify access to non-secret runtime folders while keeping secrets restricted
  nsExec::ExecToStack '"$SYSDIR\icacls.exe" "$APPDATA\AWLAD SELIM" /grant *S-1-5-32-544:(OI)(CI)F /grant *S-1-5-18:(OI)(CI)F /T /C'
  Pop $0
  Pop $1
  nsExec::ExecToStack '"$SYSDIR\icacls.exe" "$APPDATA\AWLAD SELIM\logs" /grant *S-1-5-32-545:(OI)(CI)M /T /C'
  Pop $0
  Pop $1
  nsExec::ExecToStack '"$SYSDIR\icacls.exe" "$APPDATA\AWLAD SELIM\cache" /grant *S-1-5-32-545:(OI)(CI)M /T /C'
  Pop $0
  Pop $1
  nsExec::ExecToStack '"$SYSDIR\icacls.exe" "$APPDATA\AWLAD SELIM\backups" /grant *S-1-5-32-545:(OI)(CI)M /T /C'
  Pop $0
  Pop $1

  ; Configure Windows Firewall inbound TCP 3000 rule for LAN mobile & terminal clients
  nsExec::ExecToStack '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  Pop $0
  Pop $1
  nsExec::ExecToStack '"$SYSDIR\netsh.exe" advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=any enable=yes'
  Pop $0
  Pop $1

  ; Launch Smart Setup bootstrapper using official TEJARTY STORE.exe executable
  IfFileExists "$INSTDIR\TEJARTY STORE.exe" 0 skip_smart_setup
    IfSilent 0 interactive_smart_setup
      ExecWait '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer --silent' $0
      Goto skip_smart_setup
    interactive_smart_setup:
      ExecWait '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer' $0
  skip_smart_setup:
!macroend

!macro customUnInstall
  SetShellVarContext all

  ; Stop background central server task cleanly without deleting databases or DPAPI secrets
  nsExec::ExecToStack '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  Pop $1
!macroend
