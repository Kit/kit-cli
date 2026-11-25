#!/usr/bin/env node
/**
 * Fails when a commit in a pull request has no Developer Certificate of Origin
 * sign-off from its author. CONTRIBUTING.md explains how to add one.
 *
 * Usage: node scripts/check-dco.js <base-sha> <head-sha>
 *
 * Merge commits are skipped, and so are bot commits (Dependabot, the spec
 * check's pull requests), because a bot can't certify the DCO.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const FIELD = '\x1f';
const RECORD = '\x1e';
const SIGNOFF_SEPARATOR = '\x1d';

function emailOf(signoff) {
  const match = /<([^>]+)>\s*$/.exec(signoff);
  return match ? match[1].trim().toLowerCase() : '';
}

/** Commits in base..head whose author didn't sign them off. */
export function unsignedCommits(base, head, { cwd } = {}) {
  const format = ['%h', '%an', '%ae', '%s', '%(trailers:key=Signed-off-by,valueonly,separator=%x1d)']
    .join(FIELD) + RECORD;
  const out = execFileSync('git', ['log', '--no-merges', `--format=${format}`, `${base}..${head}`], {
    cwd,
    encoding: 'utf8',
  });

  return out
    .split(RECORD)
    .map((record) => record.replace(/^\n/, ''))
    .filter((record) => record.trim())
    .map((record) => {
      const [sha, name, email, subject, trailers = ''] = record.split(FIELD);
      const signoffs = trailers.split(SIGNOFF_SEPARATOR).map((s) => s.trim()).filter(Boolean);
      return { sha, name, email, subject, signoffs };
    })
    .filter((commit) => !commit.name.endsWith('[bot]'))
    .filter((commit) => !commit.signoffs.some((s) => emailOf(s) === commit.email.toLowerCase()));
}

function main([base, head]) {
  if (!base || !head) {
    console.error('Usage: node scripts/check-dco.js <base-sha> <head-sha>');
    return 2;
  }

  const unsigned = unsignedCommits(base, head);
  if (unsigned.length === 0) {
    console.log('Every commit is signed off.');
    return 0;
  }

  console.error('These commits have no Signed-off-by line from their author:\n');
  for (const c of unsigned) console.error(`  ${c.sha} ${c.subject} (${c.name} <${c.email}>)`);
  console.error(`
Sign off the last commit with:
  git commit --amend --no-edit --signoff
or every commit on your branch with:
  git rebase --signoff ${base}
then force-push the branch. See CONTRIBUTING.md.`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
