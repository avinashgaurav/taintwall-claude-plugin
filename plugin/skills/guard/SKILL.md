---
description: Show which of this project's MCP servers are not behind taintwall-mcp, and put one stdio server behind it after the user says yes. Use when the user asks to guard, protect or wrap an MCP server with taintwall.
argument-hint: "[server-name]"
disable-model-invocation: true
---

# Guard an MCP server with taintwall-mcp

Goal: show the user which MCP servers run without taintwall, then rewrite one stdio server entry so it runs as
`npx -y taintwall-mcp [--preset filesystem] -- <original command>`. Change nothing until the user says yes to the exact change.

The user may have named a server: $ARGUMENTS

## 1. List the servers (read only)

Run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/mcp-config.mjs" list
```

It reads `.mcp.json` in the current folder (project scope) and `~/.claude.json` (local scope for this folder, and user
scope). It prints each server's scope, status, command and arguments. It never prints `env` values or headers, and it
hides argument values that look like keys or tokens. Do not open those files yourself to read env values.

Show the user a short table: name, scope, status. Status is one of:

- `guarded`: already runs through taintwall-mcp. Nothing to do.
- `unguarded`: a stdio server with no proxy. This plugin can wrap it.
- `remote`: an `http`, `sse` or `ws` server. Say plainly that taintwall-mcp only runs stdio servers, so it cannot cover
  this one, and that its tool calls do not go through taintwall. Never change a remote entry.
- `disabled`: skipped.

If the user uses Claude Desktop, Cursor or another client too, say this plugin only edits Claude Code's own config, and
suggest `/taintwall:check` with `--user-configs` to see the rest.

## 2. Propose one change

Ask which unguarded server to wrap, unless the user already named one. Add `--preset filesystem` only when the server
runs `@modelcontextprotocol/server-filesystem`; there is no other preset.

Print the change without writing it:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/mcp-config.mjs" wrap --name <server> --scope <project|local|user> [--preset filesystem]
```

Show the user, before anything is written:

- the file that will change, and the scope;
- `command` and `args` before and after, as a diff;
- that `env`, `cwd` and every other field stay as they are (`keptAsIs`);
- that a backup of the file is saved next to it first;
- what it means in use. With `--preset filesystem`: reads run freely, and once the session has read a file, each write
  waits for a person. Without a preset or a config file: **every tool call waits for a person's approval**. To let
  safe tools run freely, the user writes a `taintwall.mcp.json` and adds `--config /abs/path/taintwall.mcp.json`
  (see https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md#config). Offer to help write one; do not
  create it unless asked.

Then ask: "Write this change to <file>? (yes/no)". Anything but a clear yes means no change.

## 3. Apply, only after yes

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/mcp-config.mjs" wrap --name <server> --scope <scope> [--preset filesystem] --apply
```

Then run `list` again and confirm the server now shows `guarded`. Tell the user:

- restart Claude Code (or reconnect the server in `/mcp`) so it starts through the proxy;
- the first start downloads `taintwall-mcp` with npx;
- to undo, copy the backup file back over the original;
- when a call needs approval, the tool result says so. They answer it in their own terminal (see `/taintwall:approvals`).

If the server's entry has env variables with key or token names (the list shows `envNames`), mention, as an option
only, that taintwall can hold the key instead of the config: `npx -y taintwall-mcp secret set <name>` and
`secret allow`, run by the user in a terminal. See
https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md#keep-keys-out-of-the-ai-app. Do not run these
yourself.

## Rules

- One server per change, and only after a yes for that exact change.
- Never edit a remote server, a disabled server, or one that is already guarded.
- Never print or copy env values, headers or hidden arguments.
- Never add taintwall commands to Claude Code's allowed-commands list.
