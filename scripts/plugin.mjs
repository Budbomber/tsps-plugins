import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync, rmSync, symlinkSync, watch } from "node:fs";
import { join, resolve } from "node:path";
import { prepare, readPlugins } from "./catalogues.mjs";

const [action, id] = process.argv.slice(2);
assert(["build", "check", "dev", "test"].includes(action));
assert(id || action === "check", "Specify a plugin ID");
const client = resolve(process.env.TSPS_CLIENT ?? join(process.env.TSPS_ROOT ?? "../tsps", "client"));
process.env.TSPS_ROOT = resolve(client, "..");
const stage = resolve("dist/client-source");
const run = (cmd, args, cwd = process.cwd()) => execFileSync(cmd, args, { cwd, stdio: "inherit" });
const script = (name, ...args) => run(process.execPath, [resolve("client-hub/scripts/" + name + ".mjs"), ...args], stage);
const node = (...args) => run(process.execPath, args);

function build() {
    const { clients, manifests, website } = readPlugins();
    const row = clients.plugins.find(p => p.id === id);
    assert(!id || row || manifests.has(id), "Unknown plugin " + id);
    if (!id || manifests.has(id)) {
        node("scripts/check-bundles.mjs");
        run(process.platform === "win32" ? "python" : "python3", ["scripts/package-plugin.py", id ?? "--catalogue"]);
        const folder = "plugins/" + id + "/server/test";
        if (action === "test" && existsSync(folder)) {
            const files = readdirSync(folder, { recursive: true }).filter(f => /\.test\.[cm]?js$/.test(f));
            if (files.length) node("--test", ...files.map(file => join(folder, file)));
            const ts = readdirSync(folder, { recursive: true }).filter(f => f.endsWith(".test.ts"));
            if (ts.length) {
                run(process.execPath, ["--import", "tsx", "--test", ...ts.map(f => resolve(folder, f))], client);
            }
        }
    }
    const previewAssets = action === "dev" && website.plugins.find(p => p.id === id)?.assets;
    if (id && !row && !previewAssets) return;
    if (previewAssets && existsSync("dist/cache")) cpSync("dist/cache", join(client, ".plugin-preview/cache"), { recursive: true });
    prepare("client");
    if (action === "check") return script("check");
    assert(existsSync(join(client, "node_modules")), "Set TSPS_CLIENT to a TSPS client with dependencies installed");
    // Preview and smoke tests need the full catalogue, including inter-plugin imports.
    const out = action === "dev" ? join(client, ".plugin-preview") : resolve("dist/client");
    if (action !== "dev") rmSync(out, { recursive: true, force: true });
    script("package", client, out);
    script("smoke", client, out);
    if (action === "dev") console.log("Refresh the development client with ?plugin-preview");
    if (action !== "test") return;
    const tests = join(stage, "plugins", row.directory, "tests");
    if (!existsSync(tests)) return;
    const files = readdirSync(tests).filter(f => f.endsWith(".test.ts"));
    if (!files.length) return;
    const copy = resolve("dist/test/client");
    rmSync(resolve("dist/test"), { recursive: true, force: true });
    cpSync(client, copy, { recursive: true, filter: file => !["node_modules", ".plugin-preview", "build", ".git"].includes(file.split(/[\\/]/).at(-1)) });
    symlinkSync(join(client, "node_modules"), join(copy, "node_modules"), "junction");
    const server = resolve(client, "../server");
    if (existsSync(server)) symlinkSync(server, "dist/test/server", "junction");
    script("stage", copy);
    cpSync("client-hub/scripts/register-assets.cjs", join(copy, "tests/register-css.cjs"));
    run(process.execPath, ["scripts/run-tests.mjs", ...files], copy);
}
build();
if (action === "dev") {
    console.log("Watching plugins/" + id + ". Server changes rebuild the ZIP for reinstallation.");
    let timer;
    watch(join("plugins", id), { recursive: true }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
            try { build(); } catch (error) { console.error(error.message); }
        }, 250);
    });
}
