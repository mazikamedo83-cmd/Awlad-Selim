; AWLAD SELIM v3.0.0 - NSIS Installer & Uninstaller Hooks
; Compatible with electron-builder v26+ (perMachine + allowElevation + UAC).
; IMPORTANT: Never delete %ProgramData%\AWLAD SELIM, %APPDATA%\AWLAD SELIM, or PostgreSQL data.

!macro customCheckAppRunning
  ; Gracefully stop background central server scheduled task before upgrade file replacement
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'
  Sleep 800
!macroend

!macro customInstall
  ; Ensure ProgramData directories exist without touching any existing DB/vault data
  nsExec::ExecToLog 'cmd.exe /c if not exist "%ProgramData%\AWLAD SELIM\logs" mkdir "%ProgramData%\AWLAD SELIM\logs"'

  ; Configure idempotent Windows Firewall rule for Central LAN Server (TCP 3000)
  nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="AWLAD SELIM Central Server (TCP 3000)" dir=in action=allow protocol=TCP localport=3000 profile=private,domain enable=yes'

  ; Launch Smart Setup Wizard (PostgreSQL detection/install + DB migrations + DPAPI + service + main launch)
  ${if} ${Silent}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup --silent --installer'
  ${else}
    ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --smart-setup --installer'
  ${endif}
!macroend

!macro customUnInstall
  ; Stop scheduled task safely
  nsExec::ExecToLog 'schtasks.exe /End /TN "AWLAD_SELIM_Central_Server"'

  ; Only remove Windows Task & Firewall rule on real Uninstall (never during silent Upgrade replacement)
  ${ifNot} ${isUpdated}
    nsExec::ExecToLog 'schtasks.exe /Delete /TN "AWLAD_SELIM_Central_Server" /F'
    nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="AWLAD SELIM Central Server (TCP 3000)"'
  ${endif}

  ; Preserve all PostgreSQL databases, %ProgramData%\AWLAD SELIM, and %APPDATA%\AWLAD SELIM data intact.
!macroend
