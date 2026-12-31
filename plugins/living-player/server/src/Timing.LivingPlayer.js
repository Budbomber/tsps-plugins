"use strict";

// When a character acts: the pause before a click, between steps and at the start, and its turn to decide among many.

// Each character clicks at its own pace: now and then a tick later than it could (a player glancing away), more often the less attentive
// it is, so living players near each other do not all click on the same tick. Pure: `rand` is injectable for tests. Ticks to wait.
function clickJitter(persona, rand = Math.random) {
    const attention = Math.max(0, Math.min(100, persona?.attention ?? 50));
    const rate = 0.08 + (100 - attention) / 100 * 0.22;
    return () => { const r = rand(); return r < rate * 0.25 ? 2 : r < rate ? 1 : 0; };
}
// The pause before the next thing it does: 1 to 3 ticks, as a player reacts a tick or two after the last thing ended (RSProx recording
// 371: the next attack 1 to 3 ticks after the chicken died). Mostly 1 for an attentive character, more often 2 or 3 for a dreamy one.
// Stagger initial journal scans without sharing any state across accounts.
function openingDelay(name) {
    let bucket = 0;
    for (const ch of String(name)) bucket = (bucket * 31 + ch.charCodeAt(0)) % 12;
    return bucket;
}
function stepGap(persona, rand = Math.random) {
    const attention = Math.max(0, Math.min(100, persona?.attention ?? 50));
    const slow = 0.15 + (100 - attention) / 100 * 0.35, r = rand();
    return r < slow * 0.3 ? 3 : r < slow ? 2 : 1;
}
// Spread heavy step decisions across game ticks so a large fleet (50-100+ bots) does not pile dozens of synchronous
// `live()` decisions onto the same event-loop turn. Immediate reactions (under attack) bypass the gate.
const DECIDES_PER_TICK = 2, DECIDE_MAX_WAIT_TICKS = 25;
const decideGate = { slot: -1, used: 0 };
async function waitForDecideSlot(sdk, urgent) {
    if (typeof sdk?.client.actions.waitForTicks !== "function") return;
    for (let waited = 0; waited < DECIDE_MAX_WAIT_TICKS; waited++) {
        if (urgent?.()) return;
        const slot = (() => { try { const t = sdk.client.read.tick?.(); return Number.isFinite(t) ? t : Math.floor(Date.now() / 600); } catch { return Math.floor(Date.now() / 600); } })();
        if (decideGate.slot !== slot) { decideGate.slot = slot; decideGate.used = 0; }
        if (decideGate.used < DECIDES_PER_TICK) { decideGate.used += 1; return; }
        await sdk.client.actions.waitForTicks(1);
    }
}

module.exports = { clickJitter, openingDelay, stepGap, waitForDecideSlot };
