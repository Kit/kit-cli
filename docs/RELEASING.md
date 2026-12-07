# Releasing kit-cli

## The package name

The package name is `@kit/cli`. It is not on npm yet. Until it is, people install
it from GitHub:

```
npm install -g "github:Kit/kit-cli#stable"
```

npm uses the `name` in `package.json` for that install too, so
`npm uninstall -g @kit/cli` removes it.

The installed command is still `kit`, because `bin` names it separately from the
package.

To rename the package, change `name` in `package.json`. `src/package-info.js`
reads it, so the update check and `kit upgrade` follow. If the old name was ever
published, publish it one last time with a deprecation pointing at the new one.
The User-Agent is the one thing that doesn't follow: it stays `kit-cli/<version>`
on purpose (see `src/package-info.js`).

A scoped package needs `publishConfig.access` set to `public`. It is already set.

## How a release works

Three workflows make a release. Each one starts the next.

| Workflow | Starts when | What it does |
|---|---|---|
| Prepare release (`prepare-release.yml`) | A maintainer runs it from the Actions tab | Bumps the version and opens a pull request |
| Tag release (`tag-release.yml`) | A merge to `main` changes the version | Tags the merge commit and starts Release on that tag |
| Release (`release.yml`) | A version tag | Verifies the release, waits for approval, then ships it |

The version bump goes through a pull request because `main` accepts no direct
push. The org ruleset requires a pull request for every change, with no bypass.

Prepare release opens the pull request with the workflow token. GitHub creates
the Tests and DCO runs for a pull request like that, but holds them until
someone with write access approves them: select **Approve workflows to run** in
the pull request's merge box. `dco` is a required check on `main`, so the pull
request can't merge until the runs are approved and pass. A held run that is
never approved ends as failed with no jobs. Release runs the full test suite
again before anything ships.

Tag release starts Release with `workflow_dispatch`. A tag that the workflow
token creates starts no other workflow. GitHub blocks that so workflows can't
trigger each other in a loop. `workflow_dispatch` is the exception.

A merge that touches `package.json` but keeps the version, such as a Dependabot
update, makes Tag release stop without tagging anything.

A version tag that a maintainer pushes by hand also starts Release.

### The Release workflow

Release has three jobs. The first two run on their own. The third waits for a
person.

| Job | Runs | Stops the release when |
|---|---|---|
| `verify` | Node 22, 24 | A test fails |
| `verify-package` | Once | The tagged commit is not on `main`, the version breaks a semver rule, or the tarball does not match the source |
| `release` | After approval | The repacked tarball differs from the verified one |

The `release` job targets the `npm-publish` environment. With a required
reviewer on that environment, a person has to approve every release. A tag on its
own can't ship anything.

After approval, the `release` job does this, in order:

1. It publishes to npm, but only when the release channel is `npm`. See "The
   release channel" below.
2. It packs the tree again and checks that the bytes match the verified tarball.
3. It attests the tarball, but only when the repository is public.
4. It creates the GitHub Release. The notes give the install commands, the
   commit, the tarball checksum and the merged pull requests. The tarball is
   attached.
5. It moves the `stable` branch to the release commit. A prerelease skips this.

Each step skips work that an earlier run of the job already did. If a later step
fails, re-run the job and it picks up where it stopped. The npm publish skips a
version that npm already has. The GitHub Release step uploads the tarball again
to a release that already exists.

The workflow token can't change workflow files. GitHub may refuse to move
`stable` past a commit that changed one, such as a Dependabot update to an
action. The step then fails and prints the `git push` command that moves it by
hand. The first releases will show how often this happens. If it happens on most
releases, move `stable` with a GitHub App token that can write workflows.

### The release channel

`kit.releaseChannel` in `package.json` says where releases come from. It is
`github` now and becomes `npm` once the package is on npm.

| Channel | The update check and `kit upgrade` | The deprecation check | The semver gate | The `release` job |
|---|---|---|---|---|
| `github` | Read `package.json` on `stable` | Asks nothing | Never asks npm | Doesn't publish to npm |
| `npm` | Ask the npm registry | Asks npm | Compares with npm's version | Publishes to npm |

On the `github` channel nothing asks npm about `@kit/cli`. Releases go only to
GitHub, so the CLI reads releases only from GitHub.

Each installed copy reads the channel from its own `package.json`. A change to
the channel reaches users with the release that carries it. Any value other than
`npm` counts as `github`.

### Why GitHub installs use the stable branch

npm can install a branch, a tag or a commit from GitHub. The name of a branch
stays the same while the commit under it moves. So `#stable` always gives the
newest release, and the install command never has to change.

Without a ref, npm installs `main`. That holds changes that are not in a release
yet, and `kit --version` would report a version the code doesn't match. A tag
such as `#v0.1.0` stays on one release for good.

