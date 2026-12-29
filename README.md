# taintwall for Claude Code

A Claude Code plugin for [taintwall](https://github.com/avinashgaurav/taintwall). It helps you put your MCP servers
behind the `taintwall-mcp` proxy, see what is waiting for approval, and find tools that skip taintwall.

taintwall-mcp sits between Claude Code and a stdio MCP server. Once the session has read outside text (an email, a web
page, a file), write and send calls wait for a person to approve that exact call. Results are redacted before the
model sees them.

## Install

In Claude Code:

```text
/plugin marketplace add avinashgaurav/taintwall-claude-plugin
/plugin install taintwall@taintwall
```

Or from your shell:

```bash
claude plugin marketplace add avinashgaurav/taintwall-claude-plugin
claude plugin install taintwall@taintwall
```

Needs Node 20 or later (for `npx`).

## Commands

| Command | What it does | Changes anything? |
|---|---|---|
| `/taintwall:guard [server]` | Lists the MCP servers in `.mcp.json` and `~/.claude.json` with their status (guarded, unguarded, remote). For one stdio server, shows a diff that rewrites it to `npx -y taintwall-mcp [--preset filesystem] -- <original command>`. | Only after you say yes. Saves a backup first. |
| `/taintwall:approvals [id]` | Runs `taintwall-mcp pending` or `show <id>` and gives you the `approve` / `deny` command to run in your own terminal. | No. Claude never approves for you. |
| `/taintwall:check [path] [--user-configs]` | Runs `npx -y -p taintwall taintwall check` and summarizes the gaps. | No. It only reports. |

A fourth skill, `taintwall:about`, explains what taintwall covers and what it does not. Claude loads it when you ask.
`approvals` can also load on its own when a tool result says a call needs approval.

## Limits

- **stdio servers only.** Remote MCP servers (`http`, `sse`, `ws`) are not covered. `guard` lists them and leaves them alone.
- **Only calls that go through the proxy.** Claude Code's own tools (Bash, Edit, WebFetch) and servers you have not
  wrapped get no taintwall check.
- **Claude Code's config only.** `guard` edits `.mcp.json` and `~/.claude.json`. Use `check --user-configs` to see
  Claude Desktop, Cursor and other clients.
- **No preset or config means every call waits.** Only the `filesystem` preset exists. For other servers, write a
  `taintwall.mcp.json` ([how](https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md#config)).
- Windows entries that start with `cmd /c` are not detected as guarded.

## What this plugin does not do

- No hooks. Nothing is approved automatically.
- No telemetry. The only network use is `npx` fetching taintwall when you run a command.
- Never runs `taintwall-mcp approve` or `deny`. Those need a terminal so that a person sees the call.
- Never prints `env` values or headers from your config.

## Links

- taintwall: https://github.com/avinashgaurav/taintwall
- MCP proxy docs: https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md
- taintwall check: https://github.com/avinashgaurav/taintwall/blob/main/docs/check.md

## License

MIT
