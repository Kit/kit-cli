import { Command } from 'commander';
import {
  get,
  post,
  put,
  del,
  validatePathSegment,
  validateNumericId,
  validateEnum,
  parseIdList,
} from '../client.js';
import {
  formatOutput,
  printDetail,
  printSuccess,
  printPagination,
  addFormatOption,
  addPaginationOptions,
  addSlimOption,
  withErrorHandler,
} from '../output.js';
import { addForceOption, confirmOrExit } from '../confirm.js';

const BROADCAST_STATUSES = ['draft', 'scheduled', 'sending', 'completed', 'aborted'];

const SCHEDULE_FORCE_DESCRIPTION =
  'skip the confirmation prompt for --send-at (required with --send-at outside an interactive terminal)';

/** The API sends to every subscriber when a broadcast has no subscriber filter. */
function describeAudience(subscriberFilter) {
  if (!subscriberFilter) return 'all subscribers';
  const [{ type, ids }] = subscriberFilter;
  const noun = type === 'tag' ? 'with tag' : 'in segment';
  return `subscribers ${noun}${ids.length === 1 ? '' : 's'} ${ids.join(', ')}`;
}

const BROADCAST_COLUMNS = [
  { header: 'ID', accessor: (d) => d.id },
  { header: 'Subject', accessor: (d) => d.subject },
  { header: 'Description', accessor: (d) => truncate(d.description, 30) },
  { header: 'Status', accessor: (d) => d.status || (d.send_at ? 'scheduled' : 'draft') },
  { header: 'Send At', accessor: (d) => d.send_at?.slice(0, 16) },
  { header: 'Created', accessor: (d) => d.created_at?.slice(0, 10) },
];

const DETAIL_FIELDS = [
  { label: 'ID', accessor: (d) => d.id },
  { label: 'Subject', accessor: (d) => d.subject },
  { label: 'Description', accessor: (d) => d.description },
  { label: 'Content', accessor: (d) => truncate(d.content, 200) },
  { label: 'Public', accessor: (d) => d.public },
  { label: 'Status', accessor: (d) => d.status || (d.send_at ? 'scheduled' : d.published_at ? 'sent' : 'draft') },
  { label: 'Send At', accessor: (d) => d.send_at },
  { label: 'Thumbnail URL', accessor: (d) => d.thumbnail_url },
  { label: 'Email Template', accessor: (d) => d.email_template?.name || d.email_template_id },
  { label: 'Created At', accessor: (d) => d.created_at },
];

// Mirrors the stats object the API documents for a single broadcast. The
// accessors read through `stats` so the response shape stays intact under
// --format json.
const STATS_FIELDS = [
  { label: 'ID', accessor: (d) => d.id },
  { label: 'Recipients', accessor: (d) => d.stats?.recipients },
  { label: 'Opens', accessor: (d) => d.stats?.emails_opened },
  { label: 'Open Rate', accessor: (d) => d.stats?.open_rate },
  { label: 'Total Clicks', accessor: (d) => d.stats?.total_clicks },
  { label: 'Click Rate', accessor: (d) => d.stats?.click_rate },
  { label: 'Unsubscribes', accessor: (d) => d.stats?.unsubscribes },
  { label: 'Unsubscribe Rate', accessor: (d) => d.stats?.unsubscribe_rate },
  { label: 'Status', accessor: (d) => d.stats?.status },
  { label: 'Progress', accessor: (d) => d.stats?.progress },
  { label: 'Open Tracking', accessor: (d) => negate(d.stats?.open_tracking_disabled) },
  { label: 'Click Tracking', accessor: (d) => negate(d.stats?.click_tracking_disabled) },
];

/** Reports tracking as enabled or disabled, leaving an absent value absent. */
function negate(value) {
  return value === undefined || value === null ? value : !value;
}

const STATS_COLUMNS = [
  { header: 'ID', accessor: (d) => d.id },
  { header: 'Subject', accessor: (d) => truncate(d.subject, 30) },
  { header: 'Status', accessor: (d) => d.stats?.status },
  { header: 'Recipients', accessor: (d) => d.stats?.recipients },
  { header: 'Opens', accessor: (d) => d.stats?.emails_opened },
  { header: 'Open Rate', accessor: (d) => d.stats?.open_rate },
  { header: 'Clicks', accessor: (d) => d.stats?.total_clicks },
  { header: 'Click Rate', accessor: (d) => d.stats?.click_rate },
  { header: 'Unsubs', accessor: (d) => d.stats?.unsubscribes },
];

