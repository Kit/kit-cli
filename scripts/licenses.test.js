/**
 * Every package `npm ci` installs must carry a permissive license: no copyleft
 * (GPL, LGPL, AGPL, MPL and the like) and nothing unknown. package-lock.json
 * records the license npm saw for each package, so a new dependency, direct or
 * transitive, that breaks the rule fails here before it can ship.
 *
 * Adding a license to ALLOWED needs legal's OK first.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ALLOWED = new Set(['MIT', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Apache-2.0']);

/**
 * True when at least one alternative of an SPDX expression, such as
 * `(MIT OR CC0-1.0)`, uses only allowed licenses. A missing license, or one with
 * a `WITH` exception, is not allowed.
 */
function isAllowed(expression) {
  if (typeof expression !== 'string' || !expression.trim()) return false;
  return expression
    .replace(/[()]/g, ' ')
    .split(/\s+OR\s+/i)
    .some((alternative) => alternative.split(/\s+AND\s+/i).every((id) => ALLOWED.has(id.trim())));
}

describe('isAllowed', () => {
  test('allows permissive licenses', () => {
    assert.equal(isAllowed('MIT'), true);
    assert.equal(isAllowed('BSD-3-Clause'), true);
  });

  test('allows a choice when one side is permissive', () => {
    assert.equal(isAllowed('(MIT OR CC0-1.0)'), true);
    assert.equal(isAllowed('(GPL-3.0-only OR MIT)'), true);
  });

  test('rejects copyleft, alone or required alongside a permissive license', () => {
    assert.equal(isAllowed('GPL-3.0-only'), false);
    assert.equal(isAllowed('AGPL-3.0-or-later'), false);
    assert.equal(isAllowed('LGPL-2.1-only'), false);
    assert.equal(isAllowed('MPL-2.0'), false);
    assert.equal(isAllowed('(MIT AND GPL-2.0-only)'), false);
  });

  test('rejects a missing or unrecognized license', () => {
    assert.equal(isAllowed(undefined), false);
    assert.equal(isAllowed(''), false);
    assert.equal(isAllowed('SEE LICENSE IN LICENSE.txt'), false);
    assert.equal(isAllowed('UNLICENSED'), false);
  });
});

describe('package-lock.json', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const installed = Object.entries(lock.packages).filter(([path]) => path !== '');

  test('lists the dependency tree', () => {
    assert.ok(installed.length > 0);
  });

  test('every dependency has a permissive license', () => {
    const offenders = installed
      .filter(([, meta]) => !isAllowed(meta.license))
      .map(([path, meta]) => `${path.replace(/^.*node_modules\//, '')}: ${meta.license ?? '(no license)'}`);
    assert.deepEqual(offenders, [], `Dependencies without an allowed license:\n${offenders.join('\n')}`);
  });
});
