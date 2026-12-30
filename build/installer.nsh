; TEJARTY STORE - Windows Cloud Client Installer
; This release is a client of the central DockHosting API.
; It does not install, configure, or start local PostgreSQL or a local backend service.
; Existing application data, offline cache, backups, and PostgreSQL databases are preserved.

!macro preInit
  SetShellVarContext all
!macroend

!macro customInit
  SetShellVarContext all
!macroend

!macro customInstall
  SetShellVarContext all

  ; Localize installed shortcuts using the Windows UI language.
  Delete "$DESKTOP\تجارتي ستور.lnk"
  Delete "$DESKTOP\TEJARTY STORE.lnk"
  Delete "$SMPROGRAMS\تجارتي ستور.lnk"
  Delete "$SMPROGRAMS\TEJARTY STORE.lnk"
  System::Call 'kernel32::GetUserDefaultUILanguage() i .r0'
  IntOp $1 $0 & 0x03ff
  StrCmp $1 1 tejarty_arabic_shortcuts
    CreateShortCut "$DESKTOP\TEJARTY STORE.lnk" "$INSTDIR\TEJARTY STORE.exe"
    CreateShortCut "$SMPROGRAMS\TEJARTY STORE.lnk" "$INSTDIR\TEJARTY STORE.exe"
    Goto tejarty_shortcuts_done
  tejarty_arabic_shortcuts:
    CreateShortCut "$DESKTOP\تجارتي ستور.lnk" "$INSTDIR\TEJARTY STORE.exe"
    CreateShortCut "$SMPROGRAMS\تجارتي ستور.lnk" "$INSTDIR\TEJARTY STORE.exe"
  tejarty_shortcuts_done:

  ; Preserve the existing per-user offline cache and backup locations.
  CreateDirectory "$APPDATA\TEJARTY STORE"
  CreateDirectory "$APPDATA\TEJARTY STORE\config"
  CreateDirectory "$APPDATA\TEJARTY STORE\secrets"
  CreateDirectory "$APPDATA\TEJARTY STORE\logs"
  CreateDirectory "$APPDATA\TEJARTY STORE\cache"
  CreateDirectory "$APPDATA\TEJARTY STORE\backups"
  CreateDirectory "$APPDATA\TEJARTY STORE\bin"

  ; Migration from older local-server installers:
  ; stop and remove ONLY this application's scheduled tasks and firewall rule.
  ; Never uninstall PostgreSQL or delete its data/database directories.
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "TEJARTY_STORE_Central_Server"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "TEJARTY_STORE_Central_Server" /F'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="TEJARTY STORE Central Server (TCP 3000)"'
  Pop $0

  ; Do not launch --smart-setup: the installed Windows app connects as a cloud client.
!macroend

!macro customUnInstall
  SetShellVarContext all

  Delete "$DESKTOP\تجارتي ستور.lnk"
  Delete "$DESKTOP\TEJARTY STORE.lnk"
  Delete "$SMPROGRAMS\تجارتي ستور.lnk"
  Delete "$SMPROGRAMS\TEJARTY STORE.lnk"

  ; Clean up only legacy TEJARTY-owned local-server tasks/rule.
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "TEJARTY_STORE_Central_Server"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "TEJARTY_STORE_Central_Server" /F'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  Pop $0
  nsExec::ExecToLog '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="TEJARTY STORE Central Server (TCP 3000)"'
  Pop $0

  ; Shared config, secrets, offline cache, backups, and PostgreSQL data are intentionally preserved.
!macroend
