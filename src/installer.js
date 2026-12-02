/**
 * How this copy of the CLI was installed.
 *
 * Both `kit upgrade` and the update notice need the answer. It lives here, apart
 * from commands/upgrade.js, because upgrade.js imports update-check.js. Having
 * update-check.js import upgrade.js back would make a cycle, and would load
 * commander for a notice that only needs a path check.
 */
import { fileURLToPath } from 'node:url';

/**
 * Works out how this copy of the CLI was installed, from a file path inside it.
 *
 * Returns a package manager key, or 'source' when the CLI runs from a checkout.
 * `npm link` and `npm i && npm link`, which the README describes, both land on
 * 'source' because the real path stays inside the git working tree.
 */
export function detectInstaller(modulePath) {
  const path = String(modulePath).replace(/\\/g, '/');

  if (/\/(?:\.bun|\.cache\/\.bun)\//.test(path) || /\/bun\/install\//.test(path)) return 'bun';
  if (/\/(?:Cellar|linuxbrew|homebrew)\//i.test(path)) return 'brew';
  if (/\/\.pnpm(?:-global)?\//.test(path) || /\/pnpm\/global\//.test(path)) return 'pnpm';
  if (/\/\.(?:yarn|config\/yarn)\//.test(path) || /\/Yarn\/(?:Data|config)\//i.test(path)) return 'yarn';
  if (path.includes('/node_modules/')) return 'npm';

  return 'source';
}

/**
 * How the running CLI was installed. Node resolves symlinks for import.meta.url,
 * so this is the real location even behind a global bin link.
 */
export function installedVia() {
  return detectInstaller(fileURLToPath(import.meta.url));
}
