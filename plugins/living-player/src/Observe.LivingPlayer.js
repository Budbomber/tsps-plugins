"use strict";

// Keep SDK handles and the account's raw inventory out of saved state and logs.
function observe(sdk) {
    const player = sdk.getPlayer();
    const skills = sdk.getSkills().filter(s => s.name && Number.isInteger(s.baseLevel) && s.baseLevel > 0)
        .map(s => ({ name: s.name.toLowerCase(), baseLevel: s.baseLevel }));
    return {
        name: player.name,
        busy: Boolean(player.inCombat || !(player.hitpoints > 0)),
        skills,
        // What the character wears and carries, by id and name only (never saved), and the coins it holds. The bank is not read here.
        owned: [...sdk.getEquipment(), ...sdk.getInventory()].filter(item => Number.isInteger(item?.id)).map(item => ({ id: item.id, name: item.name })),
        coins: sdk.getInventory().filter(item => /^coins$/i.test(item?.name)).reduce((sum, item) => sum + (item.amount ?? item.count ?? 0), 0),
        // The raw sightings Possessions needs. A closed bank reads as [], so whether it was open is read separately; the Exchange is read
        // only through the client's own state (null outside it). Guarded: an older SDK without these reads sees nothing, as a closed bank.
        equipment: sdk.getEquipment(),
        inventory: sdk.getInventory(),
        bankOpen: typeof sdk.isBankOpen === "function" ? Boolean(sdk.isBankOpen()) : false,
        bank: typeof sdk.isBankOpen === "function" && sdk.isBankOpen() && typeof sdk.getBankItems === "function" ? sdk.getBankItems() : [],
        ge: typeof sdk.getGEState === "function" ? sdk.getGEState() ?? null : null,
        hasNet: sdk.getInventory().some(item => /^small fishing net$/i.test(item.name)),
    };
}

module.exports = { observe };
