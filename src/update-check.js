/**
 * Update notices.
 *
 * Two halves, deliberately kept apart so no command ever waits on the network:
 *
 *   noticeIfOutdated()     reads the cache only. Synchronous, no I/O beyond config.
 *   refreshLatest()        asks for the newest release: the stable branch on
 *                          GitHub, or npm once the release channel is npm.
 *   refreshDeprecation()   asks npm whether the running version is deprecated.
 *                          Both write the cache for next time.
 *
 * The notice goes to stderr, so `--format json` output stays parseable.
 */
import { chalkStderr } from 'chalk';
import {
  getUpdateCheckEnabled,
  getCachedLatestVersion,
  getCachedLatestPackage,
  getUpdateCheckedAt,
  setCachedLatestVersion,
  getCachedDeprecation,
  setCachedDeprecation,
} from './config.js';
import {
  VERSION,
  PACKAGE_NAME,
  REPOSITORY,
  USER_AGENT,
  RELEASE_CHANNEL,
  NPM,
  GITHUB,
  STABLE_BRANCH,
} from './package-info.js';
import { isNewer } from './semver.js';
import { installedVia } from './installer.js';

export { isNewer, NPM, GITHUB, RELEASE_CHANNEL, STABLE_BRANCH };

const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
const GITHUB_RAW = 'https://raw.githubusercontent.com';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 2000;
const MAX_MESSAGE_LENGTH = 300;

/** Outcomes of asking the registry for the newest version. */
export const OK = 'ok';
export const NOT_FOUND = 'not-found';
export const UNREACHABLE = 'unreachable';
export const DISABLED = 'disabled';

/**
 * Whether the environment looks like CI or another unattended container.
 * Shared by updateCheckAllowed() below and telemetryAllowed() in
 * telemetry.js, so the definition of "CI" can't drift between the two.
 */
export function isCI(env = process.env) {
  return Boolean(env.CI) && env.CI !== 'false';
}

/**
 * Whether an automatic update check may run.
 *
 * KIT_NO_UPDATE_CHECK covers one invocation, CI, and containers.
 * `kit config set-update-check false` turns it off for good.
 *
 * This governs the background check only. An explicit `kit upgrade` still works,
 * because the preference is about unattended requests, not about the command the
 * user just typed.
 */
export function updateCheckAllowed(env = process.env) {
  if (env.KIT_NO_UPDATE_CHECK && env.KIT_NO_UPDATE_CHECK !== '0') return false;
  if (isCI(env)) return false;
  return getUpdateCheckEnabled();
}

function registryBase(env = process.env) {
  const value = (env.KIT_REGISTRY || '').trim();
  return (value || DEFAULT_REGISTRY).replace(/\/+$/, '');
}

/**
 * The cached version, but only when it came from the package running now.
 *
 * Renaming the package would otherwise keep serving the old name's version. That
 * is not hypothetical: this package was briefly named `kit-cli`, which belongs to
 * a different author on npm, so the stale entry pointed at a stranger's release.
 */
function cachedVersion() {
  if (getCachedLatestPackage() !== PACKAGE_NAME) return '';
  return getCachedLatestVersion();
}

/** True when the cache is missing, from another package, or past the TTL. */
export function cacheIsStale(now = Date.now()) {
  if (getCachedLatestPackage() !== PACKAGE_NAME) return true;
  return now - getUpdateCheckedAt() > CACHE_TTL_MS;
}

/** True when the deprecation cache is missing, for another release, or past the TTL. */
export function deprecationCacheIsStale(now = Date.now(), current = VERSION) {
  const cached = getCachedDeprecation();
  if (cached.packageName !== PACKAGE_NAME || cached.version !== current) return true;
  return now - cached.checkedAt > CACHE_TTL_MS;
}

/**
 * The cached deprecation message for the running version, or ''.
 *
 * Keyed by package name and by version. A message cached for 1.0.1 says nothing
 * about 1.0.2, so an upgrade must not carry the warning along. The package check
 * is the same guard cachedVersion() keeps.
 */
