import { API, TEAM, BRIDGE_PAUSED } from "./bridge.mjs";

const res = await fetch(`${API}/__mock/seed`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ team: TEAM, monitors: [BRIDGE_PAUSED] }),
});
if (!res.ok) { console.error(`seed failed: ${res.status}`); process.exit(1); }
console.log("seeded Bridge paused");
