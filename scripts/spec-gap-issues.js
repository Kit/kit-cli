#!/usr/bin/env node
/**
 * Opens one GitHub issue for each thing the Kit API has that the CLI lacks.
 *
 * It finds two kinds of gap:
 *
 *   - endpoint: the newest spec has an operation with no command. That is
 *     every operation in PENDING, plus any operation spec/coverage.js does not
 *     mention yet. This check reads the current state, so it also finds gaps
 *     that are months old.
 *   - field: an operation that has a command gained a parameter or a request
 *     body field. This check compares the stored spec with the newest one, so
 *     it sees a field only until the spec pull request merges. The workflow
 *     runs daily, which is long before that.
 *
 * Each issue body starts with a hidden marker that names its gap. The script
 * skips a gap when any issue, open or closed, has that marker. So one gap gets
 * one issue, a renamed issue still counts, and a closed issue stays closed.
 *
 * Usage:
 *   node scripts/spec-gap-issues.js            print what it would open
 *   node scripts/spec-gap-issues.js --create   open the issues
 *
 * Options: --old <path> (default spec/v4.json), --new <path> (default
 * spec/v4.new.json, or the old spec when that file is missing).
 * Environment: GITHUB_TOKEN and GITHUB_REPOSITORY. Without a token the script
 * prints every gap and does not check for existing issues.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COVERAGE, NOT_EXPOSED } from '../spec/coverage.js';

export const LABEL = 'api-spec-change';
export const SPEC_URL = 'https://developers.kit.com/api-reference/v4.json';

/** Most issues one run may open. A broken spec download must not flood the repo. */
export const MAX_NEW_ISSUES = 20;

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const MARKER = /<!-- spec-gap: (.+?) -->/g;

// ── Reading the spec ─────────────────────────────────────────────────────────

/** Maps "GET /v4/tags" to its operation object. */
export function operations(spec) {
  const ops = {};
  for (const [pathKey, item] of Object.entries(spec.paths || {})) {
    for (const method of METHODS) {
      if (item[method]) ops[`${method.toUpperCase()} ${pathKey}`] = item[method];
    }
  }
  return ops;
}

/** Follows a local `$ref` such as "#/components/schemas/Tag". */
function deref(spec, node) {
  let current = node;
  for (let hops = 0; current && current.$ref && hops < 10; hops++) {
    if (!current.$ref.startsWith('#/')) return {};
    current = current.$ref
      .slice(2)
      .split('/')
      .reduce((at, key) => at?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], spec);
  }
  return current || {};
}

/** Maps "query:page" to its parameter object. */
export function parameters(spec, op) {
  const found = new Map();
  for (const raw of op.parameters || []) {
    const param = deref(spec, raw);
    if (param.in && param.name) found.set(`${param.in}:${param.name}`, param);
  }
  return found;
}

/** Maps each top-level JSON request body field to its schema. */
export function bodyFields(spec, op) {
  const found = new Map();
  const collect = (node, depth) => {
    const schema = deref(spec, node);
    for (const [name, field] of Object.entries(schema.properties || {})) {
      if (!found.has(name)) found.set(name, deref(spec, field));
    }
    if (depth >= 3) return;
    for (const key of ['allOf', 'oneOf', 'anyOf']) {
      for (const part of schema[key] || []) collect(part, depth + 1);
    }
  };
  collect(op.requestBody?.content?.['application/json']?.schema, 0);
  return found;
}

// ── Finding gaps ─────────────────────────────────────────────────────────────

/**
 * Lists what the newest spec has that the CLI lacks.
 *
 * `coverage` maps an operation to its command. `notExposed` holds the
 * operations the CLI leaves alone on purpose. Each gap has an `id`, which is
 * stable and goes in the issue marker.
 */
