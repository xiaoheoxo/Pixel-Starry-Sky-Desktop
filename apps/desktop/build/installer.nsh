; 安装向导的自定义部分（docs/release-update.md §9），electron-builder 自动读 build/installer.nsh
;
; 选完安装位置后、开始安装前插入一个不显示的页面，做三件事：
; 1. 最后一级文件夹不是「PixelSky」时补一层 \PixelSky。
;    卸载会整个删掉安装目录：选 D:\Tools 就装到 D:\Tools\PixelSky，删不到用户自己的文件。
;    （electron-builder 自带的检查只看路径里「包含」应用名，选 D:\PixelSkyStuff 时不会补。）
;    目录里已经装着像素星空（覆盖安装、老版本的目录）时不补。
; 2. 文件夹已经存在、里面有别的文件（又不是像素星空的安装目录）时提示，并回到选择位置那一页：
;    卸载和每次自动更新都会 RMDir /r 整个安装目录，装进去会连用户的文件一起删掉
;    （选了 D:\ 而 D:\PixelSky 是用户自己的项目，或者直接选了一个叫 PixelSky 的项目文件夹）。
; 3. 位置没有写权限（「仅为我」却选了 Program Files）时提示，并回到选择位置那一页。
; 自动更新（--updated）时跳过，装回原来的位置。

; 安装文件夹名：产品名是中文时 electron-builder 会改用包名（@pixelsky/desktop → @pixelskydesktop）。
; 不能改包名：数据目录（%APPDATA%\@pixelsky\desktop）跟着包名走，改了老用户的设置和会话就找不到了。
; 这个文件在模板之前载入，所以在这里只改安装程序用的文件夹名。
!ifdef APP_FILENAME
  !undef APP_FILENAME
!endif
!define APP_FILENAME "PixelSky"

; 函数写在宏里：宏在安装程序的页面顺序里才展开（这时 LogicLib、isUpdated 都已就绪），卸载程序里不展开
!macro customPageAfterChangeDir
  !include LogicLib.nsh
  !include FileFunc.nsh
  Page custom pixelskyCheckDir

Function pixelskyCheckDir
  ${if} ${isUpdated}
    Abort
  ${endif}

  ; 1. 补子文件夹
  ${GetFileName} "$INSTDIR" $0
  ${if} $0 != "${APP_FILENAME}"
  ${andIfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
  ${endif}

  ; 2. 有别的文件：列一下目录，除了 . 和 .. 还有东西就不让装
  ; 有 uninstallerIcon.ico 的是上次装到一半被打断的残留（模板最先写这个文件，主程序最后才到位），放行
  ${GetFileAttributes} "$INSTDIR" "DIRECTORY" $4
  ${if} $4 == 1
  ${andIfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
  ${andIfNot} ${FileExists} "$INSTDIR\uninstallerIcon.ico"
    StrCpy $7 ""
    ClearErrors
    FindFirst $5 $6 "$INSTDIR\*.*"
    ${doWhile} $6 != ""
      ${if} $6 != "."
      ${andIf} $6 != ".."
        StrCpy $7 "1"
        ${break}
      ${endif}
      FindNext $5 $6
    ${loop}
    FindClose $5
    ${if} $7 == "1"
      ${if} $LANGUAGE == 2052
        MessageBox MB_OK|MB_ICONEXCLAMATION "这个文件夹里已经有别的文件：$\r$\n$INSTDIR$\r$\n$\r$\n卸载和自动更新时会清空整个安装文件夹，为了不删到这些文件，请选一个空文件夹或新位置。"
      ${else}
        MessageBox MB_OK|MB_ICONEXCLAMATION "This folder already contains other files:$\r$\n$INSTDIR$\r$\n$\r$\nUninstalling and updating empty the whole install folder. To keep these files safe, choose an empty or new folder."
      ${endif}
      Goto pixelskyBack
    ${endif}
  ${endif}

  ; 3. 写权限：从安装目录往上找到第一个已存在的文件夹，试着在里面建一个临时文件
  ; 判断文件夹是否存在用属性（GetFileAttributes），不用 FileExists "\*.*"：后者要列目录，没有列目录权限时会当成不存在
  StrCpy $1 "$INSTDIR"
  ${do}
    ${GetFileAttributes} "$1" "DIRECTORY" $4
    ${if} $4 == 1
      ${break}
    ${endif}
    ${GetParent} "$1" $2
    ${if} $2 == ""
    ${orIf} $2 == $1
      ${break}
    ${endif}
    StrCpy $1 $2
  ${loop}
  ClearErrors
  FileOpen $3 "$1\pixelsky-write-test.tmp" w
  ${ifNot} ${Errors}
    FileClose $3
    Delete "$1\pixelsky-write-test.tmp"
    Abort
  ${endif}

  ${if} $LANGUAGE == 2052
    MessageBox MB_OK|MB_ICONEXCLAMATION "没有权限写入这个位置：$\r$\n$INSTDIR$\r$\n$\r$\n请换一个位置，或者返回上一步选择「为所有用户安装」。"
  ${else}
    MessageBox MB_OK|MB_ICONEXCLAMATION "You don't have permission to write to:$\r$\n$INSTDIR$\r$\n$\r$\nChoose another location, or go back and install for all users."
  ${endif}
  pixelskyBack:
  ; 回到选择位置那一页（去掉刚补上的子文件夹，免得再补一层）
  ${GetFileName} "$INSTDIR" $0
  ${if} $0 == "${APP_FILENAME}"
  ${andIfNot} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    ${GetParent} "$INSTDIR" $INSTDIR
  ${endif}
  SendMessage $HWNDPARENT 0x408 -1 ""
  Abort
FunctionEnd
!macroend

; ---------- 自动更新时显示安装进度（docs/release-update.md §11） ----------
; 应用内「重启并安装」不再静默安装：显示安装程序的进度条，装完自动打开新版本。
; 带 --updated 时一路不停：不问「仅为我 / 所有用户」（沿用原来的方式），不停在完成页。

; 「仅为我 / 所有用户」：更新时按原来装的方式，不显示这一页（multiUserUi.nsh 在这一页的进入函数里展开这个宏）
!macro customInstallMode
  ${if} ${isUpdated}
    ${if} $hasPerMachineInstallation == "1"
    ${andIf} $hasPerUserInstallation == "0"
      StrCpy $isForceMachineInstall "1"
    ${else}
      StrCpy $isForceCurrentInstall "1"
    ${endif}
  ${endif}
!macroend

; 完成页：和默认的一样（勾选「运行」），只是更新时跳过这一页、直接打开新版本，安装程序随即关闭。
; 不带界面的更新（/S --force-run）由模板的安装段打开应用，不经过这里
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  Function pixelskySkipFinish
    ${if} ${isUpdated}
      Call StartApp
      Abort
    ${endif}
  FunctionEnd

  !define MUI_PAGE_CUSTOMFUNCTION_PRE pixelskySkipFinish
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !insertmacro MUI_PAGE_FINISH
!macroend
