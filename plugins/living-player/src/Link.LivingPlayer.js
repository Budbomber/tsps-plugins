"use strict";

// How Living Player packages find each other. Knowledge packages offer pure functions and static data; the player package asks for them.
// It uses only what TSPS already gives every plugin: api.onCustomEvent and api.emitCustomEvent (synchronous, the payload is passed by
// reference) and the plugins:loaded event, which fires after every plugin has registered. Nothing here touches the game or the SDK.
//
//   provider:  register(api) { offer(api, { name: "combat", version: "1.2.0", provides: { plan, shopping } }); }
//   consumer:  const link = connect(api, { combat: "1.0" }); ... link.get("combat")?.plan(...)   (null when absent: degrade, never throw)
//
// Registration order does not matter: offers are collected when the consumer asks, after plugins:loaded (and again on demand).
const PROTOCOL = 1;
const EVENT = "living:discover";

const parse = text => {
    const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(String(text));
    return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] ?? 0) } : null;
};
const newer = (a, b) => a.major - b.major || a.minor - b.minor || a.patch - b.patch;

// Provider side. Answers every discovery request with its name, version and pure functions. An offer that is malformed is ignored.
function offer(api, { name, version, provides }) {
    if (!/^[a-z][a-z0-9-]*$/.test(name) || !parse(version) || !provides || typeof provides !== "object") throw new Error("invalid living offer " + name);
    api.onCustomEvent(EVENT, request => {
        if (request?.protocol === PROTOCOL && typeof request.offer === "function") request.offer({ name, version, provides });
    });
}

// Pure: pick one provider per wanted name. wants: { name: "major.minor" } (same major, at least that minor).
// Returns { providers: { name: { version, provides } }, problems: [{ name, kind, detail }] }. Several compatible offers for one name are a
// duplicate: the newest version wins, the first to answer wins a tie, and the rest are reported.
function resolve(offers, wants) {
    const providers = {}, problems = [];
    for (const [name, want] of Object.entries(wants)) {
        const need = parse(want);
        const mine = offers.filter(o => o?.name === name && parse(o.version));
        if (!mine.length) { problems.push({ name, kind: "missing", detail: "no package offers " + name }); continue; }
        const ok = mine.filter(o => { const v = parse(o.version); return v.major === need.major && v.minor >= need.minor; });
        if (!ok.length) { problems.push({ name, kind: "incompatible", detail: "offered " + mine.map(o => o.version).join(", ") + ", wants " + need.major + "." + need.minor + "+" }); continue; }
        const best = ok.reduce((a, b) => (newer(parse(b.version), parse(a.version)) > 0 ? b : a));
        providers[name] = { version: best.version, provides: best.provides };
        if (ok.length > 1) problems.push({ name, kind: "duplicate", detail: ok.length + " compatible offers; using " + best.version });
    }
    return { providers, problems };
}

// Consumer side. Resolves at plugins:loaded and again on demand until every wanted name is found, so a late package still links.
function connect(api, wants) {
    let state = { providers: {}, problems: [], resolved: false };
    const collect = () => {
        const offers = [];
        try { api.emitCustomEvent(EVENT, { protocol: PROTOCOL, offer: o => offers.push(o) }); } catch { /* a broken provider must not stop the player */ }
        state = { ...resolve(offers, wants), resolved: true };
        return state;
    };
    api.onCustomEvent("plugins:loaded", collect);
    return {
        get(name) {
            if (!state.resolved || (!state.providers[name] && state.problems.some(p => p.name === name && p.kind === "missing"))) collect();
            return state.providers[name]?.provides ?? null;
        },
        status() { if (!state.resolved) collect(); return { found: Object.fromEntries(Object.entries(state.providers).map(([n, p]) => [n, p.version])), problems: state.problems }; },
    };
}

module.exports = { PROTOCOL, EVENT, offer, resolve, connect, parse };
