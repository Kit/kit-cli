#!/usr/bin/env node
/**
 * Brings PENDING in spec/coverage.js in line with the stored API spec.
 *
 * PENDING holds every spec operation that is in neither COVERAGE nor
 * NOT_EXPOSED. The API spec check runs this script after it stages a new
 * spec, so its pull request lists each new endpoint in PENDING in the same
 * commit and passes the spec coverage tests as it stands. The issue that
 * scripts/spec-gap-issues.js opens for the endpoint tracks whether it gets a
 * command or goes to NOT_EXPOSED.
 *
 * The script adds each missing operation and drops each entry the spec no
 * longer has. Entries that stay keep their order and their comments. A new
 * entry goes before the first entry that sorts after it, so a sorted list
 * stays sorted.
 *
 * It leaves COVERAGE and NOT_EXPOSED alone. When the spec drops an operation
 * that a command reaches, or that NOT_EXPOSED explains, the tests still fail
 * and name it, because a person has to decide what happens to the command.
 *
 * Usage:
 *   node scripts/spec-pending.js
 *
 * Options: --spec <path> (default spec/v4.json), --coverage <path> (default
 * spec/coverage.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { specOperations } from '../spec/coverage.js';

const DECLARATION = /^export const PENDING = \[(\];)?\s*$/;
const CLOSE = /^\];\s*$/;
const ENTRY = /^(\s*)'([^'\\]+)',?(\s*\/\/.*)?$/;
const COMMENT = /^\s*\/\/.*$/;
const BLANK = /^\s*$/;

/** Lists the spec operations that are in neither COVERAGE nor NOT_EXPOSED. */
export function pendingOperations(spec, { coverage, notExposed }) {
  return specOperations(spec).filter((op) => !(op in coverage) && !(op in notExposed));
}

/**
 * Rewrites the PENDING array in the source of spec/coverage.js so that it
 * lists exactly `wanted`. Returns the new source and what changed.
 */
export function rewritePending(source, wanted) {
  const lines = source.split('\n');
  const start = lines.findIndex((line) => DECLARATION.test(line));
  if (start === -1) throw new Error('spec/coverage.js has no `export const PENDING = [` line.');

  const inline = DECLARATION.exec(lines[start])[1] !== undefined;
  const end = inline ? start : lines.findIndex((line, i) => i > start && CLOSE.test(line));
  if (end === -1) throw new Error('The PENDING array in spec/coverage.js has no closing `];` line.');

  const items = lines.slice(start + 1, end).map((text, i) => {
    const entry = ENTRY.exec(text);
    if (entry) return { kind: 'entry', op: entry[2], text: `${entry[1]}'${entry[2]}',${entry[3] || ''}` };
    if (COMMENT.test(text)) return { kind: 'comment', text };
    if (BLANK.test(text)) return { kind: 'blank', text };
    throw new Error(
      `Cannot read line ${start + i + 2} of spec/coverage.js. Put each PENDING entry on its own line: ${text.trim()}`
    );
  });

  const wantedSet = new Set(wanted);
  const removed = items.filter((item) => item.kind === 'entry' && !wantedSet.has(item.op)).map((item) => item.op);
  const kept = items.filter((item) => item.kind !== 'entry' || wantedSet.has(item.op));
  const present = new Set(kept.filter((item) => item.kind === 'entry').map((item) => item.op));
  const added = [...new Set(wanted)].filter((op) => !present.has(op)).sort();

  const indent = ENTRY.exec(items.find((item) => item.kind === 'entry')?.text || '')?.[1] ?? '  ';
  for (const op of added) {
    const entry = { kind: 'entry', op, text: `${indent}'${op}',` };
    let at = kept.findIndex((item) => item.kind === 'entry' && item.op > op);
    if (at !== -1) {
      while (at > 0 && kept[at - 1].kind === 'comment') at--;
    } else {
      const last = kept.findLastIndex((item) => item.kind === 'entry');
      at = last === -1 ? kept.length : last + 1;
    }
    kept.splice(at, 0, entry);
  }

  const block = kept.length
    ? ['export const PENDING = [', ...kept.map((item) => item.text), '];']
    : ['export const PENDING = [];'];

  return {
    source: [...lines.slice(0, start), ...block, ...lines.slice(end + 1)].join('\n'),
    added,
    removed,
  };
}

// ── Main ─────────────────────────────────────────────────────────────────────

function readArgs(argv) {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const args = { spec: path.join(root, 'spec', 'v4.json'), coverage: path.join(root, 'spec', 'coverage.js') };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--spec' && argv[i + 1]) args.spec = argv[++i];
    else if (argv[i] === '--coverage' && argv[i + 1]) args.coverage = argv[++i];
    else throw new Error(`Unknown option: ${argv[i]}`);
  }
  return args;
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  const { COVERAGE, NOT_EXPOSED } = await import(pathToFileURL(path.resolve(args.coverage)).href);
  const spec = JSON.parse(fs.readFileSync(args.spec, 'utf8'));
  const before = fs.readFileSync(args.coverage, 'utf8');

  const wanted = pendingOperations(spec, { coverage: COVERAGE, notExposed: NOT_EXPOSED });
  const { source, added, removed } = rewritePending(before, wanted);
  if (source !== before) fs.writeFileSync(args.coverage, source);

  for (const op of added) console.log(`added to PENDING: ${op}`);
  for (const op of removed) console.log(`removed from PENDING: ${op}`);
  if (!added.length && !removed.length) console.log('PENDING already matches the spec.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`error: ${error.message}`);
    if (process.env.GITHUB_ACTIONS) console.error(`::error::${error.message.split('\n')[0]}`);
    process.exit(1);
  });
}
