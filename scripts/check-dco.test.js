/**
 * Tests for scripts/check-dco.js
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unsignedCommits } from './check-dco.js';

const SCRIPT = fileURLToPath(new URL('./check-dco.js', import.meta.url));
const AUTHOR = 'Ada Lovelace <ada@example.com>';

let repo;
let n = 0;

function git(...args) {
  return execFileSync(
    'git',
    ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: repo, encoding: 'utf8' }
  ).trim();
}

/** Commits a new file as `author` and returns the new HEAD. */
function commit(message, { author = AUTHOR, signoff } = {}) {
  writeFileSync(join(repo, `file-${n++}.txt`), 'x');
  git('add', '.');
  const body = signoff ? `${message}\n\nSigned-off-by: ${signoff}` : message;
  git('commit', '-q', '--author', author, '-m', body);
  return git('rev-parse', 'HEAD');
}

function runCheck(base, head) {
  return spawnSync(process.execPath, [SCRIPT, base, head], { cwd: repo, encoding: 'utf8' });
}

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'kit-cli-dco-'));
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Ada Lovelace');
  git('config', 'user.email', 'ada@example.com');
});

describe('unsignedCommits', () => {
  test('passes commits signed off by their author, in any email case', () => {
    const base = commit('base');
    commit('signed', { signoff: AUTHOR });
    const head = commit('signed, other case', { signoff: 'Ada Lovelace <ADA@Example.com>' });
    assert.deepEqual(unsignedCommits(base, head, { cwd: repo }), []);
  });

  test('flags a commit with no sign-off', () => {
    const base = commit('base');
    const head = commit('not signed');
    const unsigned = unsignedCommits(base, head, { cwd: repo });
    assert.deepEqual(unsigned.map((c) => c.subject), ['not signed']);
  });

  test('flags a sign-off from someone other than the author', () => {
    const base = commit('base');
    const head = commit('signed by someone else', { signoff: 'Grace Hopper <grace@example.com>' });
    assert.deepEqual(unsignedCommits(base, head, { cwd: repo }).map((c) => c.subject), ['signed by someone else']);
  });

  test('skips bot commits', () => {
    const base = commit('base');
    const head = commit('bump a dependency', {
      author: 'dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>',
    });
    assert.deepEqual(unsignedCommits(base, head, { cwd: repo }), []);
  });

  test('skips merge commits', () => {
    const base = commit('base');
    git('switch', '-q', '-c', 'feature');
    commit('feature work', { signoff: AUTHOR });
    git('switch', '-q', 'main');
    commit('main work', { signoff: AUTHOR });
    git('merge', '-q', '--no-ff', '--no-edit', 'feature');
    const head = git('rev-parse', 'HEAD');
    assert.deepEqual(unsignedCommits(base, head, { cwd: repo }), []);
  });
});

describe('check-dco.js', () => {
  test('exits 0 when every commit is signed off', () => {
    const base = commit('base');
    const head = commit('signed', { signoff: AUTHOR });
    const res = runCheck(base, head);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Every commit is signed off/);
  });

  test('exits 1 and explains the fix when a commit is not signed off', () => {
    const base = commit('base');
    const head = commit('forgot the sign-off');
    const res = runCheck(base, head);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /forgot the sign-off \(Ada Lovelace <ada@example\.com>\)/);
    assert.match(res.stderr, /git commit --amend --no-edit --signoff/);
    assert.match(res.stderr, /CONTRIBUTING\.md/);
  });

  test('exits 2 without a commit range', () => {
    const res = runCheck('', '');
    assert.equal(res.status, 2);
  });
});
