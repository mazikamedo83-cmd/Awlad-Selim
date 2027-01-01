; TEJARTY STORE - Windows Cloud Client Installer
; This release is a client of the central DockHosting API.
; It does not install, configure, or start local PostgreSQL or a local backend service.
; Do not launch --smart-setup: this package is a cloud client, not a local-server installer.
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

  ; Electron creates its own localized per-user data/cache directories on first launch.
  ; Avoid creating shared application-data folders from this per-machine installer.

  ; This cloud-client installer does not execute shell commands or modify
  ; legacy scheduled tasks / firewall rules, including TEJARTY_STORE_Central_Server
  ; and AWLAD_SELIM_Central_Server. Existing local services are left
  ; untouched; packaged cloud-client startup never attaches to them by default.

  ; The installed Windows app connects as a cloud client and never starts local database provisioning.
!macroend

!macro customUnInstall
  SetShellVarContext all

  Delete "$DESKTOP\تجارتي ستور.lnk"
  Delete "$DESKTOP\TEJARTY STORE.lnk"
  Delete "$SMPROGRAMS\تجارتي ستور.lnk"
  Delete "$SMPROGRAMS\TEJARTY STORE.lnk"

  ; Uninstall removes application shortcuts only. It does not execute
  ; administrative shell commands. It does not modify unrelated Windows configuration.

  ; Shared config, secrets, offline cache, backups, and PostgreSQL data are intentionally preserved.
!macroend
