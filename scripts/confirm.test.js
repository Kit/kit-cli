/**
 * Tests for src/confirm.js and the commands it guards.
 *
 * Every command that deletes, unsubscribes, replaces, acts in bulk, or
 * schedules a broadcast asks a person before it sends anything. With no terminal to ask, it refuses unless
 * --force is passed. The table below lists each guarded command, so a new one
 * has to be added here on purpose.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { buildProgram, commandPaths } from '../src/program.js';
import { confirmOrExit, setPromptStreams } from '../src/confirm.js';
import { runCommand, onlyCall, findSubcommand, optionFlags } from './helpers.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN = join(__dirname, '..', 'bin', 'kit.js');

function tempJson(value) {
  const path = join(mkdtempSync(join(tmpdir(), 'kit-cli-confirm-')), 'items.json');
  writeFileSync(path, JSON.stringify(value));
  return path;
}

const ITEMS = tempJson([{ id: 1 }, { id: 2 }, { id: 3 }]);
const SEND_AT = '2026-12-01T10:00:00Z';

const GUARDED = [
  { argv: ['account', 'set-colors', '#fff', '#000'], method: 'PUT', path: '/v4/account/colors', mentions: /#fff, #000/ },
  { argv: ['api', 'POST', '/tags', '--data', '{"name":"vip"}'], method: 'POST', path: '/v4/tags', mentions: /POST \/tags/ },
  { argv: ['api', 'PUT', '/tags/5', '--data', '{"name":"vip"}'], method: 'PUT', path: '/v4/tags/5', mentions: /PUT \/tags\/5/ },
  { argv: ['api', 'PATCH', '/subscribers/1/location', '--data', '{}'], method: 'PATCH', path: '/v4/subscribers/1/location', mentions: /PATCH/ },
  { argv: ['api', 'DELETE', '/tags/5'], method: 'DELETE', path: '/v4/tags/5', mentions: /DELETE \/tags\/5/ },
  { argv: ['broadcasts', 'create', '--subject', 'Hi', '--send-at', SEND_AT], method: 'POST', path: '/v4/broadcasts', mentions: /send at 2026-12-01T10:00:00Z/ },
  { argv: ['broadcasts', 'delete', '12'], method: 'DELETE', path: '/v4/broadcasts/12', mentions: /broadcast 12/ },
  { argv: ['broadcasts', 'update', '12', '--send-at', SEND_AT], method: 'PUT', path: '/v4/broadcasts/12', mentions: /broadcast 12 to send at 2026-12-01T10:00:00Z/ },
  { argv: ['bulk', 'subscribers', 'create', '--file', ITEMS], method: 'POST', path: '/v4/bulk/subscribers', mentions: /3 subscribers/ },
  { argv: ['bulk', 'tags', 'create', '--file', ITEMS], method: 'POST', path: '/v4/bulk/tags', mentions: /3 tags/ },
  { argv: ['bulk', 'tags', 'add', '--file', ITEMS], method: 'POST', path: '/v4/bulk/tags/subscribers', mentions: /3 taggings/ },
  { argv: ['bulk', 'tags', 'remove', '--file', ITEMS], method: 'DELETE', path: '/v4/bulk/tags/subscribers', mentions: /3 taggings/ },
  { argv: ['bulk', 'tags', 'delete', '--file', ITEMS], method: 'DELETE', path: '/v4/bulk/tags', mentions: /3 tags/ },
  { argv: ['bulk', 'forms', 'add', '--file', ITEMS], method: 'POST', path: '/v4/bulk/forms/subscribers', mentions: /3 entries/ },
  { argv: ['bulk', 'custom-fields', 'create', '--file', ITEMS], method: 'POST', path: '/v4/bulk/custom_fields', mentions: /3 custom fields/ },
  { argv: ['bulk', 'custom-fields', 'update-values', '--file', ITEMS], method: 'POST', path: '/v4/bulk/custom_fields/subscribers', mentions: /3 custom field values/ },
  { argv: ['custom-fields', 'delete', '5'], method: 'DELETE', path: '/v4/custom_fields/5', mentions: /custom field 5/ },
  { argv: ['sequences', 'delete', '23'], method: 'DELETE', path: '/v4/sequences/23', mentions: /sequence 23/ },
  { argv: ['sequences', 'emails', 'delete', '23', '7'], method: 'DELETE', path: '/v4/sequences/23/emails/7', mentions: /email 7 from sequence 23/ },
  { argv: ['subscribers', 'unsubscribe', '41'], method: 'POST', path: '/v4/subscribers/41/unsubscribe', mentions: /subscriber 41/ },
  { argv: ['subscribers', 'location', 'delete', '41'], method: 'DELETE', path: '/v4/subscribers/41/location', mentions: /subscriber 41/ },
  { argv: ['tags', 'delete', '8'], method: 'DELETE', path: '/v4/tags/8', mentions: /tag 8/ },
  { argv: ['tags', 'remove', '8', '41'], method: 'DELETE', path: '/v4/tags/8/subscribers/41', mentions: /tag 8 from subscriber 41/ },
  { argv: ['tags', 'remove-by-email', '8', 'ada@example.com'], method: 'DELETE', path: '/v4/tags/8/subscribers', mentions: /tag 8 from subscriber ada@example\.com/ },
  { argv: ['webhooks', 'delete', '13'], method: 'DELETE', path: '/v4/webhook_endpoints/13', mentions: /webhook 13/ },
  { argv: ['webhooks', 'revoke-previous-secret', '13'], method: 'POST', path: '/v4/webhook_endpoints/13/revoke_previous_secret', mentions: /webhook 13/ },
];

const kit = (argv, options = {}) => runCommand(buildProgram, argv, options);

/** The command path without its positional arguments and flags, e.g. "tags remove". */
function commandOf(argv) {
  const paths = new Set(commandPaths(buildProgram()));
  let longest = '';
  for (let i = 1; i <= argv.length; i++) {
    const candidate = argv.slice(0, i).join(' ');
    if (paths.has(candidate)) longest = candidate;
  }
  return longest;
}

