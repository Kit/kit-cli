import { getApiKey, getAccessToken, isTokenExpired, getBaseUrl } from './config.js';
import { refreshAccessToken } from './auth.js';
import { USER_AGENT } from './package-info.js';

const MAX_PAGINATE_PAGES = 100;

// Retry policy, from https://developers.kit.com/api-reference/rate-limits.
// Kit asks clients to back off exponentially after a 429 and to try a 500
// again after a short wait. Waits double from BASE_DELAY_MS and use full
// jitter, so many scripts that hit the limit together don't retry in step.
// No single wait is longer than MAX_DELAY_MS, because 60 seconds is enough
// for Kit's rate limit window to reset.
const DEFAULT_MAX_RETRIES = 4; // 5 attempts in all
const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 60_000;

// A 5xx or a dropped connection can come after the API already acted on the
// request. Sending a POST or PATCH again could then create a second record
// or apply a change twice. GET, PUT, and DELETE give the same result when
// repeated, so only they retry on these failures. A 429 is different: Kit
// rejected the request without acting on it, so every method retries.
const IDEMPOTENT_METHODS = new Set(['GET', 'PUT', 'DELETE']);

// Per-credential rate limits, for the hint when a 429 persists.
const RATE_LIMITS = { apiKey: 120, oauth: 600 };

const defaultRetryHooks = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: Math.random,
};
let retryHooks = defaultRetryHooks;

/**
 * Replaces the sleep and random functions the retry loop uses, so tests can
 * run without waiting and with predictable delays. Pass null to restore the
 * real ones.
 */
export function setRetryHooks(hooks) {
  retryHooks = hooks ? { ...defaultRetryHooks, ...hooks } : defaultRetryHooks;
}

class KitApiError extends Error {
  constructor(status, errors) {
    super(errors.join('; '));
    this.name = 'KitApiError';
    this.status = status;
    this.errors = errors;
  }
}

/**
 * Validates that a path segment is safe for URL interpolation.
 * Prevents path traversal (e.g., "../webhooks") and injection.
 */
export function validatePathSegment(value, label = 'ID') {
  const str = String(value);
  if (!str || /[\/\\\.#\?&]/.test(str)) {
    console.error(`Invalid ${label}: "${str}". Must not contain /, \\, ., #, ?, or &.`);
    process.exit(1);
  }
  return encodeURIComponent(str);
}

/**
 * Validates that a value is a positive integer and returns the number.
 */
export function validateNumericId(value, label = 'ID') {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    console.error(`Invalid ${label}: "${value}". Must be a positive integer.`);
    process.exit(1);
  }
  return num;
}

/**
 * Validates that a value is an integer within an inclusive range.
 * Unlike validateNumericId, zero is allowed when it is inside the range.
 */
export function validateIntInRange(value, min, max, label = 'value') {
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    console.error(`Invalid ${label}: "${value}". Must be an integer between ${min} and ${max}.`);
    process.exit(1);
  }
  return num;
}

/**
 * Validates that a value is a finite number within an inclusive range.
 * Used for coordinates, where zero and negatives are both legitimate.
 */
export function validateFloatInRange(value, min, max, label = 'value') {
  const num = Number(value);
  if (!Number.isFinite(num) || num < min || num > max) {
    console.error(`Invalid ${label}: "${value}". Must be a number between ${min} and ${max}.`);
    process.exit(1);
  }
  return num;
}

/**
 * Validates an IANA time zone name, such as America/Denver.
 *
 * Intl on its own is too permissive here. It accepts a UTC offset like `-07:00`
 * and an abbreviation like `PST`, and neither is an IANA name. An offset also
 * ignores daylight saving, which is the whole reason to send a zone. So this
 * checks the value against the real zone list that Intl carries, and returns the
 * canonical spelling.
 */
const IANA_BY_LOWERCASE = (() => {
  const map = new Map();
  if (typeof Intl.supportedValuesOf === 'function') {
    for (const zone of Intl.supportedValuesOf('timeZone')) map.set(zone.toLowerCase(), zone);
  }
  // Real IANA zones that supportedValuesOf leaves out.
  for (const zone of ['UTC', 'GMT']) map.set(zone.toLowerCase(), zone);
  return map;
})();

export function validateTimeZone(value, label = 'time zone') {
  const input = String(value).trim();
  const canonical = IANA_BY_LOWERCASE.get(input.toLowerCase());

  if (canonical) return canonical;

  // The Etc/* family is legitimate but not enumerated. Let Intl arbitrate.
  if (/^Etc\//i.test(input)) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: input });
      return input;
    } catch {
      // fall through to the error below
    }
  }

  console.error(`Invalid ${label}: "${value}". Must be an IANA name, such as America/Denver.`);
  process.exit(1);
}

