/**
 * Tests the script that opens one issue per gap between the API spec and the
 * CLI. No test here calls GitHub: syncIssues takes a fake client.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PENDING } from '../spec/coverage.js';
import {
  LABEL,
  bodyFields,
  buildIssue,
  findGaps,
  githubClient,
  marker,
  markersIn,
  syncIssues,
} from './spec-gap-issues.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ── fixtures ─────────────────────────────────────────────────────────────────

const jsonBody = (properties) => ({
  content: { 'application/json': { schema: { type: 'object', properties } } },
});

const BASE = {
  paths: {
    '/v4/tags': {
      get: { summary: 'List tags', parameters: [{ in: 'query', name: 'after' }] },
      post: { summary: 'Create a tag', requestBody: jsonBody({ name: { type: 'string' } }) },
    },
    '/v4/webhooks': { get: { summary: 'List legacy webhooks' } },
  },
};

const COVERAGE = { 'GET /v4/tags': 'tags list', 'POST /v4/tags': 'tags create' };
const NOT_EXPOSED = { 'GET /v4/webhooks': 'Legacy.' };

const withPaths = (extra) => ({ paths: { ...BASE.paths, ...extra } });
const gapsFor = (oldSpec, newSpec) =>
  findGaps({ oldSpec, newSpec, coverage: COVERAGE, notExposed: NOT_EXPOSED });

function fakeClient(issues = []) {
  const created = [];
  return {
    created,
    listIssues: async () => issues,
    createIssue: async (issue) => {
      created.push(issue);
      return { number: 100 + created.length, html_url: `https://example.test/${100 + created.length}` };
    },
  };
}

// ── findGaps ─────────────────────────────────────────────────────────────────

describe('findGaps', () => {
  test('a covered spec has no gaps', () => {
    assert.deepEqual(gapsFor(BASE, BASE), []);
  });

  test('an endpoint with no command is a gap', () => {
    const spec = withPaths({
      '/v4/apps': { get: { summary: 'List apps', tags: ['Apps'], description: 'All apps.' } },
    });
    const gaps = gapsFor(BASE, spec);
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].kind, 'endpoint');
    assert.equal(gaps[0].id, 'GET /v4/apps');
    assert.equal(gaps[0].summary, 'List apps');
  });

  test('an endpoint gap stays after the spec pull request merges', () => {
    const spec = withPaths({ '/v4/apps': { get: { summary: 'List apps' } } });
    assert.deepEqual(
      gapsFor(spec, spec).map((gap) => gap.id),
      ['GET /v4/apps']
    );
  });

  test('an endpoint left out on purpose is not a gap', () => {
    assert.ok(!gapsFor(BASE, BASE).some((gap) => gap.operation === 'GET /v4/webhooks'));
  });

  test('a new request body field on a covered endpoint is a gap', () => {
    const spec = withPaths({
      '/v4/tags': {
        ...BASE.paths['/v4/tags'],
        post: {
          summary: 'Create a tag',
          requestBody: jsonBody({
            name: { type: 'string' },
            color: { type: 'string', description: 'Hex color.' },
          }),
        },
      },
    });
    assert.deepEqual(gapsFor(BASE, spec), [
      {
        kind: 'field',
        id: 'POST /v4/tags body:color',
        operation: 'POST /v4/tags',
        command: 'tags create',
        name: 'color',
        type: 'string',
        description: 'Hex color.',
      },
    ]);
  });

  test('a new parameter on a covered endpoint is a gap', () => {
    const spec = withPaths({
      '/v4/tags': {
        ...BASE.paths['/v4/tags'],
        get: {
          summary: 'List tags',
          parameters: [
            { in: 'query', name: 'after' },
            { in: 'query', name: 'status', schema: { type: 'string' } },
          ],
        },
      },
    });
    const gaps = gapsFor(BASE, spec);
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0].kind, 'parameter');
    assert.equal(gaps[0].id, 'GET /v4/tags query:status');
    assert.equal(gaps[0].command, 'tags list');
  });

  test('a description change is not a gap', () => {
    const spec = withPaths({
      '/v4/tags': {
        ...BASE.paths['/v4/tags'],
        get: { ...BASE.paths['/v4/tags'].get, summary: 'List every tag', description: 'New words.' },
      },
    });
    assert.deepEqual(gapsFor(BASE, spec), []);
  });

  test('a new field on an endpoint with no command adds no second gap', () => {
    const before = withPaths({ '/v4/apps': { post: { requestBody: jsonBody({ a: {} }) } } });
    const after = withPaths({ '/v4/apps': { post: { requestBody: jsonBody({ a: {}, b: {} }) } } });
    assert.deepEqual(
      gapsFor(before, after).map((gap) => gap.id),
      ['POST /v4/apps']
    );
  });

  test('the stored spec and spec/coverage.js give exactly the PENDING endpoints', () => {
    const spec = JSON.parse(readFileSync(join(__dirname, '..', 'spec', 'v4.json'), 'utf8'));
    const gaps = findGaps({ oldSpec: spec, newSpec: spec });
    assert.deepEqual(gaps.map((gap) => gap.id).sort(), [...PENDING].sort());
  });
});

describe('bodyFields', () => {
  test('follows a $ref and reads oneOf branches', () => {
    const spec = {
      components: { schemas: { Snippet: { properties: { name: {}, content: {} } } } },
    };
    const byRef = { requestBody: jsonBody({}) };
    byRef.requestBody.content['application/json'].schema = { $ref: '#/components/schemas/Snippet' };
    assert.deepEqual([...bodyFields(spec, byRef).keys()], ['name', 'content']);

    const byOneOf = { requestBody: jsonBody({}) };
    byOneOf.requestBody.content['application/json'].schema = {
      oneOf: [{ properties: { a: {} } }, { $ref: '#/components/schemas/Snippet' }],
    };
    assert.deepEqual([...bodyFields(spec, byOneOf).keys()].sort(), ['a', 'content', 'name']);
  });

  test('an operation with no body has no fields', () => {
    assert.equal(bodyFields({}, {}).size, 0);
  });
});

// ── buildIssue ───────────────────────────────────────────────────────────────

describe('buildIssue', () => {
  test('an endpoint issue carries its marker and the steps to finish', () => {
    const [gap] = gapsFor(
      BASE,
      withPaths({ '/v4/apps': { get: { summary: 'List apps', tags: ['Apps'], description: 'All apps.' } } })
    );
    const issue = buildIssue(gap);
    assert.equal(issue.title, 'Add a CLI command for GET /v4/apps');
    assert.deepEqual(markersIn(issue.body), ['GET /v4/apps']);
    assert.match(issue.body, /List apps \*\(Apps\)\*/);
    assert.match(issue.body, /> All apps\./);
    assert.match(issue.body, /`COVERAGE` and not in `PENDING`/);
  });

  test('a field issue names the command that needs the option', () => {
    const issue = buildIssue({
      kind: 'field',
      id: 'PUT /v4/broadcasts/{id} body:allow_content_loss',
      operation: 'PUT /v4/broadcasts/{id}',
      command: 'broadcasts update',
      name: 'allow_content_loss',
      type: 'boolean',
      description: 'Confirms a template change.',
    });
    assert.equal(issue.title, 'Add allow_content_loss to kit broadcasts update (PUT /v4/broadcasts/{id})');
    assert.deepEqual(markersIn(issue.body), ['PUT /v4/broadcasts/{id} body:allow_content_loss']);
    assert.match(issue.body, /new request body field/);
    assert.match(issue.body, /\*\*`allow_content_loss`\*\* \(boolean\)/);
  });

  test('spec text cannot add a second marker', () => {
    const text = `Sneaky ${marker('GET /v4/other')}`;
    const endpoint = buildIssue({
      kind: 'endpoint',
      id: 'GET /v4/apps',
      operation: 'GET /v4/apps',
      summary: text,
      description: text,
      tags: [text],
      parameters: [text],
      fields: [text],
    });
    assert.deepEqual(markersIn(endpoint.body), ['GET /v4/apps']);

    const field = buildIssue({
      kind: 'field',
      id: 'POST /v4/tags body:color',
      operation: 'POST /v4/tags',
      command: 'tags create',
      name: text,
      type: text,
      description: text,
    });
    assert.deepEqual(markersIn(field.body), ['POST /v4/tags body:color']);
  });

  test('a comment in spec text shows as text', () => {
    const issue = buildIssue({
      kind: 'field',
      id: 'POST /v4/tags body:color',
      operation: 'POST /v4/tags',
      command: 'tags create',
      name: 'color',
      type: 'string',
      description: 'Hex color <!-- with the hash -->.',
    });
    assert.match(issue.body, /> Hex color &lt;!-- with the hash -->\./);
  });
});

