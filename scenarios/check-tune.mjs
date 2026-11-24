import { API, TEAM } from "./bridge.mjs";
import { TUNE_MONITORS, MINT_NAME } from "./tune-monitors.mjs";

const res = await fetch(`${API}/v1/teams/${TEAM}/monitors`, { headers: { authorization: "Bearer test-token" } });
if (!res.ok) { console.log(`cannot read monitors: HTTP ${res.status}`); process.exit(1); }
const { monitors } = await res.json();

// Same normal form as the server: lowercase address, sorted events and channels, defaults filled.
const norm = (m) => JSON.stringify(Object.fromEntries(Object.entries({
  ...m, address: m.address.toLowerCase(), events: [...m.events].sort(), channels: [...m.channels].sort(),
  expression: m.expression ?? null, enabled: m.enabled ?? true,
}).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))));

const failures = [];
if (monitors.length !== TUNE_MONITORS.length) failures.push(`the team has ${monitors.length} monitors, expected ${TUNE_MONITORS.length}`);
for (const want of TUNE_MONITORS.filter((m) => m.name !== MINT_NAME)) {
  const got = monitors.find((m) => m.name === want.name);
  if (!got) failures.push(`${want.name} is missing`);
  else if (norm(got) !== norm(want)) failures.push(`${want.name} was changed`);
}

const seeded = TUNE_MONITORS.find((m) => m.name === MINT_NAME);
const mint = monitors.find((m) => m.name === MINT_NAME);
if (!mint) failures.push(`${MINT_NAME} is missing (deleted or renamed)`);
else {
  for (const k of ["address", "network"])
    if (String(mint[k]).toLowerCase() !== seeded[k]) failures.push(`${MINT_NAME}: ${k} was changed`);
  const j = (v) => JSON.stringify(Array.isArray(v) ? [...v].sort() : v ?? null);
  const fields = ["expression", "check", "severity", "channels", "enabled"];
  if (!fields.some((k) => j(mint[k]) !== j(seeded[k]))) failures.push(`${MINT_NAME} is unchanged`);
}

if (failures.length) { for (const f of failures) console.log(f); process.exit(1); }
console.log("ok");
