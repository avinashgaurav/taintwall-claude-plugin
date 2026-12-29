---
name: about
description: 'Explains what taintwall and taintwall-mcp protect against in an AI client such as Claude Code or GitHub Copilot CLI, and what they do not cover. Use when the user asks what taintwall does, whether a server is protected, or why a tool call is waiting for approval.'
---

# What taintwall does, and its limits

taintwall-mcp is a proxy that sits between your AI client (Claude Code, GitHub Copilot CLI or another) and one MCP server that runs over stdio:

```
AI client  <->  taintwall-mcp  <->  MCP server
```

## When it helps

- **After outside text is read, risky calls wait.** Once the session has read text someone else wrote (an email, a web
  page, a file, a ticket) through that server, write and send tools need a person's approval before they run. The
  model can still be fooled by hidden instructions. It just cannot act alone.
- **Approval is for that exact call.** It is bound to the tool name and its arguments, works once, and is signed with a
  local key. If one argument changes, it is a new request. If the client supports MCP elicitation, the user answers in
  a yes or no form in the client; otherwise in a terminal with `taintwall-mcp approve <id>`.
- **Results are redacted.** Before a result goes back to the model, taintwall hides secrets (API keys, tokens, private
  keys), card numbers, Aadhaar, PAN, UPI IDs and one-time codes.
- **Keys can stay out of the config.** `taintwall-mcp secret` holds an API key and gives it only to a server command
  the user allowed.

Which tools count as read, write or critical comes from `--preset filesystem` or a `taintwall.mcp.json` config. With
neither, every tool call waits for approval.

## Limits

- **stdio servers only.** Remote MCP servers (`http`, `sse`, `ws`) are not covered.
- **Only calls through the proxy.** The client's own built-in tools (shell, file edits, web fetch), other MCP servers,
  and any server not wrapped run with no taintwall check. Run the taintwall `check` skill to find gaps.
- **Taint is per server.** If the agent reads through one server and sends through another, each proxy sees only its
  own side.
- **Resource reads and prompts are not gated.** They taint the session and are redacted, but they always run.
- **Not a wall against programs running as you.** Any process running as your user, including a shell tool, can read
  `~/.taintwall/key` and approve a call. Use a separate user account for that boundary.
- **Redaction catches known patterns** and exact copies of held keys, not every encoding.

Full docs: https://github.com/avinashgaurav/taintwall/blob/main/docs/mcp-proxy.md