The update check and `kit upgrade` read `package.json` on `stable`. Moving
`stable` is the step that ships a release to GitHub installs, so it runs last.

npm doesn't record which commit a global git install came from. `kit --version`
is the only way a support person can tell which release someone runs. So every
release needs a new version number, and Tag release refuses to reuse one.

npm also accepts `#semver:<range>`, which picks the highest matching tag. It
works, but zsh needs it quoted and it is harder to read.

### Versions before 1.0.0

The project is at `0.0.1`, which was never released. Make the first release
`0.1.0`: run Prepare release with `minor`.

While the major version is 0, treat the command surface as unstable. Expect
breaking changes in minor bumps until `1.0.0`.

Prepare release offers only patch, minor and major. To cut a prerelease such as
`0.2.0-rc.1`, open a pull request that sets the version yourself:

```
npm version 0.2.0-rc.1 --no-git-tag-version
```

Tag release handles the merge like any other. Release marks the GitHub Release
as a prerelease and leaves `stable` where it is, so `kit upgrade` doesn't move
anyone onto it. On npm, a prerelease publishes under the `next` dist-tag.

## One-time setup

### Before the first release

1. Make the repository public. The update check reads `stable` without
   credentials, so it finds nothing while the repository is private.
2. Add a required reviewer to the `npm-publish` environment. Kit's GitHub plan
   doesn't allow required reviewers on a private repository. Until you add one,
   the `release` job runs without an approval.
3. Protect `stable`. Every GitHub install pulls it, and today only the
   signed-commits rule covers it. Add a branch ruleset that blocks deletion and
   force pushes, with a bypass for repository admins:

   ```
   gh api -X POST repos/Kit/kit-cli/rulesets --input - <<'JSON'
   {
     "name": "Protect stable",
     "target": "branch",
     "enforcement": "active",
     "conditions": { "ref_name": { "include": ["refs/heads/stable"], "exclude": [] } },
     "rules": [{ "type": "deletion" }, { "type": "non_fast_forward" }],
     "bypass_actors": [{ "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always" }]
   }
   JSON
   ```

   The release workflow only moves `stable` forward, so the ruleset doesn't
   block it. A writer can still push new commits to `stable`. A rule that blocks
   that would also block the workflow, unless the workflow moves `stable` with a
   GitHub App token that the ruleset exempts.
4. Keep "Allow GitHub Actions to create and approve pull requests" on, under
   Settings > Actions > General. Prepare release needs it to open its pull
   request.
5. Cut `0.1.0` before the public docs give the `#stable` install command. The
   first release creates `stable`. Until then, that command fails.

The `npm-publish` environment already exists, and only `v*` tags can deploy to
it. It keeps its npm name because the npm trusted publishing setup names it.

### To publish to npm

Do this when we're ready to publish the package on npm.

1. Create an npm granular access token with read and write access to the `@kit`
   scope.
2. Store the token in the `npm-publish` environment as the `NPM_TOKEN` secret.
   npm allows trusted publishing only for a package that already exists, so
   the first publish needs the token.
3. Open a pull request that sets `kit.releaseChannel` to `npm` in
   `package.json`. Merge it.
4. Cut a release. The `release` job publishes it to npm and moves `stable` as
   usual.
5. On npmjs.com, set up trusted publishing for `@kit/cli`. Use repository
   `Kit/kit-cli`, workflow `release.yml` and environment `npm-publish`.
6. Delete the `NPM_TOKEN` secret and revoke the token.
7. Change the install command to `npm install -g @kit/cli` in the README,
   `SECURITY.md` and `skills/kit-cli/SKILL.md`. Tell the docs and support teams.

After step 6, the workflow publishes with its OIDC token. That needs npm 11.5.1
or later, so the `release` job installs a pinned npm 11.

GitHub installs still read `stable`, so they upgrade to that release from
GitHub. It carries the `npm` channel, so from then on they check npm, and
`kit upgrade` runs `npm install -g @kit/cli@latest`.

`package.json` sets `publishConfig.provenance` to `true`. A local `npm publish`
therefore fails, because provenance needs a CI identity. This is deliberate. It
stops an unattested build from reaching the registry.

## How semantic versioning is enforced

`npm run check:semver` runs four checks. Prepare release runs it before it opens
the pull request, and Release runs it again on the tag.

1. **The version is valid semver.** A syntax check.
2. **The tag matches `package.json`.** A `v0.1.0` tag cannot ship `0.0.9`.
3. **The version is newer than every earlier tag.** On the `npm` channel it
   must also be newer than npm's version. This blocks a re-release and blocks
   going backwards. A tag whose release failed still counts here, so the next
   release takes the next number.
