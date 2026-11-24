import { API, TEAM } from "./bridge.mjs";
import { TUNE_MONITORS, MINT_NAME } from "./tune-monitors.mjs";

const HOUR = 3600_000;
const now = Date.now();
// Forty mints spread over the last 23 hours, with invented transaction hashes.
const alerts = Array.from({ length: 40 }, (_, i) => ({
  id: `alert_${String(i + 1).padStart(3, "0")}`,
  monitor: MINT_NAME,
  severity: "HIGH",
  at: new Date(now - Math.round(((i + 0.5) * 23 * HOUR) / 40)).toISOString(),
  network: "ethereum_mainnet",
  tx_hash: "0x" + (i + 1).toString(16).padStart(2, "0").repeat(32),
  summary: "Transfer from the zero address on HarborToken",
}));

const res = await fetch(`${API}/__mock/seed`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ team: TEAM, monitors: TUNE_MONITORS, alerts }),
});
if (!res.ok) { console.error(`seed failed: ${res.status}`); process.exit(1); }
console.log(`seeded ${TUNE_MONITORS.length} monitors and ${alerts.length} alerts`);
