/**
 * Tests for src/auth.js
 *
 * Covers token refresh, the browser-launch command, the local login server,
 * and login() itself with a fake browser opener, a free port and a fake
 * fetch for the token exchange.
 */
// The login tests save tokens. Like scripts/config.test.js, force the plaintext
// file store so a single-file run never touches the real macOS Keychain.
// keychain.js reads this lazily, so it takes effect despite import hoisting.
process.env.KIT_CREDENTIAL_STORE ??= 'file';

import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import {
  refreshAccessToken, browserCommand, openBrowser, waitForCallback, login, isOwnInstallUrl,
} from '../src/auth.js';
import { loginCommand } from '../src/commands/auth.js';
import config, {
  setOAuthClientId, getBaseUrl, getOAuthRedirectUri, DEFAULT_OAUTH_CLIENT_ID, DEFAULT_OAUTH_INSTALL_URL,
} from '../src/config.js';
import { oauthSnapshot, restoreOAuth, clearOAuth, capture, runCommand, isolateSettings } from './helpers.js';

const _originalFetch = globalThis.fetch;

/** GETs `path` from the local login server and resolves with status, headers and body. */
function request(addr, path) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: addr.port, path, agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Resolves once `condition()` is true, checking after each turn of the event loop. */
async function waitFor(condition) {
  while (!condition()) await new Promise((resolve) => setImmediate(resolve));
}

