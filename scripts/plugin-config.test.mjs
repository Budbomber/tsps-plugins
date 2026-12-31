import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const parser = fileURLToPath(new URL("./plugin-config.cjs", import.meta.url));
const inspect = input => spawnSync(process.execPath, [parser, "-", "NPCs"], { input, encoding: "utf8", timeout: 5000 });

for (const [name, source] of [
  ["an exported constant", 'const plugin = { category: "Items", register() {} }; module.exports = plugin;'],
  ["a direct assignment", 'module.exports = { register() {} }; module.exports.category = "Items";'],
  ["a default export", 'module.exports = { default: { category: "Items", register() {} } };'],
]) test("rejects a conflicting category in " + name, () => {
  const result = inspect(source);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Exported category must match/);
});

test("a matching category preserves the exported plugin's static settings", () => {
  const result = inspect(`
    const option = { type: "boolean", default: true };
    const config = { "Demo:on": option };
    const plugin = { config, register() {} };
    module.exports = plugin;
    module.exports.category = "NPCs";
  `);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { "Demo:on": { type: "boolean", default: true } });
});

test("a cyclic export reference has no static settings", () => {
  const result = inspect("const a = b, b = a; module.exports = a;");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout), null);
});
