#!/usr/bin/env node
// Lists the MCP servers in Claude Code's config files and puts one stdio server behind taintwall-mcp.
//
//   node mcp-config.mjs list [--project <dir>]
//   node mcp-config.mjs wrap --name <server> --scope project|local|user [--project <dir>] [--preset filesystem] [--apply]
//
// Without --apply, wrap only prints the change. With --apply it saves a backup next to the file, then writes the one
// entry. It never prints env values or headers, and it hides argument values that look like keys or tokens.
// No network, no dependencies.
import { copyFileSync, existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, basename } from "node:path";

const SECRETISH = /(key|token|secret|pass|pwd|auth|credential|cookie|session|bearer)/i;

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") o.apply = true;
    else if (a === "--name" || a === "--scope" || a === "--project" || a === "--preset") {
      const v = argv[++i];
      if (v === undefined) fail(`${a} needs a value`);
      o[a.slice(2)] = v;
    } else o._.push(a);
  }
  return o;
}

function fail(msg) {
  process.stderr.write(`mcp-config: ${msg}\n`);
  process.exit(2);
}

/** Argument list with values that look like secrets replaced by [hidden]. */
function mask(args) {
  const out = [];
  let hideNext = false;
  for (const a of args.map(String)) {
    if (hideNext) { out.push("[hidden]"); hideNext = false; continue; }
    const eq = a.indexOf("=");
    if (a.startsWith("-") && eq > 0 && SECRETISH.test(a.slice(0, eq))) { out.push(`${a.slice(0, eq)}=[hidden]`); continue; }
    if (a.startsWith("-") && eq < 0 && SECRETISH.test(a)) { out.push(a); hideNext = true; continue; }
    if (/^(sk|pk|ghp|gho|ghs|xox[abp]|AKIA|eyJ)[-_A-Za-z0-9]{8,}/.test(a)) { out.push("[hidden]"); continue; }
    out.push(a);
  }
  return out;
}

function isRemote(s) {
  return typeof s.url === "string" || ["http", "sse", "ws", "streamable-http"].includes(String(s.type ?? "").toLowerCase());
}

/** True when the entry already runs taintwall-mcp with "--" and a server command after it. */
function isGuarded(s) {
  const cmd = basename(String(s.command ?? "")).replace(/\.(cmd|exe)$/i, "");
  const args = Array.isArray(s.args) ? s.args.map(String) : [];
  const dd = args.indexOf("--");
  if (cmd === "taintwall-mcp") return dd >= 0 && dd < args.length - 1;
  if (cmd !== "npx") return false;
  const pkg = /^taintwall-mcp(@[\w.^~<>=-]+)?$/;
  const lib = /^taintwall(@[\w.^~<>=-]+)?$/;
  const head = args.slice(0, dd < 0 ? args.length : dd).filter((a) => a !== "-y" && a !== "--yes");
  const ok = (head.length >= 1 && pkg.test(head[0])) || (head.length >= 3 && head[0] === "-p" && lib.test(head[1]) && head[2] === "taintwall-mcp");
  return ok && dd >= 0 && dd < args.length - 1;
}

function status(s) {
  if (s.disabled === true) return "disabled";
  if (isRemote(s)) return "remote (not covered: taintwall-mcp only runs stdio servers)";
  if (!s.command) return "unknown (no command)";
  return isGuarded(s) ? "guarded" : "unguarded";
}

function indentOf(text) {
  const m = /\n([ \t]+)"/.exec(text);
  return m ? m[1] : 2;
}

/** Every config source Claude Code reads MCP servers from, for one project folder. */
function sources(project) {
  const user = join(homedir(), ".claude.json");
  return [
    { scope: "project", file: join(project, ".mcp.json"), pick: (o) => o.mcpServers },
    { scope: "local", file: user, pick: (o) => o.projects?.[project]?.mcpServers },
    { scope: "user", file: user, pick: (o) => o.mcpServers },
  ];
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch (e) { fail(`cannot read ${file}: ${e.message}`); }
}

function list(project) {
  const rows = [];
  for (const src of sources(project)) {
    if (!existsSync(src.file)) continue;
    const servers = src.pick(readJson(src.file)) ?? {};
    for (const [name, s] of Object.entries(servers)) {
      rows.push({
        scope: src.scope,
        file: src.file,
        name,
        status: status(s),
        ...(isRemote(s) ? { url: String(s.url ?? "").replace(/[?#].*$/, "") } : { command: s.command ?? null, args: mask(Array.isArray(s.args) ? s.args : []) }),
        envNames: Object.keys(s.env ?? {}),
      });
    }
  }
  process.stdout.write(`${JSON.stringify({ project, servers: rows }, null, 2)}\n`);
}

function wrap(o, project) {
  if (!o.name) fail("give --name <server>");
  const src = sources(project).find((x) => x.scope === o.scope);
  if (!src) fail("give --scope project, local or user");
  if (o.preset !== undefined && o.preset !== "filesystem") fail("the only preset is filesystem");
  if (!existsSync(src.file)) fail(`${src.file} does not exist`);

  const text = readFileSync(src.file, "utf8");
  const obj = JSON.parse(text);
  const servers = src.pick(obj);
  const s = servers?.[o.name];
  if (!s) fail(`no server named ${JSON.stringify(o.name)} in ${o.scope} scope (${src.file})`);
  if (isRemote(s)) fail(`${o.name} is a remote server. taintwall-mcp only runs stdio servers, so it cannot be put behind the proxy`);
  if (!s.command) fail(`${o.name} has no command`);
  if (isGuarded(s)) fail(`${o.name} already runs through taintwall-mcp`);

  const oldArgs = Array.isArray(s.args) ? s.args.map(String) : [];
  const newArgs = ["-y", "taintwall-mcp", ...(o.preset ? ["--preset", o.preset] : []), "--", String(s.command), ...oldArgs];
  const before = { command: s.command, args: mask(oldArgs) };
  const after = { command: "npx", args: mask(newArgs) };
  const unchanged = Object.keys(s).filter((k) => k !== "command" && k !== "args");

  process.stdout.write(`${JSON.stringify({ file: src.file, scope: o.scope, name: o.name, before, after, keptAsIs: unchanged, applied: !!o.apply }, null, 2)}\n`);
  if (!o.apply) return;

  // Read again right before writing, so a change made since the first read is not lost.
  const fresh = JSON.parse(readFileSync(src.file, "utf8"));
  const target = src.pick(fresh)?.[o.name];
  if (!target || JSON.stringify(target) !== JSON.stringify(s)) fail("the file changed while this ran. Nothing was written. Run it again");
  target.command = "npx";
  target.args = newArgs;
  const backup = `${src.file}.taintwall-backup-${Date.now()}`;
  copyFileSync(src.file, backup);
  chmodSync(backup, 0o600);
  writeFileSync(src.file, `${JSON.stringify(fresh, null, indentOf(text))}${text.endsWith("\n") ? "\n" : ""}`);
  process.stdout.write(`Written. Backup: ${backup}\n`);
}

const o = parse(process.argv.slice(2));
const project = resolve(o.project ?? process.cwd());
if (o._[0] === "list") list(project);
else if (o._[0] === "wrap") wrap(o, project);
else fail("usage: list [--project dir] | wrap --name <server> --scope project|local|user [--project dir] [--preset filesystem] [--apply]");