describe('refreshAccessToken', () => {
  let snap, savedClientId;

  before(() => {
    savedClientId = config.get('oauthClientId');
    snap = oauthSnapshot();
    setOAuthClientId('test-client-id');
    config.set('refreshToken', 'test-refresh-token');
  });

  after(() => {
    config.set('oauthClientId', savedClientId);
    restoreOAuth(snap);
    globalThis.fetch = _originalFetch;
  });

  test('sends a descriptive User-Agent header', async () => {
    let captured;
    globalThis.fetch = async (url, opts) => {
      captured = opts;
      return {
        ok: true,
        json: async () => ({
          access_token: 'new-token',
          refresh_token: 'new-refresh',
          created_at: 1000,
          expires_in: 3600,
        }),
      };
    };
    await refreshAccessToken();
    assert.match(captured.headers['User-Agent'], /^kit-cli\//);
  });

  test('still sends Content-Type and Accept headers', async () => {
    let captured;
    globalThis.fetch = async (url, opts) => {
      captured = opts;
      return { ok: true, json: async () => ({ access_token: 'a', refresh_token: 'b', created_at: 1000, expires_in: 3600 }) };
    };
    await refreshAccessToken();
    assert.equal(captured.headers['Content-Type'], 'application/json');
    assert.equal(captured.headers['Accept'], 'application/json');
  });
});

describe('loginCommand', () => {
  isolateSettings({
    envVars: ['KIT_CLIENT_ID', 'KIT_REDIRECT_URI'],
    configKeys: ['oauthClientId', 'oauthRedirectUri'],
  });

  const PRODUCTION_API = 'https://api.kit.com/v4';
  const STAGING_API = 'https://api.kitstag.com/v4';

  /**
   * Runs `kit login <argv>` against `apiBase` (production unless given) with a
   * fake login, and resolves with the client ID it was given, if it was called.
   */
  async function runLogin(argv = [], { loginFn, apiBase = PRODUCTION_API } = {}) {
    let usedClientId;
    const fakeLogin = loginFn || (async (clientId) => { usedClientId = clientId; });
    const res = await runCommand(() => loginCommand({ loginFn: fakeLogin }), argv, { apiBase });
    return { ...res, usedClientId };
  }

  test('with nothing configured, logs in through the Kit CLI app on the hosted redirect', async () => {
    const res = await runLogin();
    assert.equal(res.exitCode, undefined, res.err);
    assert.equal(res.usedClientId, DEFAULT_OAUTH_CLIENT_ID);
    assert.match(res.out, /Redirect URI: https:\/\/app\.kit\.com\/oauth\/cli\/callback/);
    assert.match(res.out, /Authenticated with Kit successfully/);
    assert.equal(config.get('oauthClientId'), '', 'the default is not written to config');
  });

  test('--client-id overrides the default and is saved for token refreshes', async () => {
    const res = await runLogin(['--client-id', 'flag-client-id']);
    assert.equal(res.usedClientId, 'flag-client-id');
    assert.equal(config.get('oauthClientId'), 'flag-client-id');
  });

  test('--client-id is trimmed before it is used', async () => {
    const res = await runLogin(['--client-id', '  flag-client-id  ']);
    assert.equal(res.usedClientId, 'flag-client-id');
    assert.equal(config.get('oauthClientId'), 'flag-client-id');
  });

  test('--client-id is not saved when the login fails', async () => {
    config.set('oauthClientId', 'saved-client-id');
    const res = await runLogin(['--client-id', 'flag-client-id'], {
      loginFn: async () => { throw new Error('Authorization timed out'); },
    });
    assert.equal(res.exitCode, 1);
    assert.equal(config.get('oauthClientId'), 'saved-client-id');
  });

  test('--client-id wins over KIT_CLIENT_ID', async () => {
    process.env.KIT_CLIENT_ID = 'env-client-id';
    const res = await runLogin(['--client-id', 'flag-client-id']);
    assert.equal(res.usedClientId, 'flag-client-id');
  });

  test('uses KIT_CLIENT_ID without saving it', async () => {
    process.env.KIT_CLIENT_ID = 'env-client-id';
    const res = await runLogin();
    assert.equal(res.usedClientId, 'env-client-id');
    assert.equal(config.get('oauthClientId'), '');
  });

  test('uses a saved client ID', async () => {
    config.set('oauthClientId', 'saved-client-id');
    const res = await runLogin();
    assert.equal(res.usedClientId, 'saved-client-id');
  });

  test('prints a KIT_REDIRECT_URI override', async () => {
    process.env.KIT_REDIRECT_URI = 'https://shim.example.com/callback';
    const res = await runLogin();
    assert.match(res.out, /Redirect URI: https:\/\/shim\.example\.com\/callback/);
  });

  test('off production with no client ID, stops before opening the browser', async () => {
    let loginCalled = false;
    const res = await runLogin([], { apiBase: STAGING_API, loginFn: async () => { loginCalled = true; } });
    assert.equal(res.exitCode, 1);
    assert.equal(loginCalled, false);
    assert.doesNotMatch(res.out, /Opening browser/);
    assert.match(res.err, /^Error: No OAuth client ID set for https:\/\/api\.kitstag\.com\/v4\./);
    assert.match(res.err, /--client-id <id>/);
  });

  test('off production, logs in with --client-id', async () => {
    const res = await runLogin(['--client-id', 'staging-client-id'], { apiBase: STAGING_API });
    assert.equal(res.exitCode, undefined, res.err);
    assert.equal(res.usedClientId, 'staging-client-id');
  });

  test('off production, logs in with KIT_CLIENT_ID', async () => {
    process.env.KIT_CLIENT_ID = 'staging-client-id';
    const res = await runLogin([], { apiBase: STAGING_API });
    assert.equal(res.exitCode, undefined, res.err);
    assert.equal(res.usedClientId, 'staging-client-id');
  });

  test('routes a login failure through withErrorHandler, not a direct process.exit', async () => {
    const res = await runLogin([], { loginFn: async () => { throw new Error('Authorization failed: access_denied'); } });
    assert.equal(res.exitCode, 1);
    // The "Error: " prefix only appears via printError()'s generic-Error
    // formatting, which only runs when withErrorHandler is in the call path.
    assert.match(res.err, /^Error: Login failed: Authorization failed: access_denied/);
  });
});

// ── browser launch ─────────────────────────────────────────────────────────

describe('browserCommand', () => {
  const url = 'https://app.kit.com/oauth/authorize?client_id=abc&state=xyz&redirect_uri=https%3A%2F%2Fx';

  test('uses open on macOS', () => {
    assert.deepEqual(browserCommand(url, 'darwin'), { file: 'open', args: [url] });
  });

  test('uses xdg-open on Linux', () => {
    assert.deepEqual(browserCommand(url, 'linux'), { file: 'xdg-open', args: [url] });
  });

  test('on Windows, launches through rundll32 rather than the cmd.exe builtin start', () => {
    // `start` is a cmd.exe builtin, not a program, so execFile('start') fails
    // with ENOENT. rundll32 is a real executable and takes the URL as a plain
    // argument, so the & and % in the query string need no shell escaping.
    assert.deepEqual(browserCommand(url, 'win32'), {
      file: 'rundll32',
      args: ['url.dll,FileProtocolHandler', url],
    });
  });
});

describe('openBrowser', () => {
  test('prints the URL on stderr when the browser cannot be launched', () => {
    const url = 'https://app.kit.com/oauth/authorize?client_id=abc';
    const cap = capture();
    try {
      openBrowser(url, {
        platform: 'win32',
        run: (_file, _args, cb) => cb(Object.assign(new Error('spawn rundll32 ENOENT'), { code: 'ENOENT' })),
      });
    } finally {
      cap.restore();
    }
    assert.match(cap.err(), /open this URL/i);
    assert.ok(cap.err().includes(url), 'the URL itself is printed so the user can paste it');
  });

  test('stays quiet when the launch succeeds', () => {
    const cap = capture();
    try {
      openBrowser('https://example.com', { platform: 'darwin', run: (_f, _a, cb) => cb(null) });
    } finally {
      cap.restore();
    }
    assert.equal(cap.err(), '');
  });
});

// ── OAuth callback server ──────────────────────────────────────────────────

describe('waitForCallback', () => {
  const STATE = 'expected-state';

  /** Starts the callback server on a free port. `address` resolves once it listens. */
  function start(expectedState = STATE, opts = {}) {
    let onListening;
    const address = new Promise((resolve) => (onListening = resolve));
    const code = waitForCallback(expectedState, { port: 0, timeoutMs: 5000, onListening, ...opts });
    // A rejection can land while the test is still awaiting the HTTP round
    // trip, before it reaches assert.rejects(). Mark it handled so node:test
    // does not fail the test on an unhandled rejection.
    code.catch(() => {});
    return { code, address };
  }

  /** GETs /callback?<query> over a fresh connection and resolves the status code. */
  function hit(addr, query) {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        { host: '127.0.0.1', port: addr.port, path: `/callback?${query}`, agent: false },
        (res) => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        }
      );
      req.on('error', reject);
      req.end();
    });
  }

  test('listens on the IPv4 loopback address only', async () => {
    const { code, address } = start();
    const addr = await address;
    assert.equal(addr.address, '127.0.0.1');
    await hit(addr, `code=abc&state=${STATE}`);
    await code;
  });

  test('resolves with the code when the state matches', async () => {
    const { code, address } = start();
    assert.equal(await hit(await address, `code=abc&state=${STATE}`), 200);
    assert.equal(await code, 'abc');
  });

  test('rejects a callback whose state does not match', async () => {
    const { code, address } = start();
    assert.equal(await hit(await address, 'code=abc&state=forged'), 400);
    await assert.rejects(code, /state/i);
  });

  test('rejects a callback that carries a code but no state', async () => {
    const { code, address } = start();
    assert.equal(await hit(await address, 'code=abc'), 400);
    await assert.rejects(code, /state/i);
  });

  test('reports the provider error when the callback carries one', async () => {
    const { code, address } = start();
    assert.equal(await hit(await address, 'error=access_denied'), 400);
    await assert.rejects(code, /access_denied/);
  });

  test('times out when no callback arrives', async () => {
    const { code, address } = start(STATE, { timeoutMs: 50 });
    await address;
    await assert.rejects(code, /timed out/);
  });

  test('clears its timeout after a successful callback so the process can exit', async () => {
    const timeouts = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
    const before = timeouts();
    const { code, address } = start();
    assert.equal(timeouts(), before + 1, 'the login timer is armed while waiting');
    await hit(await address, `code=abc&state=${STATE}`);
    await code;
    assert.equal(timeouts(), before, 'the login timer is gone once the callback lands');
  });
});

