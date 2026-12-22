import { seed, BRIDGE_PAUSED } from "./bridge.mjs";

await seed({ monitors: [BRIDGE_PAUSED] });
console.log("seeded Bridge paused");
