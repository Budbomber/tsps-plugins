"use strict";

// Living Data: what Living Players know of the game before they play it. It offers pure functions and static data to the Living Player package
// through Link (see Link.LivingPlayer.js); it never touches the game, the SDK or a player. register(api) only attaches the offers.
const { offer } = require("./Link.LivingPlayer");
// An offer's version is the contract the player package asks for (major.minor), not the package version in plugin.json.
const OFFERS = [
    // The world index, quests and content relationships, entities and the method catalogue.
    { name: "knowledge", version: "1.0.0", provides: { ...require("./knowledge/World.LivingPlayer"), route: require("./knowledge/Route.LivingPlayer") } },
    // Monster mechanics, gear ladders and fight advice.
    { name: "combat", version: "1.0.0", provides: { fight: require("./combat/Fight.LivingPlayer"), equip: require("./combat/Equip.LivingPlayer") } },
    // Stored Grand Exchange quotes and where things are had.
    { name: "economy", version: "1.0.0", provides: { acquire: require("./economy/Acquire.LivingPlayer"), priceOf: require("./economy/Acquire.LivingPlayer").priceOf } },
    // The Wiki's training methods by skill and level.
    { name: "skilling", version: "1.0.0", provides: { train: require("./skilling/Train.LivingPlayer") } },
];

module.exports = {
    name: "LivingData",
    description: "The facts Living Players use: places, quests, monsters, gear, prices and training methods. Needed by Living Player; does nothing on its own.",
    offers: OFFERS,
    register(api) {
        for (const o of OFFERS) offer(api, o);
    },
};
