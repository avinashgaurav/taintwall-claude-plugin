// Run with: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mask, cleanUrls, isGuarded, status, suggestPreset, remoteSetup } from "../plugin/scripts/mcp-config.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "plugin", "scripts", "mcp-config.mjs");
const leaks = (out, ...secrets) => secrets.filter((s) => JSON.stringify(out).includes(s));

test("mask hides env-style and flag secrets", () => {
  const out = mask(["-e", "GITHUB_PERSONAL_ACCESS_TOKEN=ghp_abcdef123456", "--env", "FOO=bar1", "--env=X=y2",
    "API_KEY=k3", "--api-key", "k4", "--token=k5", "-H", "Authorization: Bearer k6", "x-api-key: k7", "--password", "hunter2",
    "--header=Authorization: Bearer k8", "--headers=X-Api-Key: k9", "--extra=Cookie: k10"]);
  assert.deepEqual(leaks(out, "ghp_abcdef123456", "bar1", "y2", "k3", "k4", "k5", "k6", "k7", "hunter2", "k8", "k9", "k10"), []);
  assert.ok(out.includes("GITHUB_PERSONAL_ACCESS_TOKEN=[hidden]"));
});

test("mask hides userinfo and query in URLs", () => {
  const out = mask(["postgresql://admin:hunter2@db/prod", "https://u:tok123@host/x", "https://h/p?api_key=q1", "--url=https://a:b9@h"]);
  assert.deepEqual(leaks(out, "hunter2", "tok123", "q1", "b9", "admin"), []);
  assert.equal(cleanUrls("https://example.com/mcp"), "https://example.com/mcp");
});

test("mask hides token-shaped values and keeps ordinary args", () => {
  const out = mask(["sk-ant-abcdefgh1234", "AKIAABCDEFGHIJKLMNOP", "-y", "@modelcontextprotocol/server-filesystem", "/Users/me/notes"]);
  assert.deepEqual(out.slice(2), ["-y", "@modelcontextprotocol/server-filesystem", "/Users/me/notes"]);
  assert.deepEqual(leaks(out, "sk-ant", "AKIA"), []);
});

test("isGuarded knows every proxy form", () => {
  const g = (command, args) => isGuarded({ command, args });
  assert.ok(g("npx", ["-y", "taintwall-mcp", "--", "x"]));
  assert.ok(g("npx", ["-y", "taintwall-mcp@0.5.3", "--preset", "filesystem", "--", "x"]));
  assert.ok(g("npx", ["-y", "-p", "taintwall", "taintwall-mcp", "--", "x"]));
  assert.ok(g("npx", ["--package=taintwall@0.5.3", "taintwall-mcp", "--", "x"]));
  assert.ok(g("npx", ["--yes", "--package", "taintwall", "taintwall-mcp", "--", "x"]));
  assert.ok(g("taintwall-mcp", ["--", "x"]));
  assert.ok(g("cmd", ["/c", "npx", "-y", "taintwall-mcp", "--", "x"]));
  assert.ok(g("cmd.exe", ["/C", "taintwall-mcp", "--", "x"]));
  assert.ok(!g("npx", ["-y", "taintwall-mcp"]), "no server after --");
  assert.ok(!g("npx", ["-y", "-p", "evil", "taintwall-mcp", "--", "x"]), "other package");
  assert.ok(!g("npx", ["-y", "evil-taintwall-mcp", "--", "x"]));
  assert.ok(!g("npx", ["-y", "@modelcontextprotocol/server-filesystem"]));
  assert.match(status({ command: "sh", args: ["-c", "taintwall-mcp -- x"] }), /mentions taintwall/);
  assert.ok(g("npx", ["-y", "taintwall-mcp@0.7.0", "--remote", "https://h/mcp", "--header", "Authorization: Bearer @secret:x"]), "remote form");
  assert.ok(g("npx", ["-y", "taintwall-mcp@9.9.9", "--preset", "github", "--", "x"]), "any version");
  assert.ok(!g("npx", ["-y", "taintwall-mcp", "--remote"]), "--remote with no url");
});

