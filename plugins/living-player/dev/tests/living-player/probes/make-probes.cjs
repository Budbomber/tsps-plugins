"use strict";

// Writes throwaway probe packages into a TSPS worktree's server/plugins/imported/ to prove, on a real server, how cooperating private
// packages behave: discovery after plugins:loaded, registration order, a missing package, an incompatible version, duplicate providers.
//   node tests/living-player/probes/make-probes.cjs <tsps-worktree>          (install)
//   node tests/living-player/probes/make-probes.cjs <tsps-worktree> --remove (uninstall)
// The probes only log "[probe] ..." lines; the result is read from the server log. They touch no game state.
const fs = require("node:fs");
const path = require("node:path");
const link = fs.readFileSync(path.resolve(__dirname, "../../../../../living-player/src/Link.LivingPlayer.js"), "utf8");
const [worktree, flag] = process.argv.slice(2);
if (!worktree) throw new Error("usage: make-probes.cjs <tsps-worktree> [--remove]");
const root = path.join(worktree, "server/plugins/imported");

const consumer = `
const Link = (() => { const module = { exports: {} }; ${link.replace(/^"use strict";/, "")}; return module.exports; })();
module.exports = { name: "ProbeAlpha", description: "probe consumer", register(api) {
  const l = Link.connect(api, { combat: "1.0", economy: "1.0", skilling: "1.0", knowledge: "1.0" });
  api.onCustomEvent("plugins:loaded", () => {
    const s = l.status();
    console.info("[probe] found " + JSON.stringify(s.found) + " problems " + JSON.stringify(s.problems));
    console.info("[probe] combat call " + (l.get("combat") ? l.get("combat").who() : "absent") + "; knowledge " + (l.get("knowledge") ? "present" : "absent"));
  });
} };`;
const provider = (name, offerName, version, who) => `
const Link = (() => { const module = { exports: {} }; ${link.replace(/^"use strict";/, "")}; return module.exports; })();
module.exports = { name: "${name}", description: "probe provider", register(api) {
  Link.offer(api, { name: "${offerName}", version: "${version}", provides: { who: () => "${who}" } });
} };`;
const probes = {
    "probe-alpha": ["ProbeAlpha", consumer],
    "probe-beta": ["ProbeBeta", provider("ProbeBeta", "economy", "2.0.0", "economy-2")],        // incompatible: consumer wants 1.x
    "probe-xray": ["ProbeXray", provider("ProbeXray", "skilling", "1.0.0", "skilling-old")],    // duplicate, older
    "probe-yankee": ["ProbeYankee", provider("ProbeYankee", "skilling", "1.1.0", "skilling-new")], // duplicate, newer
    "probe-zulu": ["ProbeZulu", provider("ProbeZulu", "combat", "1.2.0", "combat-1.2")],        // sorts after the consumer: order must not matter
};
for (const [id, [name, source]] of Object.entries(probes)) {
    const dir = path.join(root, id);
    if (flag === "--remove") { fs.rmSync(dir, { recursive: true, force: true }); continue; }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ format: 1, id, name, version: "0.0.1", description: "probe" }, null, 2));
    fs.writeFileSync(path.join(dir, name + ".plugin.js"), source);
}
console.log((flag === "--remove" ? "removed " : "installed ") + Object.keys(probes).length + " probes in " + root);