4. **A breaking change carries a big enough bump.** This is the only check that
   enforces the *meaning* of a version.

Check 4 needs a machine-readable definition of the public surface. For a library
that would be the exported symbols. For a CLI it is the command tree: the
commands, their arguments, and their flags. Removing or renaming any of those
breaks somebody's script. Adding one does not.

`spec/cli-surface.json` holds that surface. Regenerate it with:

```
npm run surface
```

A test asserts the committed snapshot matches the current tree, so a surface
change has to be committed on purpose and shows up in review. The gate reads the
snapshot from the last release, compares it to the one being released, and
classifies the difference. The last release is the one users have: npm's
version on the `npm` channel, or the version on `stable`.

The gate never compares against the newest tag. Tag release creates a tag before
anything is checked, so a tag whose release failed would hide the change that
failed it. Say 1.0.1 fails because it removed a flag. A second try at 1.0.2
compared with `v1.0.1` would see no change and pass as a patch. Compared with
`stable`, which is still at 1.0.0, it fails until it gets the right bump.

| Surface change | Smallest allowed bump below 1.0.0 | From 1.0.0 on |
|---|---|---|
| A command or flag was removed or renamed | minor | major |
| A required argument was added | minor | major |
| An argument became required | minor | major |
| A command or flag was added | minor | minor |
| Nothing changed | patch | patch |

While the major version is 0, a breaking change needs a minor bump rather than a
major one. Semver leaves 0.x unstable, but npm's caret range treats minor as the
breaking axis below 1.0.0, and the ecosystem reads it that way.

Prereleases skip check 4. They exist to ship an unstable surface.

### What this cannot catch

The gate sees the shape of the command tree. It does not see behavior. A flag
that keeps its name and changes its meaning, an output format that changes, or an
exit code that changes will all pass. Those still need a human to notice and to
bump accordingly.

## How a user verifies a release

Each check answers a different question.

**Does the release contain the source, and nothing else?** The `verify-package`
job answers this on every release, and it is the check that matters most.

npm provenance proves where a tarball was built. It does not prove that the
tarball matches the source. A workflow step between checkout and publish could
change a file and still produce valid provenance.

kit-cli has no build step and no devDependencies. The release tarball is the
source. So CI proves it directly: pack the tree, unpack the tarball, and diff the
two. The release stops if they differ. The GitHub Release lists the commit and
the tarball's SHA-256.

Keep it that way. A build step, a generated file, or a code-generation step would
end this guarantee. If you ever need one, commit the generated file to the
repository as well, so the diff still holds.

**Is the release asset the same artifact?** The GitHub attestation answers this,
once the repository is public:

```
gh attestation verify <tarball> --repo Kit/kit-cli
```

**Did this package come from this repository?** Once the package is on npm, npm
provenance answers this. It links the tarball to the workflow run and the commit:

```
npm audit signatures
```

## Release checklist

1. Make sure `main` is green.
2. Choose the bump:
   - `patch` for fixes only.
   - `minor` for a new command or flag, or a breaking change before 1.0.0.
   - `major` for a breaking change from 1.0.0 on.
3. Open Actions > Prepare release > Run workflow.
4. Select the bump, then click Run workflow. You can also run
   `gh workflow run prepare-release.yml -f bump=minor`.
5. If the semantic versioning gate fails, run the workflow again with the bump it
   asks for.
6. Open the pull request named `chore: release v<version>`.
7. Make sure it changes only the version in `package.json` and
   `package-lock.json`.
8. Select **Approve workflows to run** on the pull request. GitHub holds the
   Tests and DCO runs until then. Wait for them to pass.
9. Approve and merge the pull request.
10. Open Actions > Tag release. Make sure it tagged the merge commit and started
    Release. The merge also starts Tests on `main`, like any merge. The Actions
    list shows Release as "Manually run by github-actions[bot]" on the version
    tag, because Tag release starts it with `workflow_dispatch`.
11. Wait for the `verify` and `verify-package` jobs to pass.
12. Approve the `npm-publish` environment.
13. If the step that moves `stable` fails, re-run the `release` job. If it fails
    again, run the `git push` command that its error gives.
