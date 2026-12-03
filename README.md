# kit-cli

A fully featured CLI for the [Kit](https://kit.com) (ConvertKit) email marketing API (V4). Includes a [Claude Code](https://claude.ai/claude-code) skill for AI-assisted account management.

## Install

> **Releases are on GitHub.** Each one has a version tag and a
> [GitHub Release](https://github.com/Kit/kit-cli/releases). The package isn't on
> npm. Until 1.0.0, commands and flags may still change. See
> [`docs/RELEASING.md`](docs/RELEASING.md).

Requires Node.js 22+. Every method installs the same `kit` command.

### From GitHub

```
npm install -g "github:Kit/kit-cli#stable"
```

This installs the newest release, because the `stable` branch always points at
it. Keep the quotes. Some zsh setups treat `#` as a pattern and fail without
them.

`kit upgrade` keeps it current. It reads the version on `stable` and runs the same
install command when a newer release exists.

To remove it, run `npm uninstall -g @kit/cli`. npm names the install after the
package, not the GitHub repository. With any other name, npm prints "up to date"
and removes nothing. See [Uninstall](#uninstall) to remove your credentials too.

To install one exact release, name its tag:

```
npm install -g "github:Kit/kit-cli#v0.1.0"
```

Without `#stable`, npm installs `main`, which holds changes that are not in a
release yet. The [Releases page](https://github.com/Kit/kit-cli/releases) lists
each release and its changes.

### From a clone, for development

```
git clone https://github.com/Kit/kit-cli
cd kit-cli
npm install
npm link
```

`npm link` points the global `kit` at your working tree, so edits take effect
with no reinstall. When a newer release exists, `kit upgrade` tells you to run
`git pull && npm install` and doesn't install over your checkout.

Run `npm unlink -g @kit/cli` to undo it.

### Verifying what you installed

A GitHub install has no attestation, because npm builds it from the git tree on
your machine. Each GitHub Release also attaches the packed tarball, with an
attestation that ties it to the release workflow and the tagged commit. To use
it, download the tarball and verify it:

```
gh release download v0.1.0 --repo Kit/kit-cli --pattern '*.tgz'
gh attestation verify kit-cli-0.1.0.tgz --repo Kit/kit-cli
```

Then install that file:

```
npm install -g ./kit-cli-0.1.0.tgz
```

Before each release, CI checks that the tarball matches the source tree at the
tagged commit, byte for byte. See [`docs/RELEASING.md`](docs/RELEASING.md).

### Uninstall

`npm uninstall -g @kit/cli` removes the `kit` command. It keeps your config
file and your saved credentials. `kit logout` doesn't remove them all either,
because it clears OAuth tokens and keeps an API key.

To remove everything:

1. Run `kit config show` and note the path on its `configPath` line.
2. Run `npm uninstall -g @kit/cli`.
3. Delete the directory that holds that config file.
4. On macOS, delete the Keychain item:

   ```
   security delete-generic-password -s kit-cli
   ```

   Each profile you used with `KIT_CONFIG_DIR` has its own item. Run the
   command again until it says it can't find the item.

## Authentication

### OAuth (recommended)

```
kit login
```

`kit login` opens your browser so you can approve access to your Kit account.
It logs in through the Kit CLI app, so there's nothing to register or configure
first. The browser opens the app's install page in Kit's App Store, which
starts the login on the CLI's local server at `http://127.0.0.1:9876`. After
you approve, Kit sends the browser to `https://app.kit.com/oauth/cli/callback`,
which hands the login back to the CLI on `http://127.0.0.1:9876/callback`. The
CLI saves its tokens, then sends the browser back to the install page so the
Kit CLI shows up as an installed app on your account. Port 9876 needs to be
free while you log in.

Tokens are stored locally and refreshed automatically. Run `kit logout` to clear them.

#### Using your own OAuth app

To log in through an app you registered in
[Kit Developer Settings](https://app.kit.com/account_settings/developer_settings),
give the CLI its client ID:

```
kit login --client-id <id>
# or, saved for later logins:
kit config set-client-id <id>
# or, for one shell:
export KIT_CLIENT_ID=<id>
```

Token refreshes use the same client ID. `--client-id` and `kit config set-client-id`
save it. If you use `KIT_CLIENT_ID`, keep it set for later commands too.

With your own app, `kit login` opens Kit's authorize page directly rather than
an install page, and the login doesn't appear as an installed app.

Register `https://app.kit.com/oauth/cli/callback` as the app's redirect URI.
Kit hosts that page, and it forwards the browser to the CLI on
`http://127.0.0.1:9876/callback`, so there's nothing for you to host. If your app
uses a different redirect URI, point the CLI at it:

```
kit config set-redirect-uri <uri>
# or: export KIT_REDIRECT_URI=<uri>
```

To go back to the Kit CLI app, clear both saved values and unset the env vars,
then log in again:

```
kit config set-client-id ""
kit config set-redirect-uri ""
kit login
```

### API key

```
kit config set-api-key <key>
# or: export KIT_API_KEY=<key>
```

When both are present, OAuth takes priority.

### Separate profiles

`KIT_CONFIG_DIR` moves the config file. Point it at one directory per Kit account
to keep credentials apart:

```
KIT_CONFIG_DIR=~/.kit/work kit login
KIT_CONFIG_DIR=~/.kit/personal kit login
```

### Targeting a different environment

By default the CLI talks to production (`https://api.kit.com/v4`). To point it at a different environment (e.g. a staging or test instance), override the API base URL:

```
kit config set-base-url https://api.example.com/v4
# or, per-invocation without changing stored config:
export KIT_API_BASE=https://api.example.com/v4
```

OAuth authorize/token endpoints derive from this base, so logging in targets the same environment. OAuth apps and credentials are environment-specific, and the Kit CLI app only exists in production. For any other environment, `kit login` stops with an error until you give it that environment's client ID with `--client-id`, `KIT_CLIENT_ID` or `kit config set-client-id` (see [Using your own OAuth app](#using-your-own-oauth-app)).

### Where credentials are stored

Your credentials are the OAuth tokens from `kit login` and the API key from
`kit config set-api-key`. Where they're kept depends on your platform.

**macOS:** in your login Keychain (service `kit-cli`), not in the config
file — real encryption at rest, not just file permissions. The first access
may show a one-time Keychain permission prompt; choose "Always Allow" to
avoid seeing it again.

**Windows and Linux (beta):** in the config file, unencrypted. Kit CLI
doesn't use the Windows Credential Manager or the Linux Secret Service yet.
On Linux the file has `0600` (owner-only) permissions. On Windows it gets
your user profile's permissions. Anyone who can read the file can use your
Kit account, so keep it private.

- When `kit login` or `kit config set-api-key` saves a credential where none
  was stored, the CLI prints a note saying so. Token refreshes don't.
- For CI and other automation, set `KIT_API_KEY` in the environment instead
  of saving a key. The CLI never writes that variable to disk.

On macOS, if the Keychain is ever unavailable (locked, denied, or a
restricted environment), credentials fall back to the config file with
`0600` (owner-only) permissions. A fallback prints a one-line warning so
you know it happened.

That fallback reads whatever plaintext value is already in the config file,
which is blank once a credential has migrated into the Keychain. So if the
Keychain becomes unavailable in a *later* process — a locked login keychain
over SSH, a cron/launchd job, "Always Allow" revoked — after an *earlier*
process already migrated your credentials, you may see "Not authenticated"
even though the credential is still intact in the Keychain. Re-running
`kit login` (or `kit config set-api-key`) resolves it; nothing is lost.

Force file storage on any platform, including macOS, with:

```
export KIT_CREDENTIAL_STORE=file
```

Run `kit config show` to see which backend is actually in use. Its
`credentialStore` line reports `macOS Keychain`, `file (plaintext, beta)` on
Windows and Linux, or `file (plaintext)` on a Mac using the file.

Existing plaintext credentials from before this feature migrate into the
Keychain automatically the next time they're read; nothing to do manually.

## Shell completion

```
eval "$(kit completion bash)"   # add to ~/.bashrc
eval "$(kit completion zsh)"    # add to ~/.zshrc, after compinit
kit completion fish | source    # add to ~/.config/fish/config.fish
```

Completions cover command and subcommand names, plus flags — not argument values like subscriber IDs.

## Commands

`kit --help` lists the commands in four groups. The sections below follow the same order.

```
Setup:        init, login, logout, account, config, setup-skill, completion
Resources:    apps, broadcasts, custom-fields, email-templates, forms,
              kit-fields, posts, purchases, segments, sequences, snippets,
              subscribers, tags, webhooks
Advanced:     api, bulk
Maintenance:  doctor, upgrade, help
```

### Confirming destructive and bulk commands

Commands that delete, unsubscribe, replace, act in bulk, or schedule a
broadcast ask before they change anything:

```
$ kit broadcasts delete 12
Delete broadcast 12? This cannot be undone. [y/N]
```

Only `y` or `yes` goes ahead. Anything else cancels, exits 1, and sends nothing.
The prompt is written to stderr, so `--format json` output on stdout stays clean.

Pass `--force` to skip the prompt. Without a terminal to ask, as in a pipe, a
script, CI, or an AI agent's shell, these commands refuse to run and exit 1
unless `--force` is passed. They never go ahead silently.

These commands ask:

```
account set-colors
api <method> <path>               every method except GET
broadcasts create                 only with --send-at
broadcasts delete
broadcasts update                 only with --send-at
bulk ...                          every bulk command
custom-fields delete
sequences delete
sequences emails delete
subscribers unsubscribe
subscribers location delete
tags delete
tags remove
tags remove-by-email
webhooks delete
webhooks revoke-previous-secret
```

### Setup

```
kit init                      Set up authentication interactively
kit login                     Authenticate via OAuth (PKCE)
kit logout                    Clear stored OAuth tokens
kit config show               Show all config and auth status
kit setup-skill               Install the Claude Code /kit-cli skill
kit completion <shell>        Print a completion script (bash, zsh, fish)
```

`kit init` prompts for the authentication choices that the Authentication section
above describes. See Shell completion above and Claude Code Skill below for the
last two commands.

#### account

```
account                       View account info
account colors
account set-colors <hex...>   Replace brand colors (up to 10). Asks first, --force skips
account creator-profile
account email-stats
account growth-stats [options]
```

### Resources

#### apps

```
list [options]                --category, --query, --include-total-count
get [options] <id>            Includes the install URL
```

`list` shows the Kit App Store apps your account can see, plus any app your
account created. `--category` takes one or more categories, comma-separated,
such as `e_commerce,scheduling`. `--query` searches the App Store and ranks
results by relevance.

To get the next or previous page, pass the same `--query` and `--category`
with `--after` or `--before`. A cursor doesn't remember them. If you change
them between pages, the API skips or repeats apps without an error.

To install an app, open the Install URL from `get` in a browser. The API has no
install call, so the CLI has no install command. The Install URL is empty when
your account can't install the app. The app installs into the Kit account that
is signed in to that browser, which may not be the account the CLI uses.

#### broadcasts

```
list [options]
get [options] <id>
create [options]              Asks first with --send-at
update [options] <id>         Asks first with --send-at
delete [--force] <id>         Asks first
stats [options] [id]          One broadcast, or every broadcast with no ID
clicks [options] <id>         Link click stats
```

`list` and `stats` filter on `--status <draft|scheduled|sending|completed|aborted>`,
`--sent-after`, and `--sent-before`.

`update --email-template-id` without `--content` fails with a 409 when switching
templates would discard the broadcast's content or overwrite unsaved edits open in
Kit's editor. Add `--allow-content-loss` to switch anyway.

#### custom-fields

```
list [options]
create <label>
update <id> <label>
delete [--force] <id>         Asks first. Deletes every subscriber's value too
```

#### email-templates

```
list [options]
```

#### forms

```
list [options]
subscribers [options] <formId>
add <formId> <subscriberId>
add-by-email <formId> <email>
```

#### kit-fields

```
list [options]                Name, data type, and allowed values of each Kit Field
```

Kit Fields hold what Subscriber Signals knows about each subscriber, such as job
title, social profiles, and demographics. They need Subscriber Signals on a paid
Pro plan. Other accounts get a 422. `subscribers update-kit-fields` sets a
subscriber's values.

#### posts

```
list [options]                --include-content for post bodies
get [options] <id>
```

#### purchases

```
list [options]
get [options] <id>
create --file <path>          Record a purchase from JSON
```

#### segments

```
list [options]
```

#### sequences

```
list [options]
get [options] <id>
create [options] --name <name>
update [options] <id>
delete [--force] <id>         Asks first
subscribers [options] <sequenceId>
add <sequenceId> <subscriberId>
add-by-email <sequenceId> <email>
emails list [options] <sequenceId>
emails get [options] <sequenceId> <id>
emails create [options] <sequenceId> --subject <s> --delay-value <n> --delay-unit <days|hours>
emails update [options] <sequenceId> <id>
emails delete [--force] <sequenceId> <id>   Asks first
```

`list` and `get` take `--include stats`. `emails list` also takes
`--include-content`.

`emails update --email-template-id` without `--content` fails with a 409 when
switching templates would discard the email's content. Add
`--allow-content-loss` to switch anyway.

#### snippets

```
list [options]                --snippet-type <inline|block>, --archived
get [options] <id>
create [options] <name> --type <inline|block>
update [options] <id>         --name, --content, --html, --archive, --restore
```

An inline snippet holds Liquid text, passed with `--content`. A block snippet
holds HTML, passed with `--html`.

#### subscribers

```
list [options]
get [options] <id>
filter [options]              Filter by engagement, sign-up date, state, tags
create [options] <email>
update [options] <id>
update-kit-fields [options] <id>  Set Kit Field values with --fields <json>
unsubscribe [--force] <id>      Asks first
tags [options] <id>
stats [options] <id>
location pin [options] <id>     Pin an explicit location
location update [options] <id>  Replace a pinned location
location delete [--force] <id>  Remove a pinned location. Asks first
```

Kit infers a subscriber's location from open events. `location pin` overrides that
with an explicit one. Both `pin` and `update` require `--city`,
`--state-province`, `--country-code`, `--latitude`, `--longitude`, and
`--time-zone`, because the API replaces the whole location rather than merging.

`list` returns slim responses by default, dropping the `fields` object (custom
field values). Pass `--no-slim` when you need it. The same default applies to
`broadcasts list`, `tags subscribers`, and `forms subscribers`. Those four are
the V4 endpoints that accept `slim`. Slim mode skips the joins behind those
fields, so it is faster as well as smaller.

`filter` reads its conditions from `--json <json>` or `--file <path>`, as either a
bare conditions array or a full body with an `all` key:

```
kit subscribers filter --json '[{"type":"subscriber_state","states":["active"]}]'
kit subscribers filter --file conditions.json --include tags,stats --stats-start 2026-05-01
```

`create` and `update` print a warning on stderr when the API ignores a custom
field key. Keys are the field's `key`, not its label, so `last_name` rather than
`Last Name`.

`update-kit-fields` takes a JSON object keyed by the names that
`kit kit-fields list` shows. Values keep their JSON types. `null` removes a
value set through this command and leaves values from other sources in place.
The API checks each value against the field's data type and allowed values:

```
kit subscribers update-kit-fields 41 --fields '{"age":34,"gender":"female"}'
```

#### tags

```
list [options]
create <name>
update <id> <name>            Rename a tag
delete [--force] <id>         Asks first. Removes the tag from every subscriber
subscribers [options] <tagId>
add <tagId> <subscriberId>
add-by-email <tagId> <email>
remove [--force] <tagId> <subscriberId>          Asks first
remove-by-email [--force] <tagId> <email>        Asks first
```

`subscribers` filters on `--state`, `--created-after`, `--created-before`,
`--tagged-after`, and `--tagged-before`.

#### webhooks

One webhook subscribes to many event types and receives signed, automatically
retried deliveries. This is the `/webhook_endpoints` resource, the current
generation of Kit webhooks — recommended for all new integrations. The older
`/webhooks` resource still works on the API but has no CLI command here.

```
list [options]                 --status <active|disabled>
get [options] <id>
create [options] <url> <events>   events is comma-separated, e.g. subscriber.created,custom_field.created
update [options] <id>          --name, --url, --description, --status, --events
delete [--force] <id>          Asks first
rotate-secret [options] <id>   --force
revoke-previous-secret [options] <id>   Asks first, --force skips
deliveries list [options] <webhookId>   --status <pending|delivered|failed|retrying>, --event-type
deliveries get [options] <webhookId> <deliveryId>   --include-payload
```

`create` and `rotate-secret` are the only two responses that ever include the
signing `secret` in plaintext — store it right away. `update --events`
replaces the webhook's entire subscription list, not just the additions.

`deliveries list` shows a webhook's delivery log, newest first. Kit keeps
delivery history for 30 days. `deliveries get` shows one delivery and every
attempt to send it: when it ran, the HTTP status code, how long it took, and
the start of the response body (or the connection error). `--format json`
returns each full response body. `--include-payload` adds the events that
were sent.

`rotate-secret` does not ask. Its `--force` tells the API to rotate even while a
previous rotation's overlap window is open, which expires the older secret
immediately.

### Advanced

#### api

```
api <method> <path>           Send a raw request to the Kit API
  --data <json>               JSON request body (ignored for GET)
  --query <pairs>             &-separated key=value query parameters
  --force                     skip the confirmation prompt
```

`kit api` is the escape hatch for endpoints without a dedicated command. The
method is one of GET, POST, PUT, PATCH, or DELETE. The path is the part after
`/v4`, such as `/subscribers` or `/tags/123`. It can reach any endpoint, so every
method except GET asks for confirmation first.

```
kit api GET /subscribers --query per_page=10
kit api POST /tags --data '{"name":"VIP"}'
```

#### bulk (requires OAuth)

All bulk commands take `--file <path>` (JSON array) and optional `--callback-url <url>`. Batches of ≤100 are processed synchronously (results returned immediately); larger batches are queued asynchronously and POSTed to the callback URL when complete.

Every bulk command reads the file, says how many items it holds, and asks before
it sends them. Pass `--force` to skip the prompt.

```
bulk subscribers create --file <path>           [{email_address, first_name?, state?}, ...]
bulk tags create        --file <path>           [{name}, ...]
bulk tags delete        --file <path>           [{id}, ...]
bulk tags add           --file <path>           [{tag_id, subscriber_id}, ...]
bulk tags remove        --file <path>           [{tag_id, subscriber_id}, ...]
bulk forms add          --file <path>           [{form_id, subscriber_id, referrer?}, ...]
bulk custom-fields create       --file <path>   [{label}, ...]
bulk custom-fields update-values --file <path>  [{subscriber_id, subscriber_custom_field_id, value}, ...]
```

### Maintenance

#### doctor

```
doctor                        Check the CLI's setup and API connectivity
```

`kit doctor` checks the Node version, config, authentication, and API
connectivity. It exits with status 1 when a check fails.

#### upgrade

```
upgrade                       Upgrade to the newest published version
upgrade --check               Report the newest version, install nothing
upgrade --dry-run             Show the command that would run
```

`kit upgrade` detects how the CLI was installed and delegates to that package
manager. It never downloads or unpacks a release itself. Until the package is on
npm, it installs the newest release from the `stable` branch on GitHub.

The CLI also prints a one-line notice on stderr when a newer version exists. If
you run the CLI from a git checkout, the notice tells you to run
`git pull && npm install` instead of `kit upgrade`.

Once the package is on npm, the maintainers can deprecate a version there, for
example after a security fix. If your version is deprecated, the CLI prints a
louder warning instead. The warning shows the deprecation message and the
command to upgrade. It appears even when no newer version is cached.

Both notices read cached data, so they never delay a command. A background
request refreshes the cache at most once a day. It reads `package.json` on the
`stable` branch from GitHub. Once the package is on npm, it asks the npm registry
instead. Turn the check off with
`kit config set-update-check false`, or with `KIT_NO_UPDATE_CHECK=1`. It stays off
whenever `CI` is set.

### Global list options

```
-f, --format <table|json>   output format (default: table)
--per-page <n>              results per page, max 1000 (default: 50)
--after <cursor>            next page cursor
--before <cursor>           previous page cursor
```

When there's another page, a list command prints a `Pagination:` line with the
`--after` or `--before` cursor to use. With `--format json`, that line goes to
stderr, so stdout stays one JSON document you can pipe to `jq`.

Run `kit <command> --help` for full flag details on any command.

## Rate limits and retries

Kit limits how many API requests each credential can send. An API key gets 120
requests per minute. An OAuth token gets 600. See Kit's [rate limit
docs](https://developers.kit.com/api-reference/rate-limits).

kit retries a failed request on its own:

- A rate-limited request (HTTP 429) retries for every command.
- A server error (HTTP 5xx) or a dropped connection retries only for `GET`,
  `PUT`, and `DELETE` requests. kit never resends a `POST` or `PATCH` after
  these errors, because the first request may have already worked.
- Other errors, such as a 404 or a validation error, don't retry.

Each wait is about twice as long as the one before, with some randomness, and
never longer than 60 seconds. If the API sends a `Retry-After` header, kit
waits that long instead. kit gives up after 5 attempts and shows the last
error. Each retry prints a line on stderr, so stdout and `--format json` output
stay clean:

```
Rate limited, retrying in 3.2s (attempt 2 of 5)
```

Set `KIT_MAX_RETRIES` to change the number of retries. `KIT_MAX_RETRIES=0`
turns retries off.

```
KIT_MAX_RETRIES=0 kit subscribers list
```

## API coverage

[`spec/coverage.js`](spec/coverage.js) maps every operation in the stored API spec
to the command that reaches it. A test holds the map to the spec and to the
command tree, so the map can never miss an endpoint, name one the spec dropped,
or name a command that no longer exists.

Operations with no command yet are in the `PENDING` list in that file. A daily
workflow opens one issue, labelled `api-spec-change`, for each of them and for
each new field or parameter on an endpoint that has a command. When the spec
changes, the workflow's pull request adds each new endpoint to `PENDING` itself,
and the issue is where it gets triaged. If the spec drops an endpoint that a
command reaches, the suite fails until someone decides what happens to that
command.

## Claude Code Skill

```
kit setup-skill
```

Installs the `/kit-cli` skill to `~/.claude/skills/kit-cli/`. Then in Claude Code:

```
/kit-cli list my subscribers
/kit-cli create a broadcast about our new product launch
/kit-cli tag subscriber jane@example.com with "vip"
```

## Telemetry

Usage data and error reports are off unless you opt in. The first time you
run a command in an interactive terminal, kit asks whether to share them, and
the default answer is no. kit never asks in CI, or when its input or output
isn't a terminal, and sends nothing there unless you've already opted in.

If you opt in, kit sends one `CLI Command Run` event each time a command
finishes. The event's `command` property says which command ran, such as
`tags list`, and the event also carries whether it succeeded and basic
environment info like CLI/Node version and OS, tied to a random install ID.
Shell tab completion sends no event. On a crash, kit also sends an error
report. kit never sends the arguments, flags, request/response bodies, or
output of a command, which routinely carry subscriber emails and content.

Change your answer any time:

```
kit config set-telemetry true    # opt in
kit config set-telemetry false   # opt out
```

Turn it off for a single invocation, even after opting in:

```
kit --no-telemetry <command>
# or
export KIT_NO_TELEMETRY=1
```

kit also respects the `DO_NOT_TRACK` convention some other CLIs use.

[TELEMETRY.md](TELEMETRY.md) lists exactly what kit sends, which services
receive it, and how Kit uses it.

## Security

To report a vulnerability, see [SECURITY.md](SECURITY.md). Please don't open a
public issue for it.

- On macOS, the API key and OAuth tokens live in your login Keychain. On
  Windows and Linux they live unencrypted in the config file while that
  storage is in beta. See [Where credentials are stored](#where-credentials-are-stored).
- The config file is stored with `600` permissions (owner-only) on macOS and
  Linux.
- OAuth tokens auto-refresh 5 minutes before expiry. Run `kit logout` to clear.
- The OAuth callback server listens on `127.0.0.1` only. It accepts a code only
  when the callback carries the `state` value that this login sent.
- All IDs are validated before URL interpolation to prevent path traversal.
- Auto-pagination is capped at 100 pages.
- Releases come only from a tagged commit, and only after a manual approval.
- CI proves the release tarball equals the source before every release. Once the
  package is on npm, it also carries npm provenance. See
  [`docs/RELEASING.md`](docs/RELEASING.md).
- `kit upgrade` delegates to your package manager. It never fetches and executes
  code on its own.

## Support

Need help? Contact [Kit Support](https://kit.com/support). They help with the
CLI itself, such as a problem installing it, logging in with `kit login` or
running a command, as well as your Kit account, your subscribers and the data in
them. You don't need a GitHub account.

If you use GitHub, you can also [open an
issue](https://github.com/Kit/kit-cli/issues/new/choose) to report a bug in the
CLI or suggest a new command. Issues are public, so don't paste API keys, OAuth
tokens or subscriber email addresses into them. Support through GitHub issues is
best-effort, with no SLA.

Found a security vulnerability? Don't open an issue. Report it privately, as
[SECURITY.md](SECURITY.md) describes.

Want to contribute a fix? See [CONTRIBUTING.md](CONTRIBUTING.md).

## Using with AI agents

> **Warning:** An AI agent that runs `kit` commands, such as through the Claude
> Code skill, acts with your credentials.
>
> - Actions an agent takes with your API key or OAuth login are your actions.
> - Deletions can be permanent.
> - If your agent sends subscriber data to a third-party AI provider, you are
>   responsible for the privacy obligations that apply to that data.

## License

This software is licensed under the [MIT License](LICENSE). Your use of the Kit
API and Kit services through this tool is governed by Kit's [Terms of
Service](https://kit.com/terms) and [Privacy Policy](https://kit.com/privacy).

The MIT license covers the code, not the Kit or ConvertKit names or logos.
