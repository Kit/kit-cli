# Telemetry

Kit CLI (`kit`) can send Kit two kinds of data: usage events and error
reports. Both are off until you opt in.

This notice supplements [Kit's Privacy Policy](https://kit.com/privacy), which
covers Kit CLI.

## Opting in and out

The first time you run a command in an interactive terminal, kit asks:

```
Share usage data and error reports with Kit? [y/N]
```

The default answer is no. Until you answer yes, kit sends neither usage
events nor error reports. One answer covers both.

kit doesn't ask, and sends nothing unless you've already opted in, when:

- it runs in CI, which kit detects from the `CI` environment variable
- its input or output isn't a terminal, for example in a script or a pipe
- `KIT_NO_TELEMETRY` or `DO_NOT_TRACK` is set, or you pass `--no-telemetry`

To change your answer at any time:

```
kit config set-telemetry true    # opt in
kit config set-telemetry false   # opt out
```

To turn both off for a single run, even after you've opted in, use any of:

```
kit --no-telemetry <command>
KIT_NO_TELEMETRY=1 kit <command>
DO_NOT_TRACK=1 kit <command>
```

`kit config show` and `kit doctor` show whether telemetry is on.

Versions of kit from before telemetry was opt-in turned it on by default. If
you used one of those versions, kit asks you again. If you had turned
telemetry off, it stays off.

## Usage events

After you opt in, kit sends one event each time a command finishes. Every
command sends the same event, `CLI Command Run`, and its `command` field says
which command ran, such as `tags list`. kit sends no event for shell tab
completion, which runs each time you press Tab after setting up
`kit completion`.

Each event carries these fields:

| Field | Example | Description |
| --- | --- | --- |
| `anonymousId` | `d9f789cf-e272-4edd-9766-69f43531c85c` | A random install ID. See [Install ID](#install-id). |
| `command` | `tags list` | The command that ran, without its arguments or flags. |
| `source` | `cli` | Marks the event as coming from Kit CLI. |
| `session_id` | `885f9f5c-8e45-450b-8f8f-0cc502b66d5d` | A random ID for one run of kit. |
| `status` | `success` | `success` or `failure`. |
| `duration_ms` | `48` | How long the command took, in milliseconds. |
| `status_code` | `422` | The HTTP status from the Kit API. Sent only when a command fails because of an API error. |
| `cli_version` | `0.1.0` | The version of kit. |
| `os` | `darwin` | The operating system, such as `darwin`, `linux`, or `win32`. |
| `node_version` | `v22.22.0` | The version of Node.js. |

Segment's Node.js library also adds the time of the event, a random message
ID, the library's name and version, and the Node.js version and runtime.

Usage events never include:

- your Kit account ID, name, or email address
- a command's arguments or flags, such as subscriber email addresses, tag
  names, or IDs
- API requests or responses, or anything that a command prints
- API keys or OAuth tokens

## Error reports

After you opt in, kit sends an error report when a command fails. kit
doesn't report a failure where the Kit API rejected the request with an HTTP
status below 500, such as an invalid ID, a validation error, or an
authentication problem. It does report server errors from the Kit API (HTTP
500 or higher).

Each error report carries:

- the error's type and message, with sensitive values removed as described
  below. For a Kit API server error, the message is only the HTTP status, such
  as `Kit API returned HTTP 503`, and never the API's own error text.
- the stack trace: function names, line and column numbers, and file paths
  inside kit or its dependencies, such as `src/client.js` or
  `node_modules/commander/lib/command.js`. Any other file path is removed.
- the command that ran, without its arguments or flags
- the version of kit, the time, and a random report ID
- an HTTP `User-Agent` header with the version of kit, your operating system
  and CPU architecture, and the version of Node.js

Before kit sends an error report, it removes these from the error's message:

- email addresses
- file paths, and your username on your computer
- API keys, OAuth tokens, passwords, and other credentials
- the values of your command's arguments and flags
- quoted values, which is how kit and Node.js usually show input, such as a
  name or part of an API response
- a URL's query string, and any username or password in the URL
- the values of kit's own environment variables, and of any environment
  variable whose name suggests a secret, such as one containing `KEY`,
  `TOKEN`, or `SECRET`

Error reports never include your Kit account ID, name, or email address,
your computer's name, your environment variables, or the API requests and
responses behind the failure.

## Install ID

kit generates the install ID on your computer the first time it sends an
event, and stores it in kit's config file as `installId`. The ID is random.
It doesn't come from your Kit account, your email address, or your computer.
Every event from the same install carries the same ID.

`kit config show` prints the path of the config file. If you want to ask Kit
about the data tied to your install, include your install ID.

## Where the data goes

| Service | Receives | Purpose |
| --- | --- | --- |
| [Segment](https://segment.com) | Usage events, sent directly by kit | Collects the events and passes them on to Mixpanel and Kit's internal analytics. |
| [Mixpanel](https://mixpanel.com) | Usage events, forwarded by Segment | Product analytics. |
| Kit's internal analytics | Usage events, which Segment may copy into Kit's data warehouse | Product analytics. The copy is limited to the same event fields listed above. |
| [Sentry](https://sentry.io) | Error reports, sent directly by kit | Finding and fixing bugs. Kit configures Sentry not to store IP addresses. |

kit doesn't add your IP address to events or error reports. As with any web
request, each service can see the IP address that a request comes from.

Kit uses this data to understand how people use Kit CLI and to find and fix
bugs. For how Kit handles personal data and how to exercise your privacy
rights, see [Kit's Privacy Policy](https://kit.com/privacy).
