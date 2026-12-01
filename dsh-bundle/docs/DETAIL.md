# SiYuan for DeepSeek Harness

One bundle, three effects: DeepSeek Harness gets the SiYuan kernel's native MCP tools, the SiYuan authoring skills that explain how to use them, and the tokenized web URL the SiYuan sidebar needs to open this Harness.

## Prerequisites

- SiYuan 3.8.0 or newer is running. The kernel serves MCP at `http://127.0.0.1:6806/mcp` — the kernel's API port, 6806 by default.
- Kernel API authentication is not enabled (`accessAuthCode` empty). If you later set an access token, add an `Authorization: Token <value>` header to the `siyuan-mcp` row; `headers` accepts `${credential:REF}` with `expandTemplates: true`.

## What it adds

| Row | Effect |
|---|---|
| `siyuan-mcp` | Inserts one `@deepseek-ai/dsh-mcp-client` row named `siyuan` over Streamable HTTP. Registers `mcp__siyuan__notebook`, `document`, `block`, `attr`, `sql`, `search`, `ref`, `asset`, and the rest of the kernel tool surface. |
| `siyuan-trex-skills` | Inserts a second `@deepseek-ai/dsh-skill-filesystem` provider named `siyuan-trex`, whose bundled root is this package's `skills/` directory. |
| `siyuan-web-url` | Publishes this process's tokenized web URL to `~/.dsh/siyuan-web-url.json`, so the SiYuan toolbox sidebar can sign itself in. |

## Skills shipped

All vendored from `siyuan-skills`; see [VENDOR.md](../VENDOR.md).

| Skill | Purpose |
|---|---|
| `siyuan-markup` | SiYuan's own Markdown extensions, block references, embeds, callouts, super blocks, chart and Excalidraw blocks, and read-only SQL against the `blocks` table. |
| `siyuan-knowledge` | Initialize, ingest, query, audit and maintain a compiled knowledge base inside a SiYuan notebook. |
| `siyuan-flashcard` | Distill key knowledge into SiYuan pages and register L1–L4 flashcards into a deck. |

The skills assume the `mcp__siyuan__*` tools, which this bundle installs, so they work as written instead of telling the model to look for a different client.

## Handing the web URL to other local apps

The SiYuan sidebar loads this Harness in an Electron webview, which keeps its own cookie jar: it shares no credentials with your normal browser or with the Desktop window. Signing in therefore needs one `GET /?token=<launchToken>` per launch token.

Two facts shape the row that handles it:

- **The port rotates.** The Desktop app binds a loopback listener on a port chosen at startup (13872 one launch, 4246 the next), so the row asks `ctx.webServer.getOrigin()` rather than assuming a port, and retries briefly while the listener binds.
- **The token is per process.** `connection.authenticatedUrl()` appends the current launch token. No credential is read or stored; the file holds the same URL the CLI prints, and it stops working when the process exits.

The file is written mode 0600 on activation and refreshed every five minutes. The SiYuan plugin reads it and loads the sidebar with it, so there is no manual step and no place to paste a token. If no origin is available the row writes nothing rather than guessing a port: the sidebar then reports that no address is known.

## Usage

- Discover notes with `mcp__siyuan__notebook` (`list`) and `mcp__siyuan__sql` (`SELECT ... LIMIT n`, filtered by `box`).
- Write a page with `mcp__siyuan__document` (`create`) and read the body back with `mcp__siyuan__block` (`get_kramdown`) — `document` `get` returns metadata and the title, not the body.
- Link pages with SiYuan block references `((<id> 'text'))`; only references keep the `refs` table and backlinks consistent.
- Load a skill with the session's skill tool before writing SiYuan-specific markup or building a knowledge base.

## Limitations

- The kernel must stay running. A stopped kernel leaves the tools listed but failing until reconnect or restart.
- Encrypted notebooks must be unlocked, and the owning notebook id must be passed where a tool asks for it.
- The kernel exposes a broad tool surface, including bazaar, sync and import actions. Use only the operations the task needs.
- Discovery scans one level deep, so skills must sit directly under `skills/`. The files are a **manual snapshot** of `my-trex-skills/plugins/siyuan-skills/skills` taken at publish time; see [VENDOR.md](../VENDOR.md) for the sync procedure, the recorded upstream commit, and the rule against editing the bundled copies in place.
