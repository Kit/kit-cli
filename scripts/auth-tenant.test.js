/**
 * Tests for the tenant_name that gives each machine its own OAuth token, and
 * for `kit logout` staying local so it can't log out other machines.
 */

// This file writes to the config file. src/config.js reads KIT_CONFIG_DIR at
// import time, so it can't be defaulted here; see scripts/config.test.js.
if (!process.env.KIT_CONFIG_DIR) {
  console.error('Refusing to run without KIT_CONFIG_DIR. Use `npm test` or `npm run test:file`.');
  process.exit(1);
}
process.env.KIT_CREDENTIAL_STORE ??= 'file';

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { login } from '../src/auth.js';
import { logoutCommand } from '../src/commands/auth.js';
import config, { getOrCreateOAuthTenantName, getOrCreateInstallId } from '../src/config.js';
import { runCommand } from './helpers.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('getOrCreateOAuthTenantName', () => {
  beforeEach(() => config.set('oauthTenantName', ''));

  test('creates a random UUID on first use and saves it', () => {
    const id = getOrCreateOAuthTenantName();
    assert.match(id, UUID);
    assert.equal(config.get('oauthTenantName'), id);
  });

  test('returns the saved value after that', () => {
    const first = getOrCreateOAuthTenantName();
    assert.equal(getOrCreateOAuthTenantName(), first);
  });

  test('is not the telemetry install ID, which must never be linked to an account', () => {
    assert.notEqual(getOrCreateOAuthTenantName(), getOrCreateInstallId());
  });
});

describe('login', () => {
  const STOP = new Error('stopped after opening the browser');

  /** Runs login() up to the browser launch and returns the URL it would open. */
  async function authorizeUrl() {
    let opened;
    const open = (url) => {
      opened = new URL(url);
      throw STOP;
    };
    await assert.rejects(login('test-client-id', { open, port: 0 }), (err) => err === STOP);
    return opened;
  }

  beforeEach(() => config.set('oauthTenantName', ''));

  test('sends the saved tenant name on the authorize URL', async () => {
    config.set('oauthTenantName', 'saved-tenant-name');
    const url = await authorizeUrl();
    assert.equal(url.searchParams.get('tenant_name'), 'saved-tenant-name');
    assert.equal(url.searchParams.get('client_id'), 'test-client-id');
  });

  test('creates the tenant name on the first login and sends the same one on the next', async () => {
    const first = (await authorizeUrl()).searchParams.get('tenant_name');
    assert.match(first, UUID);
    assert.equal(config.get('oauthTenantName'), first);
    assert.equal((await authorizeUrl()).searchParams.get('tenant_name'), first);
  });
});

describe('kit logout', () => {
  test('makes no request to Kit and keeps the tenant name for the next login', async () => {
    config.set('oauthTenantName', 'kept-tenant-name');
    const res = await runCommand(logoutCommand, []);
    assert.equal(res.exitCode, undefined, res.err);
    assert.deepEqual(res.calls, [], 'revoking on the server would log out every machine on the account');
    assert.equal(config.get('oauthTenantName'), 'kept-tenant-name');
  });
});
