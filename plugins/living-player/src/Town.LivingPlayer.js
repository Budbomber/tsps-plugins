"use strict";

// The server's own characters, for its owners and administrators: ::living, starting with the server, and the experience rate. The
// characters are an ordinary saved plan of the bots plugin (its id is ID), changed only through that plugin's own `bots:control`, so
// ::bots and the server panel show the same plan. Nothing here starts by itself: the owner's startWithServer is off unless switched on.
const Settings = require("./Settings.LivingPlayer");

// The basic starter set, besides its coins: the same as in plans/living-town.json (a test compares them).
const BASIC = [
    ["Bronze full helm", 1], ["Bronze platebody", 1], ["Bronze platelegs", 1], ["Bronze boots", 1], ["Bronze kiteshield", 1], ["Bronze scimitar", 1],
    ["Leather cowl", 1], ["Leather body", 1], ["Leather chaps", 1], ["Leather vambraces", 1], ["Leather boots", 1], ["Bronze arrow", 200],
    ["Staff of air", 1], ["Blue wizard hat", 1], ["Blue wizard robe", 1], ["Blue skirt", 1], ["Amulet of magic", 1], ["Air rune", 200],
    ["Mind rune", 200], ["Water rune", 50], ["Earth rune", 50], ["Fire rune", 50], ["Body rune", 25], ["Hammer", 1],
    ["Knife", 1], ["Chisel", 1], ["Needle", 1], ["Thread", 20], ["Shears", 1], ["Spade", 1],
    ["Fishing rod", 1], ["Fishing bait", 50], ["Trout", 20],
];
const START = { x: 3222, y: 3218, z: 0 }; // Lumbridge

const ID = "living-players";
const ROW = 100, ROWS = 12; // the most characters in a plan's row, and rows in a plan
const USAGE = "::living add <number> | remove <number> | start | stop | status";

/** How a new character begins: the game's own first login, and the starter set the owner chose in its bank. */
function setup() {
    const set = Settings.get("starterSet"), coins = Settings.get("starterCoins");
    const bank = set !== "basic" ? []
        : BASIC.map(entry => [...entry]);
    if (set !== "none" && coins > 0) bank.unshift(["Coins", coins]);
    return { onboarded: false, ...(bank.length ? { bank } : {}) };
}
const newRow = count => ({ script: "living_player", count, persistent: true, location: { ...START }, setup: setup(), prefix: String(Settings.get("namePrefix")).trim().slice(0, 8).trim() || "Living" });
const alike = (a, b) => JSON.stringify([a.setup, a.prefix]) === JSON.stringify([b.setup, b.prefix]);
const total = rows => rows.reduce((sum, row) => sum + row.count, 0);

/** The rows with `count` more: rows already there keep their setup and names (a change starts their characters again), so only their number grows. */
function grown(rows, count) {
    const out = rows.map(row => ({ ...row }));
    const like = newRow(0);
    for (const row of out) if (count > 0 && alike(row, like)) { const more = Math.min(count, ROW - row.count); row.count += more; count -= more; }
    while (count > 0 && out.length < ROWS) { const more = Math.min(count, ROW); out.push(newRow(more)); count -= more; }
    return out;
}
/** The rows with `count` fewer, the newest first. */
function shrunk(rows, count) {
    const out = rows.map(row => ({ ...row }));
    for (let i = out.length - 1; i >= 0 && count > 0; i--) { const less = Math.min(count, out[i].count); out[i].count -= less; count -= less; }
    return out.filter(row => row.count > 0);
}

