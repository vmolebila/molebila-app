# Design: Import cURL

## Modules
- `shared/curlParse.ts` (pure, browser + Node): `isCurlCommand(text)`, `tokenizeCurl(text)`, `parseCurl(text) → ParsedCurl`, `CurlParseError`.
  - `detectShell()` picks cmd (`^` at line end or `^"`), PowerShell (`` ` `` at line end or `curl.exe`), else bash.
  - One tokenizer per shell, each a single linear pass. cmd = cmd.exe caret pass, then MSVCRT argv split (the exact inverse of `quoteCmd` in `shared/curl.ts`).
  - Bash tokenizer stops at an unquoted `|`, `;`, `&&`, `||`, `>` operator token (`curl … | jq`).
  - Option table: short options with a value (`-A -b -c -C -d -D -e -E -F -H -K -m -o -P -Q -r -t -T -u -U -w -x -X -y -Y -z`), long options with a value (curl 8 list), everything else boolean.
  - Output `ParsedCurl {method, url, headers[], body{mode,rawType,raw,urlencoded[],formdata[]}, auth{type,…}, timeoutMs?, warnings[]}`: plain data, no app types.
  - Query encoding for `-G` / `--data-urlencode` uses a `{{var}}`-preserving `encodeURIComponent`.
- `src/lib/curlImport.ts`: `draftFromCurl(text, origin) → { draft, warnings }` (KV rows with ids + trailing empty rows, `dirty: true`, name `METHOD host/path`).
- `VarInput`: wires the existing `onPaste` prop (typed) and adds `autoFocus`.
- `RequestBuilder`: optional `onUrlPaste(text) → boolean` (true = handled → `preventDefault`) and `focusUrl`.
- `TestApi`: `importCurl(text)` adds the tab, sets active, sets `focusUid` (consumed once), toasts. Paste path: `isCurlCommand` → try import → on error toast + return false (native paste).
- `Modals.ImportModal`: mode switch "Postman collection" / "Raw text / cURL" (`onImportCurl` throws → inline error).

## Decisions
- No dependency: a small tokenizer covers the three shells and stays auditable (no execution).
- File parts (`-F f=@x`, `-d @x`, `-T x`) cannot be read in a browser: rows are added disabled / skipped with a warning.
- Body without Content-Type that looks like JSON becomes raw/JSON (Postman behaviour) even though curl would send form-urlencoded.
