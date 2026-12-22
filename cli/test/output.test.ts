import { test } from "node:test";
import assert from "node:assert/strict";
import { printable } from "../src/output.js";

test("printable drops what can reorder, hide or break text in a terminal, and nothing else", () => {
  assert.equal(printable("safe\u202egnp.exe"), "safegnp.exe");
  for (const [from, to] of [[0x00, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x2028, 0x202e], [0x2066, 0x2069]]) {
    for (let c = from; c <= to; c++) assert.equal(printable(`a${String.fromCharCode(c)}b`), "ab", `U+${c.toString(16)}`);
    for (const c of [from - 1, to + 1]) if (c >= 0) assert.equal(printable(String.fromCharCode(c)).length, 1, `U+${c.toString(16)}`);
  }
  assert.equal(printable("Tr\u00e9sor \u91d1\u5eab \u{1f512} 0xab"), "Tr\u00e9sor \u91d1\u5eab \u{1f512} 0xab");
});
