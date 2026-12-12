; FloCafe Update-Only installer hooks (electron-builder nsis.include).
; Same appId and installer engine as the full setup; adds detection, verified
; backup, post-update health check and an operator-confirmed rollback.

!include LogicLib.nsh
!include FileFunc.nsh
!include "${BUILD_RESOURCES_DIR}\update-only\update-defines.nsh"

!define /ifndef INSTALL_REGISTRY_KEY "Software\${APP_GUID}"
!define /ifndef UNINSTALL_REGISTRY_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${UNINSTALL_APP_KEY}"
!define FLO_EXE "${PRODUCT_FILENAME}.exe"
!define FLO_PENDING_INI "backups\.flo-update-pending.ini"

!ifndef BUILD_UNINSTALLER
Var floOldVer
Var floOldDir
Var floUserData
Var floSession
Var floRegRoot
Var floHelperDir
Var floExitCode
Var floCmd
Var floSummary
Var floIsInner

!include "${BUILD_RESOURCES_DIR}\update-only\semver.nsh"

Function floReadSummary
  StrCpy $floSummary ""
  ClearErrors
  FileOpen $R8 "$floSession\summary.txt" r
  ${If} ${Errors}
    StrCpy $floSummary "(ไม่พบรายละเอียด ดู update-log.txt)"
    Return
  ${EndIf}
  ${Do}
    ClearErrors
    FileReadUTF16LE $R8 $R7
    ${If} ${Errors}
      ${Break}
    ${EndIf}
    StrCpy $R6 $R7 1
    ${If} $R6 == "${U+FEFF}"
      StrCpy $R7 $R7 "" 1
    ${EndIf}
    StrCpy $floSummary "$floSummary$R7"
  ${Loop}
  FileClose $R8
FunctionEnd

; $floCmd = full command line for an installed "Flo Cafe.exe" run as Node.
Function floRunHelper
  System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", t "1")'
  DetailPrint "FloCafe update helper: $floCmd"
  nsExec::ExecToLog $floCmd
  Pop $floExitCode
  System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", i 0)'
FunctionEnd

Function floCommonArgs
  StrCpy $floCmd '$floCmd "--userdata=$floUserData" "--session=$floSession" "--install=$floOldDir" "--from=$floOldVer" "--to=${VERSION}" "--target-schema=${FLO_TARGET_SCHEMA}" "--uninstall-key=${UNINSTALL_APP_KEY}" "--registry-root=$floRegRoot"'
FunctionEnd

Function floResolveUserData
  ReadEnvStr $floUserData FLO_E2E_USER_DATA_DIR
  ${If} $floUserData == ""
    ReadEnvStr $floUserData APPDATA
    StrCpy $floUserData "$floUserData\${FLO_USERDATA_DIR_NAME}"
  ${EndIf}
FunctionEnd

