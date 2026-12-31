import assert from "node:assert/strict";
import { cpSync, lstatSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const idPattern = /^[a-z][a-z0-9-]{0,63}$/;
const versionPattern = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const write = (file, data) => writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
const catalogue = plugins => ({ format: 1, plugins });
const orderBy = side => (a, b) => (a[side].order ?? Infinity) - (b[side].order ?? Infinity);

const hasCode = p => p.client && (!p.client.cache || p.client.entry);

export function catalogues(plugins) {
    const directories = new Set();
    const ids = new Set();
    const runtimeNames = new Set();
    const website = [], clients = [], servers = [], manifests = new Map();
    for (const p of plugins) {
        const { id, name, version, author, description, client, server, category, screenshot } = p;
        assert.match(id, idPattern);
        assert.match(version, versionPattern);
        assert(!ids.has(id), "Duplicate plugin " + id);
        ids.add(id);
        assert(client || server, id + " needs a client or server");
        for (const part of [client, server]) if (part !== undefined) {
            assert(part && typeof part === "object" && !Array.isArray(part), id + " invalid component");
            assert(part.order === undefined || Number.isSafeInteger(part.order), id + " invalid order");
        }
        for (const field of [name, author, description]) assert(typeof field === "string" && field.trim(), id);
        if (client?.cache) {
            assert(typeof client.cache === "object" && !Array.isArray(client.cache) && Object.keys(client.cache).length, id + " invalid client cache");
            assert(server && Object.keys(client.cache).every(k => ["models", "sprites", "animations", "graphics"].includes(k)), id + " invalid client cache");
            assert(client.entry || Object.keys(client).length === 1, id + " asset-only clients only declare cache");
        }
        if (server?.cache) assert(Object.keys(server.cache).every(k => ["items", "objects", "npcs"].includes(k)), id + " put visual assets in client/cache");
        const mode = hasCode(p) && (client.mode ?? (server ? "required" : "standalone"));
        if (hasCode(p)) {
            assert(["required", "standalone", "optional"].includes(mode), id + " invalid client mode");
            const directory = client.directory ?? id;
            assert.match(directory, idPattern);
            assert(!directories.has(directory), "Duplicate client directory " + directory);
            directories.add(directory);
            assert.match(client.version ?? version, versionPattern);
            if (mode === "required" && server) assert.equal(client.version ?? version, version, id);
        }
        if (server) {
            assert.match(server.name, /^[A-Za-z][A-Za-z0-9]{0,63}$/);
            const key = server.name.toLowerCase();
            assert(!runtimeNames.has(key), "Duplicate server name " + server.name);
            runtimeNames.add(key);
            assert(typeof category === "string" && category.trim(), id + " needs a category");
            const { order, name: runtimeName, description: text, ...extra } = server;
            for (const key of ["id", "format", "version", "client", "server"]) assert(!Object.hasOwn(extra, key), id + " invalid server field " + key);
            const manifest = { format: 1, id, name: runtimeName, version, description: text ?? description, ...extra };
            if (client?.cache) manifest.cache = { ...server.cache, ...client.cache };
            const required = manifest.requiredClientPlugins ?? [];
            assert(Array.isArray(required) && required.every(key => typeof key === "string" && idPattern.test(key)), id);
            if (mode === "required") manifest.requiredClientPlugins = [...new Set([...required, id])];
            manifests.set(id, manifest);
        }
        website.push({ id, name, author, version, description, ...(category && { category }), ...(screenshot && { screenshot }), server: !!server, ...(client?.cache && { assets: true }),
            ...(mode && { client: { mode, version: client.version ?? version } }) });
    }
    for (const { id, name, author, version, description, client, server } of plugins.filter(hasCode).sort(orderBy("client"))) {
        const { order, cache, mode = server ? "required" : "standalone", ...metadata } = client;
        assert(!Object.hasOwn(metadata, "id"), id);
        clients.push({ id, name, author, version, description, directory: id, ...metadata, ...(mode === "standalone" ? {} : { mode }) });
    }
    for (const { id, name, author, category, version, description, screenshot } of plugins.filter(p => p.server).sort(orderBy("server"))) {
        servers.push({ id, name, author, category, version, description, ...(screenshot && { screenshot }) });
    }
    const visible = new Set(website.filter(p => p.client?.mode === "standalone").map(p => p.id));
    return { website: catalogue(website), servers: catalogue(servers), clients: catalogue(clients),
        browse: catalogue(clients.filter(p => visible.has(p.id))), manifests };
}

export function readPlugins() {
    const plugins = readdirSync("plugins").sort().map(id => {
        const dir = join("plugins", id);
        assert(lstatSync(dir).isDirectory() && lstatSync(join(dir, "plugin.json")).isFile(), id + " invalid plugin directory");
        const p = JSON.parse(readFileSync(join(dir, "plugin.json")));
        assert.equal(p.id, id);
        if (p.screenshot) {
            assert.match(p.screenshot, /^[a-zA-Z0-9_.-]+\.(?:png|webp|jpe?g)$/);
            assert(lstatSync(join(dir, p.screenshot)).isFile(), id + " invalid screenshot");
        }
        for (const key of ["client", "server"]) assert.equal(existsSync(join(dir, key)), !!p[key], id + " mismatched " + key);
        if (p.client?.cache) {
            assert(lstatSync(join(dir, "client")).isDirectory(), id + " invalid client directory");
            if (!hasCode(p)) assert.deepEqual(readdirSync(join(dir, "client")), ["cache"], id + " unexpected asset-only client files");
        }
        for (const side of ["server", "client"]) {
            for (const group of Object.values(p[side]?.cache ?? {})) {
                for (const file of Object.values(group)) {
                    assert(typeof file === "string" && file.split("/").every(part => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)), id + " invalid cache path");
                    assert(existsSync(join(dir, side, "cache", file)), id + " missing " + side + "/cache/" + file);
                }
            }
        }
        return p;
    });
    return catalogues(plugins);
}

