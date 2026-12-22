; TEJARTY STORE - Windows NSIS Installer & Smart Setup Hook (NSIS 3.04 / -WX safe)
; Non-destructive installer: never deletes AppData, ProgramData, backups, or PostgreSQL.

!macro preInit
  SetRegView 64
  WriteRegExpandStr HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation "$PROGRAMFILES64\TEJARTY STORE"
  WriteRegExpandStr HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation "$PROGRAMFILES64\TEJARTY STORE"
!macroend

!macro customInit
  ; Reserve 64-bit Program Files path and ensure silent upgrades do not wipe user data.
  SetRegView 64
!macroend

!macro customInstall
  SetShellVarContext all

  ; Create shared runtime data directories under C:\ProgramData\TEJARTY STORE
  CreateDirectory "$APPDATA\TEJARTY STORE"
  CreateDirectory "$APPDATA\TEJARTY STORE\config"
  CreateDirectory "$APPDATA\TEJARTY STORE\secrets"
  CreateDirectory "$APPDATA\TEJARTY STORE\logs"
  CreateDirectory "$APPDATA\TEJARTY STORE\cache"
  CreateDirectory "$APPDATA\TEJARTY STORE\backups"
  CreateDirectory "$APPDATA\TEJARTY STORE\bin"

  ; Harden secrets directory ACLs so only SYSTEM and Administrators can read/write secrets.
  nsExec::ExecToLog 'icacls "$APPDATA\TEJARTY STORE\secrets" /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F"'

  ; Ensure Windows Firewall rule allows LAN mobile devices to reach Central Server TCP 3000.
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="TEJARTY STORE Central Server (TCP 3000)"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="TEJARTY STORE Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain'

  ; Stop any legacy/previous scheduled task before running Smart Setup.
  nsExec::ExecToLog 'schtasks /End /TN "TEJARTY_STORE_Central_Server"'
  nsExec::ExecToLog 'schtasks /End /TN "AWLAD_SELIM_Central_Server"'

  ; Execute Smart Setup provisioning (PostgreSQL detection/setup, DPAPI vault, migration & backup gate).
  IfSilent 0 +3
    ExecWait '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --silent' $0
    Goto tejarty_after_setup
  ExecWait '"$INSTDIR\TEJARTY STORE.exe" --smart-setup --installer' $0

  tejarty_after_setup:
  StrCmp $0 0 +2
    DetailPrint "TEJARTY STORE Smart Setup exited with code $0"
!macroend

!macro customUnInstall
  SetShellVarContext all

  ; Stop and remove the scheduled background task and firewall rule only.
  ; Preserve all user data, config, secrets, backups, logs, and PostgreSQL databases.
  nsExec::ExecToLog 'schtasks /End /TN "TEJARTY_STORE_Central_Server"'
  nsExec::ExecToLog 'schtasks /Delete /TN "TEJARTY_STORE_Central_Server" /F'
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="TEJARTY STORE Central Server (TCP 3000)"'
!macroend
