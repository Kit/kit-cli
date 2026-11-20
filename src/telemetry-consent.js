/**
 * Consent for usage telemetry (telemetry.js) and error reporting
 * (error-reporting.js). Both stay off until the user opts in, by answering
 * yes to the first-run prompt below or with `kit config set-telemetry true`.
 *
 * Kept apart from telemetry.js so program.js can ask before a command runs
 * without loading the Segment SDK.
 */
import { createInterface } from 'node:readline';
import { getTelemetryConsent, setTelemetryEnabled } from './config.js';
import { isCI } from './update-check.js';
import { freshKeys } from './telemetry-keys.js';

// See freshKeys() in telemetry-keys.js for why this isn't a static import.
const { SEGMENT_WRITE_KEY, SENTRY_DSN } = await freshKeys(import.meta.url);

export const TELEMETRY_NOTICE_URL = 'https://github.com/Kit/kit-cli/blob/main/TELEMETRY.md';

// Commands that never show the prompt: shell completion runs on every
// keypress, and `config set-telemetry` is the user answering it already.
const NEVER_ASK = new Set(['__complete', 'config set-telemetry']);

/**
 * KIT_NO_TELEMETRY and DO_NOT_TRACK opt out for one invocation; the
 * --no-telemetry flag sets KIT_NO_TELEMETRY (see program.js). The
 * DO_NOT_TRACK convention (consoledonottrack.com) treats any value other
 * than unset or "0" as an opt-out.
 */
function optedOutByEnv(env) {
  if (env.KIT_NO_TELEMETRY && env.KIT_NO_TELEMETRY !== '0') return true;
  if (env.DO_NOT_TRACK && env.DO_NOT_TRACK !== '0') return true;
  return false;
}

/** The one gate for both telemetry and error reporting. */
export function telemetryAllowed(env = process.env) {
  if (optedOutByEnv(env)) return false;
  return getTelemetryConsent() === 'granted';
}

/**
 * Whether to ask now. Only an interactive terminal can answer, so any other
 * run, including CI, leaves telemetry off and asks on a later interactive
 * run instead.
 *
 * Builds without a Segment write key or Sentry DSN send nothing, so they
 * don't ask for consent to send data.
 */
export function shouldAskForConsent({
  command,
  env = process.env,
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
} = {}) {
  if (getTelemetryConsent()) return false;
  if (!SEGMENT_WRITE_KEY && !SENTRY_DSN) return false;
  if (NEVER_ASK.has(command)) return false;
  if (optedOutByEnv(env) || isCI(env)) return false;
  // Asking when stdout is piped would block a script or garble a pager.
  return Boolean(stdin.isTTY && stdout.isTTY && stderr.isTTY);
}

const PROMPT = `
Help improve Kit CLI?

If you opt in, kit sends Kit usage data each time a command runs: the
command name, whether it succeeded, how long it took, and your CLI version,
Node.js version and OS, tied to a random install ID. When a command fails
unexpectedly, kit also sends an error report. kit never sends your
command's arguments, flags, or output.

Details: ${TELEMETRY_NOTICE_URL}

Share usage data and error reports with Kit? [y/N] `;

/**
 * Resolves to the line the user typed, or null if stdin closed first.
 * terminal: false leaves Ctrl+C to the TTY driver, so it ends the process
 * with the usual SIGINT exit instead of being swallowed by readline.
 */
function readAnswer(stdin) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: stdin, terminal: false });
    let answer = null;
    rl.once('line', (line) => {
      answer = line;
      rl.close();
    });
    rl.once('close', () => resolve(answer));
  });
}

/**
 * Shows the y/N prompt on stderr when shouldAskForConsent() allows it and
 * saves the answer. Enter, or anything but y/yes, counts as no.
 *
 * Ctrl+D ends stdin for the rest of the process, so a command that reads
 * input afterwards, like `kit init`, would never get any. A closed stdin
 * therefore saves nothing and returns { cancelled: true }, and the caller
 * ends the run. The user is asked again next time.
 *
 * Never throws: if the answer can't be saved, the command still runs, with
 * telemetry off.
 */
export async function askForConsentIfNeeded(options = {}) {
  try {
    if (!shouldAskForConsent(options)) return { cancelled: false };
    const { stdin = process.stdin, stderr = process.stderr } = options;

    stderr.write(PROMPT);
    const answer = await readAnswer(stdin);
    if (answer === null) {
      stderr.write('\nCancelled. kit will ask again next time.\n');
      return { cancelled: true };
    }

    const granted = /^y(es)?$/i.test(answer.trim());
    setTelemetryEnabled(granted);
    stderr.write(
      granted
        ? 'Thanks. Usage data and error reports are on. Run `kit config set-telemetry false` to turn them off.\n\n'
        : 'Usage data and error reports are off. Run `kit config set-telemetry true` to turn them on.\n\n'
    );
  } catch {
    // Best-effort only, like the rest of telemetry.
  }
  return { cancelled: false };
}
