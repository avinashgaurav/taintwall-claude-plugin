---
name: check
description: 'Run taintwall check to find MCP servers and agent tools that do not go through taintwall, and summarize the gaps. Use when the user asks which tools or MCP servers are unguarded.'
argument-hint: "[path] [--user-configs] [--all-projects] [--lenient]"
disable-model-invocation: true
---

# taintwall check

`taintwall check` reads a folder and lists tools that seem to skip taintwall: MCP servers in client configs that do not
run `taintwall-mcp`, remote MCP servers, and tool definitions in JS or TS files with no taintwall adapter. It only
reports. It changes nothing.

Arguments from the user: $ARGUMENTS

If that line still shows a placeholder that starts with a dollar sign instead of real text (a client may not fill it
in), take the arguments from the user's message instead, and never pass the placeholder on to a command.

## Run it

Tell the user it runs `npx`, which downloads the `taintwall` package the first time. Then run:

```bash
npx -y -p taintwall@0.9.0 taintwall check --json [options]
```

Build `[options]` yourself from what the user asked for. Never paste the user's text into the shell. Only these are
allowed, each in single quotes:

- one folder path (default: the current folder), for example `'./services/api'`. It must be a plain path: no `;`,
  `|`, `&`, `$`, backticks, quotes, newlines or a leading `-`;
- `'--user-configs'`: also read the user's own configs (Claude Desktop, `~/.claude.json`, `~/.claude/settings.json`,
  Cursor, Gemini, Codex, VS Code, and GitHub Copilot CLI's `~/.copilot/mcp-config.json`, or
  `$COPILOT_HOME/mcp-config.json` when `COPILOT_HOME` is set);
- `'--all-projects'`: with `--user-configs`, every project in `~/.claude.json`;
- `'--lenient'`: trust adapter calls in other files.

If the user asks for anything else, do not run it: say which options exist. Do not add options the user did not ask
for.

**GitHub Copilot CLI.** In a folder, taintwall 0.9.0 reads `.mcp.json` and `.github/mcp.json`, including Copilot's
bare form (each top-level key a server). Copilot's user config (`~/.copilot/mcp-config.json`) is read only with
`--user-configs`. If the user runs Copilot CLI and did not ask for `--user-configs`, say that their user-level Copilot
servers were not checked and that adding `--user-configs` covers them.

## Summarize

Exit codes: 0 no gaps found, 1 gaps found, 2 usage error, 3 scan incomplete. Exit 3 wins over 1: say the scan was
incomplete and list the reasons from `incomplete`. Never call an incomplete scan clean.

Give a short summary:

- the number of gaps, then one line per gap: file and line, kind, name, and its `fix`;
- remote MCP servers: taintwall-mcp 0.9.0 can guard one with `--remote <url>` (the gap's `fix` shows the form; keys only
  as `--header "Authorization: Bearer @secret:<name>"`, saved by the user with `taintwall-mcp secret set` and
  `secret allow <name> --remote <url>`). Legacy `sse` or `ws` servers and servers that need an interactive OAuth
  sign-in cannot be covered yet; the
  user can accept it with a reason in `taintwall-check.json` (see https://github.com/avinashgaurav/taintwall/blob/main/docs/check.md#accepting-an-mcp-server).
  In Claude Code, `/taintwall:guard` explains the `--remote` form but does not rewrite remote entries;
- stdio servers in Claude Code's config: in Claude Code, offer `/taintwall:guard` to wrap them. In other clients,
  `guard` is not available: say the user can wrap a server by hand so it runs as
  `npx -y taintwall-mcp@0.9.0 [--preset filesystem|github|slack|postgres] -- <original command>`, with a preset only
  for the server it is made for;
- what was covered, accepted and ignored, as counts.

Never say "no gaps" in a way that suggests a config was covered that this run did not read (for example Copilot's
user config without `--user-configs`).

Always add: this is a heuristic. "No gaps found" does not prove every tool is guarded. It can miss tools and it can
flag guarded ones.

The JSON has `root`, the absolute path checked. Do not paste the raw JSON anywhere public.
