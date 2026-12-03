/**
 * Tests for scripts/check-semver.js, run the way the workflows run it.
 *
 * The gate reads the git tags and the stable branch, which change as releases
 * ship. These tests only assert on lines that don't depend on that history.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const script = new URL('./check-semver.js', import.meta.url).pathname;

/** Runs the gate with only the GitHub variables given, and returns its output. */
function gate(args = [], github = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GITHUB_')) delete env[key];
  }
  const res = spawnSync(process.execPath, [script, '--published', 'none', ...args], {
    env: { ...env, ...github },
    encoding: 'utf8',
  });
  return { status: res.status, output: `${res.stdout}\n${res.stderr}` };
}

describe('check-semver: which tag it checks', () => {
  test('a run on a branch does not treat the branch name as a tag', () => {
    // Prepare release runs from main, where GitHub sets GITHUB_REF_NAME=main.
    const { output } = gate([], { GITHUB_REF_NAME: 'main', GITHUB_REF_TYPE: 'branch', GITHUB_ACTIONS: 'true' });
    assert.match(output, /No tag given, so the tag check was skipped/);
    assert.doesNotMatch(output, /Tag "main"/);
  });

  test('a branch name with no ref type is not a tag either', () => {
    const { output } = gate([], { GITHUB_REF_NAME: 'main' });
    assert.doesNotMatch(output, /Tag "main"/);
  });

  test('a run on a tag checks that tag', () => {
    const { output } = gate([], { GITHUB_REF_NAME: `v${pkg.version}`, GITHUB_REF_TYPE: 'tag' });
    assert.match(output, new RegExp(`Tag v${pkg.version.replace(/\./g, '\\.')} matches package\\.json`));
  });

  test('a tag that does not match package.json fails', () => {
    const { status, output } = gate([], { GITHUB_REF_NAME: 'v999.0.0', GITHUB_REF_TYPE: 'tag' });
    assert.equal(status, 1);
    assert.match(output, /does not match package\.json version/);
  });

  test('--tag wins over the environment', () => {
    const { status, output } = gate(['--tag', 'v999.0.0'], { GITHUB_REF_NAME: `v${pkg.version}`, GITHUB_REF_TYPE: 'tag' });
    assert.equal(status, 1);
    assert.match(output, /Tag "v999\.0\.0" does not match/);
  });
});

describe('check-semver: the release channel', () => {
  test('on the github channel it never asks npm', () => {
    assert.equal(pkg.kit.releaseChannel, 'github');
    const res = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    assert.match(res.stdout, /The release channel is github, so npm was not checked/);
  });
});