export function findGaps({ oldSpec, newSpec, coverage = COVERAGE, notExposed = NOT_EXPOSED }) {
  const oldOps = operations(oldSpec);
  const newOps = operations(newSpec);
  const gaps = [];

  for (const operation of Object.keys(newOps).sort()) {
    if (operation in notExposed) continue;
    const op = newOps[operation];
    const command = coverage[operation];

    if (!command) {
      gaps.push({
        kind: 'endpoint',
        id: operation,
        operation,
        summary: op.summary || '',
        description: op.description || '',
        tags: op.tags || [],
        parameters: [...parameters(newSpec, op).keys()].sort(),
        fields: [...bodyFields(newSpec, op).keys()].sort(),
      });
      continue;
    }

    const before = oldOps[operation];
    if (!before) continue;

    const oldParams = parameters(oldSpec, before);
    for (const [key, param] of parameters(newSpec, op)) {
      if (oldParams.has(key)) continue;
      gaps.push({
        kind: 'parameter',
        id: `${operation} ${key}`,
        operation,
        command,
        name: param.name,
        location: param.in,
        type: typeOf(param.schema),
        description: param.description || '',
      });
    }

    const oldFields = bodyFields(oldSpec, before);
    for (const [name, schema] of bodyFields(newSpec, op)) {
      if (oldFields.has(name)) continue;
      gaps.push({
        kind: 'field',
        id: `${operation} body:${name}`,
        operation,
        command,
        name,
        type: typeOf(schema),
        description: schema.description || '',
      });
    }
  }

  return gaps;
}

function typeOf(schema) {
  const type = schema?.type;
  return Array.isArray(type) ? type.join(' or ') : type || '';
}

// ── Writing issues ───────────────────────────────────────────────────────────

export function marker(id) {
  return `<!-- spec-gap: ${id} -->`;
}

/** Lists the gap ids named by the markers in an issue body. */
export function markersIn(body) {
  return [...String(body || '').matchAll(MARKER)].map((match) => match[1]);
}

/** Joins an issue body, marker first. It escapes comment openers in the rest so spec text cannot add a marker. */
function withMarker(id, lines) {
  return `${marker(id)}\n${lines.join('\n').replace(/<!--/g, '&lt;!--')}`;
}

/** Quotes spec text and cuts it at the limit. */
function quote(text, limit = 600) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  const cut = clean.length > limit ? `${clean.slice(0, limit).trimEnd()}…` : clean;
  return [...cut.split('\n').map((line) => `> ${line}`.trimEnd()), ''];
}

const FOOTER = [`Spec: ${SPEC_URL}`, '', '*Opened by the API spec check (`scripts/spec-gap-issues.js`).*'];

export function buildIssue(gap) {
  if (gap.kind === 'endpoint') {
    const tags = gap.tags.length ? ` *(${gap.tags.join(', ')})*` : '';
    const lines = [
      'The Kit API has an endpoint that the CLI has no command for.',
      '',
      `**\`${gap.operation}\`**: ${gap.summary || '(no summary)'}${tags}`,
      '',
      ...quote(gap.description),
    ];
    if (gap.parameters.length) lines.push(`**Parameters:** ${gap.parameters.map(code).join(', ')}`, '');
    if (gap.fields.length) lines.push(`**Request body fields:** ${gap.fields.map(code).join(', ')}`, '');
    lines.push(
      '## Done when',
      '',
      '- A `kit` command calls this endpoint, with tests.',
      '- `spec/coverage.js` lists the endpoint in `COVERAGE` and not in `PENDING`.',
      '',
      'If the CLI should never have this command, move the endpoint to `NOT_EXPOSED` with the reason. Then close this issue.',
      '',
      ...FOOTER
    );
    return { title: `Add a CLI command for ${gap.operation}`, body: withMarker(gap.id, lines) };
  }

  const what = gap.kind === 'field' ? 'request body field' : `${gap.location} parameter`;
  const lines = [
    `\`${gap.operation}\` has a new ${what}. \`kit ${gap.command}\` calls this endpoint and has no option for it.`,
    '',
    `**\`${gap.name}\`**${gap.type ? ` (${gap.type})` : ''}`,
    '',
    ...quote(gap.description),
    '## Done when',
    '',
    `- \`kit ${gap.command}\` can send \`${gap.name}\`, with tests.`,
    '',
    'If the command should not send it, say why and close this issue.',
    '',
    ...FOOTER,
  ];
  return {
    title: `Add ${gap.name} to kit ${gap.command} (${gap.operation})`,
    body: withMarker(gap.id, lines),
  };
}

