#!/usr/bin/env node
import { createInterface } from "node:readline";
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
const cancelled = () => new DalmatianError("usage", "cancelled");
/**
 * Drops what was typed or pasted before a question was shown: it cannot be an answer to it. The terminal holds such input
 * until something reads it, and raw mode also hands over a line that has no Enter yet.
 */
function dropEarlyInput() {
    const stdin = process.stdin;
    return new Promise((resolve, reject) => {
        const done = (fn) => { clearTimeout(timer); stdin.off("data", onData); stdin.pause(); stdin.setRawMode(false); fn(); };
        const onData = (chunk) => { if (chunk.includes("\u0003"))
            done(() => reject(cancelled())); };
        const timer = setTimeout(() => done(resolve), 100);
        stdin.setRawMode(true);
        stdin.on("data", onData);
        stdin.resume();
    });
}
/** Ctrl-C and Ctrl-D cancel. The question goes to stderr, so standard output holds only results. */
async function prompt(label) {
    await dropEarlyInput();
    return new Promise((resolve, reject) => {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        rl.on("SIGINT", () => rl.close());
        rl.on("close", () => { process.stderr.write("\n"); reject(cancelled()); });
        rl.question(`${label}: `, (answer) => { resolve(answer); rl.removeAllListeners("close"); rl.close(); });
    });
}
/** A person must see what they are asked about, so a redirected output counts as no terminal too. */
const terminal = process.stdin.isTTY && process.stdout.isTTY && process.stderr.isTTY;
const io = {
    stdout: (s) => { process.stdout.write(s); },
    stderr: (s) => { process.stderr.write(s); },
    env: process.env,
    cwd: process.cwd(),
    promptSecret: async (label) => promptSecret(label),
    ...(terminal && { prompt }),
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
