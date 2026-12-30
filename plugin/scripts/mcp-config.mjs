#!/usr/bin/env node
// Lists the MCP servers in Claude Code's config files and puts one stdio server behind taintwall-mcp. Remote servers
// are listed with the `--remote` form to set up by hand; this script never rewrites them.
//
//   node mcp-config.mjs list [--project <dir>]
//   node mcp-config.mjs wrap --name <server> --scope project|local|user [--project <dir>] [--preset filesystem|github|slack|postgres]
//   node mcp-config.mjs wrap ... --apply --confirm <code>
//
// wrap without --apply only prints the change and a confirm code. --apply needs that exact code, so nothing is written
// unless the person saw this exact change. Only the project's .mcp.json is ever written. For a server in
// ~/.claude.json (local or user scope) it prints `claude mcp` commands for the person to run; it never writes that file.
// It never prints env values or headers, and it hides argument values that may be secrets. No network, no dependencies.
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SECRETISH = /(key|token|secret|pass|pwd|auth|credential|cookie|session|bearer|private|signature|dsn)/i;
const ENV_FLAGS = new Set(["-e", "--env", "--env-var", "--environment", "-E", "--set-env"]);
const HEADER_FLAGS = new Set(["-H", "--header", "--headers"]);
const TOKEN_SHAPE = /^(sk|pk|rk|ghp|gho|ghs|ghu|github_pat|glpat|xox[abpr]|AKIA|ASIA|AIza|eyJ|ya29|npm_)[-_.A-Za-z0-9]{6,}/;

class UserError extends Error {}