for (const c of GUARDED) {
  describe(`kit ${c.argv.join(' ')}`, () => {
    test('refuses with no terminal and no --force, and sends nothing', async () => {
      const res = await kit(c.argv);
      assert.equal(res.calls.length, 0);
      assert.equal(res.exitCode, 1);
      assert.match(res.err, /Refusing to/);
      assert.match(res.err, c.mentions);
      assert.match(res.err, /--force/);
      assert.equal(res.out, '');
    });

    test('goes ahead with --force and shows no prompt', async () => {
      const res = await kit([...c.argv, '--force']);
      const call = onlyCall(res);
      assert.equal(call.method, c.method);
      assert.equal(call.path, c.path);
      assert.equal(res.prompt, '');
    });

    test('--force skips the prompt on a terminal too', async () => {
      const res = await kit([...c.argv, '--force'], { answer: 'n' });
      assert.equal(onlyCall(res).method, c.method);
      assert.equal(res.prompt, '');
    });

    test('asks on a terminal and goes ahead when the person says yes', async () => {
      const res = await kit(c.argv, { answer: 'y' });
      assert.match(res.prompt, c.mentions);
      assert.match(res.prompt, /\[y\/N\] $/);
      const call = onlyCall(res);
      assert.equal(call.method, c.method);
      assert.equal(call.path, c.path);
    });

    test('asks on a terminal and stops when the person says no', async () => {
      const res = await kit(c.argv, { answer: 'n' });
      assert.match(res.prompt, /\[y\/N\] $/);
      assert.equal(res.calls.length, 0);
      assert.equal(res.exitCode, 1);
      assert.match(res.err, /Cancelled/);
    });
  });
}

describe('answers', () => {
  for (const answer of ['y', 'Y', 'yes', 'YES', '  yes  ']) {
    test(`"${answer}" confirms`, async () => {
      const res = await kit(['tags', 'remove', '8', '41'], { answer });
      assert.equal(res.calls.length, 1);
    });
  }

  for (const answer of ['', 'n', 'no', 'nope', 'yess', 'ok']) {
    test(`"${answer}" declines`, async () => {
      const res = await kit(['tags', 'remove', '8', '41'], { answer });
      assert.equal(res.calls.length, 0);
      assert.equal(res.exitCode, 1);
    });
  }

  test('closing the input without an answer declines', async () => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    input.end();
    setPromptStreams({ input, output });

    const origExit = process.exit;
    const origError = console.error;
    let exitCode;
    process.exit = (code) => {
      exitCode = code;
      throw new Error('exit');
    };
    console.error = () => {};
    try {
      await assert.rejects(confirmOrExit({ action: 'delete tag 8' }, {}), /exit/);
    } finally {
      process.exit = origExit;
      console.error = origError;
      setPromptStreams(null);
    }
    assert.equal(exitCode, 1);
  });
});

