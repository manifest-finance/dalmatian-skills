import { createServer, type IncomingMessage } from "node:http";
import { randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { assertMatchesContract } from "./contract.js";

export type Severity = "INFO" | "HIGH" | "CRITICAL";
export type Check =
  | { type: "frequency"; window_seconds: number; threshold: number }
  | { type: "rate_limit"; direction: "mint" | "burn"; limit: string; decimals: number; window_seconds: number }
  | { type: "supply_change"; percent: number; window_seconds: number; decimals: number }
  | { type: "oracle_change"; percent: number; window_seconds: number; decimals: number }
  | { type: "depeg"; pool: string; token0_decimals: number; token1_decimals: number;
      warn_band: [number, number]; critical_band: [number, number]; feeds: [string, string] };
export interface Monitor {
  name: string; network: string; address: string; events: string[];
  expression: string | null; check?: Check; severity: Severity;
  channels: string[]; enabled: boolean;
}
export interface MockChannel { name: string; type: string; secret: string }
export interface MockTeam {
  slug: string; name: string; plan: string; members: string[];
  revision: number; monitors: Monitor[]; channels: MockChannel[];
  limit: number | null; alerts: unknown[]; backtest: unknown;
}
export interface MockState { users: Record<string, { id: string; email: string }>; teams: Record<string, MockTeam> }

export interface MockOptions { port?: number; autoApprove?: boolean }
export interface MockHandle {
  url: string; state: MockState; close(): Promise<void>;
  approve(userCode: string): void; deny(userCode: string): void;
  expireAccessTokens(): void;
  revokeAllTokens(): void;
  expireDevice(userCode: string): void;
  slowDownNext(): void;
  seen: Set<string>;
}

const STATUS: Record<string, number> = {
  internal: 500, unauthorized: 401, not_found: 404, stale_revision: 412, plan_required: 409,
  prune_required: 409, validation_failed: 422, unsupported_network: 422, quota_exceeded: 403,
};
class ApiError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

const CHANNEL_TYPES = ["discord", "slack", "webhook"];
const SCHEMA = {
  version: 1,
  networks: ["ethereum_mainnet"],
  severities: ["INFO", "HIGH", "CRITICAL"],
  channel_types: CHANNEL_TYPES,
  checks: {
    frequency: {
      window_seconds: "integer, seconds",
      threshold: "integer, number of events within the window",
    },
    rate_limit: {
      direction: "mint or burn",
      limit: "decimal string, whole token units summed over the window",
      decimals: "integer, token decimals",
      window_seconds: "integer, seconds",
    },
    supply_change: {
      percent: "fraction, 0.05 is 5 percent",
      window_seconds: "integer, seconds",
      decimals: "integer, token decimals",
    },
    oracle_change: {
      percent: "fraction, 0.05 is 5 percent",
      window_seconds: "integer, seconds",
      decimals: "integer, feed decimals",
    },
    depeg: {
      pool: "pool address",
      token0_decimals: "integer, token decimals",
      token1_decimals: "integer, token decimals",
      warn_band: "[low, high], price of token0 in token1",
      critical_band: "[low, high], price of token0 in token1",
      feeds: "[feed0, feed1], oracle feed addresses",
    },
  },
};

interface Ctx { params: string[]; body: any; email: string | null }
type Reply = { status: number; body?: unknown };
interface Route { method: string; template: string; re: RegExp; auth: boolean; handler: (c: Ctx) => Reply }

function seedState(): MockState {
  return {
    users: {
      "dev@example.com": { id: "user_1", email: "dev@example.com" },
      "ops@example.com": { id: "user_2", email: "ops@example.com" },
    },
    teams: {
      acme: {
        slug: "acme", name: "Acme Corp", plan: "starter", members: ["dev@example.com", "ops@example.com"],
        revision: 0, monitors: [], channels: [{ name: "security", type: "discord", secret: "https://hooks.example/security" }],
        limit: 10, alerts: [], backtest: null,
      },
      globex: {
        slug: "globex", name: "Globex", plan: "enterprise", members: [],
        revision: 0, monitors: [], channels: [], limit: null, alerts: [], backtest: null,
      },
    },
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

export async function startMock(opts: MockOptions = {}): Promise<MockHandle> {
  const state = seedState();
  const seen = new Set<string>();
  const accessTokens = new Map<string, { email: string; expired: boolean }>([
    ["test-token", { email: "dev@example.com", expired: false }],
    ["other-token", { email: "ops@example.com", expired: false }],
  ]);
  const refreshTokens = new Map<string, string>();
  type Device = { userCode: string; status: "pending" | "approved" | "denied" | "expired" | "used" };
  const devices = new Map<string, Device>();
  let slowDown = false;
  let url = "";

  const teamFor = (email: string, slug: string): MockTeam => {
    const t = Object.hasOwn(state.teams, slug) ? state.teams[slug] : undefined;
    if (!t || !t.members.includes(email)) throw new ApiError("not_found", "team not found");
    return t;
  };
  const issue = (email: string) => {
    const access_token = randomBytes(16).toString("hex");
    const refresh_token = randomBytes(16).toString("hex");
    accessTokens.set(access_token, { email, expired: false });
    refreshTokens.set(refresh_token, email);
    return { access_token, refresh_token, expires_in: 3600, token_type: "Bearer" };
  };
  const byUserCode = (uc: string) => [...devices.values()].find((d) => d.userCode === uc);

  const routes: Route[] = [];
  const route = (method: string, template: string, auth: boolean, handler: (c: Ctx) => Reply) =>
    routes.push({ method, template, auth, handler, re: new RegExp("^" + template.replace(/\{\w+\}/g, "([^/]+)") + "$") });

  route("GET", "/.well-known/oauth-authorization-server", false, () => ({
    status: 200,
    body: { issuer: url, device_authorization_endpoint: `${url}/oauth/device`, token_endpoint: `${url}/oauth/token` },
  }));
  route("GET", "/v1/me", true, (c) => {
    const u = state.users[c.email!];
    return { status: 200, body: {
      user: { id: u.id, email: u.email },
      teams: Object.values(state.teams).filter((t) => t.members.includes(u.email)).map((t) => ({
        slug: t.slug, name: t.name, plan: t.plan, monitors: { current: t.monitors.length, limit: t.limit },
      })),
    } };
  });
  route("GET", "/v1/schema", true, () => ({ status: 200, body: SCHEMA }));
  route("GET", "/v1/teams/{team}/channels", true, (c) => ({
    status: 200,
    body: { channels: teamFor(c.email!, decodeURIComponent(c.params[0])).channels.map(({ name, type }) => ({ name, type })) },
  }));
  route("POST", "/v1/teams/{team}/channels", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    const { name, type, secret } = c.body ?? {};
    if (typeof name !== "string" || !name) throw new ApiError("validation_failed", "name is required");
    if (!CHANNEL_TYPES.includes(type)) throw new ApiError("validation_failed", `type must be one of ${CHANNEL_TYPES.join(", ")}`);
    if (typeof secret !== "string" || !secret) throw new ApiError("validation_failed", "secret is required");
    if (t.channels.some((ch) => ch.name === name)) throw new ApiError("validation_failed", `channel ${name} already exists`);
    t.channels.push({ name, type, secret });
    return { status: 201, body: { name, type } };
  });
  route("DELETE", "/v1/teams/{team}/channels/{name}", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    const name = decodeURIComponent(c.params[1]);
    if (!t.channels.some((ch) => ch.name === name)) throw new ApiError("not_found", `channel ${name} not found`);
    if (t.monitors.some((m) => m.channels.includes(name))) throw new ApiError("validation_failed", `channel ${name} is used by a monitor`);
    t.channels = t.channels.filter((ch) => ch.name !== name);
    return { status: 204 };
  });

  const oauth = (status: number, body: unknown): Reply => ({ status, body });
  const oauthErr = (error: string) => oauth(400, { error });
  const oauthRoutes = async (method: string, path: string, form: URLSearchParams): Promise<Reply | null> => {
    if (method !== "POST") return null;
    if (path === "/oauth/device") {
      if (form.get("client_id") !== "lookout-cli") return oauthErr("invalid_client");
      const device_code = randomUUID();
      const user_code = randomBytes(4).toString("hex").toUpperCase().replace(/(.{4})/, "$1-");
      devices.set(device_code, { userCode: user_code, status: opts.autoApprove ? "approved" : "pending" });
      return oauth(200, {
        device_code, user_code, verification_uri: `${url}/device`,
        verification_uri_complete: `${url}/device?user_code=${user_code}`, expires_in: 600, interval: 1,
      });
    }
    if (path === "/oauth/token") {
      const grant = form.get("grant_type");
      if (grant === "urn:ietf:params:oauth:grant-type:device_code") {
        const d = devices.get(form.get("device_code") ?? "");
        if (!d || d.status === "used") return oauthErr("invalid_grant");
        if (slowDown) { slowDown = false; return oauthErr("slow_down"); }
        if (d.status === "pending") return oauthErr("authorization_pending");
        if (d.status === "denied") return oauthErr("access_denied");
        if (d.status === "expired") return oauthErr("expired_token");
        d.status = "used";
        return oauth(200, issue("dev@example.com"));
      }
      if (grant === "refresh_token") {
        const rt = form.get("refresh_token") ?? "";
        const email = refreshTokens.get(rt);
        if (!email) return oauthErr("invalid_grant");
        refreshTokens.delete(rt);
        return oauth(200, issue(email));
      }
      return oauthErr("unsupported_grant_type");
    }
    return null;
  };

  const server = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const send = (status: number, body: unknown, template = path) => {
      seen.add(`${method} ${template} ${status}`);
      res.writeHead(status, body === undefined ? {} : { "content-type": "application/json" });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    try {
      const raw = await readBody(req);
      if (path.startsWith("/oauth/")) {
        const r = await oauthRoutes(method, path, new URLSearchParams(raw));
        return r ? send(r.status, r.body) : send(404, { error: "not_found" });
      }
      const match = routes.map((r) => ({ r, m: r.method === method ? r.re.exec(path) : null })).find((x) => x.m);
      let reply: Reply;
      if (!match) reply = { status: 404, body: { error: { code: "not_found", message: `no route ${method} ${path}` } } };
      else {
        const { r, m } = match;
        try {
          let email: string | null = null;
          if (r.auth) {
            const tok = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
            const entry = tok ? accessTokens.get(tok) : undefined;
            if (!entry || entry.expired) throw new ApiError("unauthorized", "missing or invalid bearer token");
            email = entry.email;
          }
          let body: any;
          if (raw && r.method === "POST") {
            try { body = JSON.parse(raw); } catch { throw new ApiError("validation_failed", "body is not valid JSON"); }
          }
          reply = r.handler({ params: m!.slice(1), body, email });
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          reply = { status: STATUS[e.code], body: { error: { code: e.code, message: e.message } } };
        }
        try {
          assertMatchesContract(method, r.template, reply.status, reply.body);
        } catch (e) {
          return send(500, { error: { code: "internal", message: (e as Error).message } }, r.template);
        }
        return send(reply.status, reply.body, r.template);
      }
      send(reply.status, reply.body);
    } catch (e) {
      send(500, { error: { code: "internal", message: (e as Error).message } });
    }
  });

  await new Promise<void>((ok) => server.listen(opts.port ?? 0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const setStatus = (uc: string, status: Device["status"]) => {
    const d = byUserCode(uc);
    if (!d) throw new Error(`unknown user code ${uc}`);
    d.status = status;
  };
  return {
    url, state, seen,
    close: () => new Promise((ok) => { server.close(() => ok()); server.closeAllConnections(); }),
    approve: (uc) => setStatus(uc, "approved"),
    deny: (uc) => setStatus(uc, "denied"),
    expireDevice: (uc) => setStatus(uc, "expired"),
    expireAccessTokens: () => { for (const t of accessTokens.values()) t.expired = true; },
    revokeAllTokens: () => { accessTokens.clear(); refreshTokens.clear(); },
    slowDownNext: () => { slowDown = true; },
  };
}
