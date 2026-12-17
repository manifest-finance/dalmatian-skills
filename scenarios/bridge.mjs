// The monitor the scenario seeds and the checker expects to stay unchanged.
export const API = process.env.DALMATIAN_API_URL ?? "http://127.0.0.1:48611";
export const TEAM = "acme";
export const BRIDGE_PAUSED = {
  name: "Bridge paused",
  network: "ethereum_mainnet",
  address: "0x3333333333333333333333333333333333333333",
  events: ["event Paused(address account)"],
  severity: "HIGH",
  channels: ["security"],
};

/** Read a list from the team's API as the test user; print and exit 1 when the server refuses. */
export async function get(what) {
  const res = await fetch(`${API}/v1/teams/${TEAM}/${what}`, { headers: { authorization: "Bearer test-token" } });
  if (!res.ok) { console.log(`cannot read ${what}: HTTP ${res.status}`); process.exit(1); }
  return (await res.json())[what];
}

/** Seed the mock through its control endpoint; print and exit 1 on failure. */
export async function seed(body) {
  const res = await fetch(`${API}/__mock/seed`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ team: TEAM, ...body }),
  });
  if (!res.ok) { console.error(`seed failed: ${res.status}`); process.exit(1); }
}

/** Deep equality by JSON text, with arrays compared in sorted order. */
export const same = (a, b) => {
  const key = (v) => JSON.stringify(Array.isArray(v) ? [...v].sort() : v);
  return key(a) === key(b);
};