/**
 * Validates an ISO 3166-1 alpha-2 country code, returning it upper-cased.
 */
export function validateCountryCode(value, label = 'country code') {
  const code = String(value).trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) {
    console.error(`Invalid ${label}: "${value}". Must be two letters, such as US.`);
    process.exit(1);
  }
  return code;
}

/**
 * Validates that a value is one of an allowed set, case-sensitively.
 */
export function validateEnum(value, allowed, label = 'value') {
  if (!allowed.includes(value)) {
    console.error(`Invalid ${label}: "${value}". Must be one of: ${allowed.join(', ')}.`);
    process.exit(1);
  }
  return value;
}

/**
 * Parses a comma-separated list of numeric IDs into an array of numbers.
 * Exits with a message if any entry is not a positive integer.
 */
export function parseIdList(value, label = 'ID') {
  return String(value)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => validateNumericId(s, label));
}

/**
 * Parses a comma-separated list into an array of trimmed, non-empty strings.
 */
export function parseCsvList(value) {
  return String(value)
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Safely parses a JSON string with a user-friendly error message.
 */
export function safeJsonParse(str, label = 'JSON') {
  try {
    return JSON.parse(str);
  } catch (err) {
    console.error(`Invalid ${label}: ${err.message}`);
    process.exit(1);
  }
}

async function getAuthHeader() {
  const accessToken = getAccessToken();

  if (accessToken) {
    if (isTokenExpired()) {
      try {
        const newToken = await refreshAccessToken();
        return { 'Authorization': `Bearer ${newToken}` };
      } catch (err) {
        console.error(`Token refresh failed: ${err.message}`);
        console.error('Run `kit login` to re-authenticate.');
        process.exit(1);
      }
    }
    return { 'Authorization': `Bearer ${accessToken}` };
  }

  const apiKey = getApiKey();
  if (!apiKey) {
    console.error('Not authenticated. Run `kit login` or set KIT_API_KEY env var.');
    process.exit(1);
  }
  return { 'X-Kit-Api-Key': apiKey };
}

/**
 * How many times to retry a failed request. KIT_MAX_RETRIES overrides the
 * default, and 0 turns retries off. A value that isn't a whole number is
 * ignored, so a typo never makes the CLI retry forever.
 */
function maxRetries() {
  const raw = process.env.KIT_MAX_RETRIES;
  if (raw === undefined || raw.trim() === '') return DEFAULT_MAX_RETRIES;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : DEFAULT_MAX_RETRIES;
}

/** Exponential backoff with full jitter, for the given retry (1-based). */
function backoffDelay(retry) {
  const ceiling = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (retry - 1));
  return Math.floor(retryHooks.random() * ceiling);
}

/**
 * Reads a Retry-After header, in seconds or as an HTTP date. Returns the
 * wait in milliseconds, capped at MAX_DELAY_MS, or undefined when the
 * header is missing or unreadable. Kit doesn't send it today, but a server
 * that does knows better than our own guess.
 */
function retryAfterDelay(res) {
  const value = res.headers?.get?.('retry-after');
  if (!value) return undefined;

  let ms;
  if (/^\s*\d+(\.\d+)?\s*$/.test(value)) {
    ms = Number(value) * 1000;
  } else {
    const date = Date.parse(value);
    if (Number.isNaN(date)) return undefined;
    ms = date - Date.now();
  }
  return Math.min(MAX_DELAY_MS, Math.max(0, ms));
}

function formatDelay(ms) {
  const seconds = ms / 1000;
  return seconds < 10 ? `${Number(seconds.toFixed(1))}s` : `${Math.round(seconds)}s`;
}

async function readErrors(res) {
  try {
    const json = await res.json();
    return json.errors || [json.message || res.statusText];
  } catch {
    return [res.statusText];
  }
}

function rateLimitHint(authHeader, attempts) {
  const tried = attempts > 1 ? `Still rate limited after ${attempts} attempts. ` : '';
  if (authHeader['Authorization']) {
    return `${tried}Kit allows ${RATE_LIMITS.oauth} requests per minute for each OAuth token. Wait a minute, then try again.`;
  }
  return (
    `${tried}Kit allows ${RATE_LIMITS.apiKey} requests per minute for each API key, ` +
    `or ${RATE_LIMITS.oauth} with OAuth. Wait a minute, then try again, or run \`kit login\` to use OAuth.`
  );
}

