// revo-flow, hook portable Agent Plugins 1.1 (SessionStart).
// Lit { cwd } sur stdin, repère les commandes de vérification du projet
// et rend { "additional_context": "..." } sur stdout. Ne fait jamais échouer
// la session : en cas de doute, il ne rend rien (sortie vide, code 0).
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PM_BY_LOCK = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lockb", "bun"],
  ["bun.lock", "bun"],
];

const SCRIPT_NAMES = ["lint", "typecheck", "type-check", "check", "test"];

// Projets sans package.json : un fichier témoin, des commandes fixes.
const MARKERS = [
  ["pubspec.yaml", ["flutter analyze", "flutter test"]],
  ["Cargo.toml", ["cargo clippy", "cargo test"]],
  ["go.mod", ["go vet ./...", "go test ./..."]],
  ["deno.json", ["deno lint", "deno check .", "deno test"]],
  ["deno.jsonc", ["deno lint", "deno check .", "deno test"]],
];

export function packageManager(has) {
  const hit = PM_BY_LOCK.find(([lock]) => has(lock));
  return hit ? hit[1] : "npm";
}

export function npmCommands(pkg, pm) {
  const scripts = (pkg && typeof pkg.scripts === "object" && pkg.scripts) || {};
  return SCRIPT_NAMES.filter((name) => typeof scripts[name] === "string").map(
    (name) => (pm === "npm" && name !== "test" ? `npm run ${name}` : `${pm} ${name}`),
  );
}

export function markerCommands(has) {
  const hit = MARKERS.find(([file]) => has(file));
  return hit ? hit[1] : [];
}

export function detect(has, readPkg) {
  if (has("package.json")) return npmCommands(readPkg(), packageManager(has));
  return markerCommands(has);
}

export function buildContext(commands) {
  if (commands.length === 0) return null;
  return [
    "revo-flow: before you say a task is done, run this project's checks and fix what fails:",
    ...commands.map((c) => `- ${c}`),
    "Report the real output. Never say it passes without running it.",
  ].join("\n");
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

export function run(input) {
  const cwd = input && typeof input.cwd === "string" ? input.cwd : null;
  if (!cwd) return "";
  const has = (f) => existsSync(join(cwd, f));
  const context = buildContext(detect(has, () => readJson(join(cwd, "package.json"))));
  return context ? JSON.stringify({ additional_context: context }) : "";
}

function main() {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => (raw += chunk));
  process.stdin.on("end", () => {
    let out = "";
    try {
      out = run(JSON.parse(raw));
    } catch {
      out = "";
    }
    if (out) process.stdout.write(out);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
