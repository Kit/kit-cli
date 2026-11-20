/**
 * Tests for src/telemetry-consent.js: when the first-run prompt shows, what
 * it records, and that nothing reaches Segment or Sentry without consent.
 *
 * A dummy Segment write key is set before anything loads telemetry.js, and
 * fetch stays stubbed for this whole file, so no test can reach the network.
 * Every test passes its own `env` rather than reading process.env, because
 * CI sets CI=true and that alone suppresses the prompt.
 */
import { test, describe, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import config, { getTelemetryConsent, setTelemetryEnabled } from '../src/config.js';
import { capture } from './helpers.js';

process.env.KIT_SEGMENT_WRITE_KEY = 'test-write-key';
delete process.env.KIT_SENTRY_DSN;

const requests = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, opts = {}) => {
  requests.push({ url: String(url), body: opts.body });
  const body = String(url).includes('api.test.invalid') ? { tags: [], pagination: {} } : {};
  return { ok: true, status: 200, statusText: 'OK', json: async () => body, text: async () => '{}' };
};

const { buildProgram } = await import('../src/program.js');

let _seq = 0;
async function freshConsent({ writeKey = 'test-write-key', dsn = '' } = {}) {
  const saved = { writeKey: process.env.KIT_SEGMENT_WRITE_KEY, dsn: process.env.KIT_SENTRY_DSN };
  process.env.KIT_SEGMENT_WRITE_KEY = writeKey;
  process.env.KIT_SENTRY_DSN = dsn;
  _seq += 1;
  const mod = await import(`../src/telemetry-consent.js?t=${Date.now()}-${_seq}`);
  process.env.KIT_SEGMENT_WRITE_KEY = saved.writeKey;
  if (saved.dsn === undefined) delete process.env.KIT_SENTRY_DSN;
  else process.env.KIT_SENTRY_DSN = saved.dsn;
  return mod;
}

function output({ isTTY = true } = {}) {
  const chunks = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(String(chunk));
      callback();
    },
  });
  stream.isTTY = isTTY;
  stream.text = () => chunks.join('');
  return stream;
}

/** A fake interactive terminal. `typed` is what the user enters; null closes stdin unanswered. */
function terminal({ typed, stdinTTY = true, stdoutTTY = true, stderrTTY = true } = {}) {
  const stdin = new PassThrough();
  stdin.isTTY = stdinTTY;
  if (typed === null) stdin.end();
  else if (typed !== undefined) stdin.write(`${typed}\n`);
  return { stdin, stdout: output({ isTTY: stdoutTTY }), stderr: output({ isTTY: stderrTTY }) };
}

const FIRST_RUN = { command: 'tags list', env: {} };