// ── syncIssues ───────────────────────────────────────────────────────────────

describe('syncIssues', () => {
  const gaps = gapsFor(
    BASE,
    withPaths({
      '/v4/apps': { get: { summary: 'List apps' } },
      '/v4/kit_fields': { get: { summary: 'List Kit Fields' } },
    })
  );
  const quiet = () => {};

  test('opens one labelled issue per gap', async () => {
    const client = fakeClient();
    const result = await syncIssues({ gaps, client, create: true, log: quiet });
    assert.equal(client.created.length, 2);
    assert.deepEqual(
      result.opened.map((issue) => issue.title),
      ['Add a CLI command for GET /v4/apps', 'Add a CLI command for GET /v4/kit_fields']
    );
    assert.equal(result.tracked, 0);
  });

  test('skips a gap that has an issue, open or closed, even when renamed', async () => {
    const client = fakeClient([
      { state: 'closed', title: 'Apps list (renamed)', body: `${marker('GET /v4/apps')}\nold text` },
    ]);
    const result = await syncIssues({ gaps, client, create: true, log: quiet });
    assert.deepEqual(result.planned, ['GET /v4/kit_fields']);
    assert.equal(client.created.length, 1);
    assert.equal(result.tracked, 1);
  });

  test('a second run opens nothing', async () => {
    const first = fakeClient();
    await syncIssues({ gaps, client: first, create: true, log: quiet });
    const second = fakeClient(first.created);
    const result = await syncIssues({ gaps, client: second, create: true, log: quiet });
    assert.equal(second.created.length, 0);
    assert.equal(result.tracked, 2);
  });

  test('without create it opens nothing and reports the plan', async () => {
    const client = fakeClient();
    const lines = [];
    const result = await syncIssues({ gaps, client, log: (line) => lines.push(line) });
    assert.equal(client.created.length, 0);
    assert.deepEqual(result.planned, ['GET /v4/apps', 'GET /v4/kit_fields']);
    assert.match(lines[0], /^would open: /);
  });

  test('holds gaps over the limit for the next run', async () => {
    const client = fakeClient();
    const result = await syncIssues({ gaps, client, create: true, limit: 1, log: quiet });
    assert.equal(client.created.length, 1);
    assert.equal(result.held, 1);
  });
});

