# Changelog

## 0.7.0

- Adopt DSH 0.3.0 sidebar presentation features:
  - `sidebar_browser` `open` accepts `split: true` to prefer a new docked pane
    (`sidebarRight.openTab` with `preferNewPane: true`; it falls back to the active
    pane when the sidebar cannot split), so two pages can sit side by side.
  - Add the `sidebar_browser` action `fullscreen`, with optional `fullscreen: true|false`
    (omit to toggle), using `isFullscreen` / `enterFullscreen` / `exitFullscreen`.
    `list` reports the current fullscreen state. Fullscreen gives screenshots a
    larger viewport.
- `fullscreen` joins show/hide/focus/close/finalize in needing the calling
  conversation on screen; through the delegation chain it targets the on-screen owner.

## 0.6.0

- DSH 0.3.0 compatibility: declare `engines.dsh >=0.3.0-rc.2 <0.4.0`; drop the
  removed `connection.requestRejection` fence and rely on the WebServer's
  `auth: 'required'` admission; inject `client-ui-slots` and `client-locale` so
  the client half loads after them in the 0.3.0 dynamic client graph.
- Remove the plugin-local `enabled` switch. DSH 0.3.0 removed step-time tool
  conditions (`register(tool, { when })`); use the Plugin Manager's enable
  toggle instead.
- Add `delegationAccess` (off by default): a delegated subagent inherits the tabs of its
  creation chain. The Host half resolves the chain through the public subagent service
  (`rootOf` plus `listDescendants`, walking `parentId` up to the tree root) and sends it as
  `sessionChain`. With the switch off, for the root conversation, or when the service is
  missing, a command carries no chain and every conversation keeps seeing only its own tabs.
- With a chain, `list` flattens the tabs of the caller and its ancestors, page actions read
  and drive an inherited tab through its owner's surface, and `batch` keeps the chain.
  `open` creates the tab in the nearest ancestor that is on screen — never in the subagent's
  own conversation, whose tabs would outlive it where its creator can neither list nor close
  them — and refuses, naming what is on screen, when no ancestor is shown. `close` and
  `focus` resolve the tab first and require its owner on screen, which also keeps the public
  close from touching a same-named tab of another conversation.
- The offscreen note follows the tab's owner instead of the caller, so a delegated page
  action no longer reports a visible inherited tab as hidden.
- Settings: a `delegationAccess` switch in both config forms with en/zh copy, and a
  Schemastery field the Plugin Manager renders with its description.

## 0.5.9

- Report navigation instead of losing it: a click that replaces the document now answers
  `observed: navigated to <url> "<title>"`, a slow destination answers `navigating to <url>
  (still loading)` while it loads, and a main-frame failure answers `navigation failed: <reason>`.
  The before/after observer lives in the old document and dies with it, so navigation evidence
  now comes from the guest main-frame events; an action whose effect cannot be read is reported
  as `observed: unknown` instead of "no visible change", so a click that already worked is not
  repeated.
- `back` and `forward` wait for the destination document (or a same-document history event)
  before reading native facts, so the reply names the page that is now on screen rather than the
  one that was. A traversal that cannot be confirmed answers `[navigation-timeout]`, and a
  failed one answers `[navigation-failed]`, instead of returning stale facts as success.
- `snapshot` walks the flat tree: open `shadowRoot`s, `<slot>` `assignedElements({ flatten: true })`
  with the slot's default children as fallback, and same-origin `iframe` bodies, bounded by
  shadow/frame nesting rather than by DOM depth. Only `display: none` and `opacity: 0` prune a
  subtree; `0x0`, `display: contents` and `visibility: hidden` containers are skipped as targets
  but keep descending, so ui5 static-area menus and tab containers are reachable.
- Names come from the flat slot text with a shadow-host fallback, comment nodes are skipped (Lit
  `?lit$...$` markers no longer leak into names), a host and its coinciding inner control are one
  target, decorative `aria-hidden`/`presentation` elements and shadow-internal `tabindex="-1"`
  elements are ignored, and a truncated snapshot now hints at `scope` and `maxNodes`.