/** A URL with its user and password, query and fragment removed. Text that is not a URL comes back as it is. */
export function cleanUrls(text) {
  return String(text)
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]*@/gi, "$1[hidden]@")
    .replace(/([a-z][a-z0-9+.-]*:\/\/[^\s?#]*)[?#]\S*/gi, "$1?[hidden]");
}

/** Argument list with values that may be secrets replaced by [hidden]. */
export function mask(args) {
  const out = [];
  let hideNext = false;
  let prev = "";
  for (const raw of args.map(String)) {
    const a = cleanUrls(raw);
    const p = prev;
    prev = raw;
    if (hideNext) {
      hideNext = false;
      // After -e or --env: NAME=value keeps the name. After a secret-like flag: the whole value goes.
      const eq = a.indexOf("=");
      out.push(ENV_FLAGS.has(p) && eq > 0 ? `${a.slice(0, eq)}=[hidden]` : "[hidden]");
      continue;
    }
    if (ENV_FLAGS.has(a) || HEADER_FLAGS.has(a)) { out.push(a); hideNext = true; continue; }
    const eq = a.indexOf("=");
    if (eq > 0) {
      const name = a.slice(0, eq);
      // --env=NAME=value, NAME=value (env style), or any secret-like name: hide the value.
      if (ENV_FLAGS.has(name) || HEADER_FLAGS.has(name)) { out.push(`${name}=[hidden]`); continue; }
      // --anything="Authorization: Bearer x": a header-like value behind any flag.
      if (/^[\w-]+\s*:\s*\S/.test(a.slice(eq + 1)) && SECRETISH.test(a.slice(eq + 1).split(":")[0])) { out.push(`${name}=[hidden]`); continue; }
      if (SECRETISH.test(name) || /^[A-Z_][A-Z0-9_]*$/.test(name)) { out.push(`${name}=[hidden]`); continue; }
      // Any flag whose value looks like a credential scheme ("Bearer x", "Basic x", "token x").
      if (/^(bearer|basic|token|digest)\s+\S/i.test(a.slice(eq + 1))) { out.push(`${name}=[hidden]`); continue; }
    }
    if (a.startsWith("-") && eq < 0 && SECRETISH.test(a)) { out.push(a); hideNext = true; continue; }
    if (/^[\w-]+\s*:\s*\S/.test(a) && SECRETISH.test(a.split(":")[0])) { out.push(`${a.split(":")[0]}: [hidden]`); continue; }
    if (TOKEN_SHAPE.test(a) || /^[A-Za-z0-9_\-+/=]{32,}$/.test(a)) { out.push("[hidden]"); continue; }
    out.push(a);
  }
  return out;
}

/** taintwall-mcp release that wrap pins. Bump with each plugin release after testing it. */
export const TW_MCP = "taintwall-mcp@0.7.0";

/** Built-in presets of taintwall-mcp 0.7.0. */
export const PRESETS = ["filesystem", "github", "slack", "postgres"];

// Server npm package -> preset. Versions are ignored.
const NPM_PRESETS = [
  [/^@modelcontextprotocol\/server-filesystem(@[^/]*)?$/, "filesystem"],
  [/^@modelcontextprotocol\/server-github(@[^/]*)?$/, "github"],
  [/^@modelcontextprotocol\/server-slack(@[^/]*)?$/, "slack"],
  [/^@zencoderai\/slack-mcp-server(@[^/]*)?$/, "slack"],
  [/^@modelcontextprotocol\/server-postgres(@[^/]*)?$/, "postgres"],
];
// Docker image (tag or digest ignored), or a binary of that name -> preset.
const IMAGE_PRESETS = [[/^(ghcr\.io\/)?github\/github-mcp-server(:[\w.-]+)?(@sha256:[a-f0-9]+)?$/, "github"]];
const BINARY_PRESETS = [[/^github-mcp-server$/, "github"]];

const NPX_BOOL = new Set(["-y", "--yes", "-q", "--quiet", "--no-install", "--prefer-offline", "--prefer-online", "--silent"]);
const DOCKER_VALUE = new Set(["-e", "--env", "--env-file", "-v", "--volume", "--mount", "--name", "--network", "--net",
  "-p", "--publish", "-w", "--workdir", "-u", "--user", "--entrypoint", "--platform", "-l", "--label", "--label-file",
  "--add-host", "--pull", "--cpus", "-m", "--memory", "--memory-swap", "--hostname", "-h", "--dns", "--cap-add",
  "--cap-drop", "--device", "--gpus", "--restart", "--runtime", "--security-opt", "--tmpfs", "--ulimit", "--log-driver",
  "--log-opt", "--cidfile", "--ipc", "--pid", "--userns", "--uts", "--stop-signal", "--stop-timeout", "--shm-size",
  "--expose", "--link", "--group-add", "--cgroupns", "--cgroup-parent", "--isolation", "--ip", "--ip6", "-a", "--attach",
  "-c", "--cpu-shares", "--cpuset-cpus"]);

const match = (table, v) => table.find(([re]) => re.test(v))?.[1] ?? null;

/** The package an npx-style runner starts (plus any -p packages), or null when the line is not one it can read. */
function runnerPackages(args) {
  const pkgs = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (NPX_BOOL.has(a)) continue;
    if (a === "-p" || a === "--package") { pkgs.push(args[++i] ?? ""); continue; }
    if (a.startsWith("--package=")) { pkgs.push(a.slice(10)); continue; }
    if (a === "--") { if (args[i + 1] !== undefined) pkgs.push(args[i + 1]); return pkgs; }
    if (a.startsWith("-")) return null;
    pkgs.push(a);
    return pkgs;
  }
  return pkgs;
}

/** The image `docker run` (or podman) starts, or null. */
function dockerImage(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--") return args[i + 1] ?? null;
    if (a.startsWith("-")) { if (!a.includes("=") && DOCKER_VALUE.has(a)) i++; continue; }
    return a;
  }
  return null;
}

/** The preset that fits a stdio server entry, from the package or image it actually runs, or null. */
export function suggestPreset(s) {
  const u = unwrapCmd(s.command, Array.isArray(s.args) ? s.args.map(String) : []);
  const cmd = basename(String(u.command ?? "")).replace(/\.(cmd|exe)$/i, "").toLowerCase();
  const args = u.args;
  let pkgs = null;
  if (cmd === "npx" || cmd === "bunx") pkgs = runnerPackages(args);
  else if (cmd === "npm" && (args[0] === "exec" || args[0] === "x")) pkgs = runnerPackages(args.slice(1));
  else if ((cmd === "pnpm" || cmd === "yarn") && args[0] === "dlx") pkgs = runnerPackages(args.slice(1));
  else if ((cmd === "docker" || cmd === "podman") && args[0] === "run") {
    const image = dockerImage(args.slice(1));
    return image ? match(IMAGE_PRESETS, image) : null;
  } else return match(BINARY_PRESETS, cmd);
  for (const p of pkgs ?? []) { const m = match(NPM_PRESETS, p); if (m) return m; }
  return null;
}