function code(text) {
  return `\`${text}\``;
}

// ── Talking to GitHub ────────────────────────────────────────────────────────

export function githubClient({ token, repo, fetchImpl = fetch }) {
  async function request(method, route, body) {
    const response = await fetchImpl(`https://api.github.com/repos/${repo}${route}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      throw new Error(`GitHub ${method} ${route} failed: ${response.status} ${await response.text()}`);
    }
    return response.json();
  }

  return {
    /** Every issue with the label, open and closed. Pull requests are left out. */
    async listIssues() {
      const issues = [];
      for (let page = 1; ; page++) {
        const batch = await request(
          'GET',
          `/issues?labels=${encodeURIComponent(LABEL)}&state=all&per_page=100&page=${page}`
        );
        issues.push(...batch.filter((issue) => !issue.pull_request));
        if (batch.length < 100) return issues;
      }
    },
    createIssue({ title, body }) {
      return request('POST', '/issues', { title, body, labels: [LABEL] });
    },
  };
}

/**
 * Opens an issue for each gap that has none. With `create` false it opens
 * nothing and only reports what it would open.
 */
export async function syncIssues({ gaps, client, create = false, limit = MAX_NEW_ISSUES, log = console.log }) {
  const known = new Set();
  for (const issue of await client.listIssues()) {
    for (const id of markersIn(issue.body)) known.add(id);
  }

  const missing = gaps.filter((gap) => !known.has(gap.id));
  const batch = missing.slice(0, limit);
  const opened = [];

  for (const gap of batch) {
    const issue = buildIssue(gap);
    if (!create) {
      log(`would open: ${issue.title}`);
      continue;
    }
    const made = await client.createIssue(issue);
    opened.push({ number: made.number, url: made.html_url, title: issue.title });
    log(`opened #${made.number}: ${issue.title}`);
  }

  return {
    tracked: gaps.length - missing.length,
    planned: batch.map((gap) => gap.id),
    opened,
    held: missing.length - batch.length,
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

function readArgs(argv) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const args = { create: false, old: path.join(root, 'spec', 'v4.json'), new: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--create') args.create = true;
    else if (argv[i] === '--old' && argv[i + 1]) args.old = argv[++i];
    else if (argv[i] === '--new' && argv[i + 1]) args.new = argv[++i];
    else throw new Error(`Unknown option: ${argv[i]}`);
  }
  if (!args.new) {
    const fresh = path.join(root, 'spec', 'v4.new.json');
    args.new = fs.existsSync(fresh) ? fresh : args.old;
  }
  return args;
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;

  if (args.create && !(token && repo)) {
    throw new Error('--create needs GITHUB_TOKEN and GITHUB_REPOSITORY.');
  }

  const gaps = findGaps({
    oldSpec: JSON.parse(fs.readFileSync(args.old, 'utf8')),
    newSpec: JSON.parse(fs.readFileSync(args.new, 'utf8')),
  });
  console.log(`${gaps.length} gap(s) between the API spec and the CLI.`);

  let client;
  if (token && repo) {
    client = githubClient({ token, repo });
  } else {
    console.log('No GITHUB_TOKEN and GITHUB_REPOSITORY. Existing issues are not checked.');
    client = { listIssues: async () => [] };
  }

  const result = await syncIssues({ gaps, client, create: args.create });
  console.log(`${result.tracked} gap(s) already have an issue.`);

  if (result.held > 0) {
    const note = `${result.held} gap(s) are over the limit of ${MAX_NEW_ISSUES} issues for one run. The next run opens them.`;
    console.log(process.env.GITHUB_ACTIONS ? `::warning::${note}` : note);
  }

  if (process.env.GITHUB_STEP_SUMMARY && result.opened.length > 0) {
    const rows = result.opened.map((issue) => `- [#${issue.number}](${issue.url}) ${issue.title}`);
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Issues opened\n\n${rows.join('\n')}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`error: ${error.message}`);
    if (process.env.GITHUB_ACTIONS) console.error(`::error::${error.message.split('\n')[0]}`);
    process.exit(1);
  });
}
