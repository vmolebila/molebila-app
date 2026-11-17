# Requirements: Import cURL (URL bar paste + Import dialog)

(Self-approved.) Extends `.kiro/specs/data-logs-curl/` (R3 cURL export). No on-disk format changes.

## R1 Paste detection
1. Paste into the URL bar reads the clipboard text. Trimmed text starting with `curl` or `curl.exe` (case-insensitive, followed by whitespace or end) is intercepted: the raw text is not inserted and the import flow runs.
2. Anything else (plain URL, other text) pastes exactly as before.
3. Parsing is synchronous inside the paste handler, so a failure can fall back to the native paste.

## R2 Parser (`shared/curlParse.ts`)
1. Pure text parsing: no `eval`, no shell, no file system, no network. Linear time; a 100 KB body parses well under 100 ms.
2. Shells: bash (`\` continuation, `'…'`, `"…"`, `$'…'` ANSI-C escapes), Windows cmd (`^` continuation and caret escapes, `^"` quoting from Chrome "Copy as cURL (cmd)", MSVCRT `\"`), PowerShell (`` ` `` continuation, `''` doubling, `curl.exe`).
3. URL: positional or `--url`; scheme-less URLs get `http://` (curl's default); `{{variables}}` kept verbatim; query → Params.
4. Method: `-X/--request`; default GET, POST with a body, `-I/--head` → HEAD, `-T` → PUT, `-G/--get` moves data to the query string.
5. Headers: `-H/--header` repeatable, `Name: value` and `Name;` (empty value), original casing; `Name:` (curl "remove header") is skipped.
6. Body: `-d/--data/--data-raw/--data-binary/--data-ascii` joined with `&`; `--data-urlencode` (`content`, `=content`, `name=content`); `--json` (+ Content-Type/Accept unless given); `-F/--form/--form-string` (text fields, `@file` → disabled row with the path, warning). Mode detection: JSON (Content-Type or content) → raw/JSON, XML → raw/XML, `a=b&c=d` → x-www-form-urlencoded, else raw/Text.
7. Auth: `-u/--user` → Basic; `Authorization: Bearer x` → Bearer; `Authorization: Basic <b64 user:pass>` → Basic; `--oauth2-bearer` → Bearer.
8. `-b/--cookie` → `Cookie` header; `-A` → `User-Agent`; `-e` → `Referer`; `-m/--max-time` → request timeout. `-L`, `-k`, `--compressed`, `-s`, `-v`, `-i` … ignored (molebila has no equivalent setting, or already behaves that way).
9. Unknown flags ignored; flags known to take a value skip it; combined short flags (`-sSL`, `-XPOST`, `-H'X: y'`).
10. Errors (`CurlParseError`): empty input, not a curl command, unterminated quote, no URL, non-http(s) URL.

## R3 Apply as new request
1. New tab (current tab untouched) with method, URL, params, headers, body + mode, auth, timeout; name `METHOD host/path`; marked unsaved.
2. The new tab is active and its URL bar is focused.
3. Toast "Imported from cURL" (+ short notes for anything not imported). No Undo (the app has no undo pattern; closing the tab reverts).
4. Failure: no tab created, native paste continues, error toast "Couldn't parse cURL command: <reason>".

## R4 Import dialog
1. Sidebar Import dialog gets a "Raw text / cURL" mode with a textarea; same parser and same apply logic; errors inline.

## R5 Tests
1. Vitest parser suite (cases 1–11 of the task, round-trips with `shared/curl.ts` for bash/cmd/PowerShell, performance).
2. Playwright: paste cURL → new populated tab; paste URL → normal paste; invalid cURL → error + normal paste; Import dialog.