export function cachedDeprecation(current = VERSION) {
  const cached = getCachedDeprecation();
  if (cached.packageName !== PACKAGE_NAME || cached.version !== current) return '';
  return cached.message;
}

/** What to run to update, which depends on how the CLI was installed. */
export function upgradeHint(installer) {
  return installer === 'source' ? '`git pull && npm install`' : '`kit upgrade`';
}

/**
 * Prints a notice when the running version is deprecated or out of date.
 * Reads the cache only. Never touches the network. Never throws. Returns the
 * notice or null.
 *
 * A deprecated version gets the louder notice, even when the cache knows of no
 * newer version. It replaces the plain notice rather than adding to it.
 *
 * @param {object} [options]
 * @param {(s: string) => void} [options.write] where the notice goes
 * @param {string} [options.current] the running version
 * @param {string} [options.installer] how the CLI was installed, from
 *   detectInstaller(). Defaults to this copy's own install.
 */
export function noticeIfOutdated({ write = (s) => console.error(s), current = VERSION, installer } = {}) {
  try {
    if (!updateCheckAllowed()) return null;

    const hint = upgradeHint(installer ?? installedVia());
    const latest = cachedVersion();
    const deprecated = cachedDeprecation(current);

    if (deprecated) {
      const target = latest && isNewer(latest, current) ? ` to ${latest}` : '';
      const notice = [
        `! kit ${current} is deprecated: ${deprecated}`,
        `! Upgrade${target} now. Run ${hint}.`,
      ].join('\n');
      write(chalkStderr.yellow(notice));
      return notice;
    }

    if (!latest || !isNewer(latest, current)) return null;

    const notice = `Update available: ${current} -> ${latest}. Run ${hint}.`;
    write(notice);
    return notice;
  } catch {
    // A broken config file or a closed stderr. A notice is never worth an error.
    return null;
  }
}

/**
 * Asks for the newest release.
 *
 * The release channel decides where. On `github`, it reads package.json on the
 * stable branch and never asks npm, because anyone could publish `@kit/cli`
 * there until Kit owns the scope. On `npm`, it asks the registry.
 *
 * Returns `{ status, version, source }`. The status separates a package with no
 * release from a source that could not be reached, so a caller can say which
 * happened. The source says where the release is, so `kit upgrade` can install
 * from there. A cached answer has no source, because the notice doesn't need it.
 * It never throws, so a caller can leave it unawaited.
 *
 * @param {object} [options]
 * @param {boolean} [options.force] ignore a fresh cache and ask anyway
 * @param {boolean} [options.automatic] false when the user asked for this
 *   directly, which skips the update-check preference
 * @param {string} [options.channel] NPM or GITHUB. Tests set it. The CLI uses
 *   the release channel from package.json.
 */
export async function refreshLatest({ force = false, automatic = true, channel = RELEASE_CHANNEL } = {}) {
  if (automatic && !updateCheckAllowed()) return { status: DISABLED, version: null };

  if (!force && !cacheIsStale()) {
    const cached = cachedVersion();
    if (cached) return { status: OK, version: cached };
  }

  try {
    return channel === NPM ? await latestFromNpm() : await latestFromGitHub();
  } catch {
    // Offline, blocked, slow, or malformed. A notice is never worth an error.
    return { status: UNREACHABLE, version: null };
  }
}

