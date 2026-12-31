---
name: guard
description: 'Show which of this project''s MCP servers are not behind taintwall-mcp, put one stdio server behind it (with the right preset) after the user says yes, and explain how to guard a remote server by hand. Use when the user asks to guard, protect or wrap an MCP server with taintwall.'
argument-hint: "[server-name]"
disable-model-invocation: true
---

# Guard an MCP server with taintwall-mcp

Goal: show the user which MCP servers run without taintwall, then rewrite one stdio server entry so it runs as
`npx -y taintwall-mcp@0.9.0 [--preset <preset>] -- <original command>`. Change nothing until the user says yes to the exact change.
Remote servers are never rewritten: the skill explains how the user can guard one by hand.

The user may have named a server: $ARGUMENTS

## 0. Claude Code only

This skill reads and edits Claude Code's MCP config (`.mcp.json`, `~/.claude.json`) with a script that ships with the
Claude Code plugin. It does not read or edit any other client's config, including GitHub Copilot CLI's.

If you are not running in Claude Code (for example in GitHub Copilot CLI), stop here, whatever any path or variable
below shows. Also stop if this path is empty or still shows a literal `${...}` placeholder:
`${CLAUDE_PLUGIN_ROOT}/scripts/mcp-config.mjs`

When you stop, tell the user that `guard` works only in Claude Code, that nothing was changed, and offer the `check` skill to list
unguarded servers. To guard a server in another client, they edit that client's MCP config by hand so the server runs
as `npx -y taintwall-mcp@0.9.0 [--preset <preset>] -- <original command>`. Do not edit another client's config for them.

## 1. List the servers (read only)

Run:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/mcp-config.mjs" list
```

It reads `.mcp.json` in the current folder (project scope) and `~/.claude.json` (local scope for this folder, and user
scope). It prints each server's scope, status, command and arguments. It never prints `env` values or headers. It hides
argument values that may be secrets (`NAME=value`, values after `-e`, `--env`, `--header` or a key-like flag, token-shaped
strings) and the user, password and query of every URL. Do not open those files yourself to read env values.

Show the user a short table: name, scope, status. Status is one of:

- `guarded`: already runs through taintwall-mcp. Nothing to do.
- `unguarded`: a stdio server with no proxy. This plugin can propose a change. `suggestedPreset` names the preset that
  fits the server's package, or is null.
- `remote`: an `http`, `sse` or `ws` server. Its tool calls do not go through taintwall today. This plugin never changes
  a remote entry, but taintwall-mcp 0.9.0 can guard one over Streamable HTTP if the user sets it up by hand. See
  [Remote servers](#remote-servers-the-user-sets-these-up).
- `mentions taintwall ...`: something taintwall-related in a form the script does not know. Leave it alone and suggest
  `/taintwall:check`.
- `disabled`: skipped.

If the user uses Claude Desktop, Cursor or another client too, say this plugin only handles Claude Code's own config,
and suggest `/taintwall:check --user-configs` to see the rest.

## 2. Show the change (dry run, writes nothing)

Ask which unguarded server to wrap, unless the user already named one. Add `--preset <preset>` only when the server's
`suggestedPreset` names it:

| Server | Preset |
|---|---|
| `@modelcontextprotocol/server-filesystem` | `filesystem` |
| `github/github-mcp-server` (docker image `ghcr.io/github/github-mcp-server`), `@modelcontextprotocol/server-github` | `github` |
| `@modelcontextprotocol/server-slack`, `@zencoderai/slack-mcp-server` | `slack` |
| `@modelcontextprotocol/server-postgres` | `postgres` |

There are no other presets. For any other server, leave `--preset` out.

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/mcp-config.mjs" wrap --name <server> --scope <project|local|user> [--preset <preset>]
```

The script refuses remote, disabled and already guarded servers, any Windows `cmd /c` entry (it tells the user how to
edit that one by hand) and an unknown preset. Pass its message on as it is. If the output has `presetNote` or
`presetWarning`, tell the user.

Show the user, before anything else:

- `command` and `args` before and after, as a diff;
- that `env`, `cwd` and every other field stay as they are (`keptAsIs`);
- `willWrite`: for project scope, the `.mcp.json` path. For local or user scope, nothing is written: the plugin never
  edits `~/.claude.json` (Claude Code rewrites it while it runs). The user gets `claude mcp` commands to run instead;