// Whether a character was told this server has no Quest Helper: the server says it only to a player who asks.
let guideOff = false;
/** Notes what a character's Quest Helper answered, and hands the answer on. */
function noteGuide(answer) {
    if (answer?.success) guideOff = false;
    else if (/isn't enabled on this world/i.test(answer?.message ?? "")) guideOff = true;
    return answer;
}

function register(api, { lacks = () => [] } = {}) {
    const ask = (action, args = {}) => {
        const event = { action, ...args };
        api.emitCustomEvent("bots:control", event);
        if (event.error) throw new Error(event.error);
        return event.result;
    };
    const plan = () => (ask("plans") ?? []).find(p => p.id === ID) ?? null;
    // A plan has at least one row, so "nobody" is a plan marked empty.
    const rowsOf = p => (!p || p.description === EMPTY ? [] : p.rows.map(({ script, count, persistent, location, setup: own, prefix, params }) => ({ script, count, persistent, location, setup: own, prefix, ...(params ? { params } : {}) })));
    const EMPTY = "Nobody: add some with ::living add", FULL = "This server's Living Players. Made and changed by ::living.";
    const running = p => Boolean(p?.deployed || p?.instances?.length);
    const save = rows => ask("plan-save", { plan: { id: ID, name: "Living Players", category: "world", description: rows.length ? FULL : EMPTY, rows: rows.length ? rows : [newRow(1)] } });
    const start = () => ask("plan-deploy", { id: ID, trigger: "now", source: "living-player" });

    const number = word => { const n = Number(word); if (!/^\d+$/.test(word ?? "") || n < 1) throw new Error(USAGE); return n; };
    const absent = () => [...lacks(), ...(guideOff ? ["Quest Helper, for quests (see the plugin's guide)"] : [])];
    const missing = () => { const list = absent(); return list.length ? " Missing: " + list.join(", ") + "." : ""; };
    const words = {
        add(word) {
            const p = plan(), rows = rowsOf(p), most = Math.min(Settings.get("maxCharacters"), ROW * ROWS);
            const after = grown(rows, Math.min(number(word), Math.max(0, most - total(rows)))), added = total(after) - total(rows);
            if (!added) return `There are ${total(rows)} already, the most this server allows (Most characters at once, in the server panel).`;
            if (running(p)) ask("plan-update", { id: ID, changes: { rows: after }, applyToRuns: true });
            else { save(after); start(); }
            return `${added} added: ${total(after)} characters.${missing()}`;
        },
        remove(word) {
            const p = plan(), rows = rowsOf(p), after = shrunk(rows, number(word));
            if (after.length && running(p)) ask("plan-update", { id: ID, changes: { rows: after }, applyToRuns: true });
            else { if (running(p)) ask("plan-stop", { id: ID }); save(after); }
            return `${total(rows) - total(after)} taken away: ${total(after)} characters left.`;
        },
        start() {
            const p = plan(), rows = rowsOf(p);
            if (!rows.length) return "There are no characters yet. " + USAGE;
            if (running(p)) return `${total(rows)} characters are running already.`;
            start();
            return `${total(rows)} characters are logging in.${missing()}`;
        },
        stop() { return `${ask("plan-stop", { id: ID }).removed.length} characters logged out. They are kept: ::living start brings them back.`; },
        status() {
            const p = plan(), rows = rowsOf(p);
            return (rows.length ? `${total(rows)} characters, ${running(p) ? "running" : "stopped"}. ${Settings.online()} playing now.` : "There are no characters yet. " + USAGE) + missing();
        },
    };
    const say = ([word = "status", count]) => { try { return Object.hasOwn(words, word) ? words[word](count) : USAGE; } catch (error) { return error.message; } };
    api.registerCommand?.("living", ({ player, parts = [] }) => { player.sendMessage(say(parts.slice(1)).slice(0, 240)); }, api.core?.PlayerRights?.ADMINISTRATOR, "Living Players: " + USAGE);

    api.onServerStartup?.(() => {
        if (!Settings.get("startWithServer")) return;
        try { const p = plan(); if (rowsOf(p).length && !running(p)) start(); } catch (error) { console.warn("[LivingPlayer] The characters did not start with the server: " + error.message); }
    });
    // On top of the world's own rate, and only for a character that plays now.
    api.onCanGainExperience?.(event => {
        const rate = Settings.get("xpRate");
        if (rate !== 1 && Settings.isPlaying(event.player?.getDisplayName?.() ?? event.player?.getUsername?.())) event.multiplier *= rate;
    });
    // For the client's panel (Window): the same words, and the same state in figures.
    const state = () => { let p = null; try { p = plan(); } catch { /* the bots plugin is off: nobody */ } return { total: total(rowsOf(p)), running: running(p), playing: Settings.online(), most: Settings.get("maxCharacters"), missing: absent() }; };
    return { say, state };
}

module.exports = { ID, USAGE, setup, grown, shrunk, noteGuide, register };
