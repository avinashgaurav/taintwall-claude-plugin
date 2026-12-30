#!/usr/bin/env node
// Moves every taintwall pin in this repo to a new release and bumps the plugin's patch version.
//
//   node scripts/bump-taintwall.mjs <version>          change the files
//   node scripts/bump-taintwall.mjs --current          print the version the plugin pins now
//
// It replaces "taintwall@OLD", "taintwall-mcp@OLD", "taintwall OLD" and "taintwall-mcp OLD", where OLD is the
// version in TW_MCP. Prose that names an older release for history should not use either form.
// Run the tests after it, and read the diff: a new release may add presets or flags the skills should mention.
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SEMVER = /^\d+\.\d+\.\d+$/;

const configText = readFileSync(join(ROOT, "plugin/scripts/mcp-config.mjs"), "utf8");
const current = configText.match(/export const TW_MCP = "taintwall-mcp@(\d+\.\d+\.\d+)";/)?.[1];
if (!current) {
  console.error("Could not find TW_MCP in plugin/scripts/mcp-config.mjs");
  process.exit(1);
}

const arg = process.argv[2];
if (arg === "--current") {
  console.log(current);
  process.exit(0);
}
if (!arg || !SEMVER.test(arg)) {
  console.error("Usage: node scripts/bump-taintwall.mjs <version> | --current");
  process.exit(1);
}
const next = arg;
const newer = (a, b) => {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};
if (!newer(next, current)) {
  console.error(`${next} is not newer than the pinned ${current}; nothing to do.`);
  process.exit(1);
}

const esc = current.replace(/\./g, "\\.");
// "taintwall@0.7.0", "taintwall-mcp@0.7.0", "taintwall 0.7.0", "taintwall-mcp 0.7.0", not followed by more version text.
const pin = new RegExp(`\\b(taintwall(?:-mcp)?)([@ ])${esc}(?![\\d.]*\\d)`, "g");

const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter((f) => /\.(md|mjs|json)$/.test(f) && f !== "package.json" && !f.startsWith("scripts/"));

let total = 0;
for (const f of files) {
  const path = join(ROOT, f);
  const before = readFileSync(path, "utf8");
  let n = 0;
  const after = before.replace(pin, (_m, name, sep) => {
    n++;
    return `${name}${sep}${next}`;
  });
  if (n) {
    writeFileSync(path, after);
    console.log(`${f}: ${n}`);
    total += n;
  }
}

// Plugin patch version, kept the same in both manifests.
const manifests = ["plugin/.claude-plugin/plugin.json", "plugin/plugin.json"];
const versions = manifests.map((f) => JSON.parse(readFileSync(join(ROOT, f), "utf8")).version);
if (versions[0] !== versions[1]) {
  console.error(`Plugin manifests disagree: ${manifests[0]} ${versions[0]}, ${manifests[1]} ${versions[1]}`);
  process.exit(1);
}
const pluginVersion = versions[0];
const [ma, mi, pa] = pluginVersion.split(".").map(Number);
const nextPlugin = `${ma}.${mi}.${pa + 1}`;
for (const f of manifests) {
  const path = join(ROOT, f);
  const text = readFileSync(path, "utf8");
  const updated = text.replace(`"version": "${pluginVersion}"`, `"version": "${nextPlugin}"`);
  if (updated === text) {
    console.error(`Could not find "version": "${pluginVersion}" in ${f}`);
    process.exit(1);
  }
  writeFileSync(path, updated);
}

console.log(`Replaced ${total} pins: taintwall ${current} -> ${next}. Plugin ${pluginVersion} -> ${nextPlugin}.`);
