import type { Monitor } from "./server.js";

export interface FieldError { monitor: string; field: string; message: string }
export interface Change { action: "create" | "update" | "delete"; name: string; fields?: string[] }

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const sortedKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortedKeys)
    : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedKeys(v[k])])) : v;
const canon = (v: unknown) => JSON.stringify(sortedKeys(v));
// Only a list of strings is sorted: sorting coerces entries to strings, which throws for {"toString": 1}. validate() rejects the rest.
const sortSet = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? [...v].sort() : v);
const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : v);

// The one normal form used for diffing, storing and plan matching. Unknown keys survive so validation can reject them.
export function normalise(m: unknown): any {
  if (!isObj(m)) return m;
  return {
    ...m,
    ...(typeof m.address === "string" ? { address: m.address.toLowerCase() } : {}),
    ...(Array.isArray(m.addresses) ? { addresses: sortSet(m.addresses.map(lower)) } : {}),
    ...(m.events === undefined ? {} : { events: sortSet(m.events) }),
    ...(m.functions === undefined ? {} : { functions: sortSet(m.functions) }),
    ...(isObj(m.transaction) ? { transaction: { ...m.transaction, status: m.transaction.status ?? "any", expression: m.transaction.expression ?? null } } : {}),
    channels: sortSet(m.channels),
    expression: m.expression === undefined ? null : m.expression,
    enabled: m.enabled === undefined ? true : m.enabled,
  };
}

// Order-independent key of the normalised list.
export function listKey(list: unknown[]): string {
  const norm = list.map((m) => canon(normalise(m)));
  return JSON.stringify(norm.sort());
}