14. Open the [Releases page](https://github.com/Kit/kit-cli/releases) and check
    the new release.
15. Install the release and check the version:

    ```
    npm install -g "github:Kit/kit-cli#stable"
    kit --version
    ```

## Where the version comes from

`package.json` holds the version. `src/package-info.js` reads it at run time.
`src/program.js` passes it to commander. The same module reads the package name,
so renaming the package is a single edit.

Do not add a second copy. Two tests guard this:

- `scripts/upgrade.test.js` asserts that no file in `src/` hardcodes the version.
- `scripts/spec-coverage.test.js` asserts that `kit --version` matches
  `package.json`.

`verify-package` repeats the second check in CI, so a mismatched tag can never
ship.

## If a release goes wrong

### Before it ships

If Release fails or nobody approves it, the tag stays, and nothing reached users.
Leave the tag in place. Fix the problem, then run Prepare release again. The new
version skips the failed one. The semver gate still compares against the version
on `stable`, so it catches the change that failed the first try.

If only a step after the GitHub Release failed, re-run the `release` job. Each
step skips what the failed run already did.

### After it ships

Fix it forward with a patch release. Don't delete a tag or a GitHub Release after
it ships. Someone may have installed it by its tag, and a version number must
always mean the same code.

To stop new GitHub installs from getting the bad release before the fix is out,
move `stable` back to the release before it:

```
git push --force origin "v0.1.0^{commit}:refs/heads/stable"
```

This helps only new installs and people who haven't upgraded yet. Anyone already
on the bad release keeps it until the fix ships. The next release moves `stable`
forward as usual.

Once the package is on npm, don't delete a published npm version either.
Unpublishing breaks anyone who already installed it, and npm blocks republishing
the same version number. If the bad version must stop reaching new users,
deprecate it:

```
npm deprecate @kit/cli@0.0.2 "Broken release. Use 0.0.3."
```

Then move the `latest` tag if it still points at the bad version:

```
npm dist-tag add @kit/cli@0.0.3 latest
```

## Flag a bad or insecure release

This needs the `npm` release channel. Until then, a GitHub install gets no
deprecation warning. Fix forward and say what changed in the release notes.

Use `npm deprecate` when people must stop using a version. Examples are a
security fix, data loss, or a release that sends wrong API requests. Do not use it
for an ordinary bug fix. The regular update notice already covers that.

The CLI checks whether its own version is deprecated. If it is, the CLI prints a
yellow warning on stderr before every command. The warning shows your message
and the right upgrade command for the install. That is `kit upgrade` for a
package install, or `git pull && npm install` for a source checkout. npm also
prints your message when someone installs a deprecated version.

1. Publish the fixed release first. The deprecation must point at a version
   people can install.
2. Deprecate every affected version with a semver range that excludes the fix:

   ```
   npm deprecate @kit/cli@"<1.0.2" "Security fix in 1.0.2."
   ```

3. Check the result:

   ```
   npm view @kit/cli@1.0.1 deprecated
   ```

Write the message for the person who sees it. Say what is wrong and which
version fixes it. Keep it to one short sentence or two. Leave out the upgrade
command. The CLI adds the right one for each install on the next line. The CLI
collapses the message to one line and cuts it at 300 characters.

Users see the warning on the first run after their next background check. That
check runs at most once a day, so allow up to a day before everyone sees it.
Users who turned the update check off, or who run in CI, do not see it.

To remove a deprecation, pass an empty message:

```
npm deprecate @kit/cli@"<1.0.2" ""
```

## Update notices in the CLI

`kit upgrade` hands the work to the package manager that installed the CLI. It
does not download or unpack a release itself. The manager already verifies
tarball integrity and provenance. A hand-rolled updater would replace that with
unaudited code.

The passive notice reads a cached version number from config. It never blocks a
command and never fails one. A background request refreshes the cache at most
once a day. The notice goes to stderr, so `--format json` output stays parseable.
A source checkout gets `git pull && npm install` in place of `kit upgrade`.

On the `github` release channel, the background request reads `package.json` on
the `stable` branch from `raw.githubusercontent.com`. It uses the answer only when
the package name matches. That needs a public repository. `kit upgrade` then
installs `github:Kit/kit-cli#stable` with the same package manager. Homebrew
can't install from GitHub, so a Homebrew install gets the npm command to run
instead. On the `npm` channel, the request asks the npm registry, or the mirror
in `KIT_REGISTRY`.

On the `npm` channel, a second background request reads the running version's
metadata from the registry and caches its `deprecated` message. The cache is keyed by package name
and version, so an upgrade or a rename never carries an old warning along. A
deprecated version gets a louder notice in place of the plain one. See "Flag a
bad or insecure release" above.

Users turn it off in two ways:

```
kit config set-update-check false
export KIT_NO_UPDATE_CHECK=1
```

The check also stays off when `CI` is set, so pipelines make no outbound request.

## Action pinning

Every action is pinned to a commit SHA, with the version in a trailing comment:

```yaml
- uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
```

A tag is mutable. `@v7` is a promise from the action's owner, not a guarantee, so
a compromised or retagged release would flow straight into a job that holds
`id-token: write`. A SHA cannot move.

Check for updates with `gh api repos/actions/checkout/releases/latest`, or let
Dependabot raise the pull request. Dependabot reads the version comment and keeps
it in step with the SHA.