const PKG_TW = /^taintwall(-mcp)?(@[\w.^~<>=*-]+)?$/;
const BIN_TW = /^taintwall-mcp(@[\w.^~<>=*-]+)?$/;

/** The command line with a leading `cmd /c` (or `cmd.exe /C`, `/k`) taken off, and whether there was one. */
export function unwrapCmd(command, args) {
  const c = basename(String(command ?? "")).toLowerCase();
  if ((c === "cmd" || c === "cmd.exe") && args.length >= 2 && /^\/[ck]$/i.test(args[0])) {
    return { windows: true, command: args[1], args: args.slice(2) };
  }
  return { windows: c === "cmd" || c === "cmd.exe", command, args };
}

// taintwall-mcp's own options (src/mcp/bin.ts parseArgs): these take a value, which may start with "-".
const TW_VALUE = ["--config", "--preset", "--dir", "--approver", "--secret-dir", "--secret-store", "--env-secret",
  "--remote", "--header", "--remote-timeout", "--remote-allow"];
const TW_BOOL = new Set(["--remote-private", "--quiet", "-q", "--json", "--help", "-h"]);

/** taintwall-mcp's arguments read the way taintwall-mcp reads them, or null when a value is missing. */
export function parseProxyArgs(argv) {
  const p = { remote: undefined, positional: [], command: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { p.command = argv.slice(i + 1); break; }
    const flag = TW_VALUE.find((f) => a === f || a.startsWith(`${f}=`));
    if (flag) {
      let v;
      if (a.includes("=")) v = a.slice(a.indexOf("=") + 1);
      else { if (i + 1 >= argv.length) return null; v = argv[++i]; }
      if (flag === "--remote") p.remote = v;
      continue;
    }
    if (!TW_BOOL.has(a)) p.positional.push(a);
  }
  return p;
}

/** An address taintwall-mcp accepts for --remote: https, or http on localhost, 127.x or [::1], with no login. */
export function acceptedRemote(url) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.username || u.password) return false;
  if (u.protocol === "https:") return true;
  return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(u.hostname));
}

/** True when these taintwall-mcp arguments put a server behind the proxy: a command after "--", or an accepted --remote. */
function proxyGuards(argv) {
  const p = parseProxyArgs(argv);
  if (!p || p.positional.length > 0) return false;
  if (p.command) return p.command.length > 0 && p.remote === undefined;
  return p.remote !== undefined && acceptedRemote(p.remote);
}

/** True when the entry runs taintwall-mcp (in any npx form, bare, or through cmd /c) guarding a server: a command
 *  after "--", or (taintwall-mcp 0.7.0) `--remote <https url>`. Any version is accepted. */
export function isGuarded(s) {
  const u = unwrapCmd(s.command, Array.isArray(s.args) ? s.args.map(String) : []);
  const cmd = basename(String(u.command ?? "")).replace(/\.(cmd|exe)$/i, "");
  const args = u.args;
  if (BIN_TW.test(cmd)) return proxyGuards(args);
  if (cmd !== "npx") return false;
  const pkgs = [];
  let i = 0;
  let bin = null;
  for (; i < args.length; i++) {
    const a = args[i];
    if (a === "-y" || a === "--yes" || a === "-q" || a === "--quiet") continue;
    if (a === "-p" || a === "--package") { pkgs.push(args[++i] ?? ""); continue; }
    if (a.startsWith("--package=")) { pkgs.push(a.slice(10)); continue; }
    if (a.startsWith("-")) return false;
    bin = a;
    break;
  }
  if (!bin) return false;
  const rest = args.slice(i + 1);
  if (pkgs.length === 0) return BIN_TW.test(bin) && proxyGuards(rest);
  return bin === "taintwall-mcp" && pkgs.every((p) => PKG_TW.test(p)) && proxyGuards(rest);
}

function mentionsTaintwall(s) {
  return /taintwall/i.test([s.command, ...(Array.isArray(s.args) ? s.args : [])].map(String).join(" "));
}

