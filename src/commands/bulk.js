import { Command } from 'commander';
import { readFileSync } from 'node:fs';
import chalk from 'chalk';
import { post, del } from '../client.js';
import { withErrorHandler } from '../output.js';
import { addForceOption, confirmOrExit } from '../confirm.js';

function readJsonFile(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch (err) {
    console.error(chalk.red(`Failed to read ${filePath}: ${err.message}`));
    process.exit(1);
  }
}

function addBulkOptions(cmd) {
  cmd
    .requiredOption('--file <path>', 'path to JSON file containing array of items')
    .option('--callback-url <url>', 'URL to POST results to when processing asynchronously');
  return addForceOption(cmd);
}

/** "3 tags", "1 tag", or just "tags" when the file does not hold an array. */
function countOf(items, singular, plural) {
  if (!Array.isArray(items)) return plural;
  return `${items.length} ${items.length === 1 ? singular : plural}`;
}

/**
 * Prints how many items succeeded and lists the failures.
 *
 * `itemKey` names the list of successes in the response. The DELETE endpoints
 * return only `failures`, so for them pass null and the items that were sent.
 * Every item without a failure succeeded.
 */
function printResult(result, itemKey, sent) {
  if (!result || Object.keys(result).length === 0) {
    console.log(chalk.yellow('Queued for async processing. Results will be POSTed to callback_url when complete.'));
    return;
  }
  const failures = result.failures || [];
  const succeeded = itemKey ? (result[itemKey] || []).length : sent.length - failures.length;
  console.log(chalk.green(`\u2713 ${succeeded} succeeded, ${failures.length} failed.`));
  if (failures.length > 0) {
    console.log(chalk.red('\nFailures:'));
    for (const f of failures) {
      console.log(chalk.red(`  ${JSON.stringify(f)}`));
    }
  }
}

export function bulkCommand() {
  const bulk = new Command('bulk').description('Bulk operations (requires OAuth)');

  // --- subscribers ---
  const subscribers = new Command('subscribers').description('Bulk subscriber operations');

  addBulkOptions(
    subscribers
      .command('create')
      .description('Create or upsert up to 100+ subscribers from a JSON file (sync ≤100, async >100)')
  ).action(withErrorHandler(async (opts) => {
    const items = readJsonFile(opts.file);
    await confirmOrExit(
      {
        action: `create or update ${countOf(items, 'subscriber', 'subscribers')} from ${opts.file}`,
        warning: 'Existing subscribers with a matching email address are updated.',
      },
      opts
    );
    const body = { subscribers: items };
    if (opts.callbackUrl) body.callback_url = opts.callbackUrl;
    const result = await post('/bulk/subscribers', body);
    printResult(result, 'subscribers');
  }));

  bulk.addCommand(subscribers);

  // --- tags ---
  const tags = new Command('tags').description('Bulk tag operations');

  addBulkOptions(
    tags
      .command('create')
      .description('Create up to 100+ tags from a JSON file (sync ≤100, async >100)')
  ).action(withErrorHandler(async (opts) => {
    const items = readJsonFile(opts.file);
    await confirmOrExit({ action: `create ${countOf(items, 'tag', 'tags')} from ${opts.file}` }, opts);
    const body = { tags: items };
    if (opts.callbackUrl) body.callback_url = opts.callbackUrl;
    const result = await post('/bulk/tags', body);
    printResult(result, 'tags');
  }));

  addBulkOptions(
    tags
      .command('add')
      .description('Tag multiple subscribers. JSON: [{tag_id, subscriber_id}, ...] (sync ≤100, async >100)')
  ).action(withErrorHandler(async (opts) => {
    const items = readJsonFile(opts.file);
    await confirmOrExit(
      { action: `tag subscribers with the ${countOf(items, 'tagging', 'taggings')} in ${opts.file}` },
      opts
    );
    const body = { taggings: items };
    if (opts.callbackUrl) body.callback_url = opts.callbackUrl;
    const result = await post('/bulk/tags/subscribers', body);
    printResult(result, 'subscribers');
  }));

  addBulkOptions(
    tags
      .command('remove')
      .description('Remove tags from multiple subscribers. JSON: [{tag_id, subscriber_id}, ...] (sync ≤100, async >100)')
  ).action(withErrorHandler(async (opts) => {
    const items = readJsonFile(opts.file);
    await confirmOrExit(
      { action: `remove the ${countOf(items, 'tagging', 'taggings')} in ${opts.file} from subscribers` },
      opts
    );
    const body = { taggings: items };
    if (opts.callbackUrl) body.callback_url = opts.callbackUrl;
    const result = await del('/bulk/tags/subscribers', body);
    printResult(result, null, items);
  }));

  addBulkOptions(
    tags
      .command('delete')
      .description('Delete multiple tags. JSON: [{id}, ...] (sync ≤100, async >100)')
  ).action(withErrorHandler(async (opts) => {
    const items = readJsonFile(opts.file);
    await confirmOrExit(
      {
        action: `delete ${countOf(items, 'tag', 'tags')} listed in ${opts.file}`,
        warning: 'This cannot be undone.',
      },
      opts
    );
    const body = { tags: items };
    if (opts.callbackUrl) body.callback_url = opts.callbackUrl;
    const result = await del('/bulk/tags', body);
    printResult(result, null, items);
  }));

  bulk.addCommand(tags);

  // --- forms ---
  const forms = new Command('forms').description('Bulk form operations');

  addBulkOptions(
    forms
      .command('add')
      .description('Add multiple subscribers to forms. JSON: [{form_id, subscriber_id, referrer?}, ...] (sync ≤100, async >100)')
  ).action(withErrorHandler(async (opts) => {
    const items = readJsonFile(opts.file);
    await confirmOrExit(
      { action: `add subscribers to forms with the ${countOf(items, 'entry', 'entries')} in ${opts.file}` },
      opts
    );
    const body = { additions: items };
    if (opts.callbackUrl) body.callback_url = opts.callbackUrl;
    const result = await post('/bulk/forms/subscribers', body);
    printResult(result, 'subscribers');
  }));

  bulk.addCommand(forms);

  // --- custom-fields ---
  const customFields = new Command('custom-fields').description('Bulk custom field operations');

  addBulkOptions(
    customFields
      .command('create')
      .description('Create multiple custom fields. JSON: [{label}, ...] (sync ≤100, async >100)')
  ).action(withErrorHandler(async (opts) => {
    const items = readJsonFile(opts.file);
    await confirmOrExit(
      { action: `create ${countOf(items, 'custom field', 'custom fields')} from ${opts.file}` },
      opts
    );
    const body = { custom_fields: items };
    if (opts.callbackUrl) body.callback_url = opts.callbackUrl;
    const result = await post('/bulk/custom_fields', body);
    printResult(result, 'custom_fields');
  }));

  addBulkOptions(
    customFields
      .command('update-values')
      .description('Update custom field values for multiple subscribers. JSON: [{subscriber_id, subscriber_custom_field_id, value}, ...] (sync ≤100, async >100)')
  ).action(withErrorHandler(async (opts) => {
    const items = readJsonFile(opts.file);
    await confirmOrExit(
      {
        action: `update ${countOf(items, 'custom field value', 'custom field values')} from ${opts.file}`,
        warning: 'Existing values are overwritten.',
      },
      opts
    );
    const body = { custom_field_values: items };
    if (opts.callbackUrl) body.callback_url = opts.callbackUrl;
    const result = await post('/bulk/custom_fields/subscribers', body);
    printResult(result, 'custom_field_values');
  }));

  bulk.addCommand(customFields);

  return bulk;
}
