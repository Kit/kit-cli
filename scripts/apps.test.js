/**
 * Tests for src/commands/apps.js
 *
 * Covers `kit apps list` (GET /v4/apps) and `kit apps get` (GET /v4/apps/{id}).
 * Installing an app is a browser step, so there is no install command.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { appsCommand } from '../src/commands/apps.js';
import { runCommand, onlyCall, findSubcommand, optionFlags } from './helpers.js';

const APP = {
  id: 1245,
  name: 'Calendar Sync',
  summary: 'Let subscribers book a call from your emails',
  icon_url: 'https://embed.filekit.com/e/calendar-sync-icon',
  categories: ['scheduling'],
  pricing: 'free',
  plan_availability: 'paid_plans',
  installable: true,
  access_types: ['api', 'plugin'],
  published_at: '2026-03-04T09:12:00Z',
  app_store_url: 'https://app.kit.com/apps/1245',
  owned: false,
  status: 'published',
};

const APP_DETAIL = {
  ...APP,
  upgrade_required: false,
  description: 'Calendar Sync adds a booking link to your emails.\n\nConnect your calendar once.',
  capabilities: {
    api_access: true,
    plugins: [{ kind: 'content_blocks', env: 'content_blocks', label: 'Content Block' }],
  },
  links: {
    knowledge_base_url: 'https://calendarsync.example.com/help',
    website_url: 'https://calendarsync.example.com',
    privacy_policy_url: 'https://calendarsync.example.com/privacy',
    support_url: 'https://calendarsync.example.com/support',
  },
  media_links: ['https://embed.filekit.com/e/calendar-sync-1'],
  install_url: 'https://app.kit.com/apps/1245/install',
};

const run = (argv, responses) => runCommand(appsCommand, argv, { responses });

// ── list ─────────────────────────────────────────────────────────────────

describe('apps list', () => {
  test('GETs /apps', async () => {
    const res = await run(['list'], { apps: [APP], pagination: {} });
    const call = onlyCall(res);
    assert.equal(call.method, 'GET');
    assert.equal(call.path, '/v4/apps');
  });

  test('forwards pagination, query, and total count flags', async () => {
    const res = await run(
      ['list', '--per-page', '20', '--after', 'abc', '--query', 'calendar', '--include-total-count'],
      { apps: [], pagination: {} }
    );
    const query = onlyCall(res).query;
    assert.equal(query.per_page, '20');
    assert.equal(query.after, 'abc');
    assert.equal(query.query, 'calendar');
    assert.equal(query.include_total_count, 'true');
  });

  test('forwards --before', async () => {
    const res = await run(['list', '--before', 'xyz'], { apps: [], pagination: {} });
    assert.equal(onlyCall(res).query.before, 'xyz');
  });

  test('leaves optional filters out by default', async () => {
    const res = await run(['list'], { apps: [], pagination: {} });
    const query = onlyCall(res).query;
    for (const key of ['category', 'query', 'include_total_count', 'after', 'before']) {
      assert.equal(query[key], undefined, `${key} should not be sent`);
    }
  });

  test('sends one category as given', async () => {
    const res = await run(['list', '--category', 'scheduling'], { apps: [], pagination: {} });
    assert.equal(onlyCall(res).query.category, 'scheduling');
  });

  test('trims and joins a comma-separated category list', async () => {
    const res = await run(['list', '--category', 'e_commerce, scheduling'], { apps: [], pagination: {} });
    assert.equal(onlyCall(res).query.category, 'e_commerce,scheduling');
  });

  test('rejects an unknown category', async () => {
    const res = await run(['list', '--category', 'scheduling,games'], { apps: [] });
    assert.equal(res.calls.length, 0);
    assert.equal(res.exitCode, 1);
    assert.match(res.err, /Invalid category: "games"/);
  });

  test('prints the total count in table mode', async () => {
    const res = await run(['list', '--include-total-count', '--format', 'table'], {
      apps: [APP],
      pagination: { total_count: 42 },
    });
    assert.match(res.out, /Total: 42/);
  });

  test('--format json prints only the apps array', async () => {
    const res = await run(['list', '--include-total-count', '--format', 'json'], {
      apps: [APP],
      pagination: { total_count: 42 },
    });
    const apps = JSON.parse(res.out);
    assert.equal(apps[0].id, 1245);
  });

  test('strips control characters from app names in table mode', async () => {
    const res = await run(['list', '--format', 'table'], {
      apps: [{ ...APP, name: 'Evil\u001b[2JApp' }],
      pagination: {},
    });
    assert.doesNotMatch(res.out, /\u001b\[2J/);
    assert.match(res.out, /Evil \[2JApp/);
  });
});

// ── get ──────────────────────────────────────────────────────────────────

describe('apps get', () => {
  test('GETs /apps/{id}', async () => {
    const res = await run(['get', '1245'], { app: APP_DETAIL });
    const call = onlyCall(res);
    assert.equal(call.method, 'GET');
    assert.equal(call.path, '/v4/apps/1245');
  });

  test('rejects a path-traversing ID', async () => {
    const res = await run(['get', '../account'], { app: APP_DETAIL });
    assert.equal(res.calls.length, 0);
    assert.equal(res.exitCode, 1);
  });

  test('shows the install URL', async () => {
    const res = await run(['get', '1245', '--format', 'table'], { app: APP_DETAIL });
    assert.match(res.out, /Install URL\s+https:\/\/app\.kit\.com\/apps\/1245\/install/);
  });

  test('--format json prints the app object unchanged', async () => {
    const description = 'Line one\u001b[31m\nLine two';
    const res = await run(['get', '1245', '--format', 'json'], { app: { ...APP_DETAIL, description } });
    const app = JSON.parse(res.out);
    assert.equal(app.id, 1245);
    assert.equal(app.description, description);
  });

  test('strips control characters from the description but keeps its newlines', async () => {
    const res = await run(['get', '1245', '--format', 'table'], {
      app: { ...APP_DETAIL, summary: 'Short\u0007summary', description: 'Line one\u001b[31m\nLine two' },
    });
    assert.doesNotMatch(res.out, /[\u0007\u001b]/);
    assert.match(res.out, /Line one \[31m\nLine two/);
    assert.match(res.out, /Short summary/);
  });

  test('removes bidi overrides and zero-width characters, and flattens Unicode line separators', async () => {
    const res = await run(['get', '1245', '--format', 'table'], {
      app: {
        ...APP_DETAIL,
        name: 'Safe\u202eppA\u200b',
        description: 'Line one\u2028Line two\u2066hidden\u2069',
      },
    });
    assert.doesNotMatch(res.out, /[\u202e\u200b\u2028\u2066\u2069]/);
    assert.match(res.out, /SafeppA/);
    assert.match(res.out, /Line one Line twohidden/);
  });
});

// ── wiring ───────────────────────────────────────────────────────────────

describe('apps command wiring', () => {
  test('exposes list and get, and no install command', () => {
    const cmd = appsCommand();
    for (const name of ['list', 'get']) {
      assert.ok(findSubcommand(cmd, name), `missing subcommand: ${name}`);
    }
    assert.equal(findSubcommand(cmd, 'install'), undefined);
  });

  test('list exposes every documented query parameter', () => {
    const flags = optionFlags(findSubcommand(appsCommand(), 'list'));
    for (const flag of ['--per-page', '--after', '--before', '--category', '--query', '--include-total-count']) {
      assert.ok(flags.includes(flag), `missing flag: ${flag}`);
    }
  });
});