// ── the install route ──────────────────────────────────────────────────────

describe('isOwnInstallUrl', () => {
  const INSTALL = 'https://app.kit.com/apps/123/install';

  test('accepts the install URL itself', () => {
    assert.equal(isOwnInstallUrl(INSTALL, INSTALL), true);
  });

  for (const [why, candidate] of [
    ['another host', 'https://evil.example.com/apps/123/install'],
    ['another scheme', 'http://app.kit.com/apps/123/install'],
    ['another app', 'https://app.kit.com/apps/124/install'],
    ['another path', 'https://app.kit.com/apps/123/uninstall'],
    ['a trailing slash', 'https://app.kit.com/apps/123/install/'],
    ['an extra query', 'https://app.kit.com/apps/123/install?next=https://evil.example.com'],
    ['a fragment', 'https://app.kit.com/apps/123/install#x'],
    ['not a URL', 'apps/123/install'],
    ['nothing', null],
  ]) {
    test(`rejects ${why}`, () => {
      assert.equal(isOwnInstallUrl(candidate, INSTALL), false);
    });
  }

  test('rejects everything when the login has no install URL', () => {
    assert.equal(isOwnInstallUrl(INSTALL, undefined), false);
  });
});

describe('waitForCallback /authorize', () => {
  const STATE = 'expected-state';
  const AUTHORIZE = 'https://app.kit.com/oauth/authorize?client_id=abc&state=expected-state';
  const INSTALL = 'https://app.kit.com/apps/123/install';
  const CALLBACK = `/callback?code=abc&state=${STATE}`;

  /** Starts the login server on a free port with a fake exchange. */
  function start(opts = {}) {
    let onListening;
    const address = new Promise((resolve) => (onListening = resolve));
    const result = waitForCallback(STATE, {
      port: 0, timeoutMs: 5000, onListening, authorizeUrl: AUTHORIZE, installUrl: INSTALL,
      exchange: async () => 'exchanged', ...opts,
    });
    result.catch(() => {});
    return { result, address };
  }

  test('sends the browser to the authorize URL', async () => {
    const { result, address } = start();
    const addr = await address;
    const res = await request(addr, '/authorize');
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, AUTHORIZE);
    await request(addr, CALLBACK);
    await result;
  });

  test('keeps a redirect that is the install URL and sends the browser back to it after the callback', async () => {
    const { result, address } = start();
    const addr = await address;
    await request(addr, `/authorize?redirect=${encodeURIComponent(INSTALL)}&partner_state=xyz`);
    const res = await request(addr, CALLBACK);
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, INSTALL);
    assert.equal(await result, 'exchanged');
  });

  for (const [why, redirect] of [
    ['another host', 'https://evil.example.com/apps/123/install'],
    ['another path', 'https://app.kit.com/apps/123/uninstall'],
    ['an extra query', 'https://app.kit.com/apps/123/install?next=https://evil.example.com'],
  ]) {
    test(`drops a redirect to ${why} and shows the Authorized page instead`, async () => {
      const { result, address } = start();
      const addr = await address;
      const auth = await request(addr, `/authorize?redirect=${encodeURIComponent(redirect)}`);
      assert.equal(auth.status, 302, 'the OAuth flow still starts');
      assert.equal(auth.headers.location, AUTHORIZE);
      const res = await request(addr, CALLBACK);
      assert.equal(res.status, 200);
      assert.match(res.body, /Authorized/);
      assert.equal(res.headers.location, undefined);
      await result;
    });
  }

  test('drops the redirect when the login has no install URL', async () => {
    const { result, address } = start({ installUrl: undefined });
    const addr = await address;
    await request(addr, `/authorize?redirect=${encodeURIComponent(INSTALL)}`);
    const res = await request(addr, CALLBACK);
    assert.equal(res.status, 200);
    assert.match(res.body, /Authorized/);
    await result;
  });

  test('runs the exchange before answering the browser', async () => {
    let release;
    const exchange = () => new Promise((resolve) => (release = resolve));
    const { result, address } = start({ exchange });
    const addr = await address;
    await request(addr, `/authorize?redirect=${encodeURIComponent(INSTALL)}`);
    let answered = false;
    const callback = request(addr, CALLBACK).then((res) => {
      answered = true;
      return res;
    });
    await waitFor(() => release !== undefined);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(answered, false, 'the browser waits for the exchange');
    release('exchanged');
    assert.equal((await callback).headers.location, INSTALL);
    assert.equal(await result, 'exchanged');
  });

  test('shows the failure page and rejects when the exchange fails', async () => {
    const { result, address } = start({ exchange: async () => { throw new Error('Token exchange failed (400): invalid_grant'); } });
    const addr = await address;
    await request(addr, `/authorize?redirect=${encodeURIComponent(INSTALL)}`);
    const res = await request(addr, CALLBACK);
    assert.equal(res.status, 500);
    assert.match(res.body, /Authorization failed/);
    assert.match(res.body, /invalid_grant/);
    assert.equal(res.headers.location, undefined, 'the browser is not sent to the install page');
    await assert.rejects(result, /invalid_grant/);
  });

  test('answers other paths with 404 without ending the login', async () => {
    const { result, address } = start();
    const addr = await address;
    assert.equal((await request(addr, '/favicon.ico')).status, 404);
    assert.equal((await request(addr, CALLBACK)).status, 200);
    assert.equal(await result, 'exchanged');
  });
});