export function writeIndexes(data) {
    writeFileSync("hub.json", JSON.stringify(data.website, null, 4) + "\n");
    writeFileSync("catalogue.json", JSON.stringify(data.servers, null, 4) + "\n");
}

export function prepare(side = "both") {
    assert(["client", "server", "both"].includes(side));
    const data = readPlugins();
    mkdirSync("dist", { recursive: true });
    write("dist/catalogue.json", data.website);
    write("dist/server-catalogue.json", data.servers);
    write("dist/client-catalogue.json", data.browse);
    for (const key of ["client", "server"]) {
        if (side !== "both" && side !== key) continue;
        const root = "dist/" + key + "-source";
        rmSync(root, { recursive: true, force: true });
        mkdirSync(join(root, "plugins"), { recursive: true });
        const rows = key === "client" ? data.clients : data.servers;
        write(join(root, "catalogue.json"), rows);
        for (const { id, directory } of rows.plugins) {
            const dest = join(root, "plugins", directory ?? id);
            cpSync(join("plugins", id, key), dest, { recursive: true, filter(file) {
                assert(!lstatSync(file).isSymbolicLink(), "Symlink in package " + file);
                return key !== "client" || file !== join("plugins", id, key, "cache");
            } });
            if (key === "server" && existsSync(join("plugins", id, "client/cache"))) {
                const source = join("plugins", id, "client/cache");
                cpSync(source, join(dest, "cache"), { recursive: true, force: false, errorOnExist: true, filter(file) {
                    assert(!lstatSync(file).isSymbolicLink(), "Symlink in package " + file);
                    return true;
                } });
            }
            if (key === "server") {
                assert(!existsSync(join(dest, "plugin.json")), id + " has a second manifest");
                write(join(dest, "plugin.json"), data.manifests.get(id));
            }
        }
        if (key === "client") for (const file of ["shared", "tests", "missingicon.png"]) {
            cpSync(join("client-hub", file), join(root, file), { recursive: true });
        }
    }
    return data;
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const data = prepare(process.argv[2]);
    if (process.argv.includes("--write")) writeIndexes(data);
    else if (!process.argv.includes("--stage")) {
        assert.deepEqual(JSON.parse(readFileSync("catalogue.json")), data.servers, "Run yarn plugin:catalogue");
        assert.deepEqual(JSON.parse(readFileSync("hub.json")), data.website, "Run yarn plugin:catalogue");
    }
}