// Retry notices go to stderr, never stdout. Scripts and `--format json`
// read stdout and expect only the command's result there.
function announceRetry(reason, delayMs, nextAttempt, totalAttempts) {
  console.error(`${reason}, retrying in ${formatDelay(delayMs)} (attempt ${nextAttempt} of ${totalAttempts})`);
}

async function request(method, path, { body, query, withStatus = false } = {}) {
  const url = new URL(`${getBaseUrl()}${path}`);

  if (query) {
    for (const [k, v] of Object.entries(query)) {
      if (v !== undefined && v !== null && v !== '') {
        url.searchParams.set(k, String(v));
      }
    }
  }

  const canRetryFailure = IDEMPOTENT_METHODS.has(method);
  const totalAttempts = maxRetries() + 1;

  for (let attempt = 1; ; attempt++) {
    // Built on each attempt, so a token that expires during a long wait is
    // refreshed before the next try.
    const authHeader = await getAuthHeader();
    const headers = {
      ...authHeader,
      'Accept': 'application/json',
      'User-Agent': USER_AGENT,
    };

    const opts = { method, headers };

    // body !== undefined, not a truthy check: every existing caller either
    // omits the argument entirely (undefined, meaning "no body") or passes a
    // constructed object (always truthy) -- but `kit api`'s raw escape hatch
    // can pass any JSON value, including a genuinely falsy one (0, null,
    // false), and a truthy check would silently drop those instead of
    // sending them.
    if (body !== undefined && (method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE')) {
      headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }

    const lastAttempt = attempt >= totalAttempts;

    let res;
    try {
      res = await fetch(url.toString(), opts);
    } catch (err) {
      // No response at all: DNS, a refused or reset connection, a timeout.
      if (!canRetryFailure || lastAttempt) throw err;
      const delay = backoffDelay(attempt);
      announceRetry('Network error', delay, attempt + 1, totalAttempts);
      await retryHooks.sleep(delay);
      continue;
    }

    if (res.status === 204) return withStatus ? { status: 204, data: null } : null;
    if (res.ok) {
      const data = await res.json();
      return withStatus ? { status: res.status, data } : data;
    }

    const retryable = res.status === 429 || (res.status >= 500 && canRetryFailure);

    if (!retryable || lastAttempt) {
      const errors = await readErrors(res);
      if (res.status === 429) errors.push(rateLimitHint(authHeader, attempt));
      throw new KitApiError(res.status, errors);
    }

    // Release the connection before we wait. Real responses have a body
    // stream; test doubles may not.
    try {
      await res.body?.cancel();
    } catch {
      // Nothing useful to do if the stream is already closed.
    }

    const delay = retryAfterDelay(res) ?? backoffDelay(attempt);
    const reason = res.status === 429 ? 'Rate limited' : `Server error (${res.status})`;
    announceRetry(reason, delay, attempt + 1, totalAttempts);
    await retryHooks.sleep(delay);
  }
}

export async function get(path, query) {
  return request('GET', path, { query });
}

export async function post(path, body, query) {
  return request('POST', path, { body, query });
}

/**
 * POST that also returns the HTTP status, as `{ status, data }`. Some create
 * endpoints answer 201 when they make something and 200 when it already
 * existed, with the same body. Use this where that difference matters.
 */
export async function postWithStatus(path, body, query) {
  return request('POST', path, { body, query, withStatus: true });
}

export async function put(path, body, query) {
  return request('PUT', path, { body, query });
}

export async function patch(path, body, query) {
  return request('PATCH', path, { body, query });
}

export async function del(path, body, query) {
  return request('DELETE', path, { body, query });
}

export async function paginate(path, query = {}, dataKey) {
  const allItems = [];
  let cursor = query.after || undefined;
  let pages = 0;

  while (pages < MAX_PAGINATE_PAGES) {
    const q = { ...query };
    if (cursor) q.after = cursor;

    const res = await get(path, q);
    const items = dataKey ? res[dataKey] : Object.values(res).find(Array.isArray);

    if (items) allItems.push(...items);
    pages++;

    if (res.pagination?.has_next_page && res.pagination?.end_cursor) {
      cursor = res.pagination.end_cursor;
    } else {
      break;
    }
  }

  if (pages >= MAX_PAGINATE_PAGES) {
    console.error(`Warning: stopped after ${MAX_PAGINATE_PAGES} pages. Use filters to narrow results.`);
  }

  return allItems;
}

export { KitApiError };
