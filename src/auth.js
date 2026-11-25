import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import {
  setTokens, getOAuthClientId, getRefreshToken, getOAuthRedirectUri, getBaseUrl, getOrCreateOAuthTenantName,
  DEFAULT_OAUTH_CLIENT_ID, DEFAULT_OAUTH_INSTALL_URL,
} from './config.js';
import { USER_AGENT } from './package-info.js';

const REDIRECT_PORT = 9876;
const REDIRECT_HOST = '127.0.0.1';
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;

// OAuth endpoints derive from the configured base URL so they target the same
// environment as API calls. The API host redirects the authorize request to
// its app host automatically.
const authorizeUrl = () => `${getBaseUrl()}/oauth/authorize`;
const tokenUrl = () => `${getBaseUrl()}/oauth/token`;

function base64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
}

function generateCodeVerifier() {
  // 32 random bytes → 43-char base64url string, within PKCE 43-128 char range
  return base64url(randomBytes(32));
}

function generateCodeChallenge(verifier) {
  return base64url(createHash('sha256').update(verifier).digest());
}

/** The executable and arguments that open `url` in the default browser. */
export function browserCommand(url, platform = process.platform) {
  if (platform === 'win32') return { file: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  if (platform === 'darwin') return { file: 'open', args: [url] };
  return { file: 'xdg-open', args: [url] };
}

/** `run` defaults to execFile: an argument array, no shell. Tests pass a fake. */
export function openBrowser(url, { platform = process.platform, run = execFile } = {}) {
  const { file, args } = browserCommand(url, platform);
  run(file, args, (err) => {
    if (err) console.error(`Could not open a browser (${err.message}). Open this URL yourself:\n  ${url}`);
  });
}

const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const resultPage = (heading, body) =>
  `<html><body style="font-family:sans-serif;padding:2rem"><h2>${heading}</h2><p>${body}</p></body></html>`;

/**
 * True when `candidate` is exactly the Kit CLI app's own install URL: same
 * origin, same path, and nothing else. Kit appends the install URL as
 * `redirect` when it starts the app's OAuth flow, and it is the only place
 * the login may send the browser afterwards.
 */
export function isOwnInstallUrl(candidate, installUrl) {
  if (!candidate || !installUrl) return false;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return false;
  }
  const expected = new URL(installUrl);
  return (
    parsed.origin === expected.origin &&
    parsed.pathname === expected.pathname &&
    parsed.search === '' &&
    parsed.hash === ''
  );
}

/**
 * The local server that carries one login.
 *
 * Listens on the loopback interface only, and serves two routes:
 *
 * - GET /authorize: Kit's install route sends the browser here to start the
 *   app's OAuth flow, with its own install URL as `redirect`. The server keeps
 *   that redirect only when it is exactly `installUrl` and sends the browser
 *   on to `authorizeUrl`, Kit's authorize endpoint with the PKCE parameters.
 * - GET /callback: accepts a code only when `state` is the one login() sent,
 *   runs `exchange(code)`, and only then answers the browser: a redirect to
 *   the kept install URL so Kit records the install, or an "Authorized" page
 *   when there is none. Without `exchange`, it resolves with the code.
 *
 * A request from another host, or one this process did not start, cannot
 * complete the login.
 */
export function startLoginServer({
  expectedState,
  authorizeUrl,
  installUrl,
  exchange,
  port = REDIRECT_PORT,
  host = REDIRECT_HOST,
  timeoutMs = LOGIN_TIMEOUT_MS,
}) {
  let timer;
  let keptInstallUrl;
  let finished = false;
  let resolveListening, resolveDone, rejectDone;
  const listening = new Promise((resolve) => (resolveListening = resolve));
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  // Swallows a rejection when login() has already given up on the server.
  done.catch(() => {});

  // Clears the timer as well as closing the server. A live timer would keep
  // the process alive for the rest of the timeout after the login finished.
  const close = () => {
    clearTimeout(timer);
    server.close();
  };
  const settle = (fn, value) => {
    close();
    fn(value);
  };
  const fail = (res, status, reason) => {
    res.writeHead(status, { 'Content-Type': 'text/html' });
    res.end(resultPage('Authorization failed', escapeHtml(reason)));
  };

  const handleAuthorize = (url, res) => {
    keptInstallUrl = isOwnInstallUrl(url.searchParams.get('redirect'), installUrl) ? installUrl : undefined;
    res.writeHead(302, { Location: authorizeUrl });
    res.end();
  };

  const handleCallback = async (url, res) => {
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const error = url.searchParams.get('error');

    if (finished) {
      fail(res, 400, 'this login has already finished');
      return;
    }

    if (code && state === expectedState) {
      finished = true;
      let result = code;
      if (exchange) {
        try {
          result = await exchange(code);
        } catch (err) {
          fail(res, 500, err.message);
          settle(rejectDone, err);
          return;
        }
      }
      if (keptInstallUrl) {
        res.writeHead(302, { Location: keptInstallUrl });
        res.end();
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(resultPage('&#10003; Authorized!', 'You can close this tab and return to the terminal.'));
      }
      settle(resolveDone, result);
      return;
    }

    const reason = code
      ? 'state mismatch (the callback did not come from this login)'
      : error || 'unknown error';
    finished = true;
    fail(res, 400, reason);
    settle(rejectDone, new Error(`Authorization failed: ${reason}`));
  };

  const server = createServer((req, res) => {
    const url = new URL(req.url, `http://${host}:${port}`);
    if (url.pathname === '/authorize') return handleAuthorize(url, res);
    if (url.pathname === '/callback') return handleCallback(url, res);
    res.writeHead(404);
    res.end();
  });

  server.on('error', (err) => {
    clearTimeout(timer);
    if (err.code === 'EADDRINUSE') {
      rejectDone(new Error(`Port ${port} is already in use. Stop any process using it and try again.`));
    } else {
      rejectDone(err);
    }
  });

  server.listen(port, host, () => resolveListening(server.address()));

  timer = setTimeout(() => {
    server.close();
    const after = timeoutMs % 60_000 === 0 ? `${timeoutMs / 60_000} minutes` : `${timeoutMs} ms`;
    rejectDone(new Error(`Authorization timed out after ${after}.`));
  }, timeoutMs);

  return { listening, done, close };
}

