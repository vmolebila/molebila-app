# Requirements: Code Lab (multi-tool playground for support development)

Status: DRAFT, awaiting approval. Design and tasks follow after approval.
Extends the menu registry in `src/menus.ts` (one entry = one landing card + one route). Same pattern as TEST API, Secret Manager, Code Review and Lite DBA.

## Scope and assumptions
- Code Lab is a new landing menu entry (`/code-lab`). It hosts several small playground tools that a support developer uses to inspect and transform data while debugging a ticket.
- The change covers three types of work: **new feature** (R1 to R9), **refactor** (R10), **bugfix** (R11).
- All tools run in the browser. No new server endpoint, no database, no network call. Persistence is limited to `localStorage` for UI state (R4).
- Initial tool set (assumption, confirm or change): JSON, Base64, URL encode/decode, JWT decoder, Timestamp converter, Regex tester, Text diff, Hash and UUID generator.
- Out of scope: running user code on the server, AI features, sharing links, account-scoped storage.

## R1 Entry point and routing
1. `src/menus.ts` gets a `code-lab` entry (title "Code Lab", description, icon, route `/code-lab`, lazy page). No change to `App.tsx` routing logic.
2. The landing page shows the Code Lab card with the same style and behavior as the other cards.
3. `/code-lab` opens the page with the last used tool selected, or the first tool when nothing is stored.
4. `/code-lab/:toolId` opens a specific tool. An unknown `toolId` falls back to the first tool and does not crash.
5. The page has a header with a link back to the landing page and the account menu, consistent with the other tool pages.

## R2 Tool registry
1. Tools are declared in one registry (`src/lab/tools.ts`): `id`, `title`, `description`, `icon`, lazy component. Adding a tool = one registry entry plus its component.
2. The page navigation (sidebar or tab list), the route resolution and the search (R3) are all generated from the registry.
3. A tool that throws during render shows an inline error panel with a "Reset tool" button. Other tools and the page shell keep working.
4. Each tool is lazy-loaded, so opening Code Lab does not load every tool's code.

## R3 Navigation and search
1. A tool list shows every tool with its title and icon. The active tool is highlighted and has `aria-current="page"`.
2. A search box filters the tool list by title and description (case-insensitive). No match shows an empty state.
3. Keyboard: `/` focuses the search box when no input is focused. Arrow keys move through the list. Enter opens the selected tool.

## R4 Per-tool state
1. Each tool keeps its own input and options. Switching tools and coming back restores them within the same session.
2. State is mirrored to `localStorage` under a versioned key (`molebila.lab.v1.<toolId>`). Inputs over 1 MB are not persisted, and the tool shows a "Not saved (too large)" note.
3. A corrupted stored value is ignored and moved to `<key>.bak`. The tool starts empty.
4. Each tool has a "Clear" action that empties its input, output and stored state.
5. Persisted state never includes anything the tool derives as a secret (for example the JWT tool stores the token text only when the user turns on "Remember input", default off).

## R5 Shared tool behavior
1. Every tool has an input area, an output area and a status line (ok, error with message, or idle).
2. Output updates as the user types, debounced by 150 ms. Inputs over 200 KB switch to "Run" button mode to keep typing responsive.
3. Every output has a "Copy" button. Copy success and failure show a toast. Clipboard failure falls back to selecting the text.
4. Invalid input shows a readable error that names the problem and position when known. It never shows a stack trace and never leaves the previous output looking valid.
5. Pure logic of each tool lives in `shared/lab/<tool>.ts` (no DOM, no React), so it is unit-testable and reusable by the CLI later.

