; DESKTOP-WIN-UPGRADE-HANG: an overwrite upgrade (/S, or over ssh in Session 0) must never stop on a dialog,
; and must never report success when the new files did not land.
;
; Measured on Windows 11 (elanainuc, 12-02):
; - The uninstaller that electron-builder extracts on a macOS cross-build fails NSIS's own integrity check
;   ("Installer integrity check has failed", exit 2). The next installer runs that old uninstaller during an
;   upgrade, gets 2, and electron-builder's stock handleUninstallResult shows a MessageBox with no /SD default.
;   Under /S nobody can click it: the install hangs (invisible in Session 0, a stray dialog on a desktop).
; - With Smart App Control on, Code Integrity refuses the unsigned NSIS plugin DLLs (nsExec, Nsis7z) — event 3033.
;   Every plugin call is skipped, so the stock "close the running app" step and the 7z extraction do nothing,
;   and the installer still exits 0 with the old files in place.

; 1) Uninstallers we ship from now on skip the CRC check that the macOS extraction cannot satisfy.
CRCCheck off

; 2) Close a running Elanous before files are replaced: ask first, then force. ExecShellWait is built into NSIS (3.02+;
;    electron-builder bundles 3.12), so this works even when plugin DLLs are blocked; taskkill.exe is a signed Windows binary.
;
; WIN-INSTALLER-HIDDEN-CONSOLE (12-20 · clean Windows 11 ko-KR · signed 0.4.20): «ExecWait taskkill» showed a black
; Windows Terminal window titled C:\Windows\system32\taskkill.exe right after SmartScreen (Windows 11's default terminal
; hosts every console a GUI process starts visibly), and the --updated «cmd /c tasklist | find» poll showed one per second
; for up to 60 s during an auto-update. Now no console program runs visibly:
;   - taskkill runs through ExecShellWait … SW_HIDE (started hidden, a console is not handed to Windows Terminal);
;   - the --updated poll runs the same «tasklist | find» through a hidden cmd (ExecShellWait … SW_HIDE). ExecShellWait
;     returns no exit code, so only a positive «no Elanous.exe» answer writes a marker in this installer's own $PLUGINSDIR:
;     tasklist must succeed (its list goes to a file) and find must answer exactly 1 («not found» · 2 = error). A probe
;     that fails anywhere writes nothing and the wait goes on (fail-safe, up to the same 60 s). Nothing is written
;     next to the app (a «FileOpen … a» lock probe on Elanous.exe would create the exe if it vanished — r1 review).
;   ExecWait / Exec of a console binary (taskkill, cmd, tasklist, find, powershell) is refused by win-upgrade-guard.ts.
;
; WIN-AU-INSTALLER-SELF-KILL (12-18 AU-E2E · Parallels Win11 · signed 0.4.19 → 0.4.20): an auto-update installer is
; started by Elanous.exe itself (electron-updater quitAndInstall · parent = the app). «taskkill /T» walks the parent's
; process tree, so while the app is still shutting down (measured 33 s with the first-run doctor dialog open) the tree
; kill also killed this installer 2 s after it started: the app closed, nothing was installed, the user saw the app vanish.
; Now: (a) on --updated, wait for the quitting app first; (b) never tree-kill — the image-name kill closes every
; Elanous.exe (renderers and helpers share the image) and leaves this installer alone.
!include "FileFunc.nsh"
; Seconds an updated install waits for the quitting app before closing it (33 s measured · margin for slow disks).
!define ELANOUS_UPDATE_QUIT_WAIT_S 60
!macro elanousCloseRunningApp
  ExecShellWait "" "$SYSDIR\taskkill.exe" '/IM "${APP_EXECUTABLE_FILENAME}"' SW_HIDE
  Sleep 800
  ExecShellWait "" "$SYSDIR\taskkill.exe" '/IM "${APP_EXECUTABLE_FILENAME}" /F' SW_HIDE
  Sleep 500
!macroend

