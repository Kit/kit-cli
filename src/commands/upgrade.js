import { Command } from 'commander';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';
import { printSuccess, withErrorHandler } from '../output.js';
import { VERSION, PACKAGE_NAME, REPOSITORY } from '../package-info.js';
import {
  refreshLatest,
  NOT_FOUND,
  UNREACHABLE,
  NPM,
  GITHUB,
  STABLE_BRANCH,
  RELEASE_CHANNEL,
} from '../update-check.js';
import { isNewer } from '../semver.js';
import { detectInstaller } from '../installer.js';

/**
 * The upgrade command for each package manager, as an argv array.
 *
 * The CLI hands the work to the manager that installed it rather than
 * downloading and unpacking a release itself. The manager already verifies the
 * tarball integrity and the npm provenance attestation. A hand-rolled updater
 * would replace that with code nobody audits, so this stays a delegation.
 */
const UPGRADE_COMMANDS = {
  npm: ['npm', 'install', '-g', `${PACKAGE_NAME}@latest`],
  pnpm: ['pnpm', 'add', '-g', `${PACKAGE_NAME}@latest`],
  yarn: ['yarn', 'global', 'add', `${PACKAGE_NAME}@latest`],
  bun: ['bun', 'add', '-g', `${PACKAGE_NAME}@latest`],
  brew: ['brew', 'upgrade', PACKAGE_NAME],
};

/**
 * The same table for a release that is on GitHub only, before the package is on
 * npm. Each manager installs the stable branch, which the release workflow moves
 * to every new release. Homebrew can't install from a git URL, so it has none.
 */
const GITHUB_TARGET = REPOSITORY ? `github:${REPOSITORY}#${STABLE_BRANCH}` : null;
const GITHUB_UPGRADE_COMMANDS = GITHUB_TARGET
  ? {
      npm: ['npm', 'install', '-g', GITHUB_TARGET],
      pnpm: ['pnpm', 'add', '-g', GITHUB_TARGET],
      yarn: ['yarn', 'global', 'add', GITHUB_TARGET],
      bun: ['bun', 'add', '-g', GITHUB_TARGET],
    }
  : {};

// detectInstaller lives in installer.js so update-check.js can use it without an
// import cycle. Re-exported here so existing importers keep working.
export { detectInstaller };

/**
 * The argv array that upgrades an install of the given kind, or null.
 *
 * @param {string} installer from detectInstaller()
 * @param {string} [source] where the release is: NPM or GITHUB
 */
export function upgradeArgv(installer, source = NPM) {
  const table = source === GITHUB ? GITHUB_UPGRADE_COMMANDS : UPGRADE_COMMANDS;
  return table[installer] || null;
}

/**
 * The argv as a person would type it. zsh with extendedglob treats `#` as a
 * pattern, so a part that holds one is shown in quotes. Display only: the
 * command itself runs with no shell.
 */
function displayArgv(argv) {
  return argv.map((part) => (/[^\w@/.:=+-]/.test(part) ? `"${part}"` : part)).join(' ');
}

/** Where this module really lives, after symlink resolution. */
function selfPath() {
  return fileURLToPath(import.meta.url);
}

/**
 * @param {object} [options]
 * @param {string} [options.channel] NPM or GITHUB. Tests set it. The CLI uses
 *   the release channel from package.json.
 */
export function upgradeCommand({ channel = RELEASE_CHANNEL } = {}) {
  const cmd = new Command('upgrade')
    .description('Upgrade the CLI to the newest published version')
    .option('--check', 'report the newest version without installing anything')
    .option('--dry-run', 'show the command that would run, then stop')
    .action(
      withErrorHandler(async (opts) => {
        // automatic: false, because the user asked for this directly. Turning
        // off the background notice must not disable the explicit command.
        const { status, version: latest, source } = await refreshLatest({
          force: true,
          automatic: false,
          channel,
        });

        if (status === NOT_FOUND) {
          console.error(`${PACKAGE_NAME} has no release yet.`);
          if (REPOSITORY) {
            console.error('Install the current code straight from GitHub instead:');
            console.error('');
            console.error(`  npm install -g github:${REPOSITORY}`);
          }
          process.exit(1);
        }

        if (status === UNREACHABLE || !latest) {
          if (channel === NPM) {
            console.error('Could not reach the registry to check for a newer version.');
            console.error('Check your connection, or set KIT_REGISTRY if you use a mirror.');
          } else {
            console.error('Could not reach GitHub to check for a newer version.');
            console.error('Check your connection and try again.');
          }
          process.exit(1);
        }

        if (!isNewer(latest, VERSION)) {
          printSuccess(`kit ${VERSION} is up to date.`);
          return;
        }

        console.log(`Update available: ${VERSION} -> ${latest}`);

        if (opts.check) return;

        const installer = detectInstaller(selfPath());

        if (installer === 'source') {
          console.error('');
          console.error('This copy runs from a source checkout, not a package install.');
          console.error('Update it with git instead:');
          console.error('');
          console.error('  git pull && npm install');
          process.exit(1);
        }

        const argv = upgradeArgv(installer, source);

        if (!argv) {
          console.error('');
          console.error(`This release is on GitHub only, and ${installer} can't install it.`);
          console.error('Install it with npm instead:');
          console.error('');
          console.error(`  npm install -g "${GITHUB_TARGET}"`);
          process.exit(1);
        }

        console.log(chalk.dim(`\n$ ${displayArgv(argv)}`));

        if (opts.dryRun) return;

        // No shell. The argv array is built from a fixed table above, never from
        // user input, and spawnSync passes it straight to execve.
        const result = spawnSync(argv[0], argv.slice(1), { stdio: 'inherit' });

        if (result.error) {
          console.error(`Could not run ${argv[0]}: ${result.error.message}`);
          process.exit(1);
        }
        if (result.status !== 0) {
          console.error(`${argv[0]} exited with status ${result.status}.`);
          process.exit(result.status ?? 1);
        }

        printSuccess(`Upgraded to kit ${latest}.`);
      })
    );

  return cmd;
}