describe('output', () => {
  test('the prompt never reaches stdout, so --format json stays parseable', async () => {
    const res = await kit(['webhooks', 'revoke-previous-secret', '13', '--format', 'json'], {
      answer: 'y',
      responses: { webhook_endpoint: { id: 13 } },
    });
    assert.deepEqual(JSON.parse(res.out), { id: 13 });
    assert.match(res.prompt, /\[y\/N\]/);
    assert.ok(!res.out.includes('[y/N]'));
  });

  test('the prompt carries the warning for a permanent delete', async () => {
    const res = await kit(['broadcasts', 'delete', '12'], { answer: 'n' });
    assert.equal(res.prompt, 'Delete broadcast 12? This cannot be undone. [y/N] ');
  });

  test('invalid input fails before the prompt', async () => {
    const res = await kit(['broadcasts', 'delete', '../account'], { answer: 'y' });
    assert.equal(res.prompt, '');
    assert.equal(res.calls.length, 0);
    assert.equal(res.exitCode, 1);
  });

  test('scheduling a new broadcast says it will email all subscribers when no filter is given', async () => {
    const res = await kit(['broadcasts', 'create', '--subject', 'Hi', '--send-at', SEND_AT], { answer: 'n' });
    assert.equal(res.prompt, `Schedule this broadcast to send at ${SEND_AT}? It will email all subscribers. [y/N] `);
  });

  test('scheduling a new broadcast names the tags or segments it targets', async () => {
    const oneTag = await kit(['broadcasts', 'create', '--subject', 'Hi', '--send-at', SEND_AT, '--tag-ids', '3'], { answer: 'n' });
    assert.match(oneTag.prompt, /It will email subscribers with tag 3\. /);

    const segments = await kit(['broadcasts', 'create', '--subject', 'Hi', '--send-at', SEND_AT, '--segment-ids', '5,6'], { answer: 'n' });
    assert.match(segments.prompt, /It will email subscribers in segments 5, 6\. /);
  });

  test('rescheduling a broadcast warns that no filter means all subscribers', async () => {
    const res = await kit(['broadcasts', 'update', '12', '--send-at', SEND_AT], { answer: 'n' });
    assert.match(res.prompt, /or all subscribers if it has no tag or segment filter\. \[y\/N\] $/);
  });

  test('a scheduled broadcast with a bad tag ID fails before the prompt', async () => {
    const res = await kit(['broadcasts', 'create', '--subject', 'Hi', '--send-at', SEND_AT, '--tag-ids', 'vip'], { answer: 'y' });
    assert.equal(res.prompt, '');
    assert.equal(res.calls.length, 0);
    assert.equal(res.exitCode, 1);
  });

  test('a bulk command reads its file before it asks', async () => {
    const res = await kit(['bulk', 'tags', 'delete', '--file', '/nope/missing.json'], { answer: 'y' });
    assert.equal(res.prompt, '');
    assert.match(res.err, /Failed to read/);
  });
});

describe('commands that are not guarded', () => {
  test('kit api GET needs no confirmation', async () => {
    const res = await kit(['api', 'GET', '/tags']);
    assert.equal(onlyCall(res).method, 'GET');
  });

  test('a single-record add needs no confirmation', async () => {
    const res = await kit(['tags', 'add', '8', '41']);
    assert.equal(onlyCall(res).method, 'POST');
  });

  test('a broadcast draft or edit without --send-at needs no confirmation', async () => {
    const draft = await kit(['broadcasts', 'create', '--subject', 'Hi']);
    assert.equal(onlyCall(draft).method, 'POST');
    assert.equal(draft.prompt, '');

    const edit = await kit(['broadcasts', 'update', '12', '--subject', 'New']);
    assert.equal(onlyCall(edit).method, 'PUT');
    assert.equal(edit.prompt, '');
  });

  test('webhooks rotate-secret keeps --force as the API override and does not prompt', async () => {
    const plain = await kit(['webhooks', 'rotate-secret', '13']);
    assert.equal(onlyCall(plain).body, undefined);

    const forced = await kit(['webhooks', 'rotate-secret', '13', '--force']);
    assert.deepEqual(onlyCall(forced).body, { force: true });
  });
});

describe('wiring', () => {
  test('--force exists on exactly the guarded commands, plus webhooks rotate-secret', () => {
    const program = buildProgram();
    const withForce = commandPaths(program)
      .filter((path) => optionFlags(findSubcommand(program, ...path.split(' '))).includes('--force'))
      .sort();
    const expected = [...new Set(GUARDED.map((c) => commandOf(c.argv))), 'webhooks rotate-secret'].sort();
    assert.deepEqual(withForce, expected);
  });
});

describe('the real kit binary', () => {
  test('refuses a destructive command when stdin is not a terminal', () => {
    const res = spawnSync(process.execPath, [BIN, 'tags', 'remove', '8', '41'], {
      env: {
        ...process.env,
        KIT_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'kit-cli-confirm-bin-')),
        KIT_API_KEY: 'test-api-key',
        KIT_API_BASE: 'https://api.test.invalid/v4',
        KIT_NO_UPDATE_CHECK: '1',
        KIT_NO_TELEMETRY: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    assert.equal(res.status, 1);
    assert.equal(res.stdout, '');
    assert.match(res.stderr, /Refusing to remove tag 8 from subscriber 41 without confirmation/);
  });
});
