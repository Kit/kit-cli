/**
 * Tests for bin/kit.js
 *
 * A top-level script, not an importable module — spawning it is the only
 * way to exercise it.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { PACKAGE_NAME } from '../src/package-info.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BIN = join(__dirname, '..', 'bin', 'kit.js');

function run(args) {
  return execFileSync(process.execPath, [BIN, ...args], {
    env: { ...process.env, KIT_CONFIG_DIR: mkdtempSync(join(tmpdir(), 'kit-cli-bin-')), KIT_NO_UPDATE_CHECK: '1' },
    encoding: 'utf8',
  });
}

describe('kit --kit', () => {
  test('exits 0 and prints something', () => {
    // execFileSync throws on a non-zero exit, so not throwing proves the
    // exit code; the flag has no purpose if it prints nothing.
    const out = run(['--kit']);
    assert.ok(out.trim().length > 0);
  });

  test('is not mentioned anywhere in --help output', () => {
    assert.ok(!run(['--help']).includes('--kit'));
  });

  test('short-circuits before Commander parses the rest of argv', () => {
    // "subscribers list" with no credentials configured would otherwise
    // exit 1 (no API key/token) or hang on a real network call. Not
    // throwing here proves --kit intercepted before any of that ran.
    assert.doesNotThrow(() => run(['subscribers', 'list', '--kit']));
  });
});

describe('update notice', () => {
  // A config whose cache already holds a newer version, so the notice fires
  // without any request. KIT_REGISTRY points the background refresh at a closed
  // loopback port, so it fails fast and never reaches npm. CI and
  // KIT_NO_UPDATE_CHECK are cleared so the check runs in GitHub Actions too.
  function runWithNewerCached(args) {
    const dir = mkdtempSync(join(tmpdir(), 'kit-cli-bin-notice-'));
    writeFileSync(
      join(dir, 'config.json'),
      JSON.stringify({
        updateLatestVersion: '999.0.0',
        updateLatestPackage: PACKAGE_NAME,
        updateCheckedAt: Date.now(),
      })
    );
    return spawnSync(process.execPath, [BIN, ...args], {
      env: {
        ...process.env,
        KIT_CONFIG_DIR: dir,
        KIT_NO_UPDATE_CHECK: '',
        CI: '',
        KIT_REGISTRY: 'http://127.0.0.1:9',
      },
      encoding: 'utf8',
    });
  }

  test('prints the notice on stderr for an ordinary command (control)', () => {
    const res = runWithNewerCached(['--version']);
    assert.match(res.stderr, /Update available/);
  });

  test('stays quiet during shell completion', () => {
    // Completion runs on every Tab press, and the completion scripts don't
    // redirect stderr, so a notice would land in the middle of the prompt.
    const res = runWithNewerCached(['__complete', 'sub']);
    assert.doesNotMatch(res.stderr, /Update available/);
    assert.match(res.stdout, /subscribers/);
  });
});
