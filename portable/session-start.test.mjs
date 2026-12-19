// Tests du hook portable : node --test portable/session-start.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { packageManager, npmCommands, markerCommands, detect, buildContext, run } from "./session-start.mjs";

const SCRIPT = fileURLToPath(new URL("./session-start.mjs", import.meta.url));
const only = (...files) => (f) => files.includes(f);

test("gestionnaire de paquets lu sur le fichier de verrou", () => {
  assert.equal(packageManager(only("pnpm-lock.yaml")), "pnpm");
  assert.equal(packageManager(only("bun.lock")), "bun");
  assert.equal(packageManager(only()), "npm");
});

test("scripts npm : seulement ceux qui existent, dans l'ordre lint, types, tests", () => {
  const pkg = { scripts: { test: "vitest", lint: "eslint .", build: "tsc" } };
  assert.deepEqual(npmCommands(pkg, "npm"), ["npm run lint", "npm test"]);
  assert.deepEqual(npmCommands(pkg, "pnpm"), ["pnpm lint", "pnpm test"]);
  assert.deepEqual(npmCommands({}, "npm"), []);
  assert.deepEqual(npmCommands(null, "npm"), []);
});

test("projets reconnus par leur fichier témoin", () => {
  assert.deepEqual(markerCommands(only("pubspec.yaml")), ["flutter analyze", "flutter test"]);
  assert.deepEqual(markerCommands(only("go.mod")), ["go vet ./...", "go test ./..."]);
  assert.deepEqual(markerCommands(only()), []);
});

test("package.json prime sur les fichiers témoins", () => {
  const cmds = detect(only("package.json", "Cargo.toml"), () => ({ scripts: { test: "jest" } }));
  assert.deepEqual(cmds, ["npm test"]);
});

test("aucune commande : aucun contexte", () => {
  assert.equal(buildContext([]), null);
  assert.match(buildContext(["cargo test"]), /- cargo test/);
});

test("entrée sans cwd : sortie vide", () => {
  assert.equal(run({}), "");
  assert.equal(run(null), "");
});

function exec(stdin) {
  return spawnSync(process.execPath, [SCRIPT], { input: stdin, encoding: "utf8" });
}

test("processus : rend un seul objet additional_context, code 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "revo-portable-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { lint: "x", test: "y" } }));
  writeFileSync(join(dir, "yarn.lock"), "");
  const r = exec(JSON.stringify({ hook_event_name: "SessionStart", session_id: "s", cwd: dir }));
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(Object.keys(out), ["additional_context"]);
  assert.match(out.additional_context, /- yarn lint\n- yarn test/);
});

test("processus : entrée illisible ou projet inconnu, rien sur stdout et code 0", () => {
  for (const input of ["pas du json", JSON.stringify({ cwd: mkdtempSync(join(tmpdir(), "revo-vide-")) })]) {
    const r = exec(input);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  }
});

test("plugin.json portable et .claude-plugin/plugin.json ont la même version", () => {
  const read = (p) => JSON.parse(readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8"));
  assert.equal(read("../plugin.json").version, read("../.claude-plugin/plugin.json").version);
});