- CSS selectors, `snapshot` `scope`, `contains`, `read`, `waitForSelector`, `wait`,
  `scrollIntoView` and `upload` search open shadow roots and same-origin iframes when the top
  document has no match, through page helpers that carry a version so a page that ran an older
  build picks up the new ones.
- When filling a contenteditable field, `clear:false` preserves the existing text. Action summaries
  keep confirmed new tabs when DOM observation is unavailable.

## 0.5.8

- Give each transfer one cancellation authority: an AbortController and deadline
  timer whose signal covers the fetch and response-body reads, so an expired
  upload no longer attaches files or dispatches drop/change events.
- Collapse the download fallback to a single boundary: native URL fallback only
  when the source fetch fails before a response arrives. Body-read and sink
  failures are reported as `transfer-failed` and never start a second download.
- Report upload failures as `upload-failed` instead of a misleading
  `fetch-failed`/CSP label.
- Reject malformed completion metadata and propagate completion-body read
  errors instead of finalizing with guessed defaults.

## 0.5.7

- Refs are monotonic per document and resolved through the current snapshot
  map, so an old ref cannot silently point at a different element after a new
  snapshot; it reports `[stale-ref]` instead.
- Contenteditable `type` with `clear:false` appends at the caret instead of
  replacing the selected contents.
- Textarea detection uses `tagName`, so a same-origin iframe textarea no longer
  takes the input value setter (`Illegal invocation`).
- Downloads/uploads receive a deadline and stop between chunks rather than
  writing past the client transfer timeout; a deadline is reported as
  `[deadline]`, not as a source fetch failure that would trigger the native
  fallback.

## 0.5.6

- `waitForLoadState('load')` listens only for the `load` event instead of
  settling early on `DOMContentLoaded`.
- A command still sitting in the bridge queue is dropped when its caller times
  out or aborts, so a later poll cannot execute a cancelled side effect.
- The select-all workaround for `Meta+A`/`Ctrl+A` runs per key combo, so it
  acts before the next key in a `press` sequence.
- `check`/`uncheck` fails with `[unfulfilled]` when the target did not reach the
  requested state (a selected radio cannot be unchecked).
- `fullPage` and `clip` are validated before the guest style is changed, so a
  conflicting screenshot request cannot leave a stale full-page size.

## 0.5.5

- Replace unreliable CSP-violation detection with an actionable
  `[fetch-failed] ... (a site CSP or CORS rule may block the loopback file
  bridge)` hint. Uploads on strict-CSP sites still cannot use the bridge;
  downloads keep the native-URL fallback where an unresolved source fetch
  permits it.

## 0.5.4

Correctness and cleanup release.

- Give file transfers a 220 s guest budget, a 240 s Host result budget, and a
  330 s batch result budget; raise the tool timeout, make batch stop at 300 s,
  and widen the client lease so a long single-flight command is not mistaken
  for a disconnect.
- Harden the loopback file bridge: materialise empty sink files (zero-byte
  downloads now work), refresh token activity per chunk, remove temp files on
  expiry/failure, and link/copy with exclusive creation so concurrent downloads
  cannot overwrite each other.
- Resolve refs inside open shadow roots and same-origin iframes for element
  actions (read/type/focus/clear/select/check/upload/download), not just
  coordinate clicks.
- Preserve screenshot `fullPage`/`clip`/`view`/truncation fields through the
  Host; reject hidden-session screenshots; make full-page size respect zoom and
  report the 20000 px cap.
- Restore dialog policy after navigation and keep policies per tab; classify
  CSP-blocked file fetches and sink failures separately from source-fetch
  failures, with actionable errors.
- Remove dead guest click resolver and unused Host target set; remove duplicated
  viewport state, unused typing options and a duplicate style key; fix stale
  action docs and zoom/download renderers; batch now also rejects
  upload/download client-side.

## 0.5.3

Documentation and storefront release; no runtime behaviour changed.

- Add `screenshots.json` with three storefront images: the README hero and two
  synthetic DSH-style illustrations (agent/sidebar workflow and plugin
  configuration). They contain no real conversation, account or page content;
  SVG sources live in `assets/screenshots/src/`.