## R6 Tools, formats and transforms
1. **JSON**: format (2 or 4 spaces, or tabs), minify, sort keys, validate. Errors show line and column. Big integers keep their exact digits (no float rounding).
2. **Base64**: encode and decode text (UTF-8 safe), standard and URL-safe alphabets, optional padding. Invalid input reports the offending character position.
3. **URL**: encode and decode a component or a full URL. A parsed view lists scheme, host, path, and each query parameter (decoded) in a table.
4. **JWT**: decode header and payload without verifying. Shows `exp`, `iat` and `nbf` as readable local and UTC times, and an "expired" or "valid for" badge. The tool states clearly that the signature is not verified. A malformed token reports which part failed (segment count, Base64, JSON).
5. **Timestamp**: convert Unix seconds or milliseconds (auto-detected, with manual override) to ISO 8601 UTC, local time and a selectable IANA time zone, and the reverse. "Now" button.
6. **Regex**: JavaScript flavor, flags `gimsuy`, live highlighting of matches, a list of matches with capture groups and named groups. A catastrophic pattern must not freeze the page (R8).
7. **Diff**: compare two texts line by line, with an inline word-level highlight and an "ignore whitespace" option. Output shows added, removed and unchanged counts.
8. **Hash and UUID**: SHA-1, SHA-256, SHA-512 of text (Web Crypto) and UUID v4 generation (one or many, up to 100). MD5 is not provided.

## R7 Layout and accessibility
1. Desktop: tool list on the left, tool workspace on the right. Narrow screens (under 768 px): the tool list collapses into a dropdown.
2. Visual style follows the existing theme (Tailwind tokens, Orbitron, Inter, JetBrains Mono). Code and output use the mono font.
3. All controls are keyboard reachable, labelled, and have visible focus. Status changes are announced through an `aria-live="polite"` region.
4. `prefers-reduced-motion` is respected (no non-essential animation).
5. Stable `data-testid` attributes: `lab-page`, `lab-tool-<id>`, `lab-search`, `lab-input`, `lab-output`, `lab-status`, `lab-copy`, `lab-clear`.

## R8 Performance and safety
1. Opening the Code Lab page loads no tool code beyond the shell and the active tool.
2. Regex runs in a Web Worker with a 2 s timeout. On timeout the worker is terminated, and the tool shows "Pattern took too long".
3. JSON, Diff and Base64 handle a 5 MB input without freezing the UI for more than 200 ms at a time (work is chunked or moved to a worker).
4. No `eval`, `new Function` or `innerHTML` with user data. Match highlighting and diff output are rendered through React text nodes.
5. Tools never send input to the network and never write it to server logs. A test asserts no `fetch` or XHR happens while using each tool.

## R9 Tests
1. Vitest per tool in `tests/lab-<tool>.test.ts` against `shared/lab/*`, covering: valid input, invalid input with error position, empty input, Unicode, large input, and the edge cases named in R6 (big integers, URL-safe Base64 without padding, expired JWT, millisecond versus second detection, named groups, whitespace-only diff).
2. Vitest for the registry: unique ids, every entry has title, description and icon, unknown id fallback.
3. Playwright `e2e/code-lab.spec.ts`: landing card navigates to `/code-lab`; each tool transforms a sample input and shows the expected output; search filters; state restores after switching tools and after reload; deep link `/code-lab/jwt`; unknown id falls back; no network requests from tools (request listener on `/api` stays empty).
4. `npm run typecheck`, `npm test` and `npm run test:e2e` pass.

## R10 Refactor
1. Extract the small helpers that Code Lab needs and that already exist inline in other pages (copy to clipboard with toast, debounced value hook, size formatting) into `src/lib/` modules, and make the existing pages use them. Behavior of those pages does not change.
2. Extract the repeated page header (back link, title, account menu) into one component used by Code Lab and by the pages where the markup is identical. Pages whose header differs keep their own.
3. No change to on-disk data formats, API routes or existing `data-testid` values. Existing unit and e2e suites pass unchanged.

## R11 Bugfix
1. Known defects: none recorded in `memory-bank/` or `docs/`. Defects found while doing R10 or while writing tests are fixed in the same change, each with a regression test, and each listed in `docs/ASSUMPTIONS.md` under a "Code Lab" heading.
2. Unknown route handling stays as is: unknown paths render Landing (`path="*"`).

## R12 Documentation
1. `README.md` gets a Code Lab section with the tool list and how to add a tool.
2. `docs/ASSUMPTIONS.md` records the decisions in this spec (tool set, 1 MB persist limit, 2 s regex timeout, JWT not verified, no MD5).
3. `memory-bank/activeContext.md`, `progress.md` and `systemPatterns.md` are updated with the real architecture of this feature.
