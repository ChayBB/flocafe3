; SemVer 2.0.0 precedence for the Update-Only version guards.
; ${floSemverCompare} "first" "second" $out sets $out to 0 (equal), 1 (first is newer), 2 (second is newer)
; or E when either string is not MAJOR.MINOR.PATCH[-PRERELEASE][+BUILD]; callers must fail closed on E.
; Numeric parts are limited to 9 digits so IntCmp never overflows.

!ifndef FLO_SEMVER_NSH
!define FLO_SEMVER_NSH

!define FLO_SEMVER_ID_CHARS "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

!macro floSemverCompareCall FIRST SECOND OUT
  Push `${FIRST}`
  Push `${SECOND}`
  Call floSemverCompare
  Pop ${OUT}
!macroend
!define floSemverCompare "!insertmacro floSemverCompareCall"

Var floSvOk
Var floSvMaj
Var floSvMin
Var floSvPat
Var floSvPre

; in: one character; out: its ASCII-ordered rank in FLO_SEMVER_ID_CHARS, or -1
Function floSemverCharRank
  Exch $0
  Push $1
  Push $2
  StrCpy $1 0
  loop:
    StrCpy $2 "${FLO_SEMVER_ID_CHARS}" 1 $1
    StrCmp $2 "" notfound
    StrCmpS $2 $0 found
    IntOp $1 $1 + 1
    Goto loop
  notfound:
    StrCpy $1 -1
  found:
  StrCpy $0 $1
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; in: string, character (top); out: index of the first occurrence, or -1
Function floSemverIndexOf
  Exch $1
  Exch
  Exch $0
  Push $2
  Push $3
  StrCpy $2 0
  loop:
    StrCpy $3 $0 1 $2
    StrCmp $3 "" notfound
    StrCmpS $3 $1 found
    IntOp $2 $2 + 1
    Goto loop
  notfound:
    StrCpy $2 -1
  found:
  StrCpy $1 $2
  Pop $3
  Pop $2
  Pop $0
  Exch $1
FunctionEnd

; in: string; out: 1 for a SemVer numeric identifier (digits, no leading zero, at most 9 digits), else 0
Function floSemverIsNumber
  Exch $0
  Push $1
  Push $2
  Push $3
  StrLen $1 $0
  StrCmp $1 0 no
  IntCmp $1 9 0 0 no
  StrCpy $2 0
  loop:
    IntCmp $2 $1 digits
    StrCpy $3 $0 1 $2
    Push $3
    Call floSemverCharRank
    Pop $3
    IntCmp $3 1 0 no
    IntCmp $3 10 0 0 no
    IntOp $2 $2 + 1
    Goto loop
  digits:
    StrCpy $3 $0 1
    StrCmp $3 "0" 0 yes
    IntCmp $1 1 yes no no
  yes:
    StrCpy $0 1
    Goto end
  no:
    StrCpy $0 0
  end:
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; in: dot-separated identifiers; out: 1 when every identifier is non-empty, uses [0-9A-Za-z-],
; and all-digit identifiers are valid numbers; else 0
Function floSemverValidIds
  Exch $0
  Push $1
  Push $2
  Push $3
  Push $4
  Push $5
  StrCpy $1 0
  StrCpy $2 ""
  StrCpy $5 1
  loop:
    StrCpy $3 $0 1 $1
    StrCmp $3 "" endid
    StrCmpS $3 "." endid
    Push $3
    Call floSemverCharRank
    Pop $4
    IntCmp $4 0 0 bad
    IntCmp $4 1 digit notdigit 0
    IntCmp $4 10 digit digit notdigit
    notdigit:
      StrCpy $5 0
    digit:
    StrCpy $2 "$2$3"
    IntOp $1 $1 + 1
    Goto loop
  endid:
    StrCmp $2 "" bad
    StrCmp $5 1 0 idok
      Push $2
      Call floSemverIsNumber
      Pop $4
      StrCmp $4 1 0 bad
    idok:
    StrCmp $3 "" good
    StrCpy $2 ""
    StrCpy $5 1
    IntOp $1 $1 + 1
    Goto loop
  good:
    StrCpy $0 1
    Goto end
  bad:
    StrCpy $0 0
  end:
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $1
  Exch $0
FunctionEnd

