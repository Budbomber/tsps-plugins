import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { catalogues, readPlugins, writeIndexes } from "./catalogues.mjs";

const rl = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (label, fallback) => (await rl.question(label + " [" + fallback + "] ")).trim() || fallback;
try {
    const id = process.argv[2] ?? await ask("Plugin ID", "");
    assert.match(id, /^[a-z][a-z0-9-]{0,63}$/);
    const dir = join("plugins", id);
    assert(!existsSync(dir), "Already exists: " + id);
    const type = process.argv[3] ?? await ask("client, server or both", "both");
    assert(["client", "server", "both"].includes(type), "Use client, server or both");
    const title = id.replace(/(^|-)([a-z0-9])/g, (_, sep, ch) => (sep ? " " : "") + ch.toUpperCase());
    const name = process.argv[4] ?? await ask("Name", title);
    const author = process.argv[5] ?? await ask("Author", "");
    const base = title.replaceAll(" ", "");
    const p = { id, name, author, version: "1.0.0", description: name + " plugin" };
    if (type !== "client") {
        p.category = "Community";
        p.server = { name: base };
    }
    if (type !== "server") {
        const mode = type === "client" ? "standalone" : process.argv[6] ?? await ask("required, optional or standalone", "required");
        const entry = base + "Plugin";
        assert.match(entry, /^[A-Z][a-zA-Z0-9]*Plugin$/, "Use single hyphens between words in a client plugin ID");
        p.client = { mode, entry, configKey: base.toLowerCase() + "plugin", tags: ["Utilities"], icon: false, hasConfig: false };
    }
    catalogues([p]);
    const existing = readPlugins();
    if (p.client) assert(!existing.clients.plugins.some(c => c.directory === id || c.configKey === p.client.configKey), "Client directory or key already in use");
    if (p.server) assert(![...existing.manifests.values()].some(m => m.name.toLowerCase() === base.toLowerCase()), "Server name already in use");
    if (p.server) p.server.order = existing.servers.plugins.length;
    mkdirSync(dir);
    const save = (file, text) => writeFileSync(join(dir, file), text + "\n", { flag: "wx" });
    save("plugin.json", JSON.stringify(p, null, 2));
    if (p.server) {
        mkdirSync(join(dir, "server"));
        save("server/" + base + ".plugin.js", `module.exports = {
    name: "${base}",
    register(api) {
        // Register server events here.
    },
};`);
    }
    if (p.client) {
        mkdirSync(join(dir, "client"));
        save("client/README.md", "# " + name);
        save("client/" + p.client.entry + ".ts", `import { Plugin, type PluginDescriptor } from "@runelite/client/plugins/Plugin";

export class ${p.client.entry} extends Plugin {
    static descriptor: PluginDescriptor = {
        name: ${JSON.stringify(name)},
        configKey: "${p.client.configKey}",
        enabledByDefault: false,
    };
}`);
    }
    writeIndexes(readPlugins());
    console.log("Created " + dir);
} finally {
    rl.close();
}
