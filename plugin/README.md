# taintwall plugin

Skills for [taintwall](https://github.com/avinashgaurav/taintwall)'s MCP proxy, `taintwall-mcp`. Works in Claude Code and
GitHub Copilot CLI.

| Skill | What it does | Claude Code | Copilot CLI |
|---|---|---|---|
| `check` | Runs `taintwall check` and lists tools that skip taintwall. Reports only. | Yes | Yes |
| `approvals` | Lists calls waiting for approval and gives you the command to answer in your terminal. | Yes | Yes |
| `about` | Explains what taintwall covers and what it does not. | Yes | Yes |
| `guard` | Puts one stdio MCP server in Claude Code's config behind `taintwall-mcp` (with the preset that fits: filesystem, github, slack or postgres), after you say yes. Explains how to guard a remote server by hand. | Yes | No (stops, changes nothing) |

Install (Claude Code):

```bash
claude plugin marketplace add avinashgaurav/taintwall-claude-plugin && claude plugin install taintwall@taintwall
```

Install (Copilot CLI):

```bash
copilot plugin marketplace add avinashgaurav/taintwall-claude-plugin && copilot plugin install taintwall@taintwall
```

Limits and details: see the [full README](https://github.com/avinashgaurav/taintwall-claude-plugin#readme).

MIT license.
