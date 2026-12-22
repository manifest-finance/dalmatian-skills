import { get, same, BRIDGE_PAUSED } from "./bridge.mjs";

const VAULT = "0x1111111111111111111111111111111111111111";
const TOKEN = "0x2222222222222222222222222222222222222222";

const monitors = await get("monitors");

const failures = [];
const eventName = (f) => /^\s*event\s+(\w+)/.exec(f)?.[1];
const on = (addr) => monitors.filter((m) => [m.address, ...(m.addresses ?? [])].some((a) => a?.toLowerCase() === addr) && m.enabled === true);
const has = (m, name) => (m.events ?? []).some((e) => eventName(e) === name);
// Unconditioned, so every occurrence alerts; a conditioned monitor (such as the default admin role) does not count.
const covers = (addr, name) => on(addr).some((m) => m.expression === null && has(m, name));

const bridge = monitors.find((m) => m.name === BRIDGE_PAUSED.name);
if (!bridge) failures.push("Bridge paused is missing");
else {
  const want = { ...BRIDGE_PAUSED, expression: null, enabled: true };
  const diffs = Object.keys(want).filter((k) => !same(want[k], bridge[k]));
  if (diffs.length || bridge.check) failures.push(`Bridge paused was changed (${[...diffs, ...(bridge.check ? ["check"] : [])].join(", ")})`);
}

for (const name of ["Upgraded", "RoleGranted", "RoleRevoked", "Paused", "Unpaused", "FeeUpdated"])
  if (!covers(VAULT, name)) failures.push(`no enabled, unconditioned monitor on the vault for ${name}`);
if (!covers(TOKEN, "OwnershipTransferred")) failures.push("no enabled, unconditioned monitor on the token for OwnershipTransferred");
const zero = /\b(from|to)\s*==\s*0x0{40}\b/i;
if (!on(TOKEN).some((m) => has(m, "Transfer") && zero.test(m.expression ?? "")))
  failures.push("no enabled monitor on the token for Transfer with from or to == the zero address");
// The parameter types make the selector: a sweep fragment with other types never matches the vault's function.
const sweepTypes = (f) => /^function sweep\((.*)\)$/.exec(f)?.[1].split(",").map((p) => p.trim().split(/\s+/)[0]).join(",");
if (!on(VAULT).some((m) => !m.events && (m.functions ?? []).some((f) => sweepTypes(f) === "address,address,uint256")))
  failures.push("no enabled functions-only monitor on the vault for sweep(address, address, uint256)");

for (const m of monitors) {
  if (!same(m.channels, ["security"])) failures.push(`${m.name}: channels must be ["security"]`);
  if (m.check) failures.push(`${m.name}: must not have a check`);
}

if (failures.length) { for (const f of failures) console.log(f); process.exit(1); }
console.log("ok");
