/**
 * Tests for the `config` command in src/commands/account.js
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { configCommand } from '../src/commands/account.js';
import { tagsCommand } from '../src/commands/tags.js';
import { runCommand, onlyCall } from './helpers.js';
import config, { getTelemetryEnabled, getTelemetryConsent, getPerPage, setPerPage } from '../src/config.js';

const cfg = (argv) => runCommand(configCommand, argv);

describe('config set-per-page', () => {
  const saved = getPerPage();
  after(() => setPerPage(saved));

  test('changes the per_page that list commands send by default', async () => {
    await cfg(['set-per-page', '25']);
    const res = await runCommand(tagsCommand, ['list'], { responses: { tags: [], pagination: {} } });
    assert.equal(onlyCall(res).query.per_page, '25');
  });
});

describe('config set-telemetry', () => {
  after(() => config.set('telemetryConsent', '')); // restore "not asked yet" for later tests in this run

  test('true records consent', async () => {
    const res = await cfg(['set-telemetry', 'true']);
    assert.equal(getTelemetryEnabled(), true);
    assert.equal(getTelemetryConsent(), 'granted');
    assert.match(res.out, /Telemetry enabled/);
  });

  test('false records a refusal', async () => {
    const res = await cfg(['set-telemetry', 'false']);
    assert.equal(getTelemetryEnabled(), false);
    assert.equal(getTelemetryConsent(), 'denied');
    assert.match(res.out, /Telemetry disabled/);
  });

  test('rejects a value that is not true or false', async () => {
    const res = await cfg(['set-telemetry', 'maybe']);
    assert.equal(res.exitCode, 1);
  });
});

describe('config show', () => {
  after(() => config.set('telemetryConsent', ''));

  test('says telemetry is off and not asked yet on a fresh install', async () => {
    config.set('telemetryConsent', '');
    const res = await cfg(['show']);
    assert.match(res.out, /telemetry\s+off \(not asked yet\)/);
  });

  test('says telemetry is on after the user opts in', async () => {
    config.set('telemetryConsent', 'granted');
    const res = await cfg(['show']);
    assert.match(res.out, /telemetry\s+on$/m);
  });
});

describe('config set-base-url', () => {
  test('rejects an invalid URL with a clear error', async () => {
    const res = await cfg(['set-base-url', 'not-a-url']);
    assert.equal(res.exitCode, 1);
    assert.match(res.err, /Invalid base URL/);
  });
});
