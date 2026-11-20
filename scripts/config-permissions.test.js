/**
 * Tests that config writes in src/config.js keep the config file owner-only,
 * and that a Kit account ID cached by an earlier version is dropped on load.
 *
 * scripts/config.test.js states a "no writing tests" policy for itself, so
 * these live in their own file instead of there. Like every config-writing
 * test in this suite (scripts/auth.test.js, scripts/upgrade.test.js), they
 * rely on the per-file KIT_CONFIG_DIR isolation that scripts/run-tests.js
 * and scripts/run-single-test.js (npm test / npm run test:file --) provide
 * — always use one of those two entry points, never a bare `node --test`,
 * for any file that writes to config.
 *
 * config.js is imported dynamically, after the stale config file below is
 * written, because its cleanup runs once at module load.
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const configDir = process.env.KIT_CONFIG_DIR;
mkdirSync(configDir, { recursive: true });
writeFileSync(join(configDir, 'config.json'), JSON.stringify({ accountId: 'acct_legacy', installId: 'install-1' }));

const { default: config, setApiKey, clearTokens } = await import('../src/config.js');

describe('config file permissions', () => {
  let snap;

  before(() => {
    snap = {
      apiKey: config.get('apiKey'),
      accessToken: config.get('accessToken'),
      refreshToken: config.get('refreshToken'),
      tokenExpiresAt: config.get('tokenExpiresAt'),
    };
  });

  after(() => {
    config.set('apiKey', snap.apiKey);
    config.set('accessToken', snap.accessToken);
    config.set('refreshToken', snap.refreshToken);
    config.set('tokenExpiresAt', snap.tokenExpiresAt);
  });

  test('setApiKey leaves the config file at 0600, not the looser mode Conf defaults to', () => {
    setApiKey('another-new-key');
    if (process.platform === 'win32') return; // POSIX file modes don't apply
    const mode = statSync(config.path).mode & 0o777;
    assert.equal(mode.toString(8), '600');
  });

  test('clearTokens leaves the config file at 0600', () => {
    clearTokens();
    if (process.platform === 'win32') return;
    const mode = statSync(config.path).mode & 0o777;
    assert.equal(mode.toString(8), '600');
  });
});

describe('legacy account ID cleanup', () => {
  test('drops an account ID an earlier version cached, and keeps the rest', () => {
    const stored = JSON.parse(readFileSync(config.path, 'utf8'));
    assert.ok(!('accountId' in stored));
    assert.equal(stored.installId, 'install-1');
  });
});