; WIN-UPDATE-WAITS-FOR-ITS-APP (2027-01-01 · signed 0.4.33 -> 0.5.1 · Windows 11 26H2): the background service starts the studio helper
; with Elanous.exe too, and the helper stays when the app quits. «No Elanous.exe is left» then never came true: 60 polls (about 70 s) with
; nothing on the screen whenever that helper had started. So the installer first asks Windows who started it (NtQueryInformationProcess, field 6 =
; the parent). Is that Elanous.exe, it waits for exactly that process, the app that is still writing; the helper is ended by the taskkill
; lines below and, if it is still there, by electron-builder's own check in the install window (it asks the person when even that fails).
; The app is often gone before this line runs (0.6 s in the test): Windows then says that no such process exists (87), which is the same proof.
; Only for a parent that was really read: OpenProcess says 87 for number 0 too. Windows may refuse the System plugin (part 5): the error flag is
; then set and the text of the call still lies on the stack; it is taken off, so that the Pops below get their own values, and the poll runs as before.
; Not after a power cut (--resume-install): there Windows started the installer, and an app opened by the person may be writing.
; $R9 at the limit = no more waiting in the poll after it. No answer, or another parent (started by hand, after a power cut): the poll as before.
; The way back: delete the lines from «ClearErrors» after InitPluginsDir to the last «${endIf}» before «elanousWaitQuit:» here and in UPDATED_WAIT_BLOCK.
; customInit = the canonical --updated wait block (apps/desktop/src/win-upgrade-guard.ts UPDATED_WAIT_BLOCK · inline · no
; macro, label or jump around it) immediately followed by the first taskkill. The guard checks that shape, nothing more;
; the behaviour proof is the field run (seat-state/OP/evidence/20261218/au-e2e/RESULT.md round3).
!macro customInit
  Push $R7
  Push $R8
  Push $R9
  ${GetParameters} $R8
  ClearErrors
  ${GetOptions} $R8 "--updated" $R7
  ${ifNot} ${Errors}
    StrCpy $R9 0
    InitPluginsDir
    ClearErrors
    System::Call '*(i 0, i 0, i 0, i 0, i 0, i 0) p.R8'
    ${if} ${Errors}
      Pop $R8
    ${else}
      System::Call 'ntdll::NtQueryInformationProcess(p -1, i 0, p R8, i 24, p 0)'
      System::Call '*$R8(i, i, i, i, i, i.R7)'
      System::Free $R8
      ${if} $R7 <> 0
        System::Call 'kernel32::OpenProcess(i 0x101000, i 0, i R7) p.R8 ?e'
        Pop $R7
        ${if} "$R8|$R7" == "0|87"
          ${GetParameters} $R8
          ClearErrors
          ${GetOptions} $R8 "--resume-install=" $R7
          ${if} ${Errors}
            StrCpy $R9 ${ELANOUS_UPDATE_QUIT_WAIT_S}
          ${endIf}
          StrCpy $R8 0
        ${endIf}
        StrCpy $R7 ""
        System::Call 'kernel32::QueryFullProcessImageNameW(p R8, i 0, w .R7, *i ${NSIS_MAX_STRLEN})'
        ${GetFileName} $R7 $R7
        ${if} $R7 == "${APP_EXECUTABLE_FILENAME}"
          System::Call 'kernel32::WaitForSingleObject(p R8, i ${ELANOUS_UPDATE_QUIT_WAIT_S}000) i.R7'
          ${if} $R7 == 0
            StrCpy $R9 ${ELANOUS_UPDATE_QUIT_WAIT_S}
          ${endIf}
        ${endIf}
        System::Call 'kernel32::CloseHandle(p R8)'
      ${endIf}
    ${endIf}
    elanousWaitQuit:
    Delete "$PLUGINSDIR\elanous-gone"
    ExecShellWait "" "$SYSDIR\cmd.exe" '/d /c ""$SYSDIR\tasklist.exe" /FI "IMAGENAME eq ${APP_EXECUTABLE_FILENAME}" /NH >"$PLUGINSDIR\elanous-tasks" && ("$SYSDIR\find.exe" /I "${APP_EXECUTABLE_FILENAME}" "$PLUGINSDIR\elanous-tasks" >NUL & if errorlevel 1 if not errorlevel 2 type NUL >"$PLUGINSDIR\elanous-gone")"' SW_HIDE
    ${ifNot} ${FileExists} "$PLUGINSDIR\elanous-gone"
    ${andIf} $R9 < ${ELANOUS_UPDATE_QUIT_WAIT_S}
      IntOp $R9 $R9 + 1
      Sleep 1000
      Goto elanousWaitQuit
    ${endIf}
    Delete "$PLUGINSDIR\elanous-gone"
  ${endIf}
  ClearErrors
  Pop $R9
  Pop $R8
  Pop $R7
  ExecShellWait "" "$SYSDIR\taskkill.exe" '/IM "${APP_EXECUTABLE_FILENAME}"' SW_HIDE
  Sleep 800
  ExecShellWait "" "$SYSDIR\taskkill.exe" '/IM "${APP_EXECUTABLE_FILENAME}" /F' SW_HIDE
  Sleep 500
  !insertmacro elanousResumeAfterPowerLoss
