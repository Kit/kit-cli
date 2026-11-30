/**
 * Tests for the retry loop in src/client.js's request().
 *
 * fetch is mocked with a queue of responses, one per attempt. The sleep and
 * random functions are swapped through setRetryHooks(), so no test waits
 * for real and every delay is predictable.
 */
import { test, describe, before, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { get, post, put, patch, del, paginate, setRetryHooks, KitApiError } from '../src/client.js';
import { capture, oauthSnapshot, clearOAuth, restoreOAuth, isolateSettings } from './helpers.js';
import config from '../src/config.js';

// The OAuth test stores a token with config.set(). Keep that in the config
// file, and off the real macOS Keychain, however this file is run.
process.env.KIT_CREDENTIAL_STORE ??= 'file';

const _originalFetch = globalThis.fetch;

// ── fakes ──────────────────────────────────────────────────────────────────

function ok(body) {
  return { ok: true, status: 200, statusText: 'OK', json: async () => body };
}

function failure(status, { body, headers = {}, statusText = 'Error' } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: false,
    status,
    statusText,
    headers: { get: (name) => lower[name.toLowerCase()] ?? null },
    // Kit's 429 body is plain text, so json() fails unless a body is given.
    json: async () => {
      if (body === undefined) throw new SyntaxError('Unexpected token');
      return body;
    },
  };
}

const rateLimited = (opts) => failure(429, { statusText: 'Too Many Requests', ...opts });

/**
 * Mocks fetch with one entry per attempt. An Error entry is thrown, as
 * fetch does when the connection fails. Returns the recorded calls.
 */
function queueFetch(...steps) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method, headers: opts.headers, body: opts.body });
    const step = steps[Math.min(calls.length - 1, steps.length - 1)];
    if (step instanceof Error) throw step;
    return step;
  };
  return calls;
}

// ── setup ──────────────────────────────────────────────────────────────────

