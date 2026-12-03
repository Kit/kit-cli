import Table from 'cli-table3';
import chalk from 'chalk';
import { Option } from 'commander';
import { getDefaultFormat, getPerPage } from './config.js';
import { getCurrentCommand } from './current-command.js';

// telemetry.js and error-reporting.js are imported dynamically, inside
// withErrorHandler() below, instead of statically here. output.js is
// imported by every command file, which program.js in turn imports eagerly
// — a static import here would load the Segment SDK (and inherit its
// top-level await) on every single invocation, including `--help` and
// `--version`, which never call a wrapped action at all and so would gain
// nothing from paying that cost. A dynamic import still resolves to the
// same cached module the first time an actual command runs, so real command
// invocations are unaffected — see the commit that introduced this for the
// measured ~36% `kit --version` startup-time regression this fixes.

export function formatOutput(data, columns, opts = {}) {
  const format = opts.format || getDefaultFormat();

  if (format === 'json') {
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (!data || (Array.isArray(data) && data.length === 0)) {
    console.log(chalk.yellow('No results found.'));
    return;
  }

  const items = Array.isArray(data) ? data : [data];

  const table = new Table({
    head: columns.map((c) => chalk.cyan(c.header)),
    style: { head: [], border: [] },
    wordWrap: true,
  });

  for (const item of items) {
    table.push(columns.map((c) => {
      const val = c.accessor(item);
      return val === null || val === undefined ? chalk.dim('-') : String(val);
    }));
  }

  console.log(table.toString());
  if (Array.isArray(data)) {
    console.log(chalk.dim(`\n${items.length} result(s)`));
  }
}

export function printDetail(data, fields, opts = {}) {
  const format = opts.format || getDefaultFormat();
  if (format === 'json') {
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  const maxLen = Math.max(...fields.map((f) => f.label.length));
  for (const field of fields) {
    const val = field.accessor(data);
    const display = val === null || val === undefined ? chalk.dim('-') : String(val);
    console.log(`${chalk.cyan(field.label.padEnd(maxLen + 2))}${display}`);
  }
}

/**
 * Prints a confirmation line.
 *
 * Pass the command's options to stay quiet under --format json, so piping the
 * output into a JSON parser keeps working.
 */
export function printSuccess(msg, opts) {
  if (opts && (opts.format || getDefaultFormat()) === 'json') return;
  console.log(chalk.green(`\u2713 ${msg}`));
}

/**
 * Prints any `warnings` the API returned alongside a successful response.
 * The Kit API uses this to report ignored input, such as unknown custom
 * field keys on subscriber create and update.
 */
export function printWarnings(res) {
  const warnings = res?.warnings;
  if (!Array.isArray(warnings) || warnings.length === 0) return;
  for (const w of warnings) {
    console.error(chalk.yellow(`! ${typeof w === 'string' ? w : JSON.stringify(w)}`));
  }
}

export function printError(err) {
  if (err.errors) {
    console.error(chalk.red(`Error (${err.status}): ${err.errors.join('; ')}`));
  } else {
    console.error(chalk.red(`Error: ${err.message}`));
  }
}

/**
 * Prints the cursors for the previous and next page, if there are any.
 *
 * Under JSON the hint goes to stderr, so stdout stays one JSON document that
 * a script can parse. A person at the terminal still sees the cursors.
 */
export function printPagination(pagination, opts = {}) {
  if (!pagination) return;
  const parts = [];
  if (pagination.has_previous_page) parts.push(`prev: --before ${pagination.start_cursor}`);
  if (pagination.has_next_page) parts.push(`next: --after ${pagination.end_cursor}`);
  if (!parts.length) return;
  const line = chalk.dim(`\nPagination: ${parts.join('  |  ')}`);
  const format = opts.format || getDefaultFormat();
  if (format === 'json') console.error(line);
  else console.log(line);
}

export function addFormatOption(cmd) {
  return cmd.option('-f, --format <format>', 'output format (table, json)', getDefaultFormat());
}

export function addPaginationOptions(cmd) {
  return cmd
    .option('--per-page <n>', 'results per page (max 1000)', String(getPerPage()))
    .option('--after <cursor>', 'cursor for next page')
    .option('--before <cursor>', 'cursor for previous page');
}

/**
 * Adds the slim/no-slim pair to a list command.
 *
 * Slim is the default, matching the Kit MCP server: the V4 API skips the
 * expensive fields *and* the joins behind them, so the caller doesn't pay for
 * data it discards. `omitted` names what slim drops, for the help text.
 *
 * `--slim` stays accepted so existing scripts keep working, but it's now a
 * no-op and hidden from help. `--no-slim` is the way back to full responses.
 * The default is set explicitly on `--slim`. Commander 15 no longer infers a
 * default of true when both the positive and negative options are defined.
 */
export function addSlimOption(cmd, omitted) {
  return cmd
    .option('--no-slim', `include ${omitted} (slower, larger response)`)
    .addOption(
      new Option('--slim', 'omit expensive optional fields (default)').default(true).hideHelp(),
    );
}

export function withErrorHandler(fn) {
  return async (...args) => {
    const command = getCurrentCommand();
    const startedAt = Date.now();
    try {
      await fn(...args);
      const { trackCommand } = await import('./telemetry.js');
      trackCommand({ command, status: 'success', durationMs: Date.now() - startedAt });
    } catch (err) {
      const { trackCommand, flushTelemetry } = await import('./telemetry.js');
      const { maybeReportError } = await import('./error-reporting.js');
      trackCommand({ command, status: 'failure', durationMs: Date.now() - startedAt, statusCode: err.status });
      const reportPromise = maybeReportError(err, { command });
      printError(err);
      await Promise.allSettled([flushTelemetry({ timeout: 300 }), reportPromise]);
      process.exit(1);
    }
  };
}