!macroend

; WIN-UPDATE-SHOWS-ITS-WINDOW (12-30 · signed 0.4.31 -> 0.4.32 · Windows 11 x64): after «Restart now» the app was gone and nothing stood on
; the screen for 70 s. Electron's updater starts this file silently (/S). When somebody waits for the app to come back (--force-run) the
; same small progress window as in a first install is shown. An install at quitting (no --force-run), over ssh or by a script stays silent.
!ifndef BUILD_UNINSTALLER
!macro preInit
  Push $R7
  Push $R8
  ${GetParameters} $R8
  ClearErrors
  ${GetOptions} $R8 "--force-run" $R7
  ${ifNot} ${Errors}
    SetSilent normal
  ${endif}
  ClearErrors
  Pop $R8
  Pop $R7
!macroend
!endif

; WIN-INSTALL-POWER-LOSS (12-22 · customer 0.4.22 -> 0.4.24 · Windows 11): the old version is removed before the new one is
; unpacked. The power cut 24 s after the app was closed left no Elanous.exe at all, only a dead Start menu entry. So before anything is
; removed, Windows is told to run this same installer again, silently, at the person's next sign-in; the finished install takes it back.
; «!» = Windows drops the entry only after the command has ended: an install that ends, well or with an error, is not tried again, and
; one that loses the power again is. The number is the run it starts; after ELANOUS_RESUME_LIMIT the person is asked instead.
; Uninstalling the app takes the entry back too (not when an installer removes the old version: /KEEP_APP_DATA).
!define ELANOUS_RUNONCE "Software\Microsoft\Windows\CurrentVersion\RunOnce"
!define ELANOUS_RESUME_LIMIT 3
!macro elanousResumeEntry RUN
  WriteRegStr HKCU "${ELANOUS_RUNONCE}" "!ElanousInstall" '"$EXEPATH" /S --updated --force-run --resume-install=${RUN}'
  ; the registry reaches the disk seconds later by itself (HKEY_CURRENT_USER = 0x80000001)
  StrCpy $R5 "not flushed"
  System::Call 'advapi32::RegFlushKey(i 0x80000001) i.R5'
  ReadRegStr $R6 HKCU "${ELANOUS_RUNONCE}" "!ElanousInstall"
  ; without the entry a power loss would leave no app: keep the version that is there. (Nothing there yet = nothing to lose.)
  ${if} "$R5|$R6" != '0|"$EXEPATH" /S --updated --force-run --resume-install=${RUN}'
  ${andIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    DeleteRegValue HKCU "${ELANOUS_RUNONCE}" "!ElanousInstall"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Elanous 업데이트를 시작하지 않았습니다. Windows 가 설정 값을 저장하지 못했습니다. 쓰시던 버전은 그대로 있습니다. PC 를 다시 시작한 뒤 다시 업데이트해 주세요.$\n$\nThe Elanous update was not started: Windows could not save a setting. Your current version is unchanged. Please restart the PC and update again."
    SetErrorLevel 5
    Quit
  ${endif}
!macroend
!macro elanousResumeAfterPowerLoss
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  ${GetParameters} $R8
  ClearErrors
  ${GetOptions} $R8 "--resume-install=" $R7
  ${if} ${Errors}
    !insertmacro elanousResumeEntry 1
  ${else}
    ${if} $R7 > ${ELANOUS_RESUME_LIMIT}
      StrCpy $R7 "too often"
    ${else}
      IntOp $R7 $R7 + 1
      !insertmacro elanousResumeEntry $R7
      ; This file waited on the disk through a power loss: run it only when its Authenticode signature still covers every byte
      ; (WinVerifyTrust · WINTRUST_ACTION_GENERIC_VERIFY_V2 · no window · no network for revocation). 0 = valid. The file checks itself,
      ; and Windows does not let a running program's file be written, so nothing can change between the check and the install.
      System::Call '*(i 0x00AAC56B, i 0x11D0CD44, i 0xC000C28C, i 0xEE95C24F) i.R5'
      System::Call '*(i 16, w "$EXEPATH", i 0, i 0) i.R6'
      System::Call '*(i 48, i 0, i 0, i 2, i 0, i 1, i R6, i 0, i 0, i 0, i 0x10, i 0) i.R8'
      StrCpy $R7 "not checked"
      System::Call 'wintrust::WinVerifyTrust(i -1, i R5, i R8) i.R7'
      System::Free $R8
      System::Free $R6
      System::Free $R5
    ${endif}
    ${if} $R7 != "0"
      DeleteRegValue HKCU "${ELANOUS_RUNONCE}" "!ElanousInstall"
      ; no /SD: shown in a silent install too
      MessageBox MB_OK|MB_ICONEXCLAMATION "Elanous 업데이트를 마치지 못했습니다. 받아 둔 설치 파일이 손상되었거나 설치가 여러 번 끊겼습니다. 설치 파일을 다시 받아 실행해 주세요. 설정과 파일은 그대로 있습니다.$\n$\nThe Elanous update could not be finished: the downloaded installer is damaged, or the installation was interrupted several times. Please download the installer again and run it. Your settings and files are kept."
      SetErrorLevel 4
      Quit
    ${endif}
  ${endif}
  ClearErrors
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
!macroend

!macro customUnInstall
  Push $R7
  Push $R8
  ${GetParameters} $R8
  ClearErrors
  ${GetOptions} $R8 "/KEEP_APP_DATA" $R7
  ${if} ${Errors}
    DeleteRegValue HKCU "${ELANOUS_RUNONCE}" "!ElanousInstall"
  ${endif}
  ClearErrors
  Pop $R8
  Pop $R7
!macroend

!macro customUnInit
  !insertmacro elanousCloseRunningApp
!macroend

; 3) When an old uninstaller fails (or is missing), log it and overwrite in place instead of a blocking MessageBox + Quit.
;    Replaces electron-builder's handleUninstallResult for both registry roots.
!macro elanousOldUninstallResult
  ${if} ${Errors}
    DetailPrint `Old uninstaller could not be launched; installing over the existing files.`
  ${elseif} $R0 != 0
    DetailPrint `Old uninstaller exited $R0; installing over the existing files.`
  ${endif}
  ClearErrors
