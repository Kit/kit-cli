/**
 * Tests for src/error-scrubbing.js
 *
 * Every sensitive value here is fabricated. Each test plants one kind of
 * sensitive data in an event or message and checks it can't reach Sentry.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { scrubEvent, scrubText, scrubFilename, scrubContext } from '../src/error-scrubbing.js';

const FAKE = {
  bearerToken: 'FAKEoauth0123456789abcdefTOKEN',
  apiKey: 'kit_FAKE0123456789abcdef0123456789',
  envSecret: 'fake-env-secret-value-0000',
  email: 'jane.doe@example.com',
  home: '/Users/fakeuser',
  username: 'fakeuser',
  firstName: 'Zelda',
};
const PACKAGE_ROOT = `${FAKE.home}/.npm/_npx/0a1b2c/node_modules/@convertkit/cli/`;

const ctx = scrubContext({
  env: { KIT_API_KEY: FAKE.envSecret, KIT_NO_TELEMETRY: '1', LANG: 'en_US.UTF-8' },
  argv: ['subscribers', 'create', '--first-name', FAKE.firstName, `--email=${FAKE.email}`, '--format', 'json'],
  command: 'subscribers create',
  usernames: [FAKE.username],
  packageRoot: PACKAGE_ROOT,
});

function assertNoneLeak(text, values = Object.values(FAKE)) {
  for (const value of values) {
    assert.ok(!text.includes(value), `expected ${JSON.stringify(value)} to be scrubbed from ${JSON.stringify(text)}`);
  }
}

function fabricatedEvent(overrides = {}) {
  return {
    event_id: '0123456789abcdef0123456789abcdef',
    timestamp: '2026-11-16T12:00:00.000Z',
    platform: 'node',
    release: 'kit-cli@1.2.3',
    tags: { command: 'subscribers create' },
    exception: {
      values: [
        {
          type: 'TypeError',
          value: "Cannot read properties of undefined (reading 'email_address')",
          stacktrace: {
            frames: [
              { function: 'main', filename: `file://${PACKAGE_ROOT}bin/kit.js`, lineno: 22, colno: 1 },
              { function: 'request', filename: `file://${PACKAGE_ROOT}src/client.js`, lineno: 70, colno: 15 },
            ],
          },
        },
      ],
    },
    ...overrides,
  };
}

describe('scrubEvent', () => {
  test('drops every field outside the allowlist, including default PII', () => {
    const event = fabricatedEvent({
      user: { id: '42', email: FAKE.email, ip_address: '203.0.113.7', username: FAKE.username },
      server_name: `${FAKE.username}s-macbook.local`,
      request: {
        url: `https://api.kit.com/v4/subscribers?email_address=${FAKE.email}`,
        headers: { Authorization: `Bearer ${FAKE.bearerToken}`, 'X-Kit-Api-Key': FAKE.apiKey },
        data: { email_address: FAKE.email, first_name: FAKE.firstName },
      },
      extra: { env: { KIT_API_KEY: FAKE.envSecret, HOME: FAKE.home }, response: { subscriber: { email_address: FAKE.email } } },
      contexts: { os: { name: 'macOS' }, app: { cwd: FAKE.home } },
      breadcrumbs: [{ message: `GET /v4/subscribers?email_address=${FAKE.email}` }],
      modules: { 'kit-cli': '1.2.3' },
      fingerprint: [FAKE.email],
    });

    const clean = scrubEvent(event, ctx);

    assert.deepEqual(Object.keys(clean).sort(), ['event_id', 'exception', 'platform', 'release', 'tags', 'timestamp']);
    assertNoneLeak(JSON.stringify(clean), [...Object.values(FAKE), '203.0.113.7']);
  });

  test('keeps the harmless fields Sentry needs', () => {
    const event = fabricatedEvent();
    const clean = scrubEvent(event, ctx);

    assert.equal(clean.event_id, event.event_id);
    assert.equal(clean.timestamp, event.timestamp);
    assert.equal(clean.platform, 'node');
    assert.equal(clean.release, 'kit-cli@1.2.3');
    assert.equal(clean.tags.command, 'subscribers create');

    const [exception] = clean.exception.values;
    assert.equal(exception.type, 'TypeError');
    assert.equal(exception.value, "Cannot read properties of undefined (reading 'email_address')");
    assert.deepEqual(exception.stacktrace.frames, [
      { function: 'main', filename: 'bin/kit.js', lineno: 22, colno: 1 },
      { function: 'request', filename: 'src/client.js', lineno: 70, colno: 15 },
    ]);
  });

  test('keeps only the command tag', () => {
    const clean = scrubEvent(fabricatedEvent({ tags: { command: 'tags list', account_id: '12345', email: FAKE.email } }), ctx);
    assert.deepEqual(clean.tags, { command: 'tags list' });
  });

  test('replaces a command tag that is not a plain command path', () => {
    for (const command of [`subscribers create ${FAKE.email}`, '--api-key=x', undefined, 42]) {
      const clean = scrubEvent(fabricatedEvent({ tags: { command } }), ctx);
      assert.equal(clean.tags.command, '(unknown)');
    }
  });

  test('replaces an exception type that is not an identifier', () => {
    const event = fabricatedEvent();
    event.exception.values[0].type = FAKE.email;
    assert.equal(scrubEvent(event, ctx).exception.values[0].type, 'Error');
  });

  test('scrubs the exception message', () => {
    const event = fabricatedEvent();
    event.exception.values[0].value = `Failed for ${FAKE.email} with Bearer ${FAKE.bearerToken} in ${FAKE.home}/kit`;
    const clean = scrubEvent(event, ctx);
    assertNoneLeak(clean.exception.values[0].value);
  });

  test('drops frame fields that could carry local variables or source', () => {
    const event = fabricatedEvent();
    event.exception.values[0].stacktrace.frames = [
      {
        function: 'request',
        filename: `${PACKAGE_ROOT}src/client.js`,
        abs_path: `${PACKAGE_ROOT}src/client.js`,
        lineno: 70,
        colno: 15,
        vars: { apiKey: FAKE.apiKey, email: FAKE.email },
        context_line: `const key = '${FAKE.apiKey}';`,
        pre_context: [FAKE.email],
        module: FAKE.home,
      },
    ];
    const [frame] = scrubEvent(event, ctx).exception.values[0].stacktrace.frames;
    assert.deepEqual(frame, { function: 'request', filename: 'src/client.js', lineno: 70, colno: 15 });
  });

  test('does not modify the event it was given', () => {
    const event = fabricatedEvent({ user: { email: FAKE.email } });
    const before = JSON.stringify(event);
    scrubEvent(event, ctx);
    assert.equal(JSON.stringify(event), before);
  });

  test('builds its own context when none is passed', () => {
    const clean = scrubEvent(fabricatedEvent());
    assert.equal(clean.exception.values[0].type, 'TypeError');
  });
});

describe('scrubFilename', () => {
  test('makes a frame inside this package relative to it', () => {
    assert.equal(scrubFilename(`file://${PACKAGE_ROOT}src/commands/subscribers.js`, ctx), 'src/commands/subscribers.js');
    assert.equal(scrubFilename(`${PACKAGE_ROOT}src/client.js`, ctx), 'src/client.js');
  });

  test('keeps a dependency path from node_modules on', () => {
    const hoisted = `${FAKE.home}/.npm/_npx/0a1b2c/node_modules/commander/lib/command.js`;
    assert.equal(scrubFilename(hoisted, ctx), 'node_modules/commander/lib/command.js');
    assert.equal(scrubFilename(`file://${hoisted}`, ctx), 'node_modules/commander/lib/command.js');
  });

  test("keeps Node's own frames as they are", () => {
    for (const filename of ['node:internal/process/task_queues', 'node:fs', 'internal/main/run_main_module', '<anonymous>', 'native']) {
      assert.equal(scrubFilename(filename, ctx), filename);
    }
  });

  test('redacts any other local path, including Windows paths', () => {
    for (const filename of [
      `${FAKE.home}/scripts/run.js`,
      `file://${FAKE.home}/scripts/run.js`,
      `C:\\Users\\${FAKE.username}\\scripts\\run.js`,
      `file:///C:/Users/${FAKE.username}/scripts/run.js`,
      `~/scripts/run.js`,
    ]) {
      const scrubbed = scrubFilename(filename, ctx);
      assertNoneLeak(scrubbed);
      assert.ok(!scrubbed.includes('scripts'), `expected the path to be redacted, got ${scrubbed}`);
    }
  });

  test('redacts a path nested inside an eval frame', () => {
    const scrubbed = scrubFilename(`eval at run (file://${FAKE.home}/scripts/run.js:1:2), <anonymous>`, ctx);
    assert.equal(scrubbed, 'eval at run ([PATH]), <anonymous>');
  });
});

describe('scrubText', () => {
  describe('API keys and OAuth tokens', () => {
    test('redacts bearer tokens and Authorization headers', () => {
      const out = scrubText(`Authorization: Bearer ${FAKE.bearerToken}`, ctx);
      assert.equal(out, 'Authorization: [REDACTED] [REDACTED]');
    });

    test('redacts Basic credentials', () => {
      assert.equal(scrubText('Basic ZmFrZXVzZXI6ZmFrZXBhc3M=', ctx), 'Basic [REDACTED]');
    });

    test('redacts the API key header and key=value secrets', () => {
      const out = scrubText(
        `X-Kit-Api-Key: ${FAKE.apiKey} api_key=fake1 api secret: fake2 client_secret=fake3 refresh_token: fake4 password=fake5`,
        ctx,
      );
      assert.equal(
        out,
        'X-Kit-Api-Key: [REDACTED] api_key=[REDACTED] api secret: [REDACTED] client_secret=[REDACTED] refresh_token: [REDACTED] password=[REDACTED]',
      );
    });

    test('redacts secrets in JSON', () => {
      const out = scrubText(`{"access_token":"${FAKE.bearerToken}","token_type":"Bearer"}`, ctx);
      assertNoneLeak(out);
    });

    test('redacts JWTs and long opaque tokens on their own', () => {
      const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJmYWtlIn0.ZmFrZXNpZw';
      const out = scrubText(`got ${jwt} and ${FAKE.bearerToken} and ${FAKE.apiKey}`, ctx);
      assert.equal(out, 'got [REDACTED] and [REDACTED] and [REDACTED]');
    });

    test("redacts a token echoed in Node's invalid-header error", () => {
      let message;
      try {
        new Headers({ Authorization: `Bearer ${FAKE.bearerToken}\nmore` });
      } catch (err) {
        message = err.message;
      }
      assert.ok(message.includes(FAKE.bearerToken), 'precondition: Node echoes the header value');
      assertNoneLeak(scrubText(message, ctx));
    });
  });

  describe('API responses and error payloads', () => {
    test('redacts the server text after an HTTP status', () => {
      const out = scrubText(`Login failed: Token exchange failed (400): invalid_grant for ${FAKE.email}`, ctx);
      assert.equal(out, 'Login failed: Token exchange failed (400): [REDACTED]');
    });

    test('redacts the response body that JSON.parse echoes', () => {
      let message;
      try {
        JSON.parse(`Zelda Doe <${FAKE.email}> subscribed`);
      } catch (err) {
        message = err.message;
      }
      assert.ok(message.includes('Zelda Doe'), 'precondition: V8 echoes part of the body');
      const out = scrubText(message, ctx);
      assert.ok(!out.includes('Zelda'), out);
      assert.match(out, /is not valid JSON/);
    });

    test('redacts a JSON payload dumped into a message', () => {
      const payload = JSON.stringify({ subscriber: { first_name: 'Ada Lovelace', email_address: FAKE.email, state: 'active' } });
      const out = scrubText(`Unexpected response: ${payload}`, ctx);
      assert.ok(!out.includes('Ada Lovelace'), out);
      assertNoneLeak(out);
    });

    test('redacts query strings, fragments and userinfo from URLs, keeping host and path', () => {
      const out = scrubText(`request to https://fakeuser:fakepass@api.kit.com/v4/subscribers?email_address=x#frag failed`, ctx);
      assert.equal(out, 'request to https://api.kit.com/v4/subscribers?[REDACTED]#[REDACTED] failed');
    });
  });

  describe('personal data', () => {
    test('redacts email addresses', () => {
      assert.equal(scrubText(`No subscriber matched ${FAKE.email}.`, ctx), 'No subscriber matched [EMAIL].');
    });

    test('redacts quoted values, which is how the CLI echoes input', () => {
      assert.equal(scrubText('Invalid choice: "Acme Corp VIPs". Enter a number.', ctx), 'Invalid choice: "[REDACTED]". Enter a number.');
    });

    test('fails closed on a quote that never closes', () => {
      assert.equal(scrubText('Invalid choice: "Acme Corp VIPs', ctx), 'Invalid choice: "[REDACTED]"');
    });

    test('redacts command-line argument values that show up unquoted', () => {
      const out = scrubText(`Could not create ${FAKE.firstName}'s record`, ctx);
      assert.equal(out, "Could not create [REDACTED]'s record");
    });

    test('does not treat the command path or flag names as argument values', () => {
      const out = scrubText('subscribers create failed: unknown flag --first-name', ctx);
      assert.equal(out, 'subscribers create failed: unknown flag --first-name');
    });
  });

  describe('environment variables', () => {
    test('redacts the value of a secret-looking env var', () => {
      assert.equal(scrubText(`key ${FAKE.envSecret} was rejected`, ctx), 'key [REDACTED] was rejected');
    });

    test('leaves short env values alone, so a "1" does not erase every digit', () => {
      assert.equal(scrubText('Per page must be between 1 and 1000.', ctx), 'Per page must be between 1 and 1000.');
    });
  });

  describe('local file paths', () => {
    test('redacts a home-directory path, quoted or not', () => {
      assert.equal(
        scrubText(`ENOENT: no such file or directory, open '${FAKE.home}/My Exports/subscribers.csv'`, ctx),
        "ENOENT: no such file or directory, open '[REDACTED]'",
      );
      assert.equal(scrubText(`could not write ${FAKE.home}/exports/subscribers.csv`, ctx), 'could not write [PATH]');
    });

    test('redacts file URLs, Windows, UNC, tilde and relative paths', () => {
      const out = scrubText(
        `a file://${FAKE.home}/x.js b C:\\Users\\${FAKE.username}\\x.js c \\\\fileserver\\share\\x.csv d ~/x.csv e ./clients/x.csv`,
        ctx,
      );
      assert.equal(out, 'a [PATH] b [PATH] c [PATH] d [PATH] e .[PATH]');
    });

    test('makes a path inside this package relative to it', () => {
      const out = scrubText(`Cannot find package 'x' imported from ${PACKAGE_ROOT}src/client.js`, ctx);
      assert.equal(out, "Cannot find package 'x' imported from src/client.js");
    });

    test('redacts the local username wherever it appears', () => {
      assert.equal(scrubText(`keychain item owned by ${FAKE.username}`, ctx), 'keychain item owned by [USER]');
    });
  });

  describe('harmless text', () => {
    test('survives unchanged', () => {
      for (const message of [
        "Cannot read properties of undefined (reading 'email_address')",
        'fetch failed',
        "Can't reach the Kit API. Run `kit doctor` and try again, and/or check kit-cli/src.",
        'Authorization timed out after 5 minutes.',
        'API key is too long (max 256 characters).',
      ]) {
        assert.equal(scrubText(message, ctx), message);
      }
    });
  });

  test('truncates a huge message without leaving half a value behind', () => {
    const filler = 'a '.repeat(1023);
    const out = scrubText(`${filler}${FAKE.email} trailing`, ctx);
    assert.ok(out.length <= 2049, `length ${out.length}`);
    assert.ok(out.endsWith('…'));
    assert.ok(!out.includes('@') && !out.includes('jane'), out.slice(-20));
  });

  test('handles a missing message', () => {
    assert.equal(scrubText(undefined, ctx), '');
  });
});
