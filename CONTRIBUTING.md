# Contributing to Kit CLI

Thanks for helping improve Kit CLI. Bug fixes, docs fixes and small improvements
are welcome as pull requests. For anything bigger, such as a new command or a
change to how an existing one behaves, open an issue first so we can agree on
the approach before you put time into it.

Issues and pull requests are public. Don't paste API keys, OAuth tokens,
subscriber emails or other personal data into them. Report security
vulnerabilities privately instead, as [SECURITY.md](SECURITY.md) describes.

## Licensing of contributions

Kit CLI is released under the [MIT License](LICENSE). By contributing, you agree
that your contribution is licensed under the MIT License too, the same license
the project uses.

## Sign off every commit

Every commit needs a sign-off line certifying the
[Developer Certificate of Origin](https://developercertificate.org/) (DCO). By
adding it, you certify that you wrote the change, or otherwise have the right to
submit it under the project's license.

Add the sign-off with `-s` (or `--signoff`) when you commit:

```
git commit -s -m "Fix the thing"
```

Git adds a line like this to the end of the commit message:

```
Signed-off-by: Your Name <you@example.com>
```

The email has to match the commit's author email. A check on every pull request
blocks commits without a matching sign-off.

Forgot to sign off? Fix the last commit with:

```
git commit --amend --no-edit --signoff
```

Or every commit on your branch with:

```
git rebase --signoff main
```

Then force-push your branch.

## Making a change

Kit CLI needs Node.js 22 or later.

```
npm ci
npm test
```

- Add or update tests for any change in behavior. `npm test` runs the whole
  suite, and `npm run test:file -- scripts/<name>.test.js` runs one file.
- If you add, remove or rename a command, argument or flag, run
  `npm run surface` and commit the updated `spec/cli-surface.json`. Removing or
  renaming one breaks people's scripts, so call it out in the pull request.
- Leave the version in `package.json` alone. Maintainers set it when they cut a
  release, with the Prepare release workflow.
- Kit CLI has no build step, and the published package is the source tree.
  Please keep it that way. [`docs/RELEASING.md`](docs/RELEASING.md) explains why.
- New dependencies need a permissive license such as MIT, ISC, BSD or
  Apache-2.0. `scripts/licenses.test.js` checks the whole dependency tree.

Keep each pull request to one change, and describe what it changes and how you
tested it.
