; AWLAD SELIM v3.0.0 - NSIS Installer & Smart Setup Integration
; Compatible with electron-builder v26 (assistedInstaller.nsh / perMachine / allowElevation)

!macro customInit
  ; Stop any running central background service cleanly before upgrading/reinstalling files
  nsExec::Exec '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
!macroend

!macro customInstall
  ; Trigger 10-stage Smart Setup & PostgreSQL provisioning after installing application binaries
  ${If} ${Silent}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup --silent'
  ${Else}
    Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup'
  ${EndIf}
!macroend

!macro customUnInstall
  ; Stop and unregister only the Windows Scheduled Task and Firewall rule created by Smart Setup
  nsExec::Exec '"$SYSDIR\schtasks.exe" /End /TN "AWLAD_SELIM_Central_Server"'
  nsExec::Exec '"$SYSDIR\schtasks.exe" /Delete /TN "AWLAD_SELIM_Central_Server" /F'
  nsExec::Exec '"$SYSDIR\netsh.exe" advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'

  ; IMPORTANT: Never delete user databases, backups, DPAPI vaults, or PostgreSQL directories on uninstall/upgrade
!macroend
