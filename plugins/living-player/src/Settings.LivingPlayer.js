"use strict";

// What a server's owner sets for every character (the plugin's `config`, declared in LivingPlayer.plugin.js where the packager reads it).
const DEFAULTS = {
    maxCharacters: 100, startWithServer: false, starterSet: "basic", starterCoins: 5000, namePrefix: "Living", xpRate: 1,
    members: true, quests: true, unfinishedQuests: false, combat: true, grandExchange: true, wilderness: true,
    trainFishing: true, trainCooking: true, trainWoodcutting: true, trainFiremaking: true, trainMining: true, trainSmithing: true,
    trainCrafting: true, trainFletching: true, trainRunecrafting: true, trainHerblore: true, trainFarming: true, trainAgility: true,
    trainThieving: true, trainHunter: true, trainSlayer: true, trainConstruction: true, trainPrayer: true, trainMagic: true,
};
// Where the panel shows a setting: the skills, what else they may do, or the server's own.
const MAY = new Set(["members", "quests", "unfinishedQuests", "combat", "grandExchange", "wilderness"]);
const groupOf = key => (key.startsWith("train") ? "Skills they may train" : MAY.has(key) ? "What they may do" : "The server");
const PREFIX = "LivingPlayer:";
let read = key => DEFAULTS[key], options = {}, host = {};
// Changed in the client's panel since the server started (the host reads its settings file once), and what of it is still to be saved.
let changed = {}, unsaved = {};
function load(api, declared = {}) {
    host = api; options = declared; changed = {}; unsaved = {};
    read = key => (Object.hasOwn(changed, key) ? changed[key] : api.getPluginConfig?.(PREFIX + key, DEFAULTS[key]) ?? DEFAULTS[key]);
    api.onServerShutdown?.(() => { if (Object.keys(unsaved).length) try { save(); } catch (error) { console.warn("[LivingPlayer] " + error.message); } });
}
const get = key => read(key);

/** Every setting as the panel shows it. */
const listed = () => Object.entries(options).map(([id, { default: _, ...option }]) => { const key = id.slice(PREFIX.length); return { key, group: groupOf(key), ...option, value: get(key) }; });

/** Why a setting does not take a value, or null. */
function wrong(key, { type, min, max, integer, values }, value) {
    if (type === "boolean") return typeof value === "boolean" ? null : "must be on or off";
    if (type === "enum") return values.some(v => v.value === value) ? null : "must be one of " + values.map(v => v.label).join(", ");
    if (type === "string") return key === "namePrefix" && !(typeof value === "string" && /^[A-Za-z][A-Za-z0-9]{0,7}$/.test(value)) ? "must be 1 to 8 letters or digits, a letter first" : null;
    if (typeof value !== "number" || !Number.isFinite(value)) return "must be a number";
    if (integer && !Number.isInteger(value)) return "must be a whole number";
    return value < min ? "must be at least " + min : value > max ? "must be at most " + max : null;
}

/** Writes the unsaved changes to world.local.json, checked by the host as its own settings page has them checked. */
function save() {
    const { WorldConfigStore: file, WorldConfigCatalog: catalog } = host.core, layers = file.read();
    if (layers.localError) throw new Error("Not changed: world.local.json cannot be read (" + layers.localError + ").");
    const plan = file.plan(layers, { pluginConfig: { ...unsaved } }, catalog.build(process.cwd() + "/plugins", layers));
    if (plan.errors.length) throw new Error("Not changed: world.local.json has a mistake (" + plan.errors[0] + ").");
    file.write("data/definitions", plan.nextLocal, layers.localHash);
    unsaved = {};
}

