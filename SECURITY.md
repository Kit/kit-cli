# Security policy

## Reporting a vulnerability

If you find a security vulnerability in Kit CLI, report it privately through
any of these:

- [GitHub private vulnerability reporting](https://github.com/Kit/kit-cli/security/advisories/new)
- Email: [security@kit.com](mailto:security@kit.com)

Please don't report security issues in public GitHub issues, pull requests or
discussions. We'll acknowledge every report we receive.

Found a vulnerability in Kit itself, such as the Kit API or the Kit app, while
using the CLI? Report it through
[Kit's vulnerability report form](https://kit.com/report-vulnerability).

## What to include

1. A description of the vulnerability and who it affects.
2. Steps to reproduce it, with your Kit CLI version (`kit --version`), operating
   system and Node.js version.
3. A proof of concept, if you have one.
4. A suggested fix, if you have one.

Don't include real API keys, OAuth tokens or subscriber data in a report.

## Supported versions

Security fixes go into the latest release. Run `kit upgrade` to get it.

A copy installed before the first release can't upgrade itself. Run this once to
move it onto releases:

```
npm install -g "github:Kit/kit-cli#stable"
```

## What happens next

1. We will acknowledge your report.
2. We investigate and confirm the vulnerability.
3. We fix it and publish a new release.
4. We disclose it publicly after users have had time to upgrade.
