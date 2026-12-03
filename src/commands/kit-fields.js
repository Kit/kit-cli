import { Command } from 'commander';
import { get } from '../client.js';
import { formatOutput, addFormatOption, withErrorHandler } from '../output.js';

const KIT_FIELD_COLUMNS = [
  { header: 'Name', accessor: (d) => d.name },
  { header: 'Data Type', accessor: (d) => d.data_type },
  { header: 'Options', accessor: (d) => d.available_options?.join(', ') },
];

/**
 * `kit kit-fields ...`
 *
 * Kit Fields hold what Subscriber Signals knows about each subscriber, such as
 * job title, social profiles, and demographics. Kit defines them, so there is
 * nothing to create or rename. `kit subscribers update-kit-fields` writes a
 * subscriber's values.
 *
 * They need Subscriber Signals on a paid Pro plan. Other accounts get a 422,
 * and the API's own message says to upgrade, so the CLI prints it as is.
 */
export function kitFieldsCommand() {
  const cmd = new Command('kit-fields').description('View Kit Fields from Subscriber Signals');

  const list = cmd
    .command('list')
    .description('List the Kit Fields with their data types and allowed values');
  addFormatOption(list);
  list.action(
    withErrorHandler(async (opts) => {
      const res = await get('/kit_fields');
      formatOutput(res.kit_fields, KIT_FIELD_COLUMNS, opts);
    })
  );

  return cmd;
}