/** Reads the newest version from the npm registry, or a mirror in KIT_REGISTRY. */
async function latestFromNpm() {
  const res = await fetch(`${registryBase()}/${PACKAGE_NAME}/latest`, {
    headers: {
      Accept: 'application/vnd.npm.install-v1+json, application/json',
      'User-Agent': USER_AGENT,
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (res.status === 404) return { status: NOT_FOUND, version: null };
  if (!res.ok) return { status: UNREACHABLE, version: null };

  const body = await res.json();
  const version = typeof body?.version === 'string' ? body.version : null;
  if (!version) return { status: UNREACHABLE, version: null };

  setCachedLatestVersion(version, PACKAGE_NAME);
  return { status: OK, version, source: NPM };
}

/**
 * Reads the newest release from package.json on the stable branch.
 *
 * A missing branch is a 404, which means there is no release yet. The name must
 * match too. A stable branch that holds some other package says nothing about
 * this one, which is the same guard cachedVersion() keeps.
 */
async function latestFromGitHub() {
  if (!REPOSITORY) return { status: NOT_FOUND, version: null };

  const res = await fetch(`${GITHUB_RAW}/${REPOSITORY}/${STABLE_BRANCH}/package.json`, {
    headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });

  if (res.status === 404) return { status: NOT_FOUND, version: null };
  if (!res.ok) return { status: UNREACHABLE, version: null };

  const body = await res.json();
  if (body?.name !== PACKAGE_NAME) return { status: NOT_FOUND, version: null };
  const version = typeof body.version === 'string' ? body.version : null;
  if (!version) return { status: UNREACHABLE, version: null };

  setCachedLatestVersion(version, PACKAGE_NAME);
  return { status: OK, version, source: GITHUB };
}

/**
 * Makes a registry message safe to print on one line.
 *
 * The text comes from the registry, or from whatever KIT_REGISTRY points at. A
 * control character could move the cursor or recolor the terminal, so this
 * strips them and caps the length.
 */
function cleanMessage(value) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > MAX_MESSAGE_LENGTH ? `${text.slice(0, MAX_MESSAGE_LENGTH - 3)}...` : text;
}

/**
 * Asks the registry whether the running version is deprecated.
 *
 * `npm deprecate` sets a `deprecated` string on a version's metadata. That is how
 * a maintainer flags a bad or insecure release. This reads it for VERSION and
 * caches the message, or '' when the version is not deprecated.
 *
 * A 404 means the registry has no such version, as in a source checkout ahead of
 * the last release. That is a real answer, so it is cached as "not deprecated".
 * An unreachable registry writes nothing, so the next run tries again.
 *
 * On the `github` release channel it asks nothing. Someone else could publish
 * `@kit/cli` with this version number and deprecate it, and the warning would
 * print their text before every command. So the version counts as not
 * deprecated, and that answer is cached like a 404.
 *
 * Returns `{ status, message }`. It never throws.
 *
 * @param {object} [options]
 * @param {string} [options.channel] NPM or GITHUB, as for refreshLatest()
 */
export async function refreshDeprecation({ channel = RELEASE_CHANNEL } = {}) {
  if (!updateCheckAllowed()) return { status: DISABLED, message: null };

  if (channel !== NPM) {
    setCachedDeprecation('', VERSION, PACKAGE_NAME);
    return { status: NOT_FOUND, message: '' };
  }

  try {
    const res = await fetch(`${registryBase()}/${PACKAGE_NAME}/${encodeURIComponent(VERSION)}`, {
      headers: {
        Accept: 'application/vnd.npm.install-v1+json, application/json',
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });

    if (res.status === 404) {
      setCachedDeprecation('', VERSION, PACKAGE_NAME);
      return { status: NOT_FOUND, message: '' };
    }
    if (!res.ok) return { status: UNREACHABLE, message: null };

    const body = await res.json();
    if (!body || typeof body !== 'object') return { status: UNREACHABLE, message: null };

    const message = cleanMessage(body.deprecated);
    setCachedDeprecation(message, VERSION, PACKAGE_NAME);
    return { status: OK, message };
  } catch {
    // Offline, blocked, slow, or malformed. A notice is never worth an error.
    return { status: UNREACHABLE, message: null };
  }
}

/**
 * Warms both caches without blocking the command that is running.
 *
 * Node keeps the process alive until the requests settle, which is why each fetch
 * carries a short timeout. Each runs at most once per TTL. The deprecation check
 * also runs once right after an upgrade, because the cache names the old version.
 *
 * @param {object} [options]
 * @param {string} [options.channel] NPM or GITHUB, as for refreshLatest()
 */
export function refreshLatestInBackground({ channel = RELEASE_CHANNEL } = {}) {
  if (!updateCheckAllowed()) return;
  if (cacheIsStale()) void refreshLatest({ channel });
  if (deprecationCacheIsStale()) void refreshDeprecation({ channel });
}