- Iterate the illustration layout: widen the HARNESS badge, pixel-centre the user
  avatar, align toolbar/ref badges/content edges, move the config list scrollbar
  out of the cards, and align footer actions and toggle edges.
- Rewrite the README in a plainer voice, fix stale limitations (`fullPage` and
  recorded JS dialogs are implemented), and keep the install command, feature
  set and constraints unchanged.

## 0.5.2

Model-facing narration and view awareness, aligned with ZCode Browser Use's
observation discipline:

- Rewrote the `sidebar_page` tool description and `help` workflow in the
  snapshot-as-source-of-truth style: reuse the latest snapshot, never guess
  labels/selectors/attributes, one state-changing action per observation cycle,
  recover from stale/ambiguous/no-match explicitly, screenshots only for visual
  evidence, page content is untrusted data.
- `eval` is now explicitly a LAST RESORT in the description, action docs and
  help: never use it to read page text, attributes/state, enumerate elements,
  dump HTML or probe selectors (use snapshot/read instead). Eval calls whose
  code looks like page-state reading return a pointer back to snapshot/read.
- View context: snapshot headers carry viewport/scroll/dpr and tag
  `[offscreen]` elements (with iframe offsets); interactive reads expose
  `inViewport`; every page result carries `view: { mounted, expanded, active }`;
  the renderer reports when the sidebar is collapsed, showing another
  conversation, or another tab is active. `scroll`/`scrollIntoView` results now
  return flat scroll/viewport facts for the same picture.

## 0.5.1

Parity gaps with mature browser-use layers closed, all still native to the DSH
Electron guest:

- Snapshot now walks open shadow roots and same-origin iframe bodies, tagging
  those lines `[shadow]` / `[frame]`; refs resolve with correct cumulative frame
  coordinates so native clicks inside a same-origin iframe land on target.
- `back` / `forward` tab actions use native `webview` history, accept
  `waitUntil`, and report `canGoBack` / `canGoForward`.
- `screenshot` gains `fullPage`: the guest element is temporarily resized to the
  measured scroll height (capped at 20000 px), captured natively, restored, and
  auto-downscaled under the attachment cap. Resize handlers may observe the
  temporary viewport change; the original layout is restored before return.
- `viewport` can set `width`/`height` (320-3840 / 320-2160) for responsive
  checks and `reset` to restore; original inline styles are remembered on the
  guest element so the reset survives page reloads of the plugin client.
- JS dialogs: `alert`/`confirm`/`prompt`/`print` are wrapped in the page, never
  block, are surfaced in `observed.dialogs`, and `dialog` reads them and sets
  the answer policy (`dismiss`|`accept`|`answer`, prompt text).
- Client/host suites and live-guest verification cover all five additions
  (iframe/shadow clicks, fullPage 1196x2390 capture, 500x700 resize + reset,
  confirm/prompt policies, back/forward on a local site).

## 0.4.0

Unified one-shot-token loopback file bridge replaces the previous download/upload
mechanism (12 MB data-URL round trip and base64 command payloads):

- The Host now starts a small HTTP listener on an ephemeral `127.0.0.1` port
  (the DSH guest session blocks requests to the application port itself) and
  issues one-shot, 5-minute file tokens.
- Downloads: the page-session response (cookies included, `blob:`/`data:` too)
  is streamed in ~4 MB chunks to the loopback sink; the Host moves the staged
  file into `~/Downloads` or an explicit absolute `path` (numeric suffix instead
  of overwriting). Size is bounded by page memory/disk, not by a bridge message.
  `saveAs` is replaced by `path`; CORS-blocked public URLs still fall back to the
  native URL save.
- Uploads: the Host serves local files through one-shot loopback source URLs;
  the guest fetches each file, builds a real `File`, and attaches it to an
  `<input type=file>` or drop zone. Removed the base64 round trip; per-file cap
  raised to 256 MB, per-action total to 512 MB.
- One-shot tokens are consumed on use, expire after 5 minutes, and staged temp
  files are cleaned up on completion, expiry, and plugin disposal.
- Host/client suites updated (one-shot source test, sink streaming, fallback,
  token URL validation) and docs/gates/schemas follow the new bridge.
