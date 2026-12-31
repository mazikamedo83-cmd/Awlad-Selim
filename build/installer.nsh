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

  ; This cloud-client installer does not execute shell commands or modify
  ; scheduled tasks / firewall rules. Legacy local-server cleanup is handled
  ; separately so installation remains least-privilege and predictable.

  ; Do not launch --smart-setup: the installed Windows app connects as a cloud client.
!macroend

!macro customUnInstall
  SetShellVarContext all

  Delete "$DESKTOP\تجارتي ستور.lnk"
  Delete "$DESKTOP\TEJARTY STORE.lnk"
  Delete "$SMPROGRAMS\تجارتي ستور.lnk"
  Delete "$SMPROGRAMS\TEJARTY STORE.lnk"

  ; Uninstall removes application shortcuts only. It does not execute
  ; administrative shell commands or modify unrelated Windows configuration.

  ; Shared config, secrets, offline cache, backups, and PostgreSQL data are intentionally preserved.
!macroend
