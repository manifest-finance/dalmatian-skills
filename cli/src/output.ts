import type { Io } from "./main.js";

/**
 * Drop from a server-supplied string what can change how a terminal shows it: C0 and C1 control characters, line and
 * paragraph separators, bidirectional overrides and isolates, and zero-width characters.
 */
export const printable = (s: string): string => s.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, "");

/** A server's ISO 8601 UTC time as "YYYY-MM-DD HH:MM UTC". */
export const utc = (iso: string): string => `${printable(iso).slice(0, 16).replace("T", " ")} UTC`;

/** As printable, but keeps line breaks: for multi-line text such as an error listing several fields. */
export const printableLines = (s: string): string => s.split("\n").map(printable).join("\n");

/** Print `value` as one JSON line with `--json`, else `text` and a newline. A function defers building text that json mode never shows. */
export const emit = (io: Io, json: boolean, value: object, text: string | (() => string)): void =>
  io.stdout(json ? JSON.stringify(value) + "\n" : (typeof text === "function" ? text() : text) + "\n");
