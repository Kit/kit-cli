/**
 * Create and add commands whose endpoint answers 201 when it makes something
 * and 200 when it was already there, with the same body. The CLI used to say
 * "created" or "added" either way. Each one now says which happened.
 *
 * `tags create` has the same behavior and its own tests, including JSON
 * output, in tags.test.js.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { customFieldsCommand } from '../src/commands/custom-fields.js';
import { formsCommand } from '../src/commands/forms.js';
import { sequencesCommand } from '../src/commands/sequences.js';
import { tagsCommand } from '../src/commands/tags.js';
import { runCommand, onlyCall } from './helpers.js';

const CUSTOM_FIELD = { id: 5, label: 'Company', key: 'company', name: 'ck_field_5_company' };
const SUBSCRIBER = { id: 41, email_address: 'jane@example.com' };

const CASES = [
  {
    name: 'custom-fields create',
    factory: customFieldsCommand,
    argv: ['create', 'Company'],
    path: '/v4/custom_fields',
    response: { custom_field: CUSTOM_FIELD },
    created: /Custom field created: 5 - Company \(key: company\)/,
    existed: /Custom field already exists: 5 - Company \(key: company\)/,
  },
  {
    name: 'tags add',
    factory: tagsCommand,
    argv: ['add', '8', '41'],
    path: '/v4/tags/8/subscribers/41',
    response: { subscriber: SUBSCRIBER },
    created: /Subscriber 41 tagged with tag 8\./,
    existed: /Subscriber 41 already has tag 8\./,
  },
  {
    name: 'tags add-by-email',
    factory: tagsCommand,
    argv: ['add-by-email', '8', 'jane@example.com'],
    path: '/v4/tags/8/subscribers',
    response: { subscriber: SUBSCRIBER },
    created: /Subscriber jane@example\.com tagged with tag 8\./,
    existed: /Subscriber jane@example\.com already has tag 8\./,
  },
  {
    name: 'forms add',
    factory: formsCommand,
    argv: ['add', '3', '41'],
    path: '/v4/forms/3/subscribers/41',
    response: { subscriber: SUBSCRIBER },
    created: /Subscriber 41 added to form 3\./,
    existed: /Subscriber 41 was already added to form 3\./,
  },
  {
    name: 'forms add-by-email',
    factory: formsCommand,
    argv: ['add-by-email', '3', 'jane@example.com'],
    path: '/v4/forms/3/subscribers',
    response: { subscriber: SUBSCRIBER },
    created: /Subscriber jane@example\.com added to form 3\./,
    existed: /Subscriber jane@example\.com was already added to form 3\./,
  },
  {
    name: 'sequences add',
    factory: sequencesCommand,
    argv: ['add', '7', '41'],
    path: '/v4/sequences/7/subscribers/41',
    response: { subscriber: SUBSCRIBER },
    created: /Subscriber 41 added to sequence 7\./,
    existed: /Subscriber 41 is already in sequence 7\./,
  },
  {
    name: 'sequences add-by-email',
    factory: sequencesCommand,
    argv: ['add-by-email', '7', 'jane@example.com'],
    path: '/v4/sequences/7/subscribers',
    response: { subscriber: SUBSCRIBER },
    created: /Subscriber jane@example\.com added to sequence 7\./,
    existed: /Subscriber jane@example\.com is already in sequence 7\./,
  },
];

for (const c of CASES) {
  describe(c.name, () => {
    test('POSTs to the endpoint', async () => {
      const res = await runCommand(c.factory, c.argv, { responses: { __status: 201, ...c.response } });
      const call = onlyCall(res);
      assert.equal(call.method, 'POST');
      assert.equal(call.path, c.path);
    });

    test('says it was done on a 201', async () => {
      const res = await runCommand(c.factory, c.argv, { responses: { __status: 201, ...c.response } });
      assert.match(res.out, c.created);
      assert.doesNotMatch(res.out, /already/);
      assert.equal(res.exitCode, undefined);
    });

    test('says it was already done on a 200', async () => {
      const res = await runCommand(c.factory, c.argv, { responses: { __status: 200, ...c.response } });
      assert.match(res.out, c.existed);
      assert.equal(res.exitCode, undefined);
    });
  });
}
