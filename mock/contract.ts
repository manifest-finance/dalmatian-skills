import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import Ajv2020 from "ajv/dist/2020.js";

const ID = "https://dalmatian.invalid/openapi";
// Runs from dist/mock/contract.js, so the repo root is two levels up.
const doc = parse(readFileSync(fileURLToPath(new URL("../../api/openapi.yaml", import.meta.url)), "utf8"));
const ajv = new (Ajv2020 as unknown as typeof Ajv2020.default)({ strict: false, allErrors: true });
ajv.addSchema({ $id: ID, ...doc });

/** api/openapi.yaml, parsed. */
export const contract = doc;

export function documentedOperations(): { method: string; path: string; summary?: string; needsToken: boolean; statuses: number[] }[] {
  return Object.entries<any>(doc.paths).flatMap(([path, ops]) =>
    // A path item's `parameters` apply to its operations; it is not an operation itself.
    Object.entries<any>(ops).filter(([key]) => key !== "parameters").map(([method, op]) => ({
      method: method.toUpperCase(), path, summary: op.summary,
      // An operation's own `security` replaces the document's; an empty list means no token.
      needsToken: (op.security ?? doc.security).length > 0, statuses: Object.keys(op.responses).map(Number),
    })));
}

export function assertMatchesContract(method: string, pathTemplate: string, status: number, body: unknown): void {
  const res = doc.paths?.[pathTemplate]?.[method.toLowerCase()]?.responses?.[String(status)];
  if (!res) throw new Error(`contract: ${method} ${pathTemplate} ${status} is not documented`);
  const schema = res.content?.["application/json"]?.schema;
  if (!schema) {
    if (body !== undefined) throw new Error(`contract: ${method} ${pathTemplate} ${status} documents no body`);
    return;
  }
  const validate = ajv.getSchema(ID + schema.$ref) ?? ajv.compile({ $ref: ID + schema.$ref });
  if (!validate(body)) {
    throw new Error(`contract: ${method} ${pathTemplate} ${status} mismatch: ${ajv.errorsText(validate.errors)}`);
  }
}