test("suggestPreset matches the server package", () => {
  const p = (command, args = []) => suggestPreset({ command, args });
  assert.equal(p("npx", ["-y", "@modelcontextprotocol/server-filesystem@2.6.0", "/x"]), "filesystem");
  assert.equal(p("npx", ["-y", "@modelcontextprotocol/server-github"]), "github");
  assert.equal(p("docker", ["run", "-i", "--rm", "-e", "GITHUB_PERSONAL_ACCESS_TOKEN", "ghcr.io/github/github-mcp-server"]), "github");
  assert.equal(p("docker", ["run", "-i", "ghcr.io/github/github-mcp-server:v2.4.2"]), "github");
  assert.equal(p("npx", ["-y", "@modelcontextprotocol/server-slack"]), "slack");
  assert.equal(p("npx", ["-y", "@zencoderai/slack-mcp-server@0.0.1"]), "slack");
  assert.equal(p("npx", ["-y", "@modelcontextprotocol/server-postgres", "postgresql://u@h/db"]), "postgres");
  assert.equal(p("npx", ["-y", "evil-server-github"]), null);
  assert.equal(p("node", ["server.js"]), null);
});

test("remoteSetup gives the --remote form with a placeholder secret and no login or query", () => {
  const r = remoteSetup({ type: "http", url: "https://u:p@mcp.example.com/mcp?key=abc" });
  assert.deepEqual(r.entry.args, ["-y", "taintwall-mcp@0.7.0", "--remote", "https://mcp.example.com/mcp", "--header", "Authorization: Bearer @secret:<name>"]);
  assert.equal(r.secretCommands[1], "npx -y taintwall-mcp@0.7.0 secret allow <name> --remote https://mcp.example.com/mcp");
  assert.deepEqual(leaks(r, "u:p", "abc"), []);
  assert.match(status({ type: "http", url: "https://h/mcp" }), /remote \(not guarded/);
});

function setup(mcp, claude) {
  const root = mkdtempSync(join(process.env.TEST_SCRATCH ?? tmpdir(), "tw-plugin-"));
  const home = join(root, "home");
  const proj = join(root, "proj");
  mkdirSync(home); mkdirSync(proj);
  if (mcp !== undefined) writeFileSync(join(proj, ".mcp.json"), typeof mcp === "string" ? mcp : JSON.stringify(mcp, null, 2) + "\n");
  if (claude !== undefined) writeFileSync(join(home, ".claude.json"), JSON.stringify(claude, null, 2) + "\n");
  const run = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args, "--project", proj], { env: { ...process.env, HOME: home, TMPDIR: join(root, "tmp") }, encoding: "utf8" });
    return { code: r.status, out: r.stdout, err: r.stderr, json: r.status === 0 ? JSON.parse(r.stdout) : null };
  };
  mkdirSync(join(root, "tmp"));
  return { home, proj, run };
}

const FS = { command: "npx", args: ["-y", "@modelcontextprotocol/server-filesystem", "/tmp/notes"], env: { X_TOKEN: "supersecretvalue" } };

test("wrap refuses --apply without the matching confirm code", () => {
  const t = setup({ mcpServers: { fs: FS } });
  const before = readFileSync(join(t.proj, ".mcp.json"), "utf8");
  assert.equal(t.run("wrap", "--name", "fs", "--scope", "project", "--apply").code, 2);
  assert.equal(t.run("wrap", "--name", "fs", "--scope", "project", "--apply", "--confirm", "000000000000").code, 2);
  assert.equal(readFileSync(join(t.proj, ".mcp.json"), "utf8"), before);
});

test("wrap writes .mcp.json after the confirm code, keeps env, backs up outside the repo", () => {
  const t = setup({ mcpServers: { fs: FS } });
  const dry = t.run("wrap", "--name", "fs", "--scope", "project", "--preset", "filesystem");
  assert.equal(dry.code, 0);
  assert.equal(dry.json.applied, false);
  assert.ok(!dry.out.includes("supersecretvalue"));
  const done = t.run("wrap", "--name", "fs", "--scope", "project", "--preset", "filesystem", "--apply", "--confirm", dry.json.confirm);
  assert.equal(done.code, 0, done.err);
  const written = JSON.parse(readFileSync(join(t.proj, ".mcp.json"), "utf8")).mcpServers.fs;
  assert.deepEqual(written.args.slice(0, 5), ["-y", "taintwall-mcp@0.7.0", "--preset", "filesystem", "--"]);
  assert.equal(written.env.X_TOKEN, "supersecretvalue");
  assert.ok(done.json.backup.startsWith(join(t.home, ".taintwall", "plugin-backups")) && existsSync(done.json.backup));
  assert.equal(t.run("wrap", "--name", "fs", "--scope", "project").code, 2, "no double wrap");
});