; in: version string; out (globals): floSvOk 1/0 and floSvMaj, floSvMin, floSvPat, floSvPre
Function floSemverParse
  Exch $0
  Push $1
  Push $2
  Push $3
  StrCpy $floSvOk 0
  StrCpy $floSvMaj ""
  StrCpy $floSvMin ""
  StrCpy $floSvPat ""
  StrCpy $floSvPre ""
  StrCmp $0 "" bad

  Push $0
  Push "+"
  Call floSemverIndexOf
  Pop $1
  IntCmp $1 -1 nobuild
  IntCmp $1 0 bad
  StrCpy $2 $0 "" $1
  StrCpy $2 $2 "" 1
  Push $2
  Call floSemverValidIds
  Pop $3
  StrCmp $3 1 0 bad
  StrCpy $0 $0 $1
  nobuild:

  Push $0
  Push "-"
  Call floSemverIndexOf
  Pop $1
  IntCmp $1 -1 nopre
  IntCmp $1 0 bad
  StrCpy $floSvPre $0 "" $1
  StrCpy $floSvPre $floSvPre "" 1
  StrCpy $0 $0 $1
  Push $floSvPre
  Call floSemverValidIds
  Pop $3
  StrCmp $3 1 0 bad
  nopre:

  Push $0
  Push "."
  Call floSemverIndexOf
  Pop $1
  IntCmp $1 0 bad bad
  StrCpy $floSvMaj $0 $1
  IntOp $1 $1 + 1
  StrCpy $0 $0 "" $1
  Push $0
  Push "."
  Call floSemverIndexOf
  Pop $1
  IntCmp $1 0 bad bad
  StrCpy $floSvMin $0 $1
  IntOp $1 $1 + 1
  StrCpy $floSvPat $0 "" $1

  Push $floSvMaj
  Call floSemverIsNumber
  Pop $3
  StrCmp $3 1 0 bad
  Push $floSvMin
  Call floSemverIsNumber
  Pop $3
  StrCmp $3 1 0 bad
  Push $floSvPat
  Call floSemverIsNumber
  Pop $3
  StrCmp $3 1 0 bad
  StrCpy $floSvOk 1
  bad:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; in: identifier, identifier (top); out: 0, 1 (first higher) or 2 (second higher) by ASCII order
Function floSemverCompareAscii
  Exch $1
  Exch
  Exch $0
  Push $2
  Push $3
  Push $4
  Push $5
  StrCpy $2 0
  loop:
    StrCpy $3 $0 1 $2
    StrCpy $4 $1 1 $2
    StrCmp $3 "" firstend
    StrCmp $4 "" more
    Push $3
    Call floSemverCharRank
    Pop $3
    Push $4
    Call floSemverCharRank
    Pop $4
    IntCmp $3 $4 next less more
  next:
    IntOp $2 $2 + 1
    Goto loop
  firstend:
    StrCmp $4 "" same less
  same:
    StrCpy $5 0
    Goto done
  less:
    StrCpy $5 2
    Goto done
  more:
    StrCpy $5 1
  done:
  StrCpy $1 $5
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $0
  Exch $1
FunctionEnd

; in: prerelease, prerelease (top), both non-empty and valid; out: 0, 1 or 2 by SemVer precedence
Function floSemverComparePre
  Exch $1
  Exch
  Exch $0
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $7
  loop:
    StrCmp $0 "" firstend
    StrCmp $1 "" more

    Push $0
    Push "."
    Call floSemverIndexOf
    Pop $4
    IntCmp $4 -1 firstlast
    StrCpy $2 $0 $4
    IntOp $4 $4 + 1
    StrCpy $0 $0 "" $4
    Goto firsttaken
    firstlast:
    StrCpy $2 $0
    StrCpy $0 ""
    firsttaken:

    Push $1
    Push "."
    Call floSemverIndexOf
    Pop $4
    IntCmp $4 -1 secondlast
    StrCpy $3 $1 $4
    IntOp $4 $4 + 1
    StrCpy $1 $1 "" $4
    Goto secondtaken
    secondlast:
    StrCpy $3 $1
    StrCpy $1 ""
    secondtaken:

    Push $2
    Call floSemverIsNumber
    Pop $5
    Push $3
    Call floSemverIsNumber
    Pop $6
    StrCmp "$5$6" "11" bothnumeric
    StrCmp "$5$6" "10" less
    StrCmp "$5$6" "01" more
    Push $2
    Push $3
    Call floSemverCompareAscii
    Pop $7
    StrCmp $7 0 loop done
  bothnumeric:
    IntCmp $2 $3 loop less more
  firstend:
    StrCmp $1 "" same less
  same:
    StrCpy $7 0
    Goto done
  less:
    StrCpy $7 2
    Goto done
  more:
    StrCpy $7 1
  done:
  StrCpy $1 $7
  Pop $7
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $0
  Exch $1
FunctionEnd

; in: version, version (top); out: 0, 1 (first newer), 2 (second newer) or E (invalid input)
Function floSemverCompare
  Exch $1
  Exch
  Exch $0
  Push $2
  Push $3
  Push $4
  Push $5
  Push $6
  Push $0
  Call floSemverParse
  StrCmp $floSvOk 1 0 invalid
  StrCpy $2 $floSvMaj
  StrCpy $3 $floSvMin
  StrCpy $4 $floSvPat
  StrCpy $5 $floSvPre
  Push $1
  Call floSemverParse
  StrCmp $floSvOk 1 0 invalid
  IntCmp $2 $floSvMaj 0 less more
  IntCmp $3 $floSvMin 0 less more
  IntCmp $4 $floSvPat 0 less more
  StrCmp $5 "" 0 firstpre
  StrCmp $floSvPre "" same more
  firstpre:
  StrCmp $floSvPre "" less
  Push $5
  Push $floSvPre
  Call floSemverComparePre
  Pop $6
  Goto done
  same:
    StrCpy $6 0
    Goto done
  more:
    StrCpy $6 1
    Goto done
  less:
    StrCpy $6 2
    Goto done
  invalid:
    StrCpy $6 E
  done:
  StrCpy $1 $6
  Pop $6
  Pop $5
  Pop $4
  Pop $3
  Pop $2
  Pop $0
  Exch $1
FunctionEnd

!endif