!macroend

; The stock window says «Installing, please wait»; in an update it says what happens and how long (this runs right after the old version
; is removed, before the long part; the window has room for one short line). 1000 = the text of the progress window (installSection.nsh).
!macro elanousUpdateText
  ${ifNot} ${Silent}
  ${andIf} ${isUpdated}
    Push $R5
    FindWindow $R5 "#32770" "" $HWNDPARENT
    FindWindow $R5 "#32770" "" $HWNDPARENT $R5
    GetDlgItem $R5 $R5 1000
    ${if} $LANGUAGE == 1042
      SendMessage $R5 ${WM_SETTEXT} 0 "STR:업데이트하는 중입니다. 1~2분 걸립니다."
    ${else}
      SendMessage $R5 ${WM_SETTEXT} 0 "STR:Updating. This takes 1 to 2 minutes."
    ${endif}
    Pop $R5
  ${endif}
!macroend

!macro customUnInstallCheck
  !insertmacro elanousOldUninstallResult
  !insertmacro elanousUpdateText
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro elanousOldUninstallResult
!macroend

; 4) The 7z step unpacks into $PLUGINSDIR\7z-out and copies from there. If that folder exists but holds no app.asar,
;    the extraction plugin never ran: fail with exit code 3 instead of a false success.
;    (When the folder is gone, electron-builder took its in-place fallback path and we cannot tell; leave it.)
!macro customInstall
  ${if} ${FileExists} "$PLUGINSDIR\7z-out\*.*"
  ${andIfNot} ${FileExists} "$PLUGINSDIR\7z-out\resources\app.asar"
    DetailPrint `Elanous files were not unpacked. Windows may have blocked the installer's components (Smart App Control).`
    MessageBox MB_OK|MB_ICONSTOP "Elanous could not be installed: Windows blocked part of the installer (Smart App Control). Your previous version was left in place." /SD IDOK
    DeleteRegValue HKCU "${ELANOUS_RUNONCE}" "!ElanousInstall"
    SetErrorLevel 3
    Quit
  ${endif}
  ; WIN-INSTALLER-INSTALLLOCATION-EMPTY: electron-builder writes InstallLocation only under Software\${APP_GUID}.
  ; Apps & features reads HKCU\...\Uninstall\${UNINSTALL_APP_KEY}, which it leaves empty. Copy $INSTDIR there
  ; after registryAddInstallInfo (installSection.nsh inserts customInstall right after it), so a fresh install,
  ; an upgrade over an empty value, and a custom folder all record the folder that was just installed.
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$INSTDIR"
  DeleteRegValue HKCU "${ELANOUS_RUNONCE}" "!ElanousInstall" ; WIN-INSTALL-POWER-LOSS: nothing left to resume
  !insertmacro elanousStayUntilAppShows
