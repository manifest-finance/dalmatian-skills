#!/usr/bin/env node
import { DalmatianError } from "./errors.js";
import { run } from "./main.js";
function promptSecret(label) {
    const stdin = process.stdin;
    if (!stdin.isTTY)
        throw new DalmatianError("usage", "run this command yourself in a terminal");
    return new Promise((resolve, reject) => {
        process.stderr.write(`${label}: `);
        let value = "";
        const done = (fn) => { stdin.setRawMode(false); stdin.pause(); stdin.off("data", onData); process.stderr.write("\n"); fn(); };
        const onData = (chunk) => {
            for (const ch of chunk.toString("utf8")) {
                if (ch === "\r" || ch === "\n")
                    return done(() => resolve(value));
                if (ch === "\u0003")
                    return done(() => reject(new DalmatianError("usage", "cancelled")));
                // The input is hidden, so a stray key must not end up in the secret unseen.
                if (ch === "\u001b")
                    return; // an arrow or function key: drop the rest of its escape sequence
                if (ch === "\u007f" || ch === "\b")
                    value = value.slice(0, -1);
                else if (ch >= " ")
                    value += ch;
            }
        };
        stdin.setRawMode(true);
        stdin.resume();
        stdin.on("data", onData);
    });
}
const io = {
    stdout: (s) => { process.stdout.write(s); },
    stderr: (s) => { process.stderr.write(s); },
    env: process.env,
    cwd: process.cwd(),
    promptSecret: async (label) => promptSecret(label),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};
// A reader that stops early (`dalmatian alerts | head`) closes the pipe; that is not worth a stack trace.
for (const s of [process.stdout, process.stderr])
    s.on("error", () => { });
const code = await run(process.argv.slice(2), io);
// A piped stdout or stderr is written asynchronously; exiting before it drains cuts the output.
// An empty write's callback runs after every earlier write has been flushed. process.exit then ends the
// process even if a keep-alive socket is still open.
await Promise.all([process.stdout, process.stderr].map((s) => new Promise((ok) => s.write("", () => ok()))));
process.exit(code);