- Real-guest verification: 20 MB download and 20 MB upload with matching
  SHA-256; 30 MB download to an explicit path with matching SHA-256; cookie-gated
  and page-generated blob downloads; CORS-blocked URL native fallback; 300 MB
  upload refused by the per-file guard.

## 0.3.5

Native file transfer without Playwright/Puppeteer and without OS file dialogs:

- `download`: resolve a link/image/src or take a direct URL; authenticated and
  page-generated (`blob:`) files are fetched inside the guest page session
  (cookies included), then saved through the Desktop trusted
  `dshDesktop.fileActions.save` API (Downloads folder, de-duplicated names;
  `saveAs: true` opens the native Save dialog). Public URLs whose page-session
  fetch is blocked fall back to a native URL download. HTTP errors are refused
  instead of saving an error page.
- `upload`: the Host reads absolute local paths (8 MB per file, 12 MB total,
  MIME guessed from the extension), the guest builds `File` objects with
  `DataTransfer` and attaches them to `<input type=file>` (visible or hidden),
  labels, or replays dragenter/dragover/drop on drop zones. No OS dialog.
- New `allowUploads` config switch (default true) gates local file reads.
- `status` capabilities now report download/upload support and limits; tool
  schema, help, renderers, docs and both regression suites cover the new flows.
- Large-file live checks: 7.5 MB single upload and 2×5 MB upload round-trip with
  matching SHA-256; 10 MB guest-fetch download with matching SHA-256; 14 MB file
  over the guest cap falls back to the native URL save with matching SHA-256;
  9 MB single and 14 MB total uploads are refused with clear errors.

## 0.3.4

- `drag` accepts a mouse `button` (left, right or middle), matching drag-test
  pages that exercise every button. Verified against cps-check.com/cn/drag-test
  (Konva canvas): left, middle and right drags move the object by exactly the
  requested delta at zoom 1 and 1.25, and the object stays put after release.

## 0.3.3

- Fix the `viewport` result so a single-tab lookup returns the guest frame box
  (and scroll/url/title) at the top level; the 0.3.2 publish was blocked by the
  new client-harness assertion catching this missing field.

## 0.3.2

Major observation/action layer upgrade, modelled on mature browser-use workflows
but kept fully native to the DSH Electron guest:

- Observations: new `snapshot` action returns a compact semantic tree with
  short element refs; refs drive click/type/hover/... and expire with the next
  snapshot ([stale-ref]). `read` gained element-scoped `attrs`, `state`, `box`
  and semantic `interactive` modes.
- Actions: ref/selector/text/coordinate targets with explicit ambiguity errors
  ([ambiguous] plus candidates); click, dblclick, rightClick, hover, focus,
  clear, type (`fill` or real `keyboard` events), press (single combo or a
  sequence of combos), selectOption, check/uncheck, drag, scroll,
  scrollIntoView.
- Post-action observation: every state-changing action returns `observed`
  (URL/title/scroll changes, DOM mutation counts, new tabs, focus), so a second
  read is rarely needed.
- Waits: waitForSelector (visible/attached/hidden/detached), waitForLoadState,
  waitForURL, waitForNavigation; open/navigate/reload accept `waitUntil`.
- Screenshot clip regions; `help` returns the usage workflow; `batch` runs up
  to 25 page actions in one tool call (no nested batch, no screenshot steps).
- Tabs: list carries title/url/loading/zoom/viewport/mark and mounted/expanded
  state; open supports same-site `reuse`; show/hide expand or collapse the
  sidebar; zoom/viewport actions; finalize marks tabs deliverable/handoff.
- Host tool schemas, gate enforcement (batch steps are gated too), renderers and
  regression suites updated; device capabilities are reported by `status`.
- Local live-test fixes: `Mod+A` select-all fallback for synthetic key events,
  zoom-aware native input coordinates, `settleTab` waits for the real document
  instead of about:blank, guest CSS viewport vs guest frame box, batch steps
  now carry their action, snapshot trims checkbox/select noise.

## 0.2.11

- Fix the README hero image URL: the `main/...` raw path was cached as a 404
  right after the first push; the canonical `refs/heads/main/...` URL renders
  on GitHub and on the npm page.

## 0.2.10

- README is now just what the plugin does and its limits, with a hero diagram
  of the tool → native webview flow.