!macroend

; WIN-UPDATE-WAITS-FOR-ITS-APP: electron-builder hides this window first and starts the app then: 12 s with nothing on the screen (Windows
; checks the new Elanous.exe before it runs). In an update the app is started here, while the window still stands, and the window goes as
; soon as the app's own window is visible: at most 25 s, looked for every 250 ms. electron-builder's start after it finds the app running and
; only brings it to the front.
!define ELANOUS_APP_SHOWS_TRIES 100
!macro elanousStayUntilAppShows
  ${ifNot} ${Silent}
  ${andIf} ${isUpdated}
  ${andIf} ${isForceRun}
    Push $R7
    Push $R8
    Push $R9
    ${StdUtils.ExecShellAsUser} $R7 "$launchLink" "open" "--updated"
    StrCpy $R9 0
    ${do}
      Sleep 250
      IntOp $R9 $R9 + 1
      FindWindow $R8 "Chrome_WidgetWin_1" "${PRODUCT_NAME}"
      System::Call 'user32::IsWindowVisible(p R8) i.R7'
      ${if} $R7 <> 0
        ${exitDo}
      ${endIf}
    ${loopUntil} $R9 >= ${ELANOUS_APP_SHOWS_TRIES}
    ClearErrors
    Pop $R9
    Pop $R8
    Pop $R7
  ${endIf}
!macroend

; 5) DESKTOP-ONBOARDING-D-E-1211 (d): the wizard opened behind the browser that downloaded it (Windows 11 zero-base run,
;    12-11 01:14 — Edge «Open file» → only a taskbar button). When the wizard window is created, raise it:
;    - the topmost on → off toggle (SetWindowPos) lifts it over the browser even when Windows refuses the foreground;
;    - when Smart App Control blocks the System plugin (error flag), minimize → restore with the built-in ShowWindow
;      (SW_MINIMIZE=6 · SW_RESTORE=9) instead; BringToFront (built in) asks for the foreground either way.
;    The function lives in customHeader, which electron-builder inserts after its own includes: the first System::Call
;    then resolves to the System plugin electron-builder already loaded. A System::Call at the top of this include was
;    seen first and broke dist:win («Plugin command System::Call conflicts with a plugin in another directory» in
;    FUNC_GETPROCESSINFO, 12-11 02:4x). MUI2 calls MUI_CUSTOMFUNCTION_GUIINIT from its own .onGUIInit (installer only).
;    WIN-ONECLICK-INSTALLER: the one-click installer still shows MUI2's progress page (oneClick.nsh inserts
;    MUI_PAGE_INSTFILES), so the same GUI-init hook raises that window.
!ifndef BUILD_UNINSTALLER
  !define MUI_CUSTOMFUNCTION_GUIINIT elanousWizardToFront
!endif

; 6) WIN-ONECLICK-INSTALLER: for a one-click per-user install electron-builder names the folder after the sanitized package
;    name (%LOCALAPPDATA%\Programs\@elanousdesktop); it uses the product name only for assisted or per-machine installs.
;    Keep the folder the assisted installer used, Programs\Elanous — graphs/policies/onboarding-tools.yaml probes
;    Programs\Elanous\Elanous.exe. Upgrades already reuse the InstallLocation stored in HKCU; this covers fresh installs.
;    ONE_CLICK, APP_FILENAME and PRODUCT_FILENAME come from makensis -D, which is read before this include.
!ifdef ONE_CLICK
  !undef APP_FILENAME
  !define APP_FILENAME "${PRODUCT_FILENAME}"
!endif

!macro customHeader
  !ifndef BUILD_UNINSTALLER
    Function elanousWizardToFront
      BringToFront
      ClearErrors
      ; SetWindowPos(hwnd, HWND_TOPMOST=-1 / HWND_NOTOPMOST=-2, 0, 0, 0, 0, SWP_NOSIZE|SWP_NOMOVE=3)
      System::Call 'user32::SetWindowPos(i $HWNDPARENT, i -1, i 0, i 0, i 0, i 0, i 3)'
      System::Call 'user32::SetWindowPos(i $HWNDPARENT, i -2, i 0, i 0, i 0, i 0, i 3)'
      ${if} ${Errors}
        ShowWindow $HWNDPARENT 6
        ShowWindow $HWNDPARENT 9
        ClearErrors
      ${endif}
      BringToFront
    FunctionEnd
  !endif
!macroend