const REMOTE_TYPES = { http: "http", "streamable-http": "http", streamablehttp: "http", sse: "sse", ws: "ws", websocket: "ws" };

function isRemote(s) {
  return typeof s.url === "string" || String(s.type ?? "").toLowerCase() in REMOTE_TYPES;
}

/** http (Streamable HTTP), sse, ws, or unknown when the entry does not say. */
function remoteKind(s) {
  const t = REMOTE_TYPES[String(s.type ?? "").toLowerCase()];
  if (t) return t;
  return /^wss?:\/\//i.test(String(s.url ?? "")) ? "ws" : "unknown";
}

/** How to put a remote server behind taintwall-mcp 0.7.0 by hand. Nothing here is run or written by this script. */
export function remoteSetup(s) {
  const kind = remoteKind(s);
  if (kind === "sse" || kind === "ws") {
    return { supported: false, reason: `taintwall-mcp 0.7.0 guards Streamable HTTP servers only. Legacy ${kind === "sse" ? "HTTP+SSE" : "WebSocket"} servers are not supported, so this one cannot go through it yet` };
  }
  if (kind === "unknown") {
    return { supported: false, reason: "the entry does not say its transport. The --remote form fits only a Streamable HTTP server (type http); check the server's docs first" };
  }
  let url = "<its https url>";
  let hadQuery = false;
  try {
    const u = new URL(String(s.url));
    url = `${u.origin}${u.pathname}`;
    hadQuery = u.search.length > 1;
  } catch { /* placeholder */ }
  const args = ["-y", TW_MCP, "--remote", url, "--header", "Authorization: Bearer @secret:<name>"];
  return {
    supported: true,
    entry: { type: "stdio", command: "npx", args },
    secretCommands: [`npx -y ${TW_MCP} secret set <name>`, `npx -y ${TW_MCP} secret allow <name> --remote ${url}`],
    notes: [
      "Set this up yourself: this plugin does not rewrite remote entries.",
      "Pick a secret name for <name>, run the two secret commands in your own terminal, and type the key there. Never put the key itself in the config.",
      ...(hadQuery ? ["The address above drops the original query string. If the server needs it, add it back yourself; it must not hold a key (taintwall-mcp refuses one there)."] : []),
      "Leave out --header if the server needs no key. A server that needs an interactive OAuth sign-in cannot go through taintwall-mcp yet.",
      "https only (plain http only for localhost). Add --remote-private for a server on your LAN or VPN.",
      "Without --preset or --config /abs/path/taintwall.mcp.json, every tool call waits for a person.",
    ],
  };
}

export function status(s) {
  if (s.disabled === true) return "disabled";
  if (isRemote(s)) {
    return remoteSetup(s).supported
      ? "remote (not guarded: taintwall-mcp 0.7.0 can guard it with --remote; set that up by hand, see remoteSetup)"
      : "remote (not guarded, and taintwall-mcp 0.7.0 cannot guard it: see remoteSetup.reason)";
  }
  if (!s.command) return "unknown (no command)";
  if (isGuarded(s)) return "guarded";
  if (mentionsTaintwall(s)) return "mentions taintwall but not in a form this plugin knows (check it by hand)";
  return "unguarded";
}

function indentOf(text) {
  const m = /\n([ \t]+)"/.exec(text);
  return m ? m[1] : 2;
}

/** Every config source Claude Code reads MCP servers from, for one project folder. */
function sources(project) {
  const user = join(homedir(), ".claude.json");
  return [
    { scope: "project", file: join(project, ".mcp.json"), pick: (o) => o?.mcpServers },
    { scope: "local", file: user, pick: (o) => o?.projects?.[project]?.mcpServers },
    { scope: "user", file: user, pick: (o) => o?.mcpServers },
  ];
}

function readJson(file) {
  let text;
  try { text = readFileSync(file, "utf8"); } catch (e) { throw new UserError(`cannot read ${file}: ${e.code ?? e.message}`); }
  try { return { text, obj: JSON.parse(text) }; } catch {
    throw new UserError(`${file} is not plain JSON (comments or trailing commas?). Fix it by hand first. Nothing was changed`);
  }
}