async function waitFor(predicate, ms = 1000) {
  const deadline = Date.now() + ms;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

after(() => {
  globalThis.fetch = originalFetch;
  delete process.env.KIT_SEGMENT_WRITE_KEY;
});

describe('shouldAskForConsent', () => {
  beforeEach(() => config.set('telemetryConsent', ''));

  test('asks on the first interactive run', async () => {
    const { shouldAskForConsent } = await freshConsent();
    assert.equal(shouldAskForConsent({ ...FIRST_RUN, ...terminal() }), true);
  });

  test('asks when only a Sentry DSN is configured', async () => {
    const { shouldAskForConsent } = await freshConsent({ writeKey: '', dsn: 'https://key@o0.ingest.sentry.io/1' });
    assert.equal(shouldAskForConsent({ ...FIRST_RUN, ...terminal() }), true);
  });

  test('does not ask when there is nothing to send', async () => {
    const { shouldAskForConsent } = await freshConsent({ writeKey: '', dsn: '' });
    assert.equal(shouldAskForConsent({ ...FIRST_RUN, ...terminal() }), false);
  });

  test('does not ask again once the user has answered', async () => {
    const { shouldAskForConsent } = await freshConsent();
    setTelemetryEnabled(true);
    assert.equal(shouldAskForConsent({ ...FIRST_RUN, ...terminal() }), false);
    setTelemetryEnabled(false);
    assert.equal(shouldAskForConsent({ ...FIRST_RUN, ...terminal() }), false);
  });

  for (const stream of ['stdin', 'stdout', 'stderr']) {
    test(`does not ask when ${stream} is not a terminal`, async () => {
      const { shouldAskForConsent } = await freshConsent();
      const streams = terminal({ [`${stream}TTY`]: false });
      assert.equal(shouldAskForConsent({ ...FIRST_RUN, ...streams }), false);
    });
  }

  for (const [name, env] of [
    ['in CI', { CI: 'true' }],
    ['with KIT_NO_TELEMETRY set', { KIT_NO_TELEMETRY: '1' }],
    ['with DO_NOT_TRACK set', { DO_NOT_TRACK: '1' }],
  ]) {
    test(`does not ask ${name}`, async () => {
      const { shouldAskForConsent } = await freshConsent();
      assert.equal(shouldAskForConsent({ ...FIRST_RUN, env, ...terminal() }), false);
    });
  }

  for (const command of ['__complete', 'config set-telemetry']) {
    test(`does not ask before \`${command}\``, async () => {
      const { shouldAskForConsent } = await freshConsent();
      assert.equal(shouldAskForConsent({ ...FIRST_RUN, command, ...terminal() }), false);
    });
  }
});

describe('askForConsentIfNeeded', () => {
  beforeEach(() => config.set('telemetryConsent', ''));

  test('records consent on "y", writing the prompt to stderr only', async () => {
    const { askForConsentIfNeeded, TELEMETRY_NOTICE_URL } = await freshConsent();
    const streams = terminal({ typed: 'y' });
    const result = await askForConsentIfNeeded({ ...FIRST_RUN, ...streams });
    assert.deepEqual(result, { cancelled: false });
    assert.equal(getTelemetryConsent(), 'granted');
    assert.equal(streams.stdout.text(), '');
    assert.match(streams.stderr.text(), /\[y\/N\]/);
    assert.ok(streams.stderr.text().includes(TELEMETRY_NOTICE_URL));
    assert.doesNotMatch(streams.stderr.text(), /anonymous/i);
  });

  test('records a refusal when the user just presses Enter', async () => {
    const { askForConsentIfNeeded } = await freshConsent();
    await askForConsentIfNeeded({ ...FIRST_RUN, ...terminal({ typed: '' }) });
    assert.equal(getTelemetryConsent(), 'denied');
  });

  for (const [typed, expected] of [['Y', 'granted'], [' yes ', 'granted'], ['n', 'denied'], ['sure', 'denied']]) {
    test(`records "${expected}" for "${typed}"`, async () => {
      const { askForConsentIfNeeded } = await freshConsent();
      await askForConsentIfNeeded({ ...FIRST_RUN, ...terminal({ typed }) });
      assert.equal(getTelemetryConsent(), expected);
    });
  }

  test('cancels and records nothing when stdin closes without an answer', async () => {
    const { askForConsentIfNeeded } = await freshConsent();
    const streams = terminal({ typed: null });
    const result = await askForConsentIfNeeded({ ...FIRST_RUN, ...streams });
    assert.deepEqual(result, { cancelled: true });
    assert.equal(getTelemetryConsent(), '');
    assert.match(streams.stderr.text(), /Cancelled\. kit will ask again next time\.\n$/);
  });

  test('prints nothing and records nothing when it should not ask', async () => {
    const { askForConsentIfNeeded } = await freshConsent();
    const streams = terminal({ typed: 'y', stdinTTY: false });
    const result = await askForConsentIfNeeded({ ...FIRST_RUN, ...streams });
    assert.deepEqual(result, { cancelled: false });
    assert.equal(getTelemetryConsent(), '');
    assert.equal(streams.stderr.text(), '');
  });
});

describe('Ctrl+D at the prompt', () => {
  // The real program reads process.stdin and checks process.stdout and
  // process.stderr, so this swaps in a closed terminal stdin for one run.
  test('ends the run with exit code 1 before the command does anything', async () => {
    const savedEnv = { ...process.env };
    const stdinDescriptor = Object.getOwnPropertyDescriptor(process, 'stdin');
    const saved = {
      exit: process.exit,
      stderrWrite: process.stderr.write,
      stdoutTTY: process.stdout.isTTY,
      stderrTTY: process.stderr.isTTY,
    };

    const closedStdin = new PassThrough();
    closedStdin.isTTY = true;
    closedStdin.end();
    let stderrText = '';
    let exitCode;

    for (const k of ['CI', 'KIT_NO_TELEMETRY', 'DO_NOT_TRACK']) delete process.env[k];
    process.env.KIT_API_KEY = 'test-api-key';
    process.env.KIT_API_BASE = 'https://api.test.invalid/v4';
    config.set('telemetryConsent', '');
    requests.length = 0;

    Object.defineProperty(process, 'stdin', { value: closedStdin, configurable: true, enumerable: true });
    process.stdout.isTTY = true;
    process.stderr.isTTY = true;
    process.stderr.write = (chunk) => {
      stderrText += chunk;
      return true;
    };
    process.exit = (code) => {
      exitCode = code;
      throw new Error('process.exit called');
    };

    try {
      await assert.rejects(buildProgram().parseAsync(['tags', 'list'], { from: 'user' }), /process\.exit called/);
    } finally {
      process.exit = saved.exit;
      process.stderr.write = saved.stderrWrite;
      process.stdout.isTTY = saved.stdoutTTY;
      process.stderr.isTTY = saved.stderrTTY;
      Object.defineProperty(process, 'stdin', stdinDescriptor);
      for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
      Object.assign(process.env, savedEnv);
    }

    assert.equal(exitCode, 1);
    assert.match(stderrText, /\[y\/N\]/);
    assert.match(stderrText, /Cancelled/);
    assert.equal(getTelemetryConsent(), '');
    assert.deepEqual(requests, [], 'the command never ran and nothing was sent');
  });
});

describe('nothing is sent without consent', () => {
  let savedEnv;

  before(() => {
    savedEnv = { ...process.env };
    // These run the real program against process.stdin, so CI=true keeps them
    // from ever stopping at the prompt, whatever terminal runs the suite.
    process.env.CI = 'true';
    delete process.env.KIT_NO_TELEMETRY;
    delete process.env.DO_NOT_TRACK;
    process.env.KIT_API_KEY = 'test-api-key';
    process.env.KIT_API_BASE = 'https://api.test.invalid/v4';
  });

  beforeEach(() => { requests.length = 0; });

  after(() => {
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
    Object.assign(process.env, savedEnv);
    config.set('telemetryConsent', '');
  });

  async function run(argv) {
    const c = capture();
    try {
      await buildProgram().parseAsync(argv, { from: 'user' });
    } finally {
      c.restore();
    }
  }

  const segmentRequests = () => requests.filter((r) => r.url.includes('segment.io'));

  test('a command sends no usage event before the user opts in', async () => {
    config.set('telemetryConsent', '');
    await run(['tags', 'list']);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(requests.filter((r) => r.url.includes('api.test.invalid')).length, 1);
    assert.deepEqual(segmentRequests(), []);
  });

  test('a command sends a usage event after the user opts in', async () => {
    setTelemetryEnabled(true);
    await run(['tags', 'list']);
    await waitFor(() => segmentRequests().length > 0);
    assert.equal(segmentRequests().length, 1);
  });

  for (const argv of [['--no-telemetry', 'tags', 'list'], ['tags', 'list', '--no-telemetry']]) {
    test(`\`kit ${argv.join(' ')}\` sends nothing, even after opting in`, async () => {
      setTelemetryEnabled(true);
      delete process.env.KIT_NO_TELEMETRY;
      await run(argv);
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(process.env.KIT_NO_TELEMETRY, '1');
      assert.deepEqual(segmentRequests(), []);
      assert.equal(getTelemetryConsent(), 'granted', 'the flag lasts one run and changes no saved setting');
      delete process.env.KIT_NO_TELEMETRY;
    });
  }

  test('an error report goes to Sentry only after the user opts in', async () => {
    process.env.KIT_SENTRY_DSN = 'https://testkey@o0.ingest.sentry.io/123';
    _seq += 1;
    const { maybeReportError } = await import(`../src/error-reporting.js?t=${Date.now()}-${_seq}`);
    const sentryRequests = () => requests.filter((r) => r.url.includes('sentry.io'));

    config.set('telemetryConsent', '');
    await maybeReportError(new Error('Boom'), { command: 'tags list' });
    assert.deepEqual(sentryRequests(), []);

    setTelemetryEnabled(true);
    await maybeReportError(new Error('Boom'), { command: 'tags list' });
    assert.equal(sentryRequests().length, 1);
    delete process.env.KIT_SENTRY_DSN;
  });
});
