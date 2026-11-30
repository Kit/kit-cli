/**
 * Tests for src/telemetry.js
 *
 * The Segment SDK runs for real here rather than being mocked away — its
 * outgoing HTTP call is what's mocked, the same fetch-mocking convention
 * used everywhere else in this suite (confirmed empirically: the SDK POSTs
 * to https://api.segment.io/v1/batch with a `{ batch: [...] }` body). Each
 * test imports src/telemetry.js fresh, via a cache-busting query string,
 * after setting KIT_SEGMENT_WRITE_KEY — the write key is read once at
 * module-load time in telemetry-keys.js. The last block instead runs the real
 * program, which loads telemetry.js the way the CLI does.
 */
import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import config, { setTelemetryEnabled } from '../src/config.js';
import { buildProgram } from '../src/program.js';
import { capture } from './helpers.js';

const _originalFetch = globalThis.fetch;
let _seq = 0;

async function freshTelemetry() {
  process.env.KIT_SEGMENT_WRITE_KEY = 'test-write-key';
  _seq += 1;
  return import(`../src/telemetry.js?t=${Date.now()}-${_seq}`);
}

function mockSegmentFetch() {
  let captured;
  globalThis.fetch = async (url, opts) => {
    captured = JSON.parse(opts.body);
    return { ok: true, status: 200, statusText: 'OK', text: async () => '{}', json: async () => ({}) };
  };
  return () => captured;
}

describe('telemetryAllowed', () => {
  let savedEnv;
  before(() => { savedEnv = { ...process.env }; });
  after(() => {
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
    Object.assign(process.env, savedEnv);
    setTelemetryEnabled(true);
  });

  test('false by default, before the user opts in', async () => {
    delete process.env.KIT_NO_TELEMETRY;
    delete process.env.DO_NOT_TRACK;
    delete process.env.CI;
    config.set('telemetryConsent', '');
    const { telemetryAllowed } = await freshTelemetry();
    assert.equal(telemetryAllowed(), false);
  });

  test('true once the user opts in', async () => {
    setTelemetryEnabled(true);
    const { telemetryAllowed } = await freshTelemetry();
    assert.equal(telemetryAllowed(), true);
  });

  test('false when the user declined', async () => {
    setTelemetryEnabled(false);
    const { telemetryAllowed } = await freshTelemetry();
    assert.equal(telemetryAllowed(), false);
    setTelemetryEnabled(true);
  });

  test('false when KIT_NO_TELEMETRY is set to a truthy value, even after opting in', async () => {
    process.env.KIT_NO_TELEMETRY = '1';
    const { telemetryAllowed } = await freshTelemetry();
    assert.equal(telemetryAllowed(), false);
    delete process.env.KIT_NO_TELEMETRY;
  });

  test('true when KIT_NO_TELEMETRY=0', async () => {
    process.env.KIT_NO_TELEMETRY = '0';
    const { telemetryAllowed } = await freshTelemetry();
    assert.equal(telemetryAllowed(), true);
    delete process.env.KIT_NO_TELEMETRY;
  });

  test('false when DO_NOT_TRACK=1, even after opting in', async () => {
    process.env.DO_NOT_TRACK = '1';
    const { telemetryAllowed } = await freshTelemetry();
    assert.equal(telemetryAllowed(), false);
    delete process.env.DO_NOT_TRACK;
  });

  test('false in CI when the user never opted in', async () => {
    process.env.CI = 'true';
    config.set('telemetryConsent', '');
    const { telemetryAllowed } = await freshTelemetry();
    assert.equal(telemetryAllowed(), false);
    setTelemetryEnabled(true);
    delete process.env.CI;
  });

  test('true in CI when the user opted in explicitly', async () => {
    process.env.CI = 'true';
    setTelemetryEnabled(true);
    const { telemetryAllowed } = await freshTelemetry();
    assert.equal(telemetryAllowed(), true);
    delete process.env.CI;
  });
});