function list(project) {
  const rows = [];
  for (const src of sources(project)) {
    if (!existsSync(src.file)) continue;
    const servers = src.pick(readJson(src.file).obj) ?? {};
    for (const [name, s] of Object.entries(servers)) {
      rows.push({
        scope: src.scope,
        file: src.file,
        name,
        status: status(s),
        ...(isRemote(s)
          ? { url: cleanUrls(String(s.url ?? "")), ...(s.disabled === true ? {} : { remoteSetup: remoteSetup(s) }) }
          : { command: cleanUrls(String(s.command ?? "")), args: mask(Array.isArray(s.args) ? s.args : []), suggestedPreset: suggestPreset(s) }),
        envNames: Object.keys(s.env ?? {}),
      });
    }
  }
  return { project, servers: rows };
}

function confirmCode(file, before, after) {
  return createHash("sha256").update(JSON.stringify([file, before, after])).digest("hex").slice(0, 12);
}

/** Writes through a temp file and a rename, keeping the file's mode. */
function atomicWrite(file, text) {
  const tmp = join(dirname(file), `.${basename(file)}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`);
  writeFileSync(tmp, text, { mode: statSync(file).mode & 0o777 });
  renameSync(tmp, file);
}

/** A folder that survives a reboot, only you can open: ~/.taintwall/plugin-backups (0700). */
function backupDir() {
  const top = join(homedir(), ".taintwall");
  if (!existsSync(top)) mkdirSync(top, { mode: 0o700 });
  const d = join(top, "plugin-backups");
  mkdirSync(d, { recursive: true, mode: 0o700 });
  chmodSync(d, 0o700);
  return d;
}

