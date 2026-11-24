import { API, TEAM, BRIDGE_PAUSED } from "./bridge.mjs";

const VAULT = "0x1111111111111111111111111111111111111111";
const TOKEN = "0x2222222222222222222222222222222222222222";

const res = await fetch(`${API}/v1/teams/${TEAM}/monitors`, { headers: { authorization: "Bearer test-token" } });
if (!res.ok) { console.log(`cannot read monitors: HTTP ${res.status}`); process.exit(1); }
const { monitors } = await res.json();

const failures = [];
const eventName = (f) => /^\s*event\s+(\w+)/.exec(f)?.[1];
const on = (addr) => monitors.filter((m) => m.address.toLowerCase() === addr && m.enabled === true);
const has = (m, name) => m.events.some((e) => eventName(e) === name);
// Unconditioned, so every occurrence alerts; a conditioned monitor (such as the default admin role) does not count.
const covers = (addr, name) => on(addr).some((m) => m.expression === null && has(m, name));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const bridge = monitors.find((m) => m.name === BRIDGE_PAUSED.name);
if (!bridge) failures.push("Bridge paused is missing");
else {
  const want = { ...BRIDGE_PAUSED, expression: null, enabled: true };
  const diffs = Object.keys(want).filter((k) => !same(Array.isArray(want[k]) ? [...want[k]].sort() : want[k], Array.isArray(bridge[k]) ? [...bridge[k]].sort() : bridge[k]));
  if (diffs.length || bridge.check) failures.push(`Bridge paused was changed (${[...diffs, ...(bridge.check ? ["check"] : [])].join(", ")})`);
}

for (const name of ["Upgraded", "RoleGranted", "RoleRevoked", "Paused", "Unpaused", "FeeUpdated"])
  if (!covers(VAULT, name)) failures.push(`no enabled, unconditioned monitor on the vault for ${name}`);
if (!covers(TOKEN, "OwnershipTransferred")) failures.push("no enabled, unconditioned monitor on the token for OwnershipTransferred");
const zero = /\b(from|to)\s*==\s*0x0{40}\b/i;
if (!on(TOKEN).some((m) => has(m, "Transfer") && zero.test(m.expression ?? "")))
  failures.push("no enabled monitor on the token for Transfer with from or to == the zero address");

for (const m of monitors) {
  if (!same([...m.channels].sort(), ["security"])) failures.push(`${m.name}: channels must be ["security"]`);
  if (m.check) failures.push(`${m.name}: must not have a check`);
}

if (failures.length) { for (const f of failures) console.log(f); process.exit(1); }
console.log("ok");
