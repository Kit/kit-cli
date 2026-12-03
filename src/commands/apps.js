import { Command } from 'commander';
import chalk from 'chalk';
import { get, validatePathSegment, validateEnum, parseCsvList } from '../client.js';
import {
  formatOutput,
  printDetail,
  printPagination,
  addFormatOption,
  addPaginationOptions,
  withErrorHandler,
} from '../output.js';

// App Store categories, from the `category` parameter of GET /v4/apps.
const CATEGORIES = [
  'advertisements',
  'affiliate_management',
  'ai_connectors',
  'analytics',
  'content',
  'crm',
  'e_commerce',
  'email_verification',
  'events',
  'giveaways',
  'lead_capture',
  'memberships_courses',
  'scheduling',
  'surveys_quizzes',
  'webinar_services',
  'website_platforms',
  'workflows',
];

// App names, summaries and descriptions are written by third-party
// developers, so a terminal escape sequence in them could rewrite the screen.
// Table and detail output replace control characters and Unicode line
// separators with a space. They also remove invisible format characters, such
// as bidi overrides and zero-width spaces, which can reorder or hide text.
// JSON output stays raw.
const FORMAT_CHARS = /\p{Cf}+/gu;

/** One-line developer text: every control character becomes a space. */
function cleanLine(text) {
  if (text === null || text === undefined) return text;
  return String(text)
    .replace(FORMAT_CHARS, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .trim();
}

/** Multi-line developer text: like cleanLine, but tabs and newlines stay. */
function cleanBlock(text) {
  if (text === null || text === undefined) return text;
  return String(text)
    .replace(FORMAT_CHARS, '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .trim();
}

const yesNo = (value) => (value === undefined || value === null ? null : value ? 'yes' : 'no');

const APP_COLUMNS = [
  { header: 'ID', accessor: (d) => d.id },
  { header: 'Name', accessor: (d) => cleanLine(d.name) },
  { header: 'Categories', accessor: (d) => d.categories?.join(', ') },
  { header: 'Pricing', accessor: (d) => d.pricing },
  { header: 'Plan', accessor: (d) => d.plan_availability },
  { header: 'Installable', accessor: (d) => yesNo(d.installable) },
  { header: 'Status', accessor: (d) => d.status },
];

const DETAIL_FIELDS = [
  { label: 'ID', accessor: (d) => d.id },
  { label: 'Name', accessor: (d) => cleanLine(d.name) },
  { label: 'Summary', accessor: (d) => cleanLine(d.summary) },
  { label: 'Status', accessor: (d) => d.status },
  { label: 'Owned', accessor: (d) => d.owned },
  { label: 'Categories', accessor: (d) => d.categories?.join(', ') },
  { label: 'Pricing', accessor: (d) => d.pricing },
  { label: 'Plan Availability', accessor: (d) => d.plan_availability },
  { label: 'Installable', accessor: (d) => d.installable },
  { label: 'Upgrade Required', accessor: (d) => d.upgrade_required },
  { label: 'Access Types', accessor: (d) => d.access_types?.join(', ') },
  { label: 'API Access', accessor: (d) => d.capabilities?.api_access },
  { label: 'Plugins', accessor: (d) => d.capabilities?.plugins?.map((p) => p.label).join(', ') || null },
  { label: 'Published At', accessor: (d) => d.published_at },
  { label: 'App Store URL', accessor: (d) => d.app_store_url },
  { label: 'Install URL', accessor: (d) => d.install_url },
  { label: 'Website URL', accessor: (d) => d.links?.website_url },
  { label: 'Support URL', accessor: (d) => d.links?.support_url },
  { label: 'Knowledge Base URL', accessor: (d) => d.links?.knowledge_base_url },
  { label: 'Privacy Policy URL', accessor: (d) => d.links?.privacy_policy_url },
  { label: 'Icon URL', accessor: (d) => d.icon_url },
  { label: 'Screenshots', accessor: (d) => d.media_links?.join(', ') || null },
  { label: 'Description', accessor: (d) => cleanBlock(d.description) },
];

/** Checks each comma-separated category and joins them back for the query string. */
function parseCategories(value) {
  return parseCsvList(value)
    .map((category) => validateEnum(category, CATEGORIES, 'category'))
    .join(',');
}

export function appsCommand() {
  const cmd = new Command('apps')
    .description('Browse apps in the Kit App Store')
    .addHelpText(
      'after',
      '\nTo install an app, open the Install URL from `kit apps get <id>` in a browser.\n' +
        'It installs into the Kit account signed in to that browser, which may not be\n' +
        'the account the CLI uses. The API has no install call.\n' +
        '\nTo page through `kit apps list`, repeat the same --query and --category with\n' +
        '--after or --before. A cursor does not remember them.\n'
    );

  // List apps
  const list = cmd.command('list').description('List the App Store apps your account can see');
  addFormatOption(list);
  addPaginationOptions(list);
  list
    .option('-c, --category <categories>', `only apps in these comma-separated categories (${CATEGORIES.join(', ')})`)
    .option('-q, --query <text>', 'search names, categories, summaries and descriptions, ranked by relevance')
    .option('--include-total-count', 'include total_count in the response (slower)')
    .action(
      withErrorHandler(async (opts) => {
        const query = {
          per_page: opts.perPage,
          after: opts.after,
          before: opts.before,
          category: opts.category !== undefined ? parseCategories(opts.category) : undefined,
          query: opts.query,
          include_total_count: opts.includeTotalCount ? 'true' : undefined,
        };
        const res = await get('/apps', query);
        formatOutput(res.apps, APP_COLUMNS, opts);
        const total = res.pagination?.total_count;
        if (total !== undefined && opts.format !== 'json') console.log(chalk.dim(`Total: ${total}`));
        printPagination(res.pagination, opts);
      })
    );

  // Get app
  const show = cmd.command('get <id>').description('Get an app by ID, including its install URL');
  addFormatOption(show);
  show.action(
    withErrorHandler(async (id, opts) => {
      const safeId = validatePathSegment(id, 'app ID');
      const res = await get(`/apps/${safeId}`);
      printDetail(res.app || res, DETAIL_FIELDS, opts);
    })
  );

  return cmd;
}