- The plugin page shows the same diagram as an official-style hero card above
  the settings form (localized heading/subtitle).

## 0.2.9

- Polished the official-style plugin page rhythm: field/row spacing, tertiary
  12px hints, the same input surface and radius the built-in settings pages
  use, and the shared form footer as the only save action.

## 0.2.8

- The plugin page now follows the official plugin-page style: the configuration
  form is built on the platform's shared settings primitives (`SettingsForm`,
  `Switch`), with the official footer save action, token-based typography and
  spacing, and a switch list plus allowlist field. A carrier without those
  primitives keeps the previous self-contained form as a fallback, and
  `sidebar_browser status` reports which path is active.

## 0.2.7

- Redrew the plugin icon in the official plugin style: a transparent 36x36
  gradient glyph (browser window, sidebar list, agent cursor) using the same
  palette and stroke language as the built-in plugin icons.
- Declared `icon` in `package.json`, the field the Plugin Manager reads for a
  plugin row, and added a GitHub-hosted 180px raster for storefront tiles.

## 0.2.6

- Publishing is now token-free: the publish workflow authenticates to npm with
  **Trusted Publishing (GitHub OIDC)**, publishes with provenance, and no
  longer needs the `NPM_TOKEN` secret (long-lived/bypass-2FA tokens are being
  deprecated by npm).

## 0.2.5

- Resilience: every awaited guest operation (page script, screenshot, native
  navigation) is now bounded by a deadline. A hung or unresponsive page becomes
  a normal command error and the bridge keeps polling, instead of blocking the
  page half until the plugin is reloaded.
- Update without restart: the Host entry is now a versioned file
  (`lib/entry-<version>.js` published through `package.json`'s `"."` export).
  A reinstalled newer version resolves a new module URL, so the running Host
  loads the new Host code after a Plugin Manager update instead of executing
  the previously cached module.

## 0.2.4

- Page actions no longer refuse while the guest still reports loading assets:
  readiness now follows the document's `readyState` (bounded to 5 s), so slow
  pages such as GitHub's login and 2FA screens stay controllable.

## 0.2.3

- Package entries moved to `lib/index.js` and `lib/client.js` (DSH package
  convention). A replaced install now resolves a fresh Host module generation,
  so a GitHub update can load new Host code without a manual restart.
- `sidebar_browser status` warns when the page half and the running Host half
  report different versions (`restart the Harness to load the installed Host code`).

## 0.2.2

- Plugin Manager configuration page: the bundle's row now has a **Configure**
  page under Plugins → bundle → row, with switches for `enabled`, `allowedHosts`,
  `allowEval`, `allowNativeInput`, a save/reset form and localized copy (en/zh).
- Config fields are declared `.volatile()`: edits apply to the running plugin
  immediately (tool visibility through a per-step condition, gates read live
  values) without restarting it.
- `status` diagnostics now report the configuration form state (`checks.configForm`).

## 0.2.1

- docs: document GitHub installation, the update flow, the release process, and the
  difference between GitHub-installed (remove + reinstall) and registry-installed
  (one-click Update) bundles. No behavioral change to the plugin tools.

## 0.2.0

- Initial public release.
- `sidebar_browser`: `status`, `list`, `open`, `navigate`, `reload`, `focus`, `close`
  for native right-sidebar browser tabs.
- `sidebar_page`: `read` (text / interactive / html), `click`, `type`, `press`,
  `scroll`, `wait`, `eval`, `screenshot`, driven through the native Electron
  `<webview>` guest (`executeJavaScript`, `capturePage`, `sendInputEvent`,
  `loadURL`, `reload`).
- Native Schemastery configuration: `enabled`, `allowedHosts`, `allowEval`,
  `allowNativeInput`.
- Startup self-check and `status` diagnostics (carrier, DOM contract, native API
  list, Harness release, host config, attachment availability).
- Page actions continue on the calling conversation's hidden sidebar tab while
  another conversation is on screen; layout actions and screenshots report when
  visibility is required.
- Dependency-free regression suites for both halves, GitHub Actions CI, npm
  publish workflow, and `scripts/set-version.mjs` version tooling.
