# SiYuan for DeepSeek Harness

One bundle, four rows: DeepSeek Harness gets the SiYuan kernel's native MCP tools, the SiYuan authoring skills that explain how to use them, the tokenized web URL the SiYuan sidebar needs to open this Harness, and the reading contract for the block references SiYuan inserts. Data access stays on the kernel's own HTTP API, reachable from any MCP client through http_request — this bundle ships no tool transport of its own.

The bundle targets DeepSeek Harness 0.4 (`engines.dsh: "^0.4.0-rc.1"`). A DSH 0.3 or 0.5 host refuses it at the version gate instead of loading rows that cannot work there. The install source (`~/.dsh/local-bundles/siyuan-trex-dsh-bundle`) does not follow SiYuan plugin updates by itself: use the SiYuan sidebar's "Update bundle" action. With DSH's profile HMR enabled the host reloads the changed row and re-collects the web URL; without HMR the update takes effect at the next DSH start. The first upgrade from 1.2.0 or earlier still needs one restart, because those versions do not watch for their own update.

Kernel access from the review tools needs the same endpoint as the MCP row. They send `Authorization: Token <value>` only when `SIYUAN_TOKEN` is set, so a workspace with authentication enabled works without putting the secret in a patch file.

## Prerequisites

- SiYuan 3.8.0 or newer is running. The kernel serves MCP at `http://127.0.0.1:6806/mcp` — the kernel's API port, 6806 by default. If SiYuan is not running yet when DSH starts, the bundle still loads: the MCP row keeps retrying a bounded number of times (see Limitations).
- Kernel API authentication is not enabled (`accessAuthCode` empty). If you later set an access token, add an `Authorization: Token <value>` header to the `siyuan-mcp` row; `headers` accepts `${credential:REF}` with `expandTemplates: true`.

## What it adds

| Row | Effect |
|---|---|
| `siyuan-mcp` | Inserts one `@deepseek-ai/dsh-mcp-client` row named `siyuan` over Streamable HTTP. Registers `mcp__siyuan__notebook`, `document`, `block`, `attr`, `sql`, `search`, `ref`, `asset`, and the rest of the kernel tool surface. |
| `siyuan-trex-skills` | Inserts a second `@deepseek-ai/dsh-skill-filesystem` provider named `siyuan-trex`, whose bundled root is this package's `skills/` directory. |
| `siyuan-web-url` | Publishes this process's tokenized web URL to `~/.dsh/siyuan-web-url.json`, so the SiYuan toolbox sidebar can sign itself in. |
| `siyuan-reference` | Contributes one system prompt section describing the `<siyuan-block …/>` dialect, so a reference line is read rather than guessed at. Data access stays on the kernel's own HTTP API, reachable from any MCP client through `http_request`. See [SiYuan block references](#siyuan-block-references). |

## Skills shipped

All vendored from `siyuan-skills`; see [VENDOR.md](../VENDOR.md).

| Skill | Purpose |
|---|---|
| `siyuan-markup` | SiYuan's own Markdown extensions, block references, embeds, callouts, super blocks, chart and Excalidraw blocks, and read-only SQL against the `blocks` table. |
| `siyuan-knowledge` | Turn a whole subject area into a reviewable learning knowledge base: propose an outline for approval first, then research each node into a page with a worked explanation, a conclusion, counter-evidence and references. |
| `siyuan-flashcard` | Distill key knowledge into SiYuan pages and register L1–L4 flashcards into a deck. |

The skills assume the `mcp__siyuan__*` tools, which this bundle installs, so they work as written instead of telling the model to look for a different client.

## SiYuan block references

Dragging a block, or a text selection inside one, from SiYuan into a session inserts a single reference line instead of the block text:

```text
<siyuan-block id="20250101120000-abcdefg" type="paragraph" doc="20250101093000-hijklmn" anchor="Reading notes" selection="12-48" />
```

`selection` appears only when the drag carried a text selection; `doc` and `anchor` are dropped when the SiYuan side cannot resolve them, and the template itself is user-editable, so the set of attributes varies. Any line whose tag is `siyuan-block` is a reference, whatever else it carries.

A reference is a pointer, not content, and the `siyuan-reference` row (`siyuan-trex-dsh-bundle/reference` in `cordis.patch.yml`) exists to say so. It contributes one system prompt section — `name: 'siyuan-reference'`, `order: 60`, `interpolate: false` — stating the four rules the model owes this dialect. They mirror the contract DSH's own `@file` references use:

