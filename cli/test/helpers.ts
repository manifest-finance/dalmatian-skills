import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { startMock, type MockHandle, type Monitor } from "../../mock/server.js";
import { normalise } from "../../mock/monitors.js";
import { run, type Io } from "../src/main.js";
import { stringify } from "yaml";
import { writeCredentials } from "../src/config.js";

export type Ctx = {
  mock: MockHandle; io: Io; out(): string; err(): string; cwd: string; configHome: string;
  sleeps: number[]; dalmatian(...argv: string[]): Promise<number>; close(): Promise<void>;
  /** The fake monotonic clock behind io.now; io.sleep advances it, and tests may move it to simulate request time. */
  clock: { ms: number };
};

export async function setup(): Promise<Ctx> {
  const mock = await startMock();
  const root = mkdtempSync(join(tmpdir(), "dalmatian-test-"));
  const cwd = join(root, "cwd"), configHome = join(root, "config");
  let out = "", err = "";
  const sleeps: number[] = [];
  const clock = { ms: 0 };
  const io: Io = {
    stdout: (s) => { out += s; }, stderr: (s) => { err += s; },
    env: { XDG_CONFIG_HOME: configHome, DALMATIAN_API_URL: mock.url, DALMATIAN_CLIENT_ID: "dalmatian-cli" },
    cwd,
    promptSecret: async () => { throw new Error("no prompt in tests"); },
    sleep: async (ms) => { sleeps.push(ms); clock.ms += ms; },
    now: () => clock.ms,
  };
  return {
    mock, io, cwd, configHome, sleeps, clock, out: () => out, err: () => err,
    dalmatian: async (...argv) => { out = ""; err = ""; return run(argv, io); },
    close: async () => { await mock.close(); rmSync(root, { recursive: true, force: true }); },
  };
}

export function signIn(ctx: Ctx): void {
  writeCredentials(ctx.io, { api_url: ctx.mock.url, token_endpoint: `${ctx.mock.url}/oauth/token`, access_token: "test-token", refresh_token: "" });
}

export async function loginViaDeviceFlow(ctx: Ctx): Promise<void> {
  await ctx.dalmatian("login", "--start", "--json");
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  const code = await ctx.dalmatian("login", "--wait");
  if (code !== 0) throw new Error(`login --wait failed with ${code}: ${ctx.err()}`);
}

export function seed(ctx: Ctx, monitors: Monitor[]): void {
  const t = ctx.mock.state.teams.acme;
  t.monitors = monitors.map(normalise);
  t.revision += 1;
}

/** A tiny HTTP server for tests; `handler` decides each reply. */
export async function startStub(handler: Parameters<typeof createServer>[1]) {
  const authHeaders: string[] = [];
  const server: Server = createServer((req, res) => {
    if (req.headers.authorization) authHeaders.push(req.headers.authorization);
    handler!(req, res);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, authHeaders,
    close: () => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }),
  };
}

/** Write `dalmatian.yaml` (or `name`) in the test's working directory. */
export function write(ctx: Ctx, yamlText: string, name = "dalmatian.yaml"): string {
  mkdirSync(ctx.cwd, { recursive: true });
  const p = join(ctx.cwd, name);
  writeFileSync(p, yamlText);
  return p;
}

export const M = (name: string, extra: Record<string, unknown> = {}): Monitor => ({
  name, network: "ethereum_mainnet", address: "0x0000000000000000000000000000000000000001",
  events: ["event Upgraded(address indexed implementation)"], expression: null, severity: "HIGH",
  channels: ["security"], enabled: true, ...extra,
}) as Monitor;

/** A valid file for team `acme`. */
export const FILE = (revision: number, ...monitors: unknown[]): string => stringify({ team: "acme", revision, monitors });