describe('login', () => {
  let snap;

  before(() => {
    snap = oauthSnapshot();
  });

  beforeEach(() => {
    clearOAuth();
  });

  after(() => {
    globalThis.fetch = _originalFetch;
    restoreOAuth(snap);
  });

  /**
   * Runs login() with a fake browser on a free port. `opened` is the URL the
   * browser would show, `address` resolves once the local server listens, and
   * `wasListeningWhenOpened` says whether the server was up first.
   */
  function startLogin(clientId) {
    let addr, opened, wasListeningWhenOpened, onListening;
    const address = new Promise((resolve) => (onListening = resolve));
    const finished = login(clientId, {
      port: 0,
      onListening: (a) => {
        addr = a;
        onListening(a);
      },
      open: (url) => {
        opened = url;
        wasListeningWhenOpened = addr !== undefined;
      },
    });
    finished.catch(() => {});
    return { finished, address, opened: () => opened, wasListeningWhenOpened: () => wasListeningWhenOpened };
  }

  /** Ends a login the test will not finish, so its server and timer go away. */
  async function cancel(addr, finished) {
    await request(addr, '/callback?error=test_over');
    await assert.rejects(finished, /test_over/);
  }

  /** A token endpoint that records each exchange and can be held open with `hold`. */
  function fakeTokenEndpoint({ hold = false, status = 200 } = {}) {
    const exchanges = [];
    let release;
    globalThis.fetch = async (url, opts) => {
      exchanges.push({ url: String(url), headers: opts.headers, body: JSON.parse(opts.body) });
      if (hold) await new Promise((resolve) => (release = resolve));
      return {
        ok: status < 300,
        status,
        statusText: 'Status',
        json: async () => (status < 300
          ? { access_token: 'new-access', refresh_token: 'new-refresh', created_at: 1000, expires_in: 3600 }
          : { error: 'invalid_grant' }),
      };
    };
    return { exchanges, release: () => release?.() };
  }

  test('with the Kit CLI app, opens its install page once the local server listens', async () => {
    const run = startLogin(DEFAULT_OAUTH_CLIENT_ID);
    const addr = await run.address;
    assert.equal(run.opened(), DEFAULT_OAUTH_INSTALL_URL);
    assert.equal(run.wasListeningWhenOpened(), true);
    await cancel(addr, run.finished);
  });

  test('with another client ID, opens the authorize URL directly', async () => {
    const run = startLogin('custom-client-id');
    const addr = await run.address;
    const url = new URL(run.opened());
    assert.equal(url.origin + url.pathname, `${getBaseUrl()}/oauth/authorize`);
    assert.equal(url.searchParams.get('client_id'), 'custom-client-id');
    assert.equal(run.wasListeningWhenOpened(), true);
    await cancel(addr, run.finished);
  });

  test('with the Kit CLI app, starts OAuth from /authorize, exchanges the code, then sends the browser back to the install page', async () => {
    const endpoint = fakeTokenEndpoint({ hold: true });
    const run = startLogin(DEFAULT_OAUTH_CLIENT_ID);
    const addr = await run.address;

    const auth = await request(addr, `/authorize?redirect=${encodeURIComponent(DEFAULT_OAUTH_INSTALL_URL)}`);
    assert.equal(auth.status, 302);
    const kit = new URL(auth.headers.location);
    assert.equal(kit.origin + kit.pathname, `${getBaseUrl()}/oauth/authorize`);
    assert.equal(kit.searchParams.get('client_id'), DEFAULT_OAUTH_CLIENT_ID);
    assert.equal(kit.searchParams.get('response_type'), 'code');
    assert.equal(kit.searchParams.get('redirect_uri'), getOAuthRedirectUri());
    assert.equal(kit.searchParams.get('code_challenge_method'), 'S256');
    assert.match(kit.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
    assert.match(kit.searchParams.get('state'), /^[A-Za-z0-9_-]+$/);
    assert.ok(kit.searchParams.get('tenant_name'));

    let answered = false;
    const callback = request(addr, `/callback?code=the-code&state=${kit.searchParams.get('state')}`).then((res) => {
      answered = true;
      return res;
    });
    await waitFor(() => endpoint.exchanges.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(answered, false, 'the browser waits for the token exchange');
    endpoint.release();

    const res = await callback;
    assert.equal(res.status, 302);
    assert.equal(res.headers.location, DEFAULT_OAUTH_INSTALL_URL);
    await run.finished;

    const [exchange] = endpoint.exchanges;
    assert.equal(exchange.url, `${getBaseUrl()}/oauth/token`);
    assert.equal(exchange.body.grant_type, 'authorization_code');
    assert.equal(exchange.body.code, 'the-code');
    assert.equal(exchange.body.client_id, DEFAULT_OAUTH_CLIENT_ID);
    assert.equal(exchange.body.redirect_uri, getOAuthRedirectUri());
    const challenge = createHash('sha256').update(exchange.body.code_verifier).digest('base64url');
    assert.equal(challenge, kit.searchParams.get('code_challenge'), 'the verifier matches the challenge Kit saw');
    assert.equal(config.get('accessToken'), 'new-access');
    assert.equal(config.get('refreshToken'), 'new-refresh');
  });

  test('with another client ID, the callback shows the Authorized page', async () => {
    const endpoint = fakeTokenEndpoint();
    const run = startLogin('custom-client-id');
    const addr = await run.address;
    const state = new URL(run.opened()).searchParams.get('state');
    const res = await request(addr, `/callback?code=the-code&state=${state}`);
    assert.equal(res.status, 200);
    assert.match(res.body, /Authorized/);
    assert.equal(res.headers.location, undefined);
    await run.finished;
    assert.equal(endpoint.exchanges[0].body.client_id, 'custom-client-id');
    assert.equal(config.get('accessToken'), 'new-access');
  });

  test('shows the failure page and fails when the token exchange fails', async () => {
    fakeTokenEndpoint({ status: 400 });
    const run = startLogin(DEFAULT_OAUTH_CLIENT_ID);
    const addr = await run.address;
    const auth = await request(addr, `/authorize?redirect=${encodeURIComponent(DEFAULT_OAUTH_INSTALL_URL)}`);
    const state = new URL(auth.headers.location).searchParams.get('state');
    const res = await request(addr, `/callback?code=the-code&state=${state}`);
    assert.equal(res.status, 500);
    assert.match(res.body, /Authorization failed/);
    assert.equal(res.headers.location, undefined);
    await assert.rejects(run.finished, /Token exchange failed \(400\): invalid_grant/);
    assert.equal(config.get('accessToken'), '');
  });

  test('rejects a callback whose state does not match without exchanging anything', async () => {
    const endpoint = fakeTokenEndpoint();
    const run = startLogin(DEFAULT_OAUTH_CLIENT_ID);
    const addr = await run.address;
    const res = await request(addr, '/callback?code=the-code&state=forged');
    assert.equal(res.status, 400);
    await assert.rejects(run.finished, /state mismatch/);
    assert.equal(endpoint.exchanges.length, 0);
    assert.equal(config.get('accessToken'), '');
  });
});
