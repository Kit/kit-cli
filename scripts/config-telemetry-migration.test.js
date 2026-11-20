/**
 * Tests how src/config.js carries over the telemetry setting from versions
 * where telemetry was on by default.
 *
 * The migration runs once, when config.js loads, so each case loads it in a
 * child process against its own config directory.
 */
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CONFIG_MODULE = new URL('../src/config.js', import.meta.url).href;
const scratch = mkdtempSync(join(tmpdir(), 'kit-cli-telemetry-migration-'));
let _seq = 0;

/** Loads config.js over the given stored config; returns the consent it reports and the file it leaves. */
function loadWith(stored) {
  _seq += 1;
  const dir = join(scratch, `cfg-${_seq}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), JSON.stringify(stored));
  const consent = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', `const m = await import(${JSON.stringify(CONFIG_MODULE)}); process.stdout.write(m.getTelemetryConsent());`],
    { env: { ...process.env, KIT_CONFIG_DIR: dir }, encoding: 'utf8' }
  );
  return { consent, file: JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) };
}

after(() => rmSync(scratch, { recursive: true, force: true }));

describe('legacy telemetry setting', () => {
  test('an install left on by the old default is asked again, not kept on', () => {
    const { consent, file } = loadWith({ telemetry: true, telemetryNoticeShown: true, installId: 'install-1' });
    assert.equal(consent, '');
    assert.ok(!('telemetry' in file));
    assert.ok(!('telemetryNoticeShown' in file));
    assert.equal(file.installId, 'install-1');
  });

  test('an install the user turned off stays off, without asking', () => {
    const { consent, file } = loadWith({ telemetry: false });
    assert.equal(consent, 'denied');
    assert.ok(!('telemetry' in file));
  });

  test('an answer already recorded wins over the legacy key', () => {
    const { consent } = loadWith({ telemetry: false, telemetryConsent: 'granted' });
    assert.equal(consent, 'granted');
  });

  test('a fresh install has no answer recorded', () => {
    const { consent } = loadWith({});
    assert.equal(consent, '');
  });
});
