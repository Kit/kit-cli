/**
 * Tests the script that keeps PENDING in spec/coverage.js in line with the
 * spec, so the API spec check's pull request passes the spec coverage tests
 * without a hand-made commit.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { COVERAGE, NOT_EXPOSED, PENDING, specOperations } from '../spec/coverage.js';
import { findGaps } from './spec-gap-issues.js';
import { pendingOperations, rewritePending } from './spec-pending.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCRIPT = join(__dirname, 'spec-pending.js');
const COVERAGE_FILE = join(__dirname, '..', 'spec', 'coverage.js');
const STORED_SPEC = JSON.parse(readFileSync(join(__dirname, '..', 'spec', 'v4.json'), 'utf8'));

const source = (...lines) => ['// before', ...lines, '// after', ''].join('\n');

// ── pendingOperations ────────────────────────────────────────────────────────

describe('pendingOperations', () => {
  test('lists the spec operations in neither COVERAGE nor NOT_EXPOSED, sorted', () => {
    const spec = {
      paths: {
        '/v4/tags': { get: {}, post: {} },
        '/v4/tags/{id}': { delete: {} },
        '/v4/apps': { get: {} },
        '/v4/webhooks': { get: {} },
      },
    };
    const pending = pendingOperations(spec, {
      coverage: { 'GET /v4/tags': 'tags list', 'POST /v4/tags': 'tags create' },
      notExposed: { 'GET /v4/webhooks': 'Legacy.' },
    });
    assert.deepEqual(pending, ['DELETE /v4/tags/{id}', 'GET /v4/apps']);
  });
});

// ── rewritePending ───────────────────────────────────────────────────────────

describe('rewritePending', () => {
  const sorted = source(
    'export const PENDING = [',
    "  'GET /v4/apps',",
    "  'GET /v4/kit_fields',",
    "  'GET /v4/webhook_endpoints/{id}/deliveries',",
    '];'
  );

  test('adds each new operation in sorted place, in the same style', () => {
    const result = rewritePending(sorted, [
      'DELETE /v4/tags/{id}',
      'GET /v4/apps',
      'GET /v4/kit_fields',
      'GET /v4/webhook_endpoints/{id}/deliveries',
      'PATCH /v4/subscribers/{subscriber_id}/kit_fields',
    ]);
    assert.equal(
      result.source,
      source(
        'export const PENDING = [',
        "  'DELETE /v4/tags/{id}',",
        "  'GET /v4/apps',",
        "  'GET /v4/kit_fields',",
        "  'GET /v4/webhook_endpoints/{id}/deliveries',",
        "  'PATCH /v4/subscribers/{subscriber_id}/kit_fields',",
        '];'
      )
    );
    assert.deepEqual(result.added, ['DELETE /v4/tags/{id}', 'PATCH /v4/subscribers/{subscriber_id}/kit_fields']);
    assert.deepEqual(result.removed, []);
  });

  test('drops an operation the spec no longer has', () => {
    const result = rewritePending(sorted, ['GET /v4/apps', 'GET /v4/webhook_endpoints/{id}/deliveries']);
    assert.equal(
      result.source,
      source(
        'export const PENDING = [',
        "  'GET /v4/apps',",
        "  'GET /v4/webhook_endpoints/{id}/deliveries',",
        '];'
      )
    );
    assert.deepEqual(result.removed, ['GET /v4/kit_fields']);
  });

  test('changes nothing when PENDING already matches', () => {
    const result = rewritePending(sorted, [
      'GET /v4/webhook_endpoints/{id}/deliveries',
      'GET /v4/apps',
      'GET /v4/kit_fields',
    ]);
    assert.equal(result.source, sorted);
    assert.deepEqual([result.added, result.removed], [[], []]);
  });

  test('keeps a hand-made order and its comments', () => {
    const grouped = source(
      'export const PENDING = [',
      '  // Webhooks',
      "  'GET /v4/webhook_endpoints/{id}/deliveries',",
      '',
      '  // Apps',
      "  'GET /v4/apps',",
      "  'GET /v4/apps/{id}', // one app",
      '];'
    );
    const result = rewritePending(grouped, [
      'GET /v4/webhook_endpoints/{id}/deliveries',
      'GET /v4/apps',
      'GET /v4/apps/{id}',
      'DELETE /v4/apps/{id}',
      'PATCH /v4/apps/{id}',
    ]);
    // DELETE sorts before the webhooks entry, so it goes above that entry's
    // comment. PATCH sorts after every entry, so it goes after the last one.
    assert.equal(
      result.source,
      source(
        'export const PENDING = [',
        "  'DELETE /v4/apps/{id}',",
        '  // Webhooks',
        "  'GET /v4/webhook_endpoints/{id}/deliveries',",
        '',
        '  // Apps',
        "  'GET /v4/apps',",
        "  'GET /v4/apps/{id}', // one app",
        "  'PATCH /v4/apps/{id}',",
        '];'
      )
    );
  });

  test('fills an empty list and empties a full one', () => {
    const empty = source('export const PENDING = [];');
    const filled = rewritePending(empty, ['GET /v4/apps']);
    assert.equal(filled.source, source('export const PENDING = [', "  'GET /v4/apps',", '];'));
    assert.equal(rewritePending(filled.source, []).source, empty);
    assert.equal(rewritePending(empty, []).source, empty);
  });

  test('throws on a line it cannot read rather than guess', () => {
    const packed = source('export const PENDING = [', "  'GET /v4/apps', 'GET /v4/kit_fields',", '];');
    assert.throws(() => rewritePending(packed, ['GET /v4/apps']), /Cannot read line 3 .*own line/);
    assert.throws(() => rewritePending('export const COVERAGE = {};\n', []), /no `export const PENDING = \[` line/);
    assert.throws(() => rewritePending(source('export const PENDING = [', "  'GET /v4/apps',"), []), /closing/);
  });

  test('reads spec/coverage.js as it is on main and finds nothing to change', () => {
    const original = readFileSync(COVERAGE_FILE, 'utf8');
    const wanted = pendingOperations(STORED_SPEC, { coverage: COVERAGE, notExposed: NOT_EXPOSED });
    const result = rewritePending(original, wanted);
    assert.equal(result.source, original);
  });
});

// ── the script ───────────────────────────────────────────────────────────────

describe('node scripts/spec-pending.js', () => {
  // Made-up operations, so the test holds whatever the stored spec has.
  const FAKE = '/v4/__spec_pending_test__';
  const NEW_OPS = [`DELETE ${FAKE}/{id}`, `GET ${FAKE}`];
  const DROPPED_OP = `GET ${FAKE}/dropped`;

  test('leaves a spec change that passes the spec coverage checks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kit-cli-spec-pending-'));
    try {
      const spec = structuredClone(STORED_SPEC);
      spec.paths[FAKE] = { get: { summary: 'Made up' } };
      spec.paths[`${FAKE}/{id}`] = { delete: { summary: 'Made up' } };
      const specFile = join(dir, 'v4.json');
      // .mjs: a .js file outside the package is not loaded as an ES module on Node 20.
      const coverageFile = join(dir, 'coverage.mjs');
      writeFileSync(specFile, JSON.stringify(spec));
      writeFileSync(coverageFile, rewritePending(readFileSync(COVERAGE_FILE, 'utf8'), [...PENDING, DROPPED_OP]).source);

      const output = execFileSync(process.execPath, [SCRIPT, '--spec', specFile, '--coverage', coverageFile], {
        encoding: 'utf8',
      });
      assert.deepEqual(
        output.trim().split('\n'),
        [...NEW_OPS.map((op) => `added to PENDING: ${op}`), `removed from PENDING: ${DROPPED_OP}`]
      );

      const updated = await import(pathToFileURL(coverageFile).href);
      assert.deepEqual(updated.COVERAGE, COVERAGE);
      assert.deepEqual(updated.NOT_EXPOSED, NOT_EXPOSED);
      assert.deepEqual(
        updated.PENDING.filter((op) => !op.includes(FAKE)),
        PENDING,
        'the real entries keep their order'
      );

      const operations = specOperations(spec);
      const listed = [...Object.keys(updated.COVERAGE), ...Object.keys(updated.NOT_EXPOSED), ...updated.PENDING];
      assert.deepEqual(operations.filter((op) => !listed.includes(op)), [], 'every spec operation is accounted for');
      assert.deepEqual(listed.filter((op) => !operations.includes(op)), [], 'no entry names a dropped operation');

      const gaps = findGaps({ oldSpec: spec, newSpec: spec, coverage: updated.COVERAGE, notExposed: updated.NOT_EXPOSED });
      assert.deepEqual(gaps.map((gap) => gap.id).sort(), [...updated.PENDING].sort());

      const second = execFileSync(process.execPath, [SCRIPT, '--spec', specFile, '--coverage', coverageFile], {
        encoding: 'utf8',
      });
      assert.match(second, /PENDING already matches the spec/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