Function floPreUpdate
  StrCpy $floRegRoot "HKCU"
  ReadRegStr $floOldVer HKCU "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
  ReadRegStr $floOldDir HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $floOldVer == ""
    StrCpy $floRegRoot "HKLM"
    ReadRegStr $floOldVer HKLM "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
    ReadRegStr $floOldDir HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${EndIf}

  ${If} $floOldVer == ""
  ${OrIf} $floOldDir == ""
  ${OrIfNot} ${FileExists} "$floOldDir\${FLO_EXE}"
    MessageBox MB_OK|MB_ICONSTOP "ไม่พบ FloCafe ที่ติดตั้งอยู่ในเครื่องนี้$\r$\n$\r$\nไฟล์นี้เป็นตัวอัปเดตสำหรับร้านที่ใช้งาน FloCafe อยู่แล้วเท่านั้น$\r$\nร้านใหม่กรุณาใช้ FloCafe Full Setup" /SD IDOK
    SetErrorLevel 10
    Quit
  ${EndIf}

  ${floSemverCompare} "$floOldVer" "${VERSION}" $R0
  ${If} $R0 == "E"
    MessageBox MB_OK|MB_ICONSTOP "ตรวจสอบเวอร์ชันไม่ได้ (ติดตั้งอยู่: $floOldVer, ตัวอัปเดต: ${VERSION})$\r$\nยกเลิกการอัปเดต ไม่มีการเปลี่ยนแปลงใดๆ" /SD IDOK
    SetErrorLevel 13
    Quit
  ${EndIf}
  ${If} $R0 == 1
    MessageBox MB_OK|MB_ICONSTOP "เครื่องนี้ติดตั้ง FloCafe รุ่น $floOldVer ซึ่งใหม่กว่าตัวอัปเดตนี้ (${VERSION})$\r$\nห้ามติดตั้งรุ่นเก่าทับ ไม่มีการเปลี่ยนแปลงใดๆ" /SD IDOK
    SetErrorLevel 11
    Quit
  ${EndIf}
  ${floSemverCompare} "$floOldVer" "${FLO_MIN_TESTED_VERSION}" $R0
  ${If} $R0 == "E"
    SetErrorLevel 13
    Quit
  ${EndIf}
  ${If} $R0 == 2
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "รุ่นที่ติดตั้งอยู่ ($floOldVer) เก่ากว่ารุ่นที่ผ่านการทดสอบอัปเดต (${FLO_MIN_TESTED_VERSION} ขึ้นไป)$\r$\nแนะนำให้ติดต่อผู้ดูแลก่อน ต้องการดำเนินการต่อหรือไม่?" /SD IDNO IDYES floMinVersionOk
    SetErrorLevel 12
    Quit
    floMinVersionOk:
  ${EndIf}

  Call floResolveUserData
  ${GetTime} "" "L" $0 $1 $2 $3 $4 $5 $6
  StrCpy $floSession "$floUserData\backups\update-$floOldVer-to-${VERSION}-$2$1$0-$4$5$6"
  CreateDirectory "$floSession"

  InitPluginsDir
  StrCpy $floHelperDir "$PLUGINSDIR\floupd"
  SetOutPath "$floHelperDir"
  File /r "${BUILD_RESOURCES_DIR}\update-only\helper\*.*"

  StrCpy $floCmd '"$floOldDir\${FLO_EXE}" "$floHelperDir\flo-update.js" preflight'
  Call floCommonArgs
  Call floRunHelper
  Call floReadSummary
  ${If} $floExitCode != 0
    MessageBox MB_OK|MB_ICONSTOP "ตรวจสอบก่อนอัปเดตไม่ผ่าน$\r$\n$\r$\n$floSummary$\r$\nบันทึก: $floSession\update-log.txt" /SD IDOK
    SetErrorLevel 13
    Quit
  ${EndIf}
  MessageBox MB_YESNO|MB_ICONQUESTION "$floSummary" /SD IDYES IDYES floPreflightConfirmed
  SetErrorLevel 14
  Quit
  floPreflightConfirmed:

  StrCpy $floCmd '"$floOldDir\${FLO_EXE}" "$floHelperDir\flo-update.js" backup'
  Call floCommonArgs
  Call floRunHelper
  ${If} $floExitCode != 0
    Call floReadSummary
    MessageBox MB_OK|MB_ICONSTOP "สำรองข้อมูลไม่สำเร็จ จึงยกเลิกการอัปเดต$\r$\n$\r$\n$floSummary$\r$\nบันทึก: $floSession\update-log.txt" /SD IDOK
    Exec '"$floOldDir\${FLO_EXE}"'
    SetErrorLevel 15
    Quit
  ${EndIf}

  WriteINIStr "$floUserData\${FLO_PENDING_INI}" update session "$floSession"
  WriteINIStr "$floUserData\${FLO_PENDING_INI}" update from "$floOldVer"
  WriteINIStr "$floUserData\${FLO_PENDING_INI}" update dir "$floOldDir"
  WriteINIStr "$floUserData\${FLO_PENDING_INI}" update root "$floRegRoot"
  WriteINIStr "$floUserData\${FLO_PENDING_INI}" update helper "$floHelperDir"
  SetOutPath "$INSTDIR"
FunctionEnd

Function floLoadPending
  Call floResolveUserData
  ReadINIStr $floSession "$floUserData\${FLO_PENDING_INI}" update session
  ReadINIStr $floOldVer "$floUserData\${FLO_PENDING_INI}" update from
  ReadINIStr $floOldDir "$floUserData\${FLO_PENDING_INI}" update dir
  ReadINIStr $floRegRoot "$floUserData\${FLO_PENDING_INI}" update root
  StrCpy $floHelperDir "$floSession\tools"
FunctionEnd

; Called right before the old version is removed: re-closes the app and
; refreshes the backup if anything was recorded after the first backup.
Function floRefreshBackup
  ${If} $floSession == ""
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$floOldDir\${FLO_EXE}"
    Return
  ${EndIf}
  StrCpy $floCmd '"$floOldDir\${FLO_EXE}" "$floHelperDir\flo-update.js" backup --refresh'
  Call floCommonArgs
  Call floRunHelper
  ${If} $floExitCode != 0
    Call floReadSummary
    MessageBox MB_OK|MB_ICONSTOP "สำรองข้อมูลครั้งสุดท้ายไม่สำเร็จ จึงยกเลิกการอัปเดต$\r$\n$\r$\n$floSummary" /SD IDOK
    Exec '"$floOldDir\${FLO_EXE}"'
    SetErrorLevel 16
    Quit
  ${EndIf}
