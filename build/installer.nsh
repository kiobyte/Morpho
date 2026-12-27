; What the installer and the uninstaller do besides what electron-builder has them do
!macro customUnInstall
  ; The entry in the menu of files, which electron/explorerMenu.ts has written. An update puts it back when Mutabo starts
  DeleteRegKey HKCU "Software\Classes\*\shell\Mutabo"
!macroend