1. A `<siyuan-block .../>` line refers to a block; it carries no body text, so nothing may be quoted, summarized or described from the line alone.
2. Read before asserting: call `mcp__siyuan__block` with `get_kramdown` and the id from the line. Claiming what a block contains without that read is an error, even when the id or the anchor text looks familiar.
3. Fetch the body yourself; never ask the user to paste it.
4. `selection="a-b"`, `doc` and `anchor` — plus `root` or `hpath` if a custom template adds them — are locators only: a code-point range inside the block's text content (not its anchor summary), the owning document id, a summary of the block's opening text, the root block id and the notebook path. None of them is content.

The section is registered inside `ctx.effect`, so disabling the row removes the paragraph rather than leaving a stale one behind. `interpolate: false` is required because the text carries angle brackets and quoted attributes: the section is emitted verbatim instead of being run through variable interpolation.

## Handing the web URL to other local apps

The SiYuan sidebar loads this Harness in an Electron webview, which keeps its own cookie jar: it shares no credentials with your normal browser or with the Desktop window. Signing in therefore needs one `GET /?token=<launchToken>` per launch token.

Three facts shape the row that handles it:

- **The port rotates.** The Desktop app binds a loopback listener on a port chosen at startup (13872 one launch, 4246 the next). The row never assumes a port: the advertised base is the one the host passes to the official `webserver/entry-url` event.
- **The token is per process.** The `connection` service does not expose `authenticatedUrl()`. The token authentication plugin publishes the same tokenized URL it prints as a client entry by appending to the official `webserver/entry-url` event. The row subscribes to that event and reads the entries after the synchronous dispatch, so registration order does not matter. WebApp dispatches the event only on startup, so a row reloaded later by HMR would miss it; on every activation the row therefore collects once more through the same official event, using the advertised base from the official `webApp.getAdvertisedUrl()` service. It never calls `webServer.getOrigin()` or reads `DSH_WEB_URL`, has no listener retry or periodic refresh, and accepts only a same-origin, same-path entry carrying exactly one non-empty `token` query parameter. It never reads or creates credentials and never logs a URL. No acceptable entry means no record, not a guessed port. When WebApp disables both `printUrl` and automatic browser opening, WebApp dispatches no startup event, but the on-activation collection still works as long as `webApp` publishes an advertised URL and the token provider is registered. An update is committed file-by-file with `package.json` last; the row watches that file and asks the public `hmr` service to reconcile the profile when HMR is present.
- **Only the writer removes its record.** The file is written atomically (mode 0600 on a temporary sibling, then renamed). It carries `url`, `base`, `updatedAt`, `pid` and an `instanceId`. On normal unload the row deletes the record only when its `instanceId` still owns the file, so a newer DSH process sharing the same `DSH_HOME` is not erased. A queued publish from an unloaded instance cannot resurrect its record. The file stops working when the process exits; a crash may leave it behind until the SiYuan side probes the advertised address.

The SiYuan plugin reads the record and loads the sidebar with it, so there is no manual step and no place to paste a token. If no record exists it reports that no address is known. A DSH started with a custom `DSH_HOME` writes its record there, which the SiYuan plugin's `~/.dsh` lookup does not read (known limitation).

## Usage

- Discover notes with `mcp__siyuan__notebook` (`list`) and `mcp__siyuan__sql` (`SELECT ... LIMIT n`, filtered by `box`).
- Write a page with `mcp__siyuan__document` (`create`) and read the body back with `mcp__siyuan__block` (`get_kramdown`) — `document` `get` returns metadata and the title, not the body.
- Link pages with SiYuan block references `((<id> 'text'))`; only references keep the `refs` table and backlinks consistent.
- Load a skill with the session's skill tool before writing SiYuan-specific markup or building a knowledge base.

## Limitations

- The kernel must stay running. A stopped kernel leaves the tools listed but failing until reconnect or restart.
- The MCP row uses `failOnStartupError: false` and an explicit reconnect policy (`enabled: true`, `initialDelayMs: 500`, `maxDelayMs: 30000`, `maxAttempts: 10`). If SiYuan is started after DSH, the row retries with exponential backoff and registers tools once it connects. When the retry budget is exhausted the tools are removed until you reload the plugin or restart DSH; the row does not poll forever.
- Encrypted notebooks must be unlocked, and the owning notebook id must be passed where a tool asks for it.
- The kernel exposes a broad tool surface, including bazaar, sync and import actions. Use only the operations the task needs.
- Discovery scans one level deep, so skills must sit directly under `skills/`. The files are a **manual snapshot** of `my-trex-skills/plugins/siyuan-skills/skills` taken at publish time; see [VENDOR.md](../VENDOR.md) for the sync procedure, the recorded upstream commit, and the rule against editing the bundled copies in place.