test("wrap accepts every 0.7.0 preset, refuses others, and suggests the fitting one", () => {
  const GH = { command: "docker", args: ["run", "-i", "--rm", "ghcr.io/github/github-mcp-server"] };
  const t = setup({ mcpServers: { gh: GH, fs: FS } });
  for (const preset of ["filesystem", "github", "slack", "postgres"]) {
    assert.equal(t.run("wrap", "--name", "gh", "--scope", "project", "--preset", preset).code, 0, preset);
  }
  const bad = t.run("wrap", "--name", "gh", "--scope", "project", "--preset", "email");
  assert.equal(bad.code, 2); assert.match(bad.err, /filesystem, github, slack, postgres/);
  const none = t.run("wrap", "--name", "gh", "--scope", "project");
  assert.equal(none.json.suggestedPreset, "github"); assert.match(none.json.presetNote, /--preset github/);
  const ok = t.run("wrap", "--name", "gh", "--scope", "project", "--preset", "github");
  assert.equal(ok.json.presetNote, undefined); assert.equal(ok.json.presetWarning, undefined);
  assert.deepEqual(ok.json.after.args.slice(0, 5), ["-y", "taintwall-mcp@0.7.0", "--preset", "github", "--"]);
  assert.match(t.run("wrap", "--name", "fs", "--scope", "project", "--preset", "slack").json.presetWarning, /another server/);
  const l = t.run("list").json.servers;
  assert.equal(l.find((x) => x.name === "gh").suggestedPreset, "github");
  assert.equal(l.find((x) => x.name === "fs").suggestedPreset, "filesystem");
});

test("wrap never writes ~/.claude.json; prints claude mcp commands instead", () => {
  const claude = { numStartups: 1, mcpServers: { gh: { type: "stdio", command: "npx", args: ["-y", "srv"], env: { GITHUB_TOKEN: "ghp_secretsecret1" } } } };
  const t = setup(undefined, claude);
  const before = readFileSync(join(t.home, ".claude.json"), "utf8");
  const dry = t.run("wrap", "--name", "gh", "--scope", "user");
  const done = t.run("wrap", "--name", "gh", "--scope", "user", "--apply", "--confirm", dry.json.confirm);
  assert.equal(done.code, 0, done.err);
  assert.equal(readFileSync(join(t.home, ".claude.json"), "utf8"), before);
  assert.match(done.json.runYourself[2], /claude mcp remove gh -s user && claude mcp add-json gh - -s user < \S+ && rm /);
  assert.match(done.json.runYourself[3], /claude mcp add-json gh - -s user < \S+-original\.json/);
  assert.equal(JSON.parse(readFileSync(done.json.originalFile, "utf8")).args[1], "srv");
  assert.ok(done.json.entryFile.startsWith(join(t.home, ".taintwall", "plugin-backups")));
  assert.ok(!done.out.includes("ghp_secretsecret1"));
  assert.equal(JSON.parse(readFileSync(done.json.entryFile, "utf8")).args[1], "taintwall-mcp@0.7.0");
});

test("wrap refuses cmd /c, remote and malformed JSON cleanly", () => {
  const t = setup({ mcpServers: { win: { command: "cmd", args: ["/c", "npx", "-y", "srv"] }, r: { type: "http", url: "https://u:p@h/mcp" } } });
  const w = t.run("wrap", "--name", "win", "--scope", "project");
  assert.equal(w.code, 2); assert.match(w.err, /Windows cmd/);
  const before = readFileSync(join(t.proj, ".mcp.json"), "utf8");
  const r = t.run("wrap", "--name", "r", "--scope", "project");
  assert.equal(r.code, 2);
  assert.match(r.err, /does not rewrite remote entries/);
  assert.match(r.err, /--remote https:\/\/h\/mcp/);
  assert.match(r.err, /@secret:<name>/);
  assert.match(r.err, /secret allow <name> --remote/);
  assert.ok(!r.err.includes("u:p"));
  assert.equal(readFileSync(join(t.proj, ".mcp.json"), "utf8"), before);
  const l = t.run("list");
  assert.ok(!l.out.includes("u:p@"));
  assert.equal(l.json.servers.find((x) => x.name === "r").remoteSetup.entry.args[3], "https://h/mcp");
  const bad = setup('{ "mcpServers": { "a": { "command": "x", }, } // c\n}');
  for (const r of [bad.run("list"), bad.run("wrap", "--name", "a", "--scope", "project")]) {
    assert.equal(r.code, 2); assert.match(r.err, /not plain JSON/); assert.doesNotMatch(r.err, /unexpected error|at /);
  }
});
