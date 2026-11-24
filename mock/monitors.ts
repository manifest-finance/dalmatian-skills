import type { Monitor } from "./server.js";

export interface FieldError { monitor: string; field: string; message: string }
export interface Change { action: "create" | "update" | "delete"; name: string; fields?: string[] }

const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const sortedKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortedKeys)
    : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedKeys(v[k])])) : v;
const canon = (v: unknown) => JSON.stringify(sortedKeys(v));
const sortSet = (v: unknown) => (Array.isArray(v) ? [...v].sort() : v);

// The one normal form used for diffing, storing and plan matching. Unknown keys survive so validation can reject them.
export function normalise(m: unknown): any {
  if (!isObj(m)) return m;
  return {
    ...m,
    address: typeof m.address === "string" ? m.address.toLowerCase() : m.address,
    events: sortSet(m.events),
    channels: sortSet(m.channels),
    expression: m.expression === undefined ? null : m.expression,
    enabled: m.enabled === undefined ? true : m.enabled,
  };
}

export const prepare = (list: unknown[]): any[] => list.map(normalise);

// Order-independent key of the normalised list.
export function listKey(list: unknown[]): string {
  const norm = prepare(list).map((m) => canon(m));
  return JSON.stringify(norm.sort());
}

const KNOWN = ["name", "network", "address", "events", "expression", "check", "severity", "channels", "enabled"];
const REQUIRED = ["name", "network", "address", "events", "severity", "channels"];
const SEVERITIES = ["INFO", "HIGH", "CRITICAL"];
const int = (min: number) => (v: unknown) => Number.isInteger(v) && (v as number) >= min;
const num = (v: unknown) => typeof v === "number" && v > 0;
const pair = (t: (x: unknown) => boolean) => (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(t);
const CHECKS: Record<string, Record<string, (v: unknown) => boolean>> = {
  frequency: { window_seconds: int(1), threshold: int(1) },
  rate_limit: {
    direction: (v) => v === "mint" || v === "burn", limit: (v) => typeof v === "string" && /^[0-9]+(\.[0-9]+)?$/.test(v),
    decimals: int(0), window_seconds: int(1),
  },
  supply_change: { percent: num, window_seconds: int(1), decimals: int(0) },
  oracle_change: { percent: num, window_seconds: int(1), decimals: int(0) },
  depeg: {
    pool: (v) => typeof v === "string", token0_decimals: int(0), token1_decimals: int(0),
    warn_band: pair((x) => typeof x === "number"), critical_band: pair((x) => typeof x === "number"),
    feeds: pair((x) => typeof x === "string"),
  },
};

function checkError(c: unknown): string | null {
  if (!isObj(c)) return "check must be an object";
  const spec = typeof c.type === "string" && Object.hasOwn(CHECKS, c.type) ? CHECKS[c.type] : null;
  if (!spec) return `check.type must be one of ${Object.keys(CHECKS).join(", ")}`;
  const unknown = Object.keys(c).filter((k) => k !== "type" && !(k in spec));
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
    if (m.address !== undefined && !(typeof m.address === "string" && /^0x[0-9a-fA-F]{40}$/.test(m.address))) {
      err("address", "address must be 0x followed by 40 hex characters");
    }
    for (const k of ["events", "channels"] as const) {
      if (m[k] === undefined) continue;
      if (!Array.isArray(m[k]) || m[k].some((x: unknown) => typeof x !== "string")) err(k, `${k} must be an array of strings`);
      else if (new Set(m[k]).size !== m[k].length) err(k, `${k} contains a duplicate entry`);
    }
    if (Array.isArray(m.events) && m.events.every((x: unknown) => typeof x === "string")) {
      if (!m.events.length) err("events", "events must not be empty");
      for (const e of m.events) if (!/^event \w+\(.*\)$/.test(e)) err("events", `event signature ${JSON.stringify(e)} must look like "event Name(type arg)"`);
    }
    if (m.expression !== null && typeof m.expression !== "string") err("expression", "expression must be a string or null");
    if (typeof m.enabled !== "boolean") err("enabled", "enabled must be a boolean");
    if (m.severity !== undefined && !SEVERITIES.includes(m.severity)) err("severity", `severity must be one of ${SEVERITIES.join(", ")}`);
    if (Array.isArray(m.channels)) for (const c of m.channels) if (typeof c === "string" && !channels.includes(c)) err("channels", `unknown channel ${c}`);
    if (m.check !== undefined) { const e = checkError(m.check); if (e) err("check", e); }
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