const CLICK_COLUMNS = [
  { header: 'URL', accessor: (d) => d.url },
  { header: 'Unique Clicks', accessor: (d) => d.unique_clicks },
  { header: 'Click To Delivery', accessor: (d) => d.click_to_delivery_rate },
  { header: 'Click To Open', accessor: (d) => d.click_to_open_rate },
];

function truncate(str, len) {
  if (!str) return null;
  return str.length > len ? str.slice(0, len) + '...' : str;
}

export function broadcastsCommand() {
  const cmd = new Command('broadcasts').description('Manage broadcasts');

  // List broadcasts
  const list = cmd.command('list').description('List broadcasts');
  addFormatOption(list);
  addPaginationOptions(list);
  addSlimOption(list, 'content, public_url, email_address, email_template and subscriber_filter');
  list
    .option('-s, --status <status>', `filter by status (${BROADCAST_STATUSES.join(', ')})`)
    .option('--sent-after <date>', 'only broadcasts sent after this date (yyyy-mm-dd)')
    .option('--sent-before <date>', 'only broadcasts sent before this date (yyyy-mm-dd)')
    .action(
      withErrorHandler(async (opts) => {
        if (opts.status) validateEnum(opts.status, BROADCAST_STATUSES, 'status');
        const query = {
          per_page: opts.perPage,
          after: opts.after,
          before: opts.before,
          status: opts.status,
          sent_after: opts.sentAfter,
          sent_before: opts.sentBefore,
          slim: opts.slim ? 'true' : undefined,
        };
        const res = await get('/broadcasts', query);
        formatOutput(res.broadcasts, BROADCAST_COLUMNS, opts);
        printPagination(res.pagination, opts);
      })
    );

  // Get broadcast
  const show = cmd.command('get <id>').description('Get a broadcast by ID');
  addFormatOption(show);
  show.action(
    withErrorHandler(async (id, opts) => {
      const safeId = validatePathSegment(id, 'broadcast ID');
      const res = await get(`/broadcasts/${safeId}`);
      printDetail(res.broadcast || res, DETAIL_FIELDS, opts);
    })
  );

  // Create broadcast
  const create = cmd
    .command('create')
    .description('Create a new broadcast (draft or scheduled)')
    .requiredOption('--subject <subject>', 'email subject line')
    .option('--content <content>', 'email content (HTML)')
    .option('--description <desc>', 'internal description')
    .option('--public', 'publish to the web')
    .option('--send-at <datetime>', 'schedule send time (ISO8601)')
    .option('--email-template-id <id>', 'email template ID')
    .option('--segment-ids <ids>', 'comma-separated segment IDs to target')
    .option('--tag-ids <ids>', 'comma-separated tag IDs to target');
  addForceOption(create, SCHEDULE_FORCE_DESCRIPTION).action(
    withErrorHandler(async (opts) => {
      // Both flags set the same audience filter, so one would silently
      // replace the other.
      if (opts.tagIds && opts.segmentIds) {
        console.error('Pass either --tag-ids or --segment-ids, not both.');
        process.exit(1);
      }
      const body = {
        subject: opts.subject,
        content: opts.content,
        description: opts.description,
        public: opts.public || false,
        send_at: opts.sendAt || null,
      };
      if (opts.emailTemplateId) body.email_template_id = validateNumericId(opts.emailTemplateId, 'email template ID');
      if (opts.segmentIds)
        body.subscriber_filter = [{ type: 'segment', ids: parseIdList(opts.segmentIds, 'segment ID') }];
      else if (opts.tagIds)
        body.subscriber_filter = [{ type: 'tag', ids: parseIdList(opts.tagIds, 'tag ID') }];

      if (opts.sendAt) {
        await confirmOrExit(
          {
            action: `schedule this broadcast to send at ${opts.sendAt}`,
            warning: `It will email ${describeAudience(body.subscriber_filter)}.`,
          },
          opts
        );
      }

      const res = await post('/broadcasts', body);
      const bc = res.broadcast || res;
      printSuccess(`Broadcast created: ${bc.id}`, opts);
      printDetail(bc, DETAIL_FIELDS, opts);
    })
  );

  // Update broadcast
  const update = cmd
    .command('update <id>')
    .description('Update a broadcast')
    .option('--subject <subject>', 'email subject line')
    .option('--content <content>', 'email content (HTML)')
    .option('--description <desc>', 'internal description')
    .option('--public', 'publish to the web')
    .option('--no-public', 'save as draft')
    .option('--send-at <datetime>', 'schedule send time (ISO8601)')
    .option('--email-template-id <id>', 'email template ID')
    .option(
      '--allow-content-loss',
      "with --email-template-id and no --content, switch templates even if that discards the broadcast's content or unsaved edits open in Kit's editor"
    );
  addForceOption(update, SCHEDULE_FORCE_DESCRIPTION).action(
    withErrorHandler(async (id, opts) => {
      const safeId = validatePathSegment(id, 'broadcast ID');
      const body = {};
      if (opts.subject) body.subject = opts.subject;
      if (opts.content) body.content = opts.content;
      if (opts.description) body.description = opts.description;
      if (opts.public !== undefined) body.public = opts.public;
      if (opts.sendAt) body.send_at = opts.sendAt;
      if (opts.emailTemplateId) body.email_template_id = validateNumericId(opts.emailTemplateId, 'email template ID');
      if (opts.allowContentLoss) body.allow_content_loss = true;

      if (opts.sendAt) {
        await confirmOrExit(
          {
            action: `schedule broadcast ${id} to send at ${opts.sendAt}`,
            warning: 'It will email its recipients, or all subscribers if it has no tag or segment filter.',
          },
          opts
        );
      }

      const res = await put(`/broadcasts/${safeId}`, body);
      const bc = res.broadcast || res;
      printSuccess(`Broadcast ${id} updated.`, opts);
      printDetail(bc, DETAIL_FIELDS, opts);
    })
  );

  // Delete broadcast
  const remove = cmd.command('delete <id>').description('Delete a draft or scheduled broadcast');
  addForceOption(remove).action(
    withErrorHandler(async (id, opts) => {
      const safeId = validatePathSegment(id, 'broadcast ID');
      await confirmOrExit({ action: `delete broadcast ${id}`, warning: 'This cannot be undone.' }, opts);
      await del(`/broadcasts/${safeId}`);
      printSuccess(`Broadcast ${id} deleted.`);
    })
  );

  // Broadcast stats, for one broadcast or across the account
  const stats = cmd
    .command('stats [id]')
    .description('Get stats for one broadcast, or for every broadcast when no ID is given');
  addFormatOption(stats);
  addPaginationOptions(stats);
  stats
    .option('-s, --status <status>', `filter by status (${BROADCAST_STATUSES.join(', ')})`)
    .option('--sent-after <date>', 'only broadcasts sent after this date (yyyy-mm-dd)')
    .option('--sent-before <date>', 'only broadcasts sent before this date (yyyy-mm-dd)')
    .option('--include-total-count', 'include total_count in the response (slower)')
    .action(
      withErrorHandler(async (id, opts) => {
        if (id !== undefined) {
          const safeId = validatePathSegment(id, 'broadcast ID');
          const res = await get(`/broadcasts/${safeId}/stats`);
          printDetail(res.broadcast || res, STATS_FIELDS, opts);
          return;
        }

        if (opts.status) validateEnum(opts.status, BROADCAST_STATUSES, 'status');
        const query = {
          per_page: opts.perPage,
          after: opts.after,
          before: opts.before,
          status: opts.status,
          sent_after: opts.sentAfter,
          sent_before: opts.sentBefore,
          include_total_count: opts.includeTotalCount ? 'true' : undefined,
        };
        const res = await get('/broadcasts/stats', query);
        formatOutput(res.broadcasts, STATS_COLUMNS, opts);
        printPagination(res.pagination, opts);
      })
    );

  // Link clicks for a broadcast
  const clicks = cmd
    .command('clicks <id>')
    .description('Get link click stats for a broadcast');
  addFormatOption(clicks);
  clicks.action(
    withErrorHandler(async (id, opts) => {
      const safeId = validatePathSegment(id, 'broadcast ID');
      const res = await get(`/broadcasts/${safeId}/clicks`);
      const data = res.broadcast || res;
      formatOutput(data.clicks, CLICK_COLUMNS, opts);
      printPagination(res.pagination, opts);
    })
  );

  return cmd;
}