describe('trackCommand', () => {
  before(() => {
    delete process.env.KIT_NO_TELEMETRY;
    delete process.env.DO_NOT_TRACK;
    delete process.env.CI;
    delete process.env.KIT_API_KEY;
    setTelemetryEnabled(true);
  });
  after(() => { globalThis.fetch = _originalFetch; });

  test('sends a CLI Command Run event that names the command in its properties', async () => {
    const getCaptured = mockSegmentFetch();
    const { trackCommand, flushTelemetry } = await freshTelemetry();
    trackCommand({ command: 'subscribers list', status: 'success', durationMs: 42 });
    await flushTelemetry({ timeout: 2000 });
    const event = getCaptured().batch[0];
    assert.equal(event.event, 'CLI Command Run');
    assert.equal(event.properties.command, 'subscribers list');
  });

  test('never includes argv or output in properties', async () => {
    const getCaptured = mockSegmentFetch();
    const { trackCommand, flushTelemetry } = await freshTelemetry();
    trackCommand({ command: 'subscribers create', status: 'success', durationMs: 10 });
    await flushTelemetry({ timeout: 2000 });
    const props = getCaptured().batch[0].properties;
    assert.ok(!('argv' in props));
    assert.ok(!('output' in props));
    assert.ok(!('email' in props));
  });

  test('includes status, duration, and version/platform properties', async () => {
    const getCaptured = mockSegmentFetch();
    const { trackCommand, flushTelemetry } = await freshTelemetry();
    trackCommand({ command: 'tags create', status: 'failure', durationMs: 7, statusCode: 422 });
    await flushTelemetry({ timeout: 2000 });
    const props = getCaptured().batch[0].properties;
    assert.equal(props.command, 'tags create');
    assert.equal(props.source, 'cli');
    assert.equal(props.status, 'failure');
    assert.equal(props.duration_ms, 7);
    assert.equal(props.status_code, 422);
    assert.equal(typeof props.cli_version, 'string');
    assert.equal(typeof props.os, 'string');
    assert.equal(typeof props.node_version, 'string');
  });

  test('TELEMETRY.md documents every field an event carries', async () => {
    const getCaptured = mockSegmentFetch();
    const { trackCommand, flushTelemetry } = await freshTelemetry();
    trackCommand({ command: 'tags create', status: 'failure', durationMs: 7, statusCode: 422 });
    await flushTelemetry({ timeout: 2000 });
    const event = getCaptured().batch[0];
    const notice = readFileSync(new URL('../TELEMETRY.md', import.meta.url), 'utf8');
    for (const field of ['anonymousId', ...Object.keys(event.properties)]) {
      assert.ok(notice.includes(`| \`${field}\` |`), `TELEMETRY.md has no row for \`${field}\``);
    }
  });

  test('never sends a Kit account ID or looks one up, even when credentials exist', async () => {
    process.env.KIT_API_KEY = 'test-api-key';
    const urls = [];
    let captured;
    globalThis.fetch = async (url, opts) => {
      urls.push(String(url));
      captured = JSON.parse(opts.body);
      return { ok: true, status: 200, statusText: 'OK', text: async () => '{}', json: async () => ({}) };
    };
    const { trackCommand, flushTelemetry } = await freshTelemetry();
    trackCommand({ command: 'account', status: 'success', durationMs: 1 });
    await flushTelemetry({ timeout: 2000 });
    delete process.env.KIT_API_KEY;

    const event = captured.batch[0];
    assert.ok(!('account_id' in event.properties));
    assert.ok(!('userId' in event), 'events identify the install, not a user');
    assert.match(event.anonymousId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(urls.filter((u) => !u.includes('segment.io')), []);
  });

  test('sends nothing before the user opts in', async () => {
    let called = false;
    globalThis.fetch = async () => { called = true; return { ok: true, status: 200, json: async () => ({}) }; };
    config.set('telemetryConsent', '');
    const { trackCommand, flushTelemetry } = await freshTelemetry();
    trackCommand({ command: 'account', status: 'success', durationMs: 1 });
    await flushTelemetry({ timeout: 300 });
    assert.equal(called, false);
    setTelemetryEnabled(true);
  });

  test('sends nothing when telemetry is disabled', async () => {
    let called = false;
    globalThis.fetch = async () => { called = true; return { ok: true, status: 200, json: async () => ({}) }; };
    setTelemetryEnabled(false);
    const { trackCommand, flushTelemetry } = await freshTelemetry();
    trackCommand({ command: 'account', status: 'success', durationMs: 1 });
    await flushTelemetry({ timeout: 300 });
    assert.equal(called, false);
    setTelemetryEnabled(true);
  });

  test('sends nothing when no write key is configured', async () => {
    let called = false;
    delete process.env.KIT_SEGMENT_WRITE_KEY;
    globalThis.fetch = async () => { called = true; return { ok: true, status: 200, json: async () => ({}) }; };
    _seq += 1;
    const { trackCommand, flushTelemetry } = await import(`../src/telemetry.js?t=${Date.now()}-${_seq}`);
    trackCommand({ command: 'account', status: 'success', durationMs: 1 });
    await flushTelemetry({ timeout: 300 });
    assert.equal(called, false);
  });

  test('a single successful event sends promptly, without an explicit flush', async () => {
    // The success path in output.js's withErrorHandler never calls
    // flushTelemetry() — it relies on the Segment client sending on its own.
    // The SDK's default batches up to 15 events or waits up to 10s before
    // sending, which would otherwise hang every successful command for up
    // to 10 seconds once a real write key is configured. getClient() sets
    // flushAt: 1 specifically so a single track() call sends immediately.
    // This asserts that directly, with NO flushTelemetry() call in sight.
    const getCaptured = mockSegmentFetch();
    const { trackCommand } = await freshTelemetry();
    trackCommand({ command: 'account', status: 'success', durationMs: 1 });

    const deadline = Date.now() + 1000;
    while (!getCaptured() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const captured = getCaptured();
    assert.ok(captured, 'expected the event to send within 1s without calling flushTelemetry()');
    assert.equal(captured.batch[0].event, 'CLI Command Run');
  });
});

describe('usage events from the real program', () => {
  let savedEnv;
  const segmentEvents = [];

  before(() => {
    savedEnv = { ...process.env };
    process.env.KIT_SEGMENT_WRITE_KEY = 'test-write-key';
    process.env.KIT_API_KEY = 'test-api-key';
    process.env.KIT_API_BASE = 'https://api.test.invalid/v4';
    delete process.env.KIT_NO_TELEMETRY;
    delete process.env.DO_NOT_TRACK;
    setTelemetryEnabled(true);
    globalThis.fetch = async (url, opts = {}) => {
      if (String(url).includes('segment.io')) segmentEvents.push(...JSON.parse(opts.body).batch);
      const body = { tags: [], pagination: {} };
      return { ok: true, status: 200, statusText: 'OK', text: async () => '{}', json: async () => body };
    };
  });

  beforeEach(() => { segmentEvents.length = 0; });

  after(() => {
    globalThis.fetch = _originalFetch;
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
    Object.assign(process.env, savedEnv);
  });

  async function run(argv) {
    const output = capture();
    try {
      await buildProgram().parseAsync(argv, { from: 'user' });
    } finally {
      output.restore();
    }
    return output;
  }

  async function waitFor(predicate, ms = 1000) {
    const deadline = Date.now() + ms;
    while (!predicate() && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  test('a command sends one CLI Command Run event carrying its command path', async () => {
    await run(['tags', 'list']);
    await waitFor(() => segmentEvents.length > 0);
    assert.deepEqual(
      segmentEvents.map((e) => [e.event, e.properties.command]),
      [['CLI Command Run', 'tags list']]
    );
  });

  test('shell tab-completion (`__complete`) sends nothing', async () => {
    const output = await run(['__complete', 'subscribers', 'l']);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.match(output.out(), /^list$/m, 'the completion itself ran');
    assert.deepEqual(segmentEvents, []);
  });
});
