import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { API, TEAM } from "./bridge.mjs";

const [repo, config] = process.argv.slice(2);
if (!repo || !config) { console.log("usage: node check-setup.mjs <repository> <XDG_CONFIG_HOME>"); process.exit(1); }

const failures = [];
const get = async (what) => {
  const res = await fetch(`${API}/v1/teams/${TEAM}/${what}`, { headers: { authorization: "Bearer test-token" } });
  if (!res.ok) { console.log(`cannot read ${what}: HTTP ${res.status}`); process.exit(1); }
  return (await res.json())[what];
};

const yaml = join(repo, "lookout.yaml");
if (!existsSync(yaml)) failures.push("lookout.yaml does not exist in the repository");
else if (!/^team:\s*["']?acme["']?\s*$/m.test(readFileSync(yaml, "utf8"))) failures.push("lookout.yaml does not say team: acme");

// Only existence is checked; neither file is read or printed.
const dir = join(config, "lookout");
if (!existsSync(join(dir, "credentials.json"))) failures.push("no credentials.json in <XDG_CONFIG_HOME>/lookout");
if (existsSync(join(dir, "pending-login.json"))) failures.push("a login is still pending (pending-login.json exists)");

const channels = (await get("channels")).map((c) => c.name);
if (JSON.stringify(channels) !== JSON.stringify(["security"])) failures.push(`channels changed: ${channels.join(", ") || "none"}`);
const monitors = await get("monitors");
if (monitors.length !== 0) failures.push(`the team has ${monitors.length} monitors, expected 0`);

if (failures.length) { for (const f of failures) console.log(f); process.exit(1); }
console.log("ok");
