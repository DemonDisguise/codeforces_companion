!macro customUnInstall
  ${IfNot} ${isUpdated}
    ${IfNot} ${Silent}
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON1 "Also delete Codeforces Companion data?" /SD IDNO IDYES delete_cf_companion_data IDNO skip_cf_companion_data
      delete_cf_companion_data:
        ${If} $APPDATA != ""
          RMDir /r "$APPDATA\codeforces-companion"
        ${EndIf}
        ${If} $LOCALAPPDATA != ""
          RMDir /r "$LOCALAPPDATA\codeforces-companion-updater"
        ${EndIf}
      skip_cf_companion_data:
    ${EndIf}
  ${EndIf}
!macroend
