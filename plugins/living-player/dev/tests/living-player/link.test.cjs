"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { offer, resolve, connect, parse } = require(path.join(path.resolve(__dirname, "../.."), "../../living-player/src/Link.LivingPlayer.js"));

// A bus with the semantics TSPS's PluginManager.emitCustomEvent gives: synchronous, payload by reference, a hook that throws is logged and skipped,
// an event with no listener is a no-op, and plugins:loaded fires once every plugin has registered.
function bus() {
    const hooks = new Map();
    const plugin = () => ({
        onCustomEvent: (name, fn) => { (hooks.get(name) ?? hooks.set(name, []).get(name)).push(fn); },
        emitCustomEvent: (name, payload) => { for (const fn of hooks.get(name) ?? []) { try { fn(payload); } catch { /* logged by the host */ } } },
    });
    return { plugin, loaded: () => { for (const fn of hooks.get("plugins:loaded") ?? []) fn({ names: new Set() }); } };
}
const combat = (version = "1.2.0", tag = "a") => api => offer(api, { name: "combat", version, provides: { tag, plan: () => tag } });

test("versions parse as major.minor.patch and reject anything else", () => {
    assert.deepEqual(parse("1.2.3"), { major: 1, minor: 2, patch: 3 });
    assert.deepEqual(parse("1.2"), { major: 1, minor: 2, patch: 0 });
    assert.equal(parse("v1"), null);
    assert.throws(() => offer(bus().plugin(), { name: "Bad Name", version: "1.0.0", provides: {} }));
    assert.throws(() => offer(bus().plugin(), { name: "combat", version: "x", provides: {} }));
});

test("a provider registered before or after the consumer is found, because discovery waits for plugins:loaded", () => {
    for (const order of ["provider-first", "consumer-first"]) {
        const b = bus();
        let link;
        const register = { provider: () => combat()(b.plugin()), consumer: () => { link = connect(b.plugin(), { combat: "1.0" }); } };
        for (const step of order === "provider-first" ? ["provider", "consumer"] : ["consumer", "provider"]) register[step]();
        b.loaded();
        assert.equal(link.get("combat").plan(), "a", order);
        assert.deepEqual(link.status().found, { combat: "1.2.0" });
    }
});

test("a missing package degrades to null with a reported problem, never a throw", () => {
    const b = bus();
    const link = connect(b.plugin(), { combat: "1.0", economy: "1.0" });
    combat()(b.plugin());
    b.loaded();
    assert.ok(link.get("combat"));
    assert.equal(link.get("economy"), null);
    assert.deepEqual(link.status().problems.map(p => [p.name, p.kind]), [["economy", "missing"]]);
    const alone = connect(bus().plugin(), { combat: "1.0" });
    assert.equal(alone.get("combat"), null, "nothing registered at all");
});

test("an incompatible version is refused: a newer major, or a minor older than wanted", () => {
    const b = bus();
    const link = connect(b.plugin(), { combat: "1.3" });
    combat("2.0.0")(b.plugin());
    b.loaded();
    assert.equal(link.get("combat"), null);
    assert.equal(link.status().problems[0].kind, "incompatible");
    const c = bus();
    const old = connect(c.plugin(), { combat: "1.3" });
    combat("1.2.9")(c.plugin());
    c.loaded();
    assert.equal(old.get("combat"), null);
    const d = bus();
    const ok = connect(d.plugin(), { combat: "1.2" });
    combat("1.4.0")(d.plugin());
    d.loaded();
    assert.ok(ok.get("combat"), "a newer minor of the same major is accepted");
});

test("duplicate providers: the newest compatible version wins, a tie goes to the first, and the clash is reported", () => {
    const b = bus();
    const link = connect(b.plugin(), { combat: "1.0" });
    combat("1.1.0", "old")(b.plugin());
    combat("1.3.0", "new")(b.plugin());
    combat("1.3.0", "second-new")(b.plugin());
    b.loaded();
    assert.equal(link.get("combat").tag, "new");
    assert.equal(link.status().problems[0].kind, "duplicate");
});

test("a provider that throws does not stop the others or the consumer; a late package still links on demand", () => {
    const b = bus();
    const link = connect(b.plugin(), { combat: "1.0", skilling: "1.0" });
    const bad = b.plugin();
    bad.onCustomEvent("living:discover", () => { throw new Error("boom"); });
    combat()(b.plugin());
    b.loaded();
    assert.ok(link.get("combat"));
    assert.equal(link.get("skilling"), null);
    offer(b.plugin(), { name: "skilling", version: "1.0.0", provides: { x: 1 } }); // uploaded after the server started
    assert.deepEqual(link.get("skilling"), { x: 1 });
});

test("an offer with another protocol number is ignored, and resolve is pure", () => {
    const b = bus();
    combat()(b.plugin());
    const got = [];
    b.plugin().emitCustomEvent("living:discover", { protocol: 99, offer: o => got.push(o) });
    assert.deepEqual(got, []);
    const offers = [{ name: "combat", version: "1.0.0", provides: {} }];
    const before = JSON.stringify(offers);
    resolve(offers, { combat: "1.0" });
    assert.equal(JSON.stringify(offers), before);
});
