import { Command } from 'commander';
import chalk from 'chalk';
import { accountCommand, configCommand, setupSkillCommand } from './commands/account.js';
import { loginCommand, logoutCommand } from './commands/auth.js';
import { appsCommand } from './commands/apps.js';
import { bulkCommand } from './commands/bulk.js';
import { subscribersCommand } from './commands/subscribers.js';
import { tagsCommand } from './commands/tags.js';
import { formsCommand } from './commands/forms.js';
import { sequencesCommand } from './commands/sequences.js';
import { broadcastsCommand } from './commands/broadcasts.js';
import { customFieldsCommand } from './commands/custom-fields.js';
import { kitFieldsCommand } from './commands/kit-fields.js';
import { purchasesCommand } from './commands/purchases.js';
import { webhooksCommand } from './commands/webhooks.js';
import { segmentsCommand } from './commands/segments.js';
import { emailTemplatesCommand } from './commands/email-templates.js';
import { postsCommand } from './commands/posts.js';
import { snippetsCommand } from './commands/snippets.js';
import { upgradeCommand } from './commands/upgrade.js';
import { apiCommand } from './commands/api.js';
import { doctorCommand } from './commands/doctor.js';
import { initCommand } from './commands/init.js';
import { completionCommand, completeCommand } from './commands/completion.js';

// Imported, not just re-exported, because buildProgram() below uses it.
import { VERSION } from './package-info.js';
// current-command.js, not telemetry.js: this hook runs on every single
// invocation (--help, --version, telemetry disabled, all of it), so it must
// not have to load telemetry.js's Segment SDK import just to reach two
// accessor functions.
import { setCurrentCommand } from './current-command.js';

export { VERSION };

/**
 * Builds the whole command tree.
 *
 * Kept apart from bin/kit.js so tests can walk the tree without parsing argv.
 */
export function buildProgram() {
  const program = new Command();

  program.hook('preAction', async (thisCommand, actionCommand) => {
    const command = commandPath(actionCommand);
    setCurrentCommand(command);
    // The flag means the same as KIT_NO_TELEMETRY=1 for this run, so
    // telemetry, error reporting, and the consent prompt all honor it through
    // the one check in telemetry-consent.js.
    if (thisCommand.opts().telemetry === false) process.env.KIT_NO_TELEMETRY = '1';
    // Imported here, not statically, so --help and --version never load it.
    const { askForConsentIfNeeded } = await import('./telemetry-consent.js');
    const { cancelled } = await askForConsentIfNeeded({ command });
    if (cancelled) process.exit(1);
  });

  program
    .name('kit')
    .description('CLI for the Kit (ConvertKit) email marketing API (V4)')
    .version(VERSION)
    .option('--no-telemetry', 'turn off usage data and error reports for this run');

  program.addHelpText('before', `${chalk.hex('#44B1FF').bold('kit')} — CLI for Kit (ConvertKit)\n`);

  // Root help groups. Commander lists a command under the most recent
  // commandsGroup() heading, so registration order here is display order.
  // Setup follows the first-run flow. Resources stay alphabetical.
  program.commandsGroup('Setup:');
  program.addCommand(initCommand());
  program.addCommand(loginCommand());
  program.addCommand(logoutCommand());
  program.addCommand(accountCommand());
  program.addCommand(configCommand());
  program.addCommand(setupSkillCommand());
  program.addCommand(completionCommand());

  program.commandsGroup('Resources:');
  program.addCommand(appsCommand());
  program.addCommand(broadcastsCommand());
  program.addCommand(customFieldsCommand());
  program.addCommand(emailTemplatesCommand());
  program.addCommand(formsCommand());
  program.addCommand(kitFieldsCommand());
  program.addCommand(postsCommand());
  program.addCommand(purchasesCommand());
  program.addCommand(segmentsCommand());
  program.addCommand(sequencesCommand());
  program.addCommand(snippetsCommand());
  program.addCommand(subscribersCommand());
  program.addCommand(tagsCommand());
  program.addCommand(webhooksCommand());

  program.commandsGroup('Advanced:');
  program.addCommand(apiCommand());
  program.addCommand(bulkCommand());

  program.commandsGroup('Maintenance:');
  program.addCommand(doctorCommand());
  program.addCommand(upgradeCommand());
  // Commander creates the implicit `help [command]` lazily, when help renders,
  // and by then no commandsGroup() applies to it. Creating it here puts it in
  // this group instead of alone under a bare "Commands:" heading.
  program.helpCommand(true);

  program.addCommand(completeCommand(program), { hidden: true });

  return program;
}

/**
 * Every command path in the tree, as space-separated strings (e.g.
 * "sequences emails create"). Used by scripts/spec-coverage.test.js.
 * scripts/cli-surface.js keeps its own separate walk, since it also needs
 * each command's arguments and options, not just its path.
 */
export function commandPaths(cmd, prefix = []) {
  const paths = [];
  for (const child of cmd.commands) {
    if (child.name() === 'help') continue;
    const path = [...prefix, child.name()];
    paths.push(path.join(' '));
    paths.push(...commandPaths(child, path));
  }
  return paths;
}

/**
 * The path of a single already-resolved command node, e.g. "tags list".
 * Returns '' for the root program itself, which has no parent to walk from.
 */
export function commandPath(cmd) {
  const parts = [];
  let node = cmd;
  while (node && node.parent) {
    parts.unshift(node.name());
    node = node.parent;
  }
  return parts.join(' ');
}
