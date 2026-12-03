/**
 * Create and update commands must print one JSON document under JSON output.
 *
 * These commands used to print a "✓ ... created" line to stdout before the
 * JSON, so `--format json | jq` failed every time.
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { sequencesCommand } from '../src/commands/sequences.js';
import { snippetsCommand } from '../src/commands/snippets.js';
import { broadcastsCommand } from '../src/commands/broadcasts.js';
import { getDefaultFormat, setDefaultFormat } from '../src/config.js';
import { runCommand } from './helpers.js';

const SEQUENCE = { id: 23, name: 'Onboarding' };
const EMAIL = { id: 7, subject: 'Day one' };
const SNIPPET = { id: 4, name: 'Signature', key: 'signature' };
const BROADCAST = { id: 12, subject: 'Hi' };

// Each case runs with --format json where the command has the flag.
const CASES = [
  ['sequences create', sequencesCommand, ['create', '--name', 'X', '--format', 'json'], { sequence: SEQUENCE }],
  ['sequences update', sequencesCommand, ['update', '23', '--name', 'X', '--format', 'json'], { sequence: SEQUENCE }],
  [
    'sequences emails create',
    sequencesCommand,
    ['emails', 'create', '23', '--subject', 'S', '--delay-value', '1', '--delay-unit', 'days', '--format', 'json'],
    { email: EMAIL },
  ],
  [
    'sequences emails update',
    sequencesCommand,
    ['emails', 'update', '23', '7', '--subject', 'S', '--format', 'json'],
    { email: EMAIL },
  ],
  ['snippets create', snippetsCommand, ['create', 'Signature', '--type', 'inline', '--content', 'Thanks', '--format', 'json'], { snippet: SNIPPET }],
  ['snippets update', snippetsCommand, ['update', '4', '--name', 'Sig', '--format', 'json'], { snippet: SNIPPET }],
];

describe('create and update commands under --format json', () => {
  for (const [name, command, argv, response] of CASES) {
    test(`${name} prints only JSON on stdout`, async () => {
      const res = await runCommand(command, argv, { responses: response });
      assert.equal(res.exitCode ?? 0, 0, res.err);
      assert.doesNotThrow(() => JSON.parse(res.out), `stdout was not JSON:\n${res.out}`);
    });
  }
});

// broadcasts create and update have no --format flag, so they follow the
// configured default.
describe('broadcasts create and update with json as the default format', () => {
  const saved = getDefaultFormat();
  after(() => setDefaultFormat(saved));

  test('broadcasts create prints only JSON on stdout', async () => {
    setDefaultFormat('json');
    const res = await runCommand(broadcastsCommand, ['create', '--subject', 'Hi'], { responses: { broadcast: BROADCAST } });
    assert.doesNotThrow(() => JSON.parse(res.out), `stdout was not JSON:\n${res.out}`);
  });

  test('broadcasts update prints only JSON on stdout', async () => {
    setDefaultFormat('json');
    const res = await runCommand(broadcastsCommand, ['update', '12', '--subject', 'New'], {
      responses: { broadcast: BROADCAST },
    });
    assert.doesNotThrow(() => JSON.parse(res.out), `stdout was not JSON:\n${res.out}`);
  });
});