/**
 * Runs the login server and resolves with what the callback produced: the
 * result of `exchange`, or the authorization code when there is no exchange.
 */
export function waitForCallback(expectedState, { onListening, ...options } = {}) {
  const server = startLoginServer({ expectedState, ...options });
  if (onListening) server.listening.then(onListening);
  return server.done;
}

async function exchangeCode(clientId, code, verifier) {
  const res = await fetch(tokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify({
      client_id: clientId,
      code_verifier: verifier,
      grant_type: 'authorization_code',
      code,
      redirect_uri: getOAuthRedirectUri(),
    }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`Token exchange failed (${res.status}): ${body.error_description || body.error || res.statusText}`);
  }

  return res.json();
}

export async function refreshAccessToken() {
  const clientId = getOAuthClientId();
  const refreshToken = getRefreshToken();

  if (!clientId || !refreshToken) {
    throw new Error('No refresh token available. Run `kit login` to re-authenticate.');
  }

  const res = await fetch(tokenUrl(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'User-Agent': USER_AGENT },
    body: JSON.stringify({
      client_id: clientId,
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(`Token refresh failed (${res.status}): ${body.error_description || body.error || res.statusText}`);
  }

  const data = await res.json();
  setTokens(data.access_token, data.refresh_token, data.created_at, data.expires_in);
  return data.access_token;
}

/** Kit's authorize endpoint with the PKCE parameters for one login. */
function buildAuthorizeUrl(clientId, challenge, state) {
  const authUrl = new URL(authorizeUrl());
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', getOAuthRedirectUri());
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);
  // Only the authorize request needs it: Kit copies it from the grant to the
  // token, and keeps it on tokens issued by a refresh.
  authUrl.searchParams.set('tenant_name', getOrCreateOAuthTenantName());
  return authUrl.toString();
}

/**
 * Logs in through the browser and saves the tokens.
 *
 * The Kit CLI app goes through its App Store install route, so the login
 * shows up as an installed app: Kit sends the browser to the local server's
 * /authorize, which starts the OAuth flow, and the callback sends it back to
 * the install route once the tokens are saved. Any other client ID opens
 * Kit's authorize endpoint directly.
 *
 * `open` defaults to openBrowser. Tests pass a fake to read the URL, and
 * `port` 0 with `onListening` to reach the local server.
 */
export async function login(clientId, { open = openBrowser, port = REDIRECT_PORT, onListening } = {}) {
  const verifier = generateCodeVerifier();
  const challenge = generateCodeChallenge(verifier);
  const state = base64url(randomBytes(16));
  const authorize = buildAuthorizeUrl(clientId, challenge, state);
  const installUrl = clientId === DEFAULT_OAUTH_CLIENT_ID ? DEFAULT_OAUTH_INSTALL_URL : undefined;

  const server = startLoginServer({
    expectedState: state,
    authorizeUrl: authorize,
    installUrl,
    port,
    exchange: async (code) => {
      const data = await exchangeCode(clientId, code, verifier);
      setTokens(data.access_token, data.refresh_token, data.created_at, data.expires_in);
    },
  });

  // The server is up before the browser opens, so Kit's redirect to
  // /authorize cannot beat it.
  try {
    const address = await Promise.race([server.listening, server.done]);
    onListening?.(address);
    open(installUrl ?? authorize);
  } catch (err) {
    server.close();
    throw err;
  }

  await server.done;
}
