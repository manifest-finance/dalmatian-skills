import { EXIT, DalmatianError } from "./errors.js";
import { printableLines } from "./output.js";
import { login, logout, whoami } from "./commands/auth.js";
import { apply, plan, pull } from "./commands/sync.js";
import { alerts, schema, status } from "./commands/info.js";
import { channel, testAlert } from "./commands/channel.js";
import { token } from "./commands/token.js";
import { team } from "./commands/team.js";
import { billing, upgrade } from "./commands/upgrade.js";
import { FEEDBACK_TYPES, feedback } from "./commands/feedback.js";
import { claim, signup } from "./commands/signup.js";
import { account } from "./commands/account.js";
import { plans } from "./commands/plans.js";
import { usageHeaders } from "./usage.js";
import { VERSION, version } from "./version.js";

export interface Io {
  stdout(s: string): void; stderr(s: string): void;
  env: Record<string, string | undefined>; cwd: string;
  promptSecret(label: string): Promise<string>; sleep(ms: number): Promise<void>;
  /** Asks a question and shows what is typed. Set only when a person is at a terminal, so its absence means: do not ask. */
  prompt?(label: string): Promise<string>;
  /** Per-request timeout; defaults to 30000. */
  timeoutMs?: number;
  /** A monotonic clock in milliseconds, for deadlines such as `upgrade status --wait`; defaults to performance.now. */
  now?(): number;
  /** Headers every API call carries to attribute usage (usage.ts); run sets them for the command it runs. */
  usage?: Record<string, string>;
}

/**
 * A command receives its own arguments (without the command name and `--json`) and whether to print JSON. It may return
 * an exit status for a result it has already printed; otherwise it exits 0.
 */
export type Command = (io: Io, args: string[], json: boolean) => Promise<number | void>;

// Register new commands here.
const COMMANDS: Record<string, { summary: string; run: Command }> = {
  login: { summary: "sign in with the device flow (--start, --wait)", run: login },
  signup: { summary: "open an account without signing in (3 monitors, claim within 14 days); --new-account after a session ended or a logout", run: signup },
  claim: { summary: "take over the account dalmatian signup opened, as the signed-in person (--start, --wait, --name <team name>)", run: claim },
  logout: { summary: "forget the stored credentials", run: logout },
  whoami: { summary: "show the signed-in user and team usage", run: whoami },
  team: { summary: "team create <name> [--slug <slug>] | team join [<code>] | team invite [--role <role>] [--label <text>] | team rename <name> [--team <slug>]", run: team },
  pull: { summary: "write the server's monitors to a file (--team, --force, --file)", run: pull },
  plan: { summary: "preview the file's changes (--team, --lookback, --file)", run: plan },
  apply: { summary: "apply the planned changes (--team, --prune, --file)", run: apply },
  status: { summary: "show each monitor's state and recent alerts (--team, --file)", run: status },
  alerts: { summary: "list alerts (--monitor, --since <24h|7d>, --team, --file)", run: alerts },
  schema: { summary: "show the dalmatian.yaml fields, networks, channel types and checks", run: schema },
  channel: { summary: "channel list | channel add <name> --type <type> | channel remove <name> | channel test <name> [--monitor <name>]", run: channel },
  test: { summary: "test <monitor>: send a test alert to each channel the applied monitor alerts, and say if each was delivered (--team, --file)", run: testAlert },
  token: { summary: "token list | token issue <name> [--expires-in-days <n>] | token revoke <id>", run: token },
  plans: { summary: "list the plans: monitor limit and price of each, and which can be bought", run: plans },
  upgrade: { summary: "upgrade --plan <plan> [--start] | upgrade status [--wait]: buy a paid plan through Stripe; without --plan, lists the plans", run: upgrade },
  billing: { summary: "billing | billing status: a team owner's link to cancel, update the card or see invoices; status shows the plan and subscription", run: billing },
  account: { summary: "account delete [--confirm <account>] [--cancel-subscription]: delete your account for good; shows what goes first, then asks in a terminal or needs --confirm with your email address, or with the account id it shows", run: account },
  version: { summary: "version [--min <version>]: print the CLI version; with --min, fail unless it is at least that version", run: version },
  feedback: { summary: `feedback <${FEEDBACK_TYPES.join("|")}> "<message>" [--monitor <name>] [--command "<cmd>"]: tell the Dalmatian team`, run: feedback },
};

const help = () => "usage: dalmatian <command> [--json]\n\ncommands:\n"
  + Object.entries(COMMANDS).map(([n, c]) => `  ${n.padEnd(10)}${c.summary}`).join("\n") + "\n";

export async function run(argv: string[], io: Io): Promise<number> {
  const json = argv.includes("--json");
  const args = argv.filter((a) => a !== "--json");
  try {
    const [name, ...rest] = args;
    if (name === undefined || name === "--help" || name === "-h") { io.stdout(help()); return 0; }
    if (name === "--version" || name === "-v") { io.stdout(`dalmatian ${VERSION}\n`); return 0; }
    if (!Object.hasOwn(COMMANDS, name)) throw new DalmatianError("usage", `unknown command: ${name}`);
    // `dalmatian <command> --help` prints that command's line of the help, so an agent finds it without the docs. Only
    // options before a `--` count: after it, `--help` is a value, such as a feedback message, and is passed through.
    const end = rest.indexOf("--");
    const options = end === -1 ? rest : rest.slice(0, end);
    if (options.includes("--help") || options.includes("-h")) { io.stdout(`usage: dalmatian ${name} [--json]\n  ${COMMANDS[name].summary}\n`); return 0; }
    return await COMMANDS[name].run({ ...io, usage: usageHeaders(name, rest, io.env) }, rest, json) ?? 0;
  } catch (e) {
    let err: DalmatianError;
    if (e instanceof DalmatianError) err = e;
    else if (typeof (e as { code?: unknown })?.code === "string" && (e as { code: string }).code.startsWith("ERR_PARSE_ARGS_")) {
      err = new DalmatianError("usage", (e as Error).message);
    } else err = new DalmatianError("internal", `unexpected error: ${(e as Error)?.message ?? String(e)}`);
    if (json) io.stdout(JSON.stringify(err.toJSON()) + "\n");
    // The message can carry server text, so control characters are dropped before it reaches a terminal.
    else io.stderr(`error[${err.code}]: ${printableLines(err.message)}\n`);
    return EXIT[err.code];
  }
}
