// The usage-attribution headers (lookout-api ADR-0013, section 6) are optional on every /v1 route, and the mock, like
// the API, accepts any value without failing the request.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { startMock } from "./server.js";

// Runs from dist/mock, so the repo root is two levels up.
const doc = parse(readFileSync(fileURLToPath(new URL("../../api/openapi.yaml", import.meta.url)), "utf8"));
const HEADERS = { lookoutClient: "Lookout-Client", lookoutCommand: "Lookout-Command", lookoutSkill: "Lookout-Skill" };

test("the contract documents the three headers as optional request headers on every /v1 path", () => {
  for (const [key, name] of Object.entries(HEADERS)) {
    const p = doc.components.parameters[key];
    assert.deepEqual([p.name, p.in, p.required], [name, "header", false], key);
  }
  const paths = Object.keys(doc.paths).filter((p) => p.startsWith("/v1/"));
  assert.ok(paths.length > 10);
  for (const path of paths) {
    const refs = (doc.paths[path].parameters ?? []).map((p: { $ref?: string }) => p.$ref);
    for (const key of Object.keys(HEADERS)) assert.ok(refs.includes(`#/components/parameters/${key}`), `${path} lacks ${key}`);
  }
});

test("the mock accepts the headers, with any value, and records them", async () => {
  const mock = await startMock();
  try {
    const call = (headers: Record<string, string>) =>
      fetch(`${mock.url}/v1/me`, { headers: { authorization: "Bearer test-token", ...headers } });
    assert.equal((await call({})).status, 200);
    assert.equal((await call({ "lookout-client": "cli/9.9.9", "lookout-command": "whoami", "lookout-skill": "lookout-setup" })).status, 200);
    assert.equal((await call({ "lookout-client": "x".repeat(200), "lookout-command": "rm -rf", "lookout-skill": "?" })).status, 200);
    assert.deepEqual(mock.usage.slice(0, 2), [
      { method: "GET", template: "/v1/me" },
      { method: "GET", template: "/v1/me", client: "cli/9.9.9", command: "whoami", skill: "lookout-setup" },
    ]);
  } finally {
    await mock.close();
  }
});
