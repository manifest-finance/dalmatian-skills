import type { Io } from "./main.js";

/** Print `value` as one JSON line with `--json`, else `text` and a newline. A function defers building text that json mode never shows. */
export const emit = (io: Io, json: boolean, value: object, text: string | (() => string)): void =>
  io.stdout(json ? JSON.stringify(value) + "\n" : (typeof text === "function" ? text() : text) + "\n");
