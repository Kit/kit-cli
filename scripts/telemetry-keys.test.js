/**
 * Tests for src/telemetry-keys.js
 *
 * SEGMENT_WRITE_KEY and SENTRY_DSN are read once, at module-load time, so
 * each test imports the module fresh (a cache-busting query string forces
 * Node's ESM loader to re-evaluate it) after setting the env var it cares
 * about.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';

let _seq = 0;
async function freshKeys() {
  _seq += 1;
  return import(`../src/telemetry-keys.js?t=${Date.now()}-${_seq}`);
}

describe('telemetry keys', () => {
  let savedSegment, savedSentry;

  before(() => {
    savedSegment = process.env.KIT_SEGMENT_WRITE_KEY;
    savedSentry = process.env.KIT_SENTRY_DSN;
  });

  after(() => {
    if (savedSegment !== undefined) process.env.KIT_SEGMENT_WRITE_KEY = savedSegment;
    else delete process.env.KIT_SEGMENT_WRITE_KEY;
    if (savedSentry !== undefined) process.env.KIT_SENTRY_DSN = savedSentry;
    else delete process.env.KIT_SENTRY_DSN;
  });

  test("SEGMENT_WRITE_KEY defaults to Kit's write key", async () => {
    delete process.env.KIT_SEGMENT_WRITE_KEY;
    const mod = await freshKeys();
    assert.match(mod.DEFAULT_SEGMENT_WRITE_KEY, /^[A-Za-z0-9]{32}$/);
    assert.equal(mod.SEGMENT_WRITE_KEY, mod.DEFAULT_SEGMENT_WRITE_KEY);
  });

  test('KIT_SEGMENT_WRITE_KEY overrides the default', async () => {
    process.env.KIT_SEGMENT_WRITE_KEY = 'test-write-key';
    const mod = await freshKeys();
    assert.equal(mod.SEGMENT_WRITE_KEY, 'test-write-key');
  });

  test('an empty KIT_SEGMENT_WRITE_KEY turns usage events off', async () => {
    process.env.KIT_SEGMENT_WRITE_KEY = '';
    const mod = await freshKeys();
    assert.equal(mod.SEGMENT_WRITE_KEY, '');
  });

  test("SENTRY_DSN defaults to Kit's DSN for the kit-cli project", async () => {
    delete process.env.KIT_SENTRY_DSN;
    const mod = await freshKeys();
    assert.match(mod.DEFAULT_SENTRY_DSN, /^https:\/\/[0-9a-f]{32}@o\d+\.ingest\.us\.sentry\.io\/\d+$/);
    assert.equal(mod.SENTRY_DSN, mod.DEFAULT_SENTRY_DSN);
  });

  test('KIT_SENTRY_DSN overrides the default', async () => {
    process.env.KIT_SENTRY_DSN = 'https://key@o0.ingest.sentry.io/1';
    const mod = await freshKeys();
    assert.equal(mod.SENTRY_DSN, 'https://key@o0.ingest.sentry.io/1');
  });

  test('an empty KIT_SENTRY_DSN turns error reports off', async () => {
    process.env.KIT_SENTRY_DSN = '';
    const mod = await freshKeys();
    assert.equal(mod.SENTRY_DSN, '');
  });
});