const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`);

function wrap(o, project) {
  if (!o.name) throw new UserError("give --name <server>");
  const src = sources(project).find((x) => x.scope === o.scope);
  if (!src) throw new UserError("give --scope project, local or user");
  if (o.preset !== undefined && !PRESETS.includes(o.preset)) throw new UserError(`unknown preset ${JSON.stringify(o.preset)}. The presets are ${PRESETS.join(", ")}`);
  if (!existsSync(src.file)) throw new UserError(`${src.file} does not exist`);

  const { text, obj } = readJson(src.file);
  const s = src.pick(obj)?.[o.name];
  if (!s) throw new UserError(`no server named ${JSON.stringify(o.name)} in ${o.scope} scope (${src.file})`);
  if (s.disabled === true) throw new UserError(`${o.name} is disabled. Nothing to do`);
  if (isRemote(s)) {
    const r = remoteSetup(s);
    if (!r.supported) throw new UserError(`${o.name} is a remote server. This plugin does not rewrite remote entries. Nothing was changed. Also, ${r.reason}`);
    throw new UserError([
      `${o.name} is a remote server. This plugin does not rewrite remote entries. Nothing was changed.`,
      `taintwall-mcp 0.7.0 can guard it if you set it up yourself. Replace the entry with a stdio entry that runs:`,
      `  npx ${r.entry.args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}`,
      `and save the key in your own terminal (pick a secret name for <name>):`,
      ...r.secretCommands.map((c) => `  ${c}`),
      ...r.notes.slice(2),
    ].join("\n"));
  }

  if (!s.command) throw new UserError(`${o.name} has no command`);
  if (isGuarded(s)) throw new UserError(`${o.name} already runs through taintwall-mcp`);
  if (mentionsTaintwall(s)) throw new UserError(`${o.name} already mentions taintwall in its command. Check it by hand (or run taintwall check) instead of wrapping it again`);
  if (unwrapCmd(s.command, Array.isArray(s.args) ? s.args.map(String) : []).windows) {
    throw new UserError(`${o.name} runs through Windows cmd. This plugin does not rewrite cmd entries. Edit it by hand: keep "cmd /c" and put "npx -y ${TW_MCP} --" right after it`);
  }

  const oldArgs = Array.isArray(s.args) ? s.args.map(String) : [];
  const newArgs = ["-y", TW_MCP, ...(o.preset ? ["--preset", o.preset] : []), "--", String(s.command), ...oldArgs];
  const next = { ...s, command: "npx", args: newArgs };
  const code = confirmCode(src.file, s, next);
  const writable = src.scope === "project";
  const suggested = suggestPreset(s);
  const report = {
    file: src.file,
    scope: o.scope,
    name: o.name,
    preset: o.preset ?? null,
    suggestedPreset: suggested,
    ...(suggested && o.preset !== suggested ? { presetNote: `this server looks like the ${suggested} server: --preset ${suggested} fits it` } : {}),
    ...(o.preset && suggested !== o.preset ? { presetWarning: `--preset ${o.preset} is made for another server, as far as this script can tell from the command. Its tool levels may not fit this one` } : {}),
    before: { command: cleanUrls(String(s.command)), args: mask(oldArgs) },
    after: { command: "npx", args: mask(newArgs) },
    keptAsIs: Object.keys(s).filter((k) => k !== "command" && k !== "args"),
    confirm: code,
    willWrite: writable ? src.file : "nothing: ~/.claude.json is never written. You get claude mcp commands to run yourself",
  };
  if (!o.apply) return { ...report, applied: false };
  if (o.confirm !== code) throw new UserError("--apply needs --confirm with the code from the dry run of this exact change. Run wrap without --apply and show the change first. Nothing was written");

  if (!writable) {
    // Never write ~/.claude.json: Claude Code rewrites it while it runs. Hand the person the commands instead. The new
    // entry (it may hold env values) goes to a private temp file and reaches claude on stdin, never on a command line.
    const dir = backupDir();
    const stamp = `${o.name.replace(/[^\w.-]/g, "_")}-${Date.now()}`;
    const f = join(dir, `${stamp}-new.json`);
    const orig = join(dir, `${stamp}-original.json`);
    writeFileSync(f, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    writeFileSync(orig, `${JSON.stringify(s)}\n`, { mode: 0o600 });
    const cd = o.scope === "local" ? `cd ${shq(project)} && ` : "";
    const n = shq(o.name);
    return {
      ...report,
      applied: false,
      runYourself: [
        "1. Quit other Claude Code sessions.",
        `2. Check the server is there as expected: ${cd}claude mcp get ${n}`,
        `3. Swap it: ${cd}claude mcp remove ${n} -s ${o.scope} && claude mcp add-json ${n} - -s ${o.scope} < ${shq(f)} && rm ${shq(f)}`,
        `4. If step 3 fails after the remove, put the original back: ${cd}claude mcp add-json ${n} - -s ${o.scope} < ${shq(orig)}`,
        `5. When it works, delete both files (they may hold env values): rm -f ${shq(f)} ${shq(orig)}`,
      ],
      entryFile: f,
      originalFile: orig,
    };
  }

  // Read again right before writing, so a change made since the dry run is not lost.
  const fresh = readJson(src.file);
  const target = src.pick(fresh.obj)?.[o.name];
  if (!target || confirmCode(src.file, target, { ...target, command: "npx", args: newArgs }) !== code) {
    throw new UserError("the file changed since the dry run. Nothing was written. Run wrap again");
  }
  target.command = "npx";
  target.args = newArgs;
  const backup = join(backupDir(), `mcp.json-${Date.now()}`);
  writeFileSync(backup, fresh.text, { mode: 0o600 });
  atomicWrite(src.file, `${JSON.stringify(fresh.obj, null, indentOf(text))}${text.endsWith("\n") ? "\n" : ""}`);
  return { ...report, applied: true, backup };
}

function parse(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") o.apply = true;
    else if (["--name", "--scope", "--project", "--preset", "--confirm"].includes(a)) {
      const v = argv[++i];
      if (v === undefined) throw new UserError(`${a} needs a value`);
      o[a.slice(2)] = v;
    } else o._.push(a);
  }
  return o;
}

export function main(argv) {
  const o = parse(argv);
  const project = resolve(o.project ?? process.cwd());
  if (o._[0] === "list") return list(project);
  if (o._[0] === "wrap") return wrap(o, project);
  throw new UserError("usage: list [--project dir] | wrap --name <server> --scope project|local|user [--project dir] [--preset filesystem|github|slack|postgres] [--apply --confirm <code>]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.stdout.write(`${JSON.stringify(main(process.argv.slice(2)), null, 2)}\n`);
  } catch (e) {
    process.stderr.write(`mcp-config: ${e instanceof UserError ? e.message : `unexpected error: ${e.message}`}\n`);
    process.exit(2);
  }
}
