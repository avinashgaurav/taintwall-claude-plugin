// Run with: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (p) => JSON.parse(readFileSync(join(ROOT, p), "utf8"));

test("Copilot (Agent Plugins 1.0) manifest matches the Claude Code manifest", () => {
  const copilot = json("plugin/plugin.json");
  const claude = json("plugin/.claude-plugin/plugin.json");
  assert.equal(copilot.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  const allowed = ["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"];
  assert.deepEqual(Object.keys(copilot).filter((k) => !allowed.includes(k)), []);
  assert.equal(copilot.name, claude.name);
  assert.equal(copilot.version, claude.version);
  assert.equal(copilot.license, "MIT");
  assert.ok(!existsSync(join(ROOT, "plugin", ".mcp.json")), "Copilot ignores .mcp.json; use mcp.json");
});

test("every skill has a name matching its folder and a quoted description", () => {
  const dir = join(ROOT, "plugin", "skills");
  for (const name of readdirSync(dir)) {
    const text = readFileSync(join(dir, name, "SKILL.md"), "utf8");
    const front = text.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? "";
    assert.match(front, new RegExp(`^name: ${name}$`, "m"), `${name}: name`);
    assert.match(front, /^description: '[^\n]+'$/m, `${name}: description`);
  }
});

test("npx calls in skills and READMEs are pinned", () => {
  const files = ["README.md", "plugin/README.md", ...readdirSync(join(ROOT, "plugin", "skills")).map((n) => `plugin/skills/${n}/SKILL.md`)];
  for (const f of files) {
    for (const m of readFileSync(join(ROOT, f), "utf8").matchAll(/npx -y (?:-p )?(taintwall(?:-mcp)?\S*)/g)) {
      assert.match(m[1], /@\d+\.\d+\.\d+$/, `${f}: ${m[0]}`);
    }
  }
});

test("every taintwall pin matches the version guard writes", async () => {
  const { TW_MCP } = await import("../plugin/scripts/mcp-config.mjs");
  const want = TW_MCP.split("@")[1];
  const files = ["README.md", "plugin/README.md", ...readdirSync(join(ROOT, "plugin", "skills")).map((n) => `plugin/skills/${n}/SKILL.md`)];
  for (const f of files) {
    for (const m of readFileSync(join(ROOT, f), "utf8").matchAll(/taintwall(?:-mcp)?@(\d+\.\d+\.\d+)/g)) {
      assert.equal(m[1], want, `${f}: ${m[0]}`);
    }
  }
});

test("no em dashes in tracked files", () => {
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter((f) => f && !f.endsWith(".png") && existsSync(join(ROOT, f)));
  const bad = files.filter((f) => readFileSync(join(ROOT, f), "utf8").includes("\u2014"));
  assert.deepEqual(bad, []);
});

test("no history mentions of a taintwall version that a bump would rewrite", () => {
  const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
    .split("\n").filter((f) => /\.(md|mjs|json)$/.test(f) && !f.startsWith("scripts/") && existsSync(join(ROOT, f)));
  for (const f of files) {
    const text = readFileSync(join(ROOT, f), "utf8");
    assert.doesNotMatch(text, /\b(?:from|since|before|until|in|added in) taintwall(?:-mcp)? \d+\.\d+\.\d+/i, f);
  }
});

test("bump script reports the version guard writes", async () => {
  const { TW_MCP } = await import("../plugin/scripts/mcp-config.mjs");
  const out = execFileSync(process.execPath, [join(ROOT, "scripts/bump-taintwall.mjs"), "--current"], { encoding: "utf8" }).trim();
  assert.equal(out, TW_MCP.split("@")[1]);
});
