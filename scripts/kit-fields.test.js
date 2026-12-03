/**
 * Tests for src/commands/kit-fields.js
 *
 * Covers listing the Kit Fields from issue #74. Updating a subscriber's values
 * from issue #77 lives in scripts/subscribers.test.js, with the other
 * subscriber commands.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { kitFieldsCommand } from '../src/commands/kit-fields.js';
import { buildProgram } from '../src/program.js';
import { runCommand, onlyCall, findSubcommand, optionFlags } from './helpers.js';

const KIT_FIELDS = [
  { name: 'age', data_type: 'Integer' },
  { name: 'gender', data_type: 'String', available_options: ['male', 'female'] },
  { name: 'job_title', data_type: 'String' },
];

const run = (argv, responses) => runCommand(kitFieldsCommand, argv, { responses });

describe('kit-fields list', () => {
  test('GETs /kit_fields', async () => {
    const res = await run(['list'], { kit_fields: KIT_FIELDS });
    const call = onlyCall(res);
    assert.equal(call.method, 'GET');
    assert.equal(call.path, '/v4/kit_fields');
  });

  test('sends no query, since the endpoint takes none', async () => {
    const res = await run(['list'], { kit_fields: KIT_FIELDS });
    assert.deepEqual(onlyCall(res).query, {});
  });

  test('shows each name, data type and allowed values', async () => {
    const res = await run(['list', '--format', 'table'], { kit_fields: KIT_FIELDS });
    assert.match(res.out, /job_title/);
    assert.match(res.out, /Integer/);
    assert.match(res.out, /male, female/);
  });

  test('prints the array as JSON with --format json', async () => {
    const res = await run(['list', '--format', 'json'], { kit_fields: KIT_FIELDS });
    assert.deepEqual(JSON.parse(res.out), KIT_FIELDS);
  });

  test('passes on the upgrade message when the account lacks Subscriber Signals', async () => {
    const res = await run(['list'], {
      __status: 422,
      errors: ['Upgrade to pro to enable signals on your account.'],
    });
    assert.equal(res.exitCode, 1);
    assert.match(res.err, /Error \(422\): Upgrade to pro to enable signals on your account\./);
  });
});

describe('kit-fields command wiring', () => {
  test('adds list with a --format option', () => {
    const flags = optionFlags(findSubcommand(kitFieldsCommand(), 'list'));
    assert.ok(flags.includes('--format'));
  });

  test('is registered on the root program', () => {
    assert.ok(findSubcommand(buildProgram(), 'kit-fields', 'list'));
  });
});
