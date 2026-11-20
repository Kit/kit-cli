import { createInterface } from 'node:readline';
import chalk from 'chalk';

let promptStreamsOverride = null;

/**
 * Replaces the streams the prompt reads from and writes to. Tests use this to
 * stand in for a terminal. Pass null to go back to the real stdin and stderr.
 */
export function setPromptStreams(streams) {
  promptStreamsOverride = streams;
}

function promptStreams() {
  return promptStreamsOverride ?? { input: process.stdin, output: process.stderr };
}

export function addForceOption(cmd, description = 'skip the confirmation prompt (required outside an interactive terminal)') {
  return cmd.option('--force', description);
}

/**
 * Stops a destructive or bulk command until a person says yes to it.
 *
 * `action` completes the sentence "This would ...", e.g. "delete broadcast 12".
 * `warning` is an optional sentence shown after it, e.g. "This cannot be undone."
 *
 * The prompt goes to stderr, never stdout, so piped JSON output stays clean.
 * With no terminal to ask, the command refuses rather than going ahead, so a
 * script or an agent has to pass --force on purpose. Returns only when the
 * command may proceed. Otherwise it exits 1 before anything is sent.
 */
export async function confirmOrExit({ action, warning }, opts) {
  if (opts.force) return;

  const { input, output } = promptStreams();
  const detail = warning ? ` ${warning}` : '';

  if (!input.isTTY || !output.isTTY) {
    console.error(chalk.red(`Error: Refusing to ${action} without confirmation.${detail}`));
    console.error(
      'To go ahead, run this command in an interactive terminal and answer the prompt, ' +
        'or pass --force once a person has approved this action.'
    );
    process.exit(1);
  }

  const question = `${action.charAt(0).toUpperCase()}${action.slice(1)}?${detail} [y/N] `;
  if (!(await askYesNo(question, input, output))) {
    console.error('Cancelled. Nothing was changed.');
    process.exit(1);
  }
}

/**
 * `terminal: false` leaves line editing and echo to the terminal itself, so
 * Ctrl-C reaches the process as a normal SIGINT and ends it before anything
 * is sent. Ctrl-D closes the input, which counts as no.
 *
 * Listens for 'line' rather than awaiting rl.question(): when the input ends
 * right after the answer, 'close' fires before question()'s promise settles.
 */
async function askYesNo(question, input, output) {
  const rl = createInterface({ input, output, terminal: false });
  output.write(question);
  const answer = await new Promise((resolve) => {
    rl.once('line', resolve);
    rl.once('close', () => resolve(null));
  });
  rl.close();
  if (answer === null) output.write('\n');
  return /^y(es)?$/i.test((answer ?? '').trim());
}