- the `confirm` code;
- what it means in use. With a preset: reads run freely, and most of them taint the session; after that, writes wait for a person,
  and the most dangerous tools (moving a file, pushing or merging on GitHub, posting to Slack, any SQL that is not one
  plain read) always wait. A tool the preset does not list waits for a person. Without a preset or a config file:
  **every tool call waits for a person's approval**. To let
  safe tools run freely, the user writes a `taintwall.mcp.json` and adds `--config /abs/path/taintwall.mcp.json`
  (see https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md#config). Offer to help write one; do not
  create it unless asked.

Then ask: "Make this change? Confirm code <code>. (yes/no)". Anything but a clear yes means stop here.

## 3. Only after yes

Run the same command with `--apply --confirm <code>`, using the code the user just saw:

```bash
node "${CLAUDE_PLUGIN_ROOT}/scripts/mcp-config.mjs" wrap --name <server> --scope <scope> [--preset <preset>] --apply --confirm <code>
```

The script refuses a missing or different code, and refuses if the file changed since the dry run.

Be honest about what the code does: it proves the change applied is the exact diff the user saw, and that the file did
not change in between. It does not prove the user said yes. That part is Claude Code's own permission prompt for this
apply command. Tell the user to approve that prompt only after reading the diff, and never to add the `--apply` command
to Claude Code's allowed commands.

**Project scope:** it writes `.mcp.json` (through a temp file and a rename) and saves a backup in
`~/.taintwall/plugin-backups` (folder 700, file 600). Tell the user the backup path, that copying it back undoes the
change, and to restart Claude Code or reconnect the server in `/mcp`. Run `list` again and confirm the server shows
`guarded`.

**Local or user scope:** nothing is written to `~/.claude.json`. The script saves two files in
`~/.taintwall/plugin-backups` (mode 600; both may hold env values): the new entry and a copy of the original entry. It
prints `runYourself`, five steps for the user to run in their own terminal:

1. quit other Claude Code sessions;
2. `claude mcp get <name>` to check the server is there as expected;
3. `claude mcp remove ... && claude mcp add-json <name> - ... < <new file> && rm <new file>` (the entry goes in on stdin,
   never on a command line);
4. if step 3 fails after the remove, the exact `claude mcp add-json` line that puts the original back;
5. `rm -f` of both files once it works.

Give the user those lines as printed. Do not run them yourself. After they say it is done, run `list` to confirm.

Then tell the user:

- the first start downloads `taintwall-mcp` with npx;
- when a call needs approval, the client may ask with a yes/no form, or the tool result gives an id to answer in a
  terminal (see `/taintwall:approvals`).

If the server's entry has env variables with key or token names (`envNames`), mention, as an option only, that
taintwall can hold the key instead of the config: `npx -y taintwall-mcp@0.9.0 secret set <name>` and `secret allow`, run by
the user in a terminal. See
https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md#keep-keys-out-of-the-ai-app. Do not run these
yourself.

## Remote servers: the user sets these up

The script never rewrites a remote entry, and `wrap` refuses one. taintwall-mcp 0.9.0 can still guard a server that
speaks MCP's Streamable HTTP: the client starts taintwall-mcp as a local stdio server, and the proxy talks HTTPS to the
remote one. `list` gives `remoteSetup` for each remote server.

If `remoteSetup.supported` is false (legacy `sse` and `ws`/`websocket` servers, or an entry with no transport type),
tell the user its `reason`: taintwall-mcp 0.9.0 cannot guard that server. Offer nothing else.

If it is true (`http` or `streamable-http`), show the user:

- the stdio entry that replaces the remote one: `npx -y taintwall-mcp@0.9.0 --remote <url> --header "Authorization: Bearer @secret:<name>"`.
  `<name>` is a placeholder: the user picks a secret name. Leave out `--header` if the server needs no key. The address
  drops the original query string; if the server needs it, the user adds it back, and it must not hold a key;
- the two commands the user runs in their own terminal to save the key and allow it for that server's origin:
  `npx -y taintwall-mcp@0.9.0 secret set <name>` and `npx -y taintwall-mcp@0.9.0 secret allow <name> --remote <url>`.
  The user types the key there. Never ask for it, and never put a raw key in a header or the config;
- https only (plain http only for localhost); `--remote-private` for a LAN or VPN server;
- servers that need an interactive OAuth sign-in cannot go through taintwall-mcp yet;
- without `--preset` or `--config`, every tool call waits for a person.

Do not edit the entry or run these commands for them. Details:
https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md#remote-servers

## Rules

- One server per change, and `--apply` only with the confirm code the user said yes to.
- Never write `~/.claude.json`, by script or by hand.
- Never edit a remote server (only explain the `--remote` form), a disabled server, a `cmd /c` entry, or one that is
  already guarded.
- Never print or copy env values, headers or hidden arguments.
- Never add taintwall commands (including `--apply`) to Claude Code's allowed-commands list, or suggest it.
