import { readFileSync } from 'node:fs';
import { platform, arch } from 'node:os';

/**
 * Facts read from package.json, so there is one source of truth for each.
 *
 * npm ships package.json in every tarball, whatever the `files` array says. The
 * URL resolves against this module rather than the working directory, so it
 * survives the symlink that a global install creates.
 *
 * This lives apart from program.js to keep the import graph acyclic. Commands
 * need these values, and program.js imports the commands.
 */
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const VERSION = pkg.version;

/**
 * The published package name. The update check asks the registry about it, and
 * `kit upgrade` passes it to the package manager. Renaming the package is then a
 * single edit in package.json.
 */
export const PACKAGE_NAME = pkg.name;

/**
 * The GitHub slug, as `owner/repo`, parsed from the repository URL.
 *
 * The CLI points users at a GitHub install while the package is unpublished, so
 * the slug must not be a second hardcoded copy of the repo name.
 */
export const REPOSITORY = (() => {
  const url = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url ?? '';
  const m = /github\.com[/:]([^/]+)\/([^/.]+)/.exec(url);
  return m ? `${m[1]}/${m[2]}` : null;
})();

/** Where releases come from. `kit upgrade` installs from the same place. */
export const NPM = 'npm';
export const GITHUB = 'github';

/**
 * Where this release looks for newer releases: `github` or `npm`.
 *
 * Set by `kit.releaseChannel` in package.json. Kit doesn't own the `@kit` scope
 * on npm yet, so anyone could publish `@kit/cli` there. While the channel is
 * `github`, nothing asks npm about this package: not the update check, not the
 * deprecation check, and not the release gate. Switch it to `npm` in the release
 * that first publishes there. See docs/RELEASING.md.
 *
 * Anything other than `npm` counts as `github`, so a typo can't turn npm on.
 */
export const RELEASE_CHANNEL = pkg.kit?.releaseChannel === NPM ? NPM : GITHUB;

/**
 * The branch that GitHub installs track. The release workflow moves it to each
 * new release, so `npm install -g github:<repo>#stable` always gets the newest
 * one. See docs/RELEASING.md.
 */
export const STABLE_BRANCH = 'stable';

/**
 * Identifies this CLI to Kit's API and to npm's registry. Every outbound
 * request in the codebase sends this — see client.js, auth.js, and
 * update-check.js.
 *
 * The product token stays `kit-cli` whatever the npm package is called.
 * Stripping the scope from `@kit/cli` would leave a bare `cli`, and an
 * HTTP product token can't contain `@` or `/`.
 */
const UA_PRODUCT = 'kit-cli';
export const USER_AGENT = `${UA_PRODUCT}/${VERSION} (${platform()} ${arch()}; node/${process.version})`;

/**
 * The minimum supported Node major version, parsed from package.json's
 * `engines.node` (e.g. ">=22" -> 22). `kit doctor` checks the running
 * version against this — reading it from here instead of a second
 * hardcoded literal is what keeps that check from silently going stale the
 * next time the supported range changes, the way its first version did.
 */
export const MIN_NODE_MAJOR = (() => {
  const m = (pkg.engines?.node || '').match(/^>=\s*(\d+)/);
  return m ? Number(m[1]) : 22;
})();