// ── githubClient ─────────────────────────────────────────────────────────────

describe('githubClient', () => {
  const reply = (data, ok = true) => ({ ok, status: ok ? 200 : 403, json: async () => data, text: async () => 'nope' });

  test('lists every page and leaves out pull requests', async () => {
    const urls = [];
    const pageOne = Array.from({ length: 100 }, (_, i) => ({ number: i, body: '' }));
    pageOne[0].pull_request = {};
    const client = githubClient({
      token: 't',
      repo: 'Kit/kit-cli',
      fetchImpl: async (url) => {
        urls.push(url);
        return reply(urls.length === 1 ? pageOne : [{ number: 500, body: '' }]);
      },
    });
    const issues = await client.listIssues();
    assert.equal(issues.length, 100);
    assert.equal(urls.length, 2);
    assert.match(urls[0], /\/repos\/Kit\/kit-cli\/issues\?labels=api-spec-change&state=all&per_page=100&page=1$/);
  });

  test('creates an issue with the label', async () => {
    let sent;
    const client = githubClient({
      token: 't',
      repo: 'Kit/kit-cli',
      fetchImpl: async (url, options) => {
        sent = { url, options };
        return reply({ number: 7, html_url: 'u' });
      },
    });
    await client.createIssue({ title: 'T', body: 'B' });
    assert.equal(sent.options.method, 'POST');
    assert.deepEqual(JSON.parse(sent.options.body), { title: 'T', body: 'B', labels: [LABEL] });
  });

  test('a failed request throws', async () => {
    const client = githubClient({ token: 't', repo: 'Kit/kit-cli', fetchImpl: async () => reply({}, false) });
    await assert.rejects(() => client.listIssues(), /failed: 403/);
  });
});
