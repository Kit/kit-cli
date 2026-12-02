#!/usr/bin/env node

import chalk from 'chalk';
import { buildProgram } from '../src/program.js';
import { noticeIfOutdated, refreshLatestInBackground } from '../src/update-check.js';

if (process.argv.includes('--kit')) {
  console.log('');
  console.log(chalk.hex('#44B1FF').bold('  kit'));
  console.log(chalk.dim('  you found the hidden corner of the CLI.'));
  console.log(chalk.dim('  thanks for using kit — happy sending.'));
  console.log('');
  process.exit(0);
}

// Commands that show no update notice and make no background request:
// - `kit upgrade` reports the new version itself, so the notice would say it twice.
// - `kit __complete` runs on every Tab press. The completion scripts don't
//   redirect stderr, so a notice would land in the middle of the prompt. A
//   registry request would also keep the prompt waiting until it settles.
const QUIET_COMMANDS = new Set(['upgrade', '__complete']);
const quiet = QUIET_COMMANDS.has(process.argv[2]);

// Reads the cache only, so it never adds latency or a failure mode.
if (!quiet) noticeIfOutdated();

await buildProgram().parseAsync();

// Warms the cache for the next run. Not awaited, and at most once a day.
if (!quiet) refreshLatestInBackground();
