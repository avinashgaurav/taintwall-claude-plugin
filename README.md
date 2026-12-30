# taintwall for Claude Code

A Claude Code plugin for [taintwall](https://github.com/avinashgaurav/taintwall). It helps you put your MCP servers
behind the `taintwall-mcp` proxy, see what is waiting for approval, and find tools that skip taintwall.

taintwall-mcp sits between Claude Code and an MCP server: a local stdio server or a remote one
over Streamable HTTP. Once the session has read outside text (an email, a web page, a file), write and send calls wait
for a person to approve that exact call. Results are redacted before the model sees them.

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

Or in one step (Claude Code v2.1.275 or later in a session, v2.1.292 or later in the shell):

```text
/plugin install taintwall --marketplace avinashgaurav/taintwall-claude-plugin
```

Needs Node 20 or later (for `npx`).

## Install in GitHub Copilot CLI

The same `plugin/` folder is also a Copilot CLI plugin (Agent Plugins 1.0 manifest at `plugin/plugin.json`). From your
shell:

```bash
copilot plugin marketplace add avinashgaurav/taintwall-claude-plugin
copilot plugin install taintwall@taintwall
```

Tested with Copilot CLI 1.0.129: it installs 4 skills. What works there:

| Skill | In Copilot CLI |
|---|---|
| `check` | Works. Runs `taintwall check` and summarizes the gaps. |
| `approvals` | Works. Lists pending approvals and gives you the `approve` / `deny` command for your terminal. |
| `about` | Works. Explains what taintwall covers. |
| `guard` | Claude Code only. It edits Claude Code's config, not Copilot's, so in Copilot it stops and changes nothing. To guard a server in Copilot, edit its MCP config by hand so the server runs as `npx -y taintwall-mcp@0.8.0 [--preset <preset>] -- <original command>`. |

Invoke a skill with `/check`, `/approvals` or `/about`. If another plugin has a skill with the same name, use
`/taintwall/check` and so on. If arguments typed after the command do not reach the skill, put them (a path,
`--user-configs`, an approval id) in your message; the skills fall back to that.

**`check` reads Copilot's MCP configs.** taintwall 0.8.0 reads a project's `.mcp.json` and `.github/mcp.json`, and with
`--user-configs` also `~/.copilot/mcp-config.json` (or `$COPILOT_HOME/mcp-config.json`). Without `--user-configs`,
your user-level Copilot servers are not scanned.

**Guard a server in Copilot by hand.** Put the original command after `--`. For example, in
`~/.copilot/mcp-config.json`:

```json
{
  "mcpServers": {
    "notes": {
      "type": "local",
      "command": "npx",
      "args": ["-y", "taintwall-mcp@0.8.0", "--preset", "filesystem", "--",
               "npx", "-y", "@modelcontextprotocol/server-filesystem", "/Users/you/notes"],
      "tools": ["*"]
    }
  }
}
```

Use a preset only for the server it is made for: `filesystem` (`@modelcontextprotocol/server-filesystem`), `github`
(`github/github-mcp-server`, `@modelcontextprotocol/server-github`), `slack` (`@modelcontextprotocol/server-slack`,
`@zencoderai/slack-mcp-server`) or `postgres` (`@modelcontextprotocol/server-postgres`). For any other server, leave it
out and every call waits for approval, or add `--config /abs/path/taintwall.mcp.json`
([how](https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md#config)). Then `/approvals` shows what
is waiting.

The plugin ships no `mcp.json`. taintwall-mcp needs a target server, and the useful default (the guarded filesystem
server) needs your project folder as an argument. Copilot's plugin `mcp.json` only fills in the plugin's own folders
(`${PLUGIN_ROOT}`, `${PLUGIN_DATA}`), not your workspace, so there is no honest default to ship.

## Commands

| Command | What it does | Changes anything? |
|---|---|---|
| `/taintwall:guard [server]` | Lists the MCP servers in `.mcp.json` and `~/.claude.json` with their status (guarded, unguarded, remote). For one stdio server, shows a diff that rewrites it to `npx -y taintwall-mcp@0.8.0 [--preset <preset>] -- <original command>`, with a confirm code and the preset that fits the server. For a remote server, explains the `--remote` form for you to set up; it never rewrites one. | Project `.mcp.json`: only after you say yes, with a backup in `~/.taintwall/plugin-backups`. `~/.claude.json`: never written; you get `claude mcp` commands to run yourself, plus a copy of the original entry and the command to restore it. |
| `/taintwall:approvals [id]` | Runs `taintwall-mcp pending` or `show <id>` (npx may download taintwall) and gives you the `approve` / `deny` command to run in your own terminal. | No. Claude never approves for you. |
| `/taintwall:check [path] [--user-configs]` | Runs `npx -y -p taintwall@0.8.0 taintwall check` and summarizes the gaps. | No. It only reports. |

About the confirm code: it proves the change written is the exact diff you saw and that the file did not change in
between. Your yes itself is Claude Code's permission prompt for the apply command. Read the diff before you approve that
prompt, and do not add the apply command to Claude Code's allowed commands.

The files in `~/.taintwall/plugin-backups` may hold env values from your config. Delete them once the change works.

A fourth skill, `taintwall:about`, explains what taintwall covers and what it does not. Claude loads it when you ask.
`approvals` can also load on its own when a tool result says a call needs approval.

## Limits

- **Remote servers: by hand.** taintwall-mcp 0.8.0 guards a remote server with
  `--remote <https url>`, with any key only as `--header "Authorization: Bearer @secret:<name>"` (you save it with
  `taintwall-mcp secret set` and `secret allow <name> --remote <url>`). `guard` shows that form but never rewrites a
  remote entry. Only Streamable HTTP (`http`) servers work: legacy `sse` and `ws` servers, and servers that need an
  interactive OAuth sign-in, can't be guarded yet
  ([details](https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md#remote-servers)).
- **Only calls that go through the proxy.** Claude Code's own tools (Bash, Edit, WebFetch) and servers you have not
  wrapped get no taintwall-mcp check. taintwall's separate Claude Code hook, `taintwall hook claude-code`, covers
  Claude Code's own tools; you paste its settings.json snippet yourself, and this plugin does not install it
  ([how](https://github.com/avinashgaurav/taintwall/blob/main/docs/claude-code-hook.md)).
- **Claude Code's config only.** `guard` reads `.mcp.json` and `~/.claude.json`, and writes only `.mcp.json`. Use
  `check --user-configs` to see Claude Desktop, Cursor and other clients.
- **Approvals.** If your client supports MCP elicitation, taintwall-mcp asks in the client with a yes or no form.
  Otherwise, or when an argument is too long for the form, you answer in a terminal.
- **No preset or config means every call waits.** The presets are `filesystem`, `github`, `slack` and `postgres`. For
  other servers, write a `taintwall.mcp.json` ([how](https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md#config)).
- **Approvals on your phone** are optional: start the proxy with `--approver telegram`
  ([setup](https://github.com/avinashgaurav/taintwall/blob/main/docs/approvals.md#approve-from-your-phone-telegram)).
- **Pinned versions.** The skills run `taintwall@0.8.0`, and `guard` writes `taintwall-mcp@0.8.0` into your config, so
  nothing changes under you when a new taintwall ships. The cost: you get taintwall fixes only when you update the
  plugin and wrap again, or edit the version in your config yourself.
  A daily job in this repo opens a pull request when a new taintwall is on npm; a person reads and merges it.
- **Windows `cmd /c` entries** are detected as guarded when they run taintwall-mcp, but `guard` does not rewrite them.
  It tells you how to edit one by hand.

## What this plugin does not do

- No hooks (it does not install taintwall's Claude Code hook). Nothing is approved automatically.
- No telemetry. The only network use is `npx` fetching taintwall when you run a command.
- Never runs `taintwall-mcp approve` or `deny`. Those need a terminal so that a person sees the call.
- Hides `env` values, headers, URL logins and secret-looking arguments when it prints your config. Hiding is pattern-based, so check the output before sharing it.

## Development

```bash
npm test
claude plugin validate ./plugin && claude plugin validate .
```

## Links

- taintwall: https://github.com/avinashgaurav/taintwall
- MCP proxy docs: https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md
- taintwall check: https://github.com/avinashgaurav/taintwall/blob/main/docs/check.md

## License

MIT