const KNOWN = ["name", "network", "address", "addresses", "events", "functions", "transaction", "expression", "check", "severity", "channels", "enabled", "reason"];
const REQUIRED = ["name", "network", "severity", "channels"];
const STATUSES = ["any", "success", "failure"];
// Control characters, and the Unicode line breaks (NEL, line and paragraph separators) that would start a second line.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u0085\u2028\u2029]/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const FRAGMENT = { events: /^event \w+\(.*\)$/, functions: /^function \w+\(.*\)$/ };
// As the real API: the check's script reads these events by name or position, so a monitor with the check has exactly one.
const TRANSFER = {
  pattern: /^event Transfer\(address indexed \w+, address indexed \w+, uint256 \w+\)$/,
  example: "event Transfer(address indexed from, address indexed to, uint256 value)",
};
const CHECK_EVENTS: Record<string, { pattern: RegExp; example: string }> = {
  eoa_approval: {
    pattern: /^event Approval\(.*\bspender, uint256 (value|amount)\)$/,
    example: "event Approval(address indexed owner, address indexed spender, uint256 value)",
  },
  rate_limit: TRANSFER, supply_change: TRANSFER, balance_below: TRANSFER, reserve_below: TRANSFER,
  oracle_change: {
    pattern: /^event AnswerUpdated\(int256 indexed \w+, uint256 indexed \w+, uint256 \w+\)$/,
    example: "event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)",
  },
};
const SEVERITIES = ["INFO", "HIGH", "CRITICAL"];
const int = (min: number) => (v: unknown) => Number.isInteger(v) && (v as number) >= min;
const windowSeconds = (v: unknown) => int(1)(v) && (v as number) <= 604_800;
const num = (v: unknown) => typeof v === "number" && v > 0;
const pair = (t: (x: unknown) => boolean) => (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(t);
const address = (v: unknown) => typeof v === "string" && ADDRESS.test(v);
const amount = (v: unknown) => typeof v === "string" && /^[0-9]+(\.[0-9]+)?$/.test(v);
const CHECKS: Record<string, Record<string, (v: unknown) => boolean>> = {
  frequency: { window_seconds: windowSeconds, threshold: int(1) },
  rate_limit: {
    direction: (v) => v === "mint" || v === "burn", limit: (v) => typeof v === "string" && /^[0-9]+(\.[0-9]+)?$/.test(v),
    decimals: int(0), window_seconds: windowSeconds,
  },
  supply_change: { percent: num, window_seconds: windowSeconds, decimals: int(0) },
  oracle_change: { percent: num, window_seconds: windowSeconds, decimals: int(0) },
  depeg: {
    pool: (v) => typeof v === "string", token0_decimals: int(0), token1_decimals: int(0),
    warn_band: pair((x) => typeof x === "number"), critical_band: pair((x) => typeof x === "number"),
    feeds: pair((x) => typeof x === "string"),
  },
  balance_below: { holder: address, decimals: int(0), min: amount },
  reserve_below: {
    holder: address, decimals: int(0), reserve: address,
    reserve_function: (v) => typeof v === "string" && /^[A-Za-z_$][A-Za-z0-9_$]*\(\)$/.test(v),
    reserve_decimals: int(0), ratio: num,
  },
  eoa_approval: {},
};

/** Whether a balance check's expression lets through every transfer in or out of the holder, as the real API requires. */
function matchesEveryMove(event: string, expression: unknown, holder: string): boolean {
  if (expression === null || expression === undefined) return true;
  const [from, to] = [...event.matchAll(/address indexed (\w+)/g)].map((p) => `${p[1]} == ${holder}`.toLowerCase());
  const sides = String(expression).split(/\s+OR\s+/).map((side) => side.replace(/[()]/g, "").replace(/\s*==\s*/, " == ").trim().toLowerCase());
  return sides.length === 2 && sides.includes(from) && sides.includes(to);
}

function checkError(c: unknown): string | null {
  if (!isObj(c)) return "check must be an object";
  const spec = typeof c.type === "string" && Object.hasOwn(CHECKS, c.type) ? CHECKS[c.type] : null;
  if (!spec) return `check.type must be one of ${Object.keys(CHECKS).join(", ")}`;
  const unknown = Object.keys(c).filter((k) => k !== "type" && !Object.hasOwn(spec, k));
  if (unknown.length) return `unknown check key ${unknown.join(", ")}`;
  const bad = Object.keys(spec).filter((k) => !spec[k](c[k]));
  return bad.length ? `invalid or missing check parameter ${bad.join(", ")}` : null;
}

// Validates already-normalised monitors. A network outside `networks` is reported separately.
export function validate(list: any[], channels: string[], networks: string[]): { errors: FieldError[]; badNetwork: string | null } {
  const errors: FieldError[] = [];
  let badNetwork: string | null = null;
  const seenNames = new Set<string>();
  list.forEach((m, i) => {
    const id = isObj(m) && typeof m.name === "string" && m.name ? m.name : `#${i}`;
    const err = (field: string, message: string) => errors.push({ monitor: id, field, message });
    if (!isObj(m)) return err("", "monitor must be an object");
    for (const k of Object.keys(m)) if (!KNOWN.includes(k)) err(k, `unknown key ${k}`);
    for (const k of REQUIRED) if (m[k] === undefined) err(k, `${k} is required`);
    if (m.name !== undefined) {
      if (typeof m.name !== "string" || !m.name) err("name", "name must be a non-empty string");
      else if (seenNames.has(m.name)) err("name", `duplicate monitor name ${m.name}`);
      else seenNames.add(m.name);
    }
    if (m.network !== undefined) {
      if (typeof m.network !== "string") err("network", "network must be a string");
      else if (!networks.includes(m.network)) badNetwork ??= m.network;
    }
    if ((m.address === undefined) === (m.addresses === undefined)) err("address", "set exactly one of address and addresses");
    if (m.address !== undefined && !(typeof m.address === "string" && ADDRESS.test(m.address))) {
      err("address", "address must be 0x followed by 40 hex characters");
    }
    if (m.addresses !== undefined) {
      const a = m.addresses;
      if (!Array.isArray(a) || a.some((x: unknown) => typeof x !== "string" || !ADDRESS.test(x))) err("addresses", "addresses must be a list of 0x addresses with 40 hex characters");
      else if (a.length < 2 || a.length > 20) err("addresses", "addresses takes 2 to 20 entries; use address for one");
      else if (new Set(a).size !== a.length) err("addresses", "addresses contains a duplicate entry");
    }
    if (m.events === undefined && m.functions === undefined && m.transaction === undefined) {
      err("events", "set at least one of events, functions and transaction");
    }
    for (const k of ["events", "functions", "channels"] as const) {
      if (m[k] === undefined) continue;
      if (!Array.isArray(m[k]) || m[k].some((x: unknown) => typeof x !== "string")) err(k, `${k} must be an array of strings`);
      else if (new Set(m[k]).size !== m[k].length) err(k, `${k} contains a duplicate entry`);
    }
    for (const k of ["events", "functions"] as const) {
      if (!Array.isArray(m[k]) || m[k].some((x: unknown) => typeof x !== "string")) continue;
      const word = k === "events" ? "event" : "function";
      if (!m[k].length) err(k, `${k} must not be empty; leave it out instead`);
      for (const e of m[k]) if (!FRAGMENT[k].test(e)) err(k, `${word} signature ${JSON.stringify(e)} must look like "${word} name(type arg)"`);
    }
    if (m.transaction !== undefined) {
      const t = m.transaction;
      if (!isObj(t)) err("transaction", "transaction must be an object with status and expression");
      else {
        const unknown = Object.keys(t).filter((k) => k !== "status" && k !== "expression");
        if (unknown.length) err("transaction", `unknown transaction key ${unknown.join(", ")}`);
        if (!STATUSES.includes(t.status)) err("transaction", `transaction.status must be one of ${STATUSES.join(", ")}`);
        if (t.expression !== null && typeof t.expression !== "string") err("transaction", "transaction.expression must be a string or null");
        if (t.status === "failure" && m.events !== undefined) err("transaction", "a failed transaction emits no events, so this monitor could never fire; use functions or drop events");
        // As the real API: the engine reads no receipts, so it cannot tell a reverted transaction from a successful one.
        else if (t.status !== "any" && STATUSES.includes(t.status) && (m.events === undefined || m.functions !== undefined)) err("transaction", `transaction.status "${t.status}" is not supported for this monitor yet: the engine reads no receipts; use "any"`);
        if (typeof t.expression === "string" && t.expression.includes("gas_used")) err("transaction", "transaction.expression must not mention gas_used: the engine would fetch a receipt for every transaction in every block");
      }
    }
    if (m.expression !== null && typeof m.expression !== "string") err("expression", "expression must be a string or null");
    else if (m.expression !== null && m.events === undefined && m.functions === undefined) err("expression", "expression needs events or functions; use transaction.expression instead");
    if (typeof m.enabled !== "boolean") err("enabled", "enabled must be a boolean");
    if (m.severity !== undefined && !SEVERITIES.includes(m.severity)) err("severity", `severity must be one of ${SEVERITIES.join(", ")}`);
    if (Array.isArray(m.channels)) for (const c of m.channels) if (typeof c === "string" && !channels.includes(c)) err("channels", `unknown channel ${c}`);
    const reason = m.reason;
    if (reason !== undefined && !(typeof reason === "string" && reason.trim() && reason.length <= 300 && !CONTROL.test(reason))) {
      err("reason", "reason must be one line of text, 1 to 300 characters");
    }
    if (m.check !== undefined) {
      const e = checkError(m.check); if (e) err("check", e);
      else {
        const need = CHECK_EVENTS[m.check.type];
        if (need && !(Array.isArray(m.events) && m.events.length === 1 && need.pattern.test(m.events[0]) && m.functions === undefined)) {
          err("check", `${m.check.type} needs exactly the event "${need.example}" and no functions`);
        } else if ((m.check.type === "balance_below" || m.check.type === "reserve_below") && m.addresses !== undefined) {
          err("check", `${m.check.type} watches one token: set address, not addresses`);
        } else if ((m.check.type === "balance_below" || m.check.type === "reserve_below") && !matchesEveryMove(m.events[0], m.expression, m.check.holder)) {
          err("check", `${m.check.type} must see every transfer that moves the balance: set expression to null or to "from == <holder> OR to == <holder>", with the event's own parameter names`);
        } else if ((m.check.type === "balance_below" || m.check.type === "reserve_below") && typeof m.transaction?.expression === "string") {
          err("check", `${m.check.type} must see every transfer that moves the balance: set transaction.expression to null`);
        }
      }
    }
  });
  return { errors, badNetwork };
}

export function diff(current: Monitor[], next: Monitor[]): { changes: Change[]; unchanged: number; touched: string[] } {
  const cur = new Map(current.map((m) => [m.name, normalise(m)]));
  const changes: Change[] = [];
  let unchanged = 0;
  for (const m of next) {
    const old = cur.get(m.name);
    if (!old) { changes.push({ action: "create", name: m.name }); continue; }
    const keys = new Set([...Object.keys(old), ...Object.keys(m)]);
    const fields = [...keys].filter((k) => canon((old as any)[k]) !== canon((m as any)[k]));
    if (fields.length) changes.push({ action: "update", name: m.name, fields }); else unchanged++;
  }
  const kept = new Set(next.map((m) => m.name));
  const touched = changes.map((c) => c.name);
  for (const name of cur.keys()) if (!kept.has(name)) changes.push({ action: "delete", name });
  return { changes, unchanged, touched };
}