/** Changes a setting for good, from now on; throws in words when it cannot. */
function change(key, value) {
    const option = Object.hasOwn(options, PREFIX + key) ? options[PREFIX + key] : null;
    if (!option) throw new Error("There is no such setting.");
    const why = wrong(key, option, value);
    if (why) throw new Error(option.label + " " + why + ".");
    const before = unsaved;
    unsaved = { ...unsaved, [PREFIX + key]: value };
    // A development server (yarn start) restarts the moment that file changes, before its players are saved: there it waits for the shutdown.
    const later = globalThis.process?.env?.TSPS_RESTARTER === "nodemon";
    if (!later) try { save(); } catch (error) { unsaved = before; throw error; }
    changed[key] = value;
    const shown = option.type === "boolean" ? (value ? "on" : "off") : option.values?.find(v => v.value === value)?.label ?? value;
    return option.label + ": " + shown + "." + (later ? " Saved when this development server shuts down." : "");
}

// Quests no character has played to the end yet: left alone, unless the owner lets them try.
const UNFINISHED = new Set(["mage_arena_ii", "while_guthix_sleeps", "a_night_at_the_theatre", "sins_of_the_father", "the_blood_moon_rises", "a_kingdom_divided",
    "beneath_cursed_sands", "cold_war", "desert_treasure_i", "desert_treasure_ii", "dragon_slayer_ii", "fallen_from_grace", "the_frozen_door", "heroes_quest",
    "in_aid_of_the_myreque", "hopespears_will", "learning_the_ropes", "legends_quest", "monkey_madness_i", "monkey_madness_ii", "mudfoots_big_adventure",
    "my_arms_big_adventure", "rag_and_bone_man_ii", "ratcatchers", "the_red_reef", "secrets_of_the_north", "shield_of_arrav", "song_of_the_elves",
    "the_birds_and_the_wasps", "the_final_dawn", "the_heart_of_darkness", "troubled_tortugans", "writings_on_the_wall"]);
/** Is a quest left alone: quests switched off, held for its own reason (`held`), or one nobody finishes yet? */
const questHeld = held => key => !get("quests") || Boolean(held(key)) || (UNFINISHED.has(key) && !get("unfinishedQuests"));

/** Has the owner switched a skill off for everybody? */
const skillOff = skill => {
    const name = String(skill).toLowerCase().replace(/^runecraft$/, "runecrafting"), key = "train" + name.charAt(0).toUpperCase() + name.slice(1);
    return Object.hasOwn(DEFAULTS, key) && !get(key);
};
const RULES = Object.keys(DEFAULTS).filter(key => key.startsWith("train") || ["grandExchange", "combat", "wilderness"].includes(key));
/** An account's rules, without what the owner has switched off. A switch that is on allows no more than the account does. */
const policy = rules => (RULES.every(key => get(key)) ? rules : {
    ...rules,
    ...(rules.trains ? { trains: (skill, level) => !skillOff(skill) && rules.trains(skill, level) } : {}),
    ...(get("wilderness") ? {} : { wilderness: false }),
    ...(get("grandExchange") ? {} : { exchange: false, routes: route => route.via !== "ge" && rules.routes(route) }),
    ...(get("combat") ? {} : { combat: false, fleeWhenAttacked: true }),
});
/** A character's own parameters: free-to-play when the owner says so for everybody. */
const params = own => (get("members") ? own : { ...own, members: false });

// Who is playing, by name, and when it was last heard of: one whose run ended without a word makes room after SILENT_MS.
const SILENT_MS = 30 * 60000;
const playing = new Map();
function enter(name, now = Date.now()) {
    for (const [other, { at }] of playing) if (now - at > SILENT_MS) playing.delete(other);
    if (!playing.has(name) && playing.size >= get("maxCharacters")) return false;
    playing.set(name, { ...playing.get(name), at: now });
    return true;
}
/** What it does now, for the panel (Window): only of a character that plays. */
const tell = (name, now) => { const known = playing.get(name); if (known) known.now = { ...known.now, ...now }; };
const everyone = () => [...playing].map(([name, { now }]) => [name, now ?? null]);
const leave = name => { playing.delete(name); };
const isPlaying = name => playing.has(name), online = () => playing.size;

module.exports = { DEFAULTS, load, get, listed, change, UNFINISHED, questHeld, policy, params, enter, tell, everyone, leave, isPlaying, online };
