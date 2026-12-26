; TEJARTY STORE - Windows NSIS Custom Installer Hooks
; Compatible with NSIS 3.04+ and electron-builder warnings-as-errors (-WX).
; Strictly non-destructive: NEVER removes user data, backups, secrets, or PostgreSQL databases.

!macro preInit
  ; Force machine-wide shell context so shared folders map to C:\ProgramData.
  SetShellVarContext all
!macroend

!macro customInit
  ; Maintain machine-wide shell context during initialization and upgrades.
  SetShellVarContext all
!macroend

!macro customInstall
  ; Must precede any reference to shared application data directories.
  SetShellVarContext all

  DetailPrint "Preparing shared TEJARTY STORE directories..."
  CreateDirectory "$APPDATA\TEJARTY STORE"
  CreateDirectory "$APPDATA\TEJARTY STORE\config"
  CreateDirectory "$APPDATA\TEJARTY STORE\secrets"
  CreateDirectory "$APPDATA\TEJARTY STORE\logs"
  CreateDirectory "$APPDATA\TEJARTY STORE\cache"
  CreateDirectory "$APPDATA\TEJARTY STORE\backups"
  CreateDirectory "$APPDATA\TEJARTY STORE\bin"

  ; Gracefully stop existing central server scheduled tasks before replacing files.
  ; Never use forceful process termination and never stop PostgreSQL.
  DetailPrint "Stopping existing TEJARTY STORE background server task (if running)..."
  nsExec::ExecToLog '\"$SYSDIR\schtasks.exe\" /End /TN \"TEJARTY_STORE_Central_Server\"'
  Pop $0
  nsExec::ExecToLog '\"$SYSDIR\schtasks.exe\" /End /TN \"AWLAD_SELIM_Central_Server\"'
  Pop $0

  ; Idempotently ensure the inbound firewall rule for TCP 3000 (never opens PostgreSQL 5432).
  DetailPrint "Configuring Windows Firewall rule for TEJARTY STORE Central Server (TCP 3000)..."
  nsExec::ExecToLog '\"$SYSDIR\netsh.exe\" advfirewall firewall delete rule name=\"TEJARTY STORE Central Server (TCP 3000)\"'
  Pop $0
  nsExec::ExecToLog '\"$SYSDIR\netsh.exe\" advfirewall firewall add rule name=\"TEJARTY STORE Central Server (TCP 3000)\" dir=in action=allow protocol=TCP localport=3000 profile=private,domain,public enable=yes'
  Pop $0

  ; Non-blocking handoff to the packaged app smart-setup wizard.
  ; Detached launch allows the installer to exit cleanly without locking the exe.
  IfFileExists "$INSTDIR\TEJARTY STORE.exe" 0 tejarty_skip_smart_setup
    DetailPrint "Launching TEJARTY STORE Smart Setup..."
    Exec '\"$INSTDIR\TEJARTY STORE.exe\" --smart-setup --installer'
  tejarty_skip_smart_setup:
!macroend

!macro customUnInstall
  SetShellVarContext all

  ; Gracefully stop and remove ONLY scheduled tasks registered by this application.
  DetailPrint "Removing TEJARTY STORE background server scheduled tasks..."
  nsExec::ExecToLog '\"$SYSDIR\schtasks.exe\" /End /TN \"TEJARTY_STORE_Central_Server\"'
  Pop $0
  nsExec::ExecToLog '\"$SYSDIR\schtasks.exe\" /Delete /TN \"TEJARTY_STORE_Central_Server\" /F'
  Pop $0
  nsExec::ExecToLog '\"$SYSDIR\schtasks.exe\" /End /TN \"AWLAD_SELIM_Central_Server\"'
  Pop $0
  nsExec::ExecToLog '\"$SYSDIR\schtasks.exe\" /Delete /TN \"AWLAD_SELIM_Central_Server\" /F'
  Pop $0

  ; Remove ONLY the firewall rule created for TCP 3000.
  DetailPrint "Removing TEJARTY STORE Windows Firewall rule (TCP 3000)..."
  nsExec::ExecToLog '\"$SYSDIR\netsh.exe\" advfirewall firewall delete rule name=\"TEJARTY STORE Central Server (TCP 3000)\"'
  Pop $0

  ; Shared config, secrets, logs, backups, and PostgreSQL databases are intentionally preserved.
!macroend