describe('request() retries', () => {
  let oauthSnap, sleeps, out;

  isolateSettings({ envVars: ['KIT_MAX_RETRIES'] });

  before(() => {
    process.env.KIT_API_KEY = 'test-api-key';
    process.env.KIT_API_BASE = 'https://api.test.invalid/v4';
    oauthSnap = oauthSnapshot();
    clearOAuth();
  });

  beforeEach(() => {
    sleeps = [];
    // random() of 0.5 makes each backoff wait half its ceiling: 500ms,
    // 1000ms, 2000ms, 4000ms.
    setRetryHooks({ sleep: async (ms) => { sleeps.push(ms); }, random: () => 0.5 });
    out = capture();
  });

  afterEach(() => {
    out.restore();
    setRetryHooks(null);
    globalThis.fetch = _originalFetch;
  });

  after(() => {
    delete process.env.KIT_API_KEY;
    delete process.env.KIT_API_BASE;
    restoreOAuth(oauthSnap);
  });

  // ── 429 ──────────────────────────────────────────────────────────────────

  test('retries a 429 and returns the later success', async () => {
    const calls = queueFetch(rateLimited(), rateLimited(), ok({ tags: [] }));
    const res = await get('/tags');
    assert.deepEqual(res, { tags: [] });
    assert.equal(calls.length, 3);
    assert.deepEqual(sleeps, [500, 1000]);
  });

  test('retries a 429 on POST, because Kit rejected the request without acting on it', async () => {
    const calls = queueFetch(rateLimited(), ok({ tag: { id: 1 } }));
    const res = await post('/tags', { name: 'vip' });
    assert.deepEqual(res, { tag: { id: 1 } });
    assert.equal(calls.length, 2);
    assert.equal(calls[1].method, 'POST');
    assert.equal(calls[1].body, JSON.stringify({ name: 'vip' }));
  });

  test('retries a 429 on PATCH', async () => {
    const calls = queueFetch(rateLimited(), ok({}));
    await patch('/broadcasts/1', { subject: 'Hi' });
    assert.equal(calls.length, 2);
  });

  test('prints each retry to stderr and nothing to stdout', async () => {
    queueFetch(rateLimited(), ok({}));
    await get('/tags');
    assert.deepEqual(out.errors, ['Rate limited, retrying in 0.5s (attempt 2 of 5)']);
    assert.deepEqual(out.logs, []);
  });

  test('doubles the backoff ceiling on each retry', async () => {
    setRetryHooks({ sleep: async (ms) => { sleeps.push(ms); }, random: () => 0.999 });
    queueFetch(rateLimited(), rateLimited(), rateLimited(), rateLimited(), ok({}));
    await get('/tags');
    assert.deepEqual(sleeps, [999, 1998, 3996, 7992]);
  });

  test('caps a single backoff wait at 60 seconds', async () => {
    process.env.KIT_MAX_RETRIES = '10';
    setRetryHooks({ sleep: async (ms) => { sleeps.push(ms); }, random: () => 1 });
    queueFetch(...Array(10).fill(rateLimited()), ok({}));
    await get('/tags');
    assert.equal(sleeps.length, 10);
    assert.equal(Math.max(...sleeps), 60_000);
  });

  // ── giving up ────────────────────────────────────────────────────────────

  test('gives up after 5 attempts and throws the last 429 with an API key hint', async () => {
    const calls = queueFetch(rateLimited());
    await assert.rejects(get('/tags'), (err) => {
      assert.ok(err instanceof KitApiError);
      assert.equal(err.status, 429);
      assert.equal(err.errors[0], 'Too Many Requests');
      assert.match(err.errors[1], /Still rate limited after 5 attempts/);
      assert.match(err.errors[1], /120 requests per minute for each API key/);
      assert.match(err.errors[1], /kit login/);
      return true;
    });
    assert.equal(calls.length, 5);
    assert.equal(sleeps.length, 4);
    assert.equal(out.errors.at(-1), 'Rate limited, retrying in 4s (attempt 5 of 5)');
  });

  test('names the OAuth limit when the request used an OAuth token', async () => {
    config.set('accessToken', 'test-oauth-token');
    config.set('tokenExpiresAt', Date.now() + 3_600_000);
    try {
      queueFetch(rateLimited());
      await assert.rejects(get('/tags'), (err) => {
        assert.match(err.errors[1], /600 requests per minute for each OAuth token/);
        assert.doesNotMatch(err.errors[1], /kit login/);
        return true;
      });
    } finally {
      clearOAuth();
    }
  });

  test('keeps the JSON error from the API when a 429 body has one', async () => {
    queueFetch(rateLimited({ body: { errors: ['Slow down'] } }));
    await assert.rejects(get('/tags'), (err) => {
      assert.equal(err.errors[0], 'Slow down');
      assert.equal(err.errors.length, 2);
      return true;
    });
  });

  // ── 5xx ──────────────────────────────────────────────────────────────────

  test('retries a 5xx on GET', async () => {
    const calls = queueFetch(failure(503), failure(500), ok({ ok: true }));
    const res = await get('/account');
    assert.deepEqual(res, { ok: true });
    assert.equal(calls.length, 3);
    assert.equal(out.errors[0], 'Server error (503), retrying in 0.5s (attempt 2 of 5)');
  });

  test('retries a 5xx on PUT and DELETE', async () => {
    let calls = queueFetch(failure(502), ok({}));
    await put('/tags/1', { name: 'x' });
    assert.equal(calls.length, 2);

    calls = queueFetch(failure(502), { ok: true, status: 204 });
    assert.equal(await del('/tags/1'), null);
    assert.equal(calls.length, 2);
  });

  test('never retries a 5xx on POST, which could create a duplicate', async () => {
    const calls = queueFetch(failure(500, { body: { errors: ['Boom'] } }), ok({}));
    await assert.rejects(post('/subscribers', { email_address: 'a@example.com' }), (err) => {
      assert.equal(err.status, 500);
      assert.deepEqual(err.errors, ['Boom']);
      return true;
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(sleeps, []);
    assert.deepEqual(out.errors, []);
  });

  test('never retries a 5xx on PATCH', async () => {
    const calls = queueFetch(failure(500), ok({}));
    await assert.rejects(patch('/broadcasts/1', { subject: 'Hi' }), KitApiError);
    assert.equal(calls.length, 1);
  });

  test('throws the last 5xx after the final attempt, with no rate limit hint', async () => {
    const calls = queueFetch(failure(500, { statusText: 'Internal Server Error' }));
    await assert.rejects(get('/tags'), (err) => {
      assert.equal(err.status, 500);
      assert.deepEqual(err.errors, ['Internal Server Error']);
      return true;
    });
    assert.equal(calls.length, 5);
  });

  // ── other 4xx ────────────────────────────────────────────────────────────

  for (const status of [400, 401, 403, 404, 422]) {
    test(`does not retry a ${status}`, async () => {
      const calls = queueFetch(failure(status, { body: { errors: ['No'] } }), ok({}));
      await assert.rejects(get('/tags'), (err) => err.status === status);
      assert.equal(calls.length, 1);
      assert.deepEqual(out.errors, []);
    });
  }

  // ── network errors ───────────────────────────────────────────────────────

  test('retries a network error on GET', async () => {
    const calls = queueFetch(new TypeError('fetch failed'), ok({ tags: [] }));
    const res = await get('/tags');
    assert.deepEqual(res, { tags: [] });
    assert.equal(calls.length, 2);
    assert.deepEqual(out.errors, ['Network error, retrying in 0.5s (attempt 2 of 5)']);
  });

  test('throws the last network error after the final attempt', async () => {
    const calls = queueFetch(new TypeError('fetch failed'));
    await assert.rejects(get('/tags'), { name: 'TypeError', message: 'fetch failed' });
    assert.equal(calls.length, 5);
  });

  test('never retries a network error on POST', async () => {
    const calls = queueFetch(new TypeError('fetch failed'), ok({}));
    await assert.rejects(post('/tags', { name: 'vip' }), { message: 'fetch failed' });
    assert.equal(calls.length, 1);
  });

  // ── Retry-After ──────────────────────────────────────────────────────────

  test('waits the number of seconds in Retry-After instead of the backoff', async () => {
    queueFetch(rateLimited({ headers: { 'Retry-After': '7' } }), ok({}));
    await get('/tags');
    assert.deepEqual(sleeps, [7000]);
    assert.equal(out.errors[0], 'Rate limited, retrying in 7s (attempt 2 of 5)');
  });

  test('reads Retry-After as an HTTP date', async () => {
    const when = new Date(Date.now() + 20_000).toUTCString();
    queueFetch(rateLimited({ headers: { 'Retry-After': when } }), ok({}));
    await get('/tags');
    assert.equal(sleeps.length, 1);
    // toUTCString() drops milliseconds, so allow a second of slack.
    assert.ok(sleeps[0] > 18_000 && sleeps[0] <= 20_000, `got ${sleeps[0]}`);
  });

  test('caps Retry-After at 60 seconds', async () => {
    queueFetch(rateLimited({ headers: { 'Retry-After': '3600' } }), ok({}));
    await get('/tags');
    assert.deepEqual(sleeps, [60_000]);
  });

  test('falls back to the backoff when Retry-After is unreadable', async () => {
    queueFetch(rateLimited({ headers: { 'Retry-After': 'soon' } }), ok({}));
    await get('/tags');
    assert.deepEqual(sleeps, [500]);
  });

  test('honors Retry-After on a 503', async () => {
    queueFetch(failure(503, { headers: { 'Retry-After': '2' } }), ok({}));
    await get('/tags');
    assert.deepEqual(sleeps, [2000]);
  });

  // ── KIT_MAX_RETRIES ──────────────────────────────────────────────────────

  test('KIT_MAX_RETRIES=0 turns retries off', async () => {
    process.env.KIT_MAX_RETRIES = '0';
    const calls = queueFetch(rateLimited(), ok({}));
    await assert.rejects(get('/tags'), (err) => {
      assert.equal(err.status, 429);
      // Still names the limit, but doesn't claim any retries happened.
      assert.doesNotMatch(err.errors[1], /Still rate limited/);
      assert.match(err.errors[1], /120 requests per minute/);
      return true;
    });
    assert.equal(calls.length, 1);
    assert.deepEqual(sleeps, []);
    assert.deepEqual(out.errors, []);
  });

  test('KIT_MAX_RETRIES sets the number of retries', async () => {
    process.env.KIT_MAX_RETRIES = '2';
    const calls = queueFetch(failure(500));
    await assert.rejects(get('/tags'), KitApiError);
    assert.equal(calls.length, 3);
    assert.equal(out.errors.at(-1), 'Server error (500), retrying in 1s (attempt 3 of 3)');
  });

  test('ignores a KIT_MAX_RETRIES value that is not a whole number', async () => {
    process.env.KIT_MAX_RETRIES = 'lots';
    const calls = queueFetch(failure(500));
    await assert.rejects(get('/tags'), KitApiError);
    assert.equal(calls.length, 5);
  });

  // ── paginate ─────────────────────────────────────────────────────────────

  test('paginate() keeps the pages it already fetched when a later page is rate limited', async () => {
    const page = (ids, cursor) => ok({
      subscribers: ids.map((id) => ({ id })),
      pagination: cursor ? { has_next_page: true, end_cursor: cursor } : { has_next_page: false },
    });
    const calls = queueFetch(
      page([1, 2], 'c1'),
      rateLimited(),
      page([3, 4], 'c2'),
      page([5]),
    );

    const result = await paginate('/subscribers', {}, 'subscribers');

    assert.deepEqual(result.map((s) => s.id), [1, 2, 3, 4, 5]);
    assert.equal(calls.length, 4);
    // The retry asks for the same page again, not the first page.
    const cursors = calls.map((c) => new URL(c.url).searchParams.get('after'));
    assert.deepEqual(cursors, [null, 'c1', 'c1', 'c2']);
  });
});