FunctionEnd

Function floPostUpdate
  ${If} $floSession == ""
    Call floLoadPending
  ${EndIf}
  ${If} $floSession == ""
    DetailPrint "FloCafe update: no pending update session; post-update check skipped"
    Return
  ${EndIf}
  Delete "$floUserData\${FLO_PENDING_INI}"

  DetailPrint "กำลังเปิด FloCafe รุ่นใหม่และตรวจสอบฐานข้อมูล..."
  System::Call 'kernel32::SetEnvironmentVariable(t "ELECTRON_RUN_AS_NODE", i 0)'
  ${If} $floIsInner == "1"
    Exec '"$WINDIR\explorer.exe" "$INSTDIR\${FLO_EXE}"'
  ${Else}
    Exec '"$INSTDIR\${FLO_EXE}"'
  ${EndIf}

  StrCpy $floCmd '"$INSTDIR\${FLO_EXE}" "$floSession\tools\flo-update.js" verify'
  Call floCommonArgs
  Call floRunHelper
  Call floReadSummary
  ${If} $floExitCode == 0
    MessageBox MB_OK|MB_ICONINFORMATION "$floSummary$\r$\nบันทึกการอัปเดต: $floSession\update-log.txt" /SD IDOK
    Return
  ${EndIf}

  MessageBox MB_YESNO|MB_ICONSTOP "$floSummary$\r$\nต้องการย้อนกลับไปใช้รุ่นเดิม ($floOldVer) หรือไม่?$\r$\n(คืนฐานข้อมูลเดิมเฉพาะเมื่อยังไม่มีรายการขายใหม่หลังอัปเดต)" /SD IDNO IDYES floDoRollback
  DetailPrint "FloCafe update: verification failed; kept new version (rollback declined)"
  SetErrorLevel 17
  Return

  floDoRollback:
  SetOutPath "$PLUGINSDIR"
  StrCpy $floCmd '"$floSession\app\${FLO_EXE}" "$floSession\tools\flo-update.js" rollback'
  Call floCommonArgs
  Call floRunHelper
  Call floReadSummary
  MessageBox MB_OK|MB_ICONINFORMATION "$floSummary" /SD IDOK
  ${If} $floExitCode == 0
    ${If} $floIsInner == "1"
      Exec '"$WINDIR\explorer.exe" "$floOldDir\${FLO_EXE}"'
    ${Else}
      Exec '"$floOldDir\${FLO_EXE}"'
    ${EndIf}
    SetErrorLevel 18
  ${Else}
    SetErrorLevel 19
  ${EndIf}
  Quit
FunctionEnd
!endif

!macro customInit
  StrCpy $floIsInner "0"
  ${If} ${UAC_IsInnerInstance}
    StrCpy $floIsInner "1"
    Call floLoadPending
  ${Else}
    Call floPreUpdate
  ${EndIf}
!macroend

!macro customCheckAppRunning
  !ifdef BUILD_UNINSTALLER
    nsExec::Exec 'taskkill /IM "${FLO_EXE}" /T'
    Pop $0
    Sleep 3000
    nsExec::Exec 'taskkill /IM "${FLO_EXE}" /T /F'
    Pop $0
    Sleep 500
  !else
    Call floRefreshBackup
  !endif
!macroend

; Inbound LAN and Secure Network rules, same as build/installer.nsh.
!macro customInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="FloCafe Secure Network"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall add rule name="FloCafe Secure Network" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" protocol=TCP localport=443,3441-3470 profile=private remoteip=localsubnet enable=yes'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall delete rule name="FloCafe LAN"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall add rule name="FloCafe LAN" dir=in action=allow program="$INSTDIR\${APP_EXECUTABLE_FILENAME}" protocol=TCP localport=3001-3012 profile=private remoteip=localsubnet enable=yes'
  Pop $0
  Call floPostUpdate
!macroend

!macro customUnInstall
  nsExec::Exec 'netsh advfirewall firewall delete rule name="FloCafe LAN"'
  Pop $0
  nsExec::Exec 'netsh advfirewall firewall delete rule name="FloCafe Secure Network"'
  Pop $0
!macroend
