import { Command } from 'commander';
import chalk from 'chalk';
import { login } from '../auth.js';
import { clearTokens, getBaseUrl, getOAuthClientId, setOAuthClientId, getOAuthRedirectUri } from '../config.js';
import { printSuccess, withErrorHandler } from '../output.js';

export function requireOAuthClientId(flagClientId) {
  const clientId = flagClientId || getOAuthClientId();
  if (clientId) return clientId;
  throw new Error(
    `No OAuth client ID set for ${getBaseUrl()}. The Kit CLI app only exists in production.\n` +
    'Use a client ID from an OAuth app in that environment: run `kit login --client-id <id>`, ' +
    'set KIT_CLIENT_ID, or run `kit config set-client-id <id>`.'
  );
}

export function loginCommand({ loginFn = login } = {}) {
  const cmd = new Command('login')
    .description('Authenticate with Kit via OAuth (PKCE)')
    .option('--client-id <id>', 'Use another OAuth app instead of the Kit CLI app (or set KIT_CLIENT_ID)');

  cmd.action(
    withErrorHandler(async (opts) => {
      const flagClientId = opts.clientId?.trim();
      const clientId = requireOAuthClientId(flagClientId);

      console.log(chalk.cyan('Opening browser for Kit authorization...'));
      console.log(chalk.dim(`Redirect URI: ${getOAuthRedirectUri()}`));
      console.log(chalk.dim('Waiting for authorization (timeout: 5 minutes)...'));

      try {
        await loginFn(clientId);
      } catch (err) {
        throw new Error(`Login failed: ${err.message}`);
      }

      // Saved only once it has issued a token, so refreshes use the same app.
      if (flagClientId) setOAuthClientId(flagClientId);

      printSuccess('Authenticated with Kit successfully.');
      console.log(chalk.dim('Run `kit account` to verify.'));
    })
  );

  return cmd;
}

export function logoutCommand() {
  const cmd = new Command('logout')
    .description('Clear stored OAuth tokens');

  cmd.action(
    withErrorHandler(async () => {
      // Local only, on purpose. Revoking the token on Kit's side marks the app
      // uninstalled for the whole account and deletes its webhooks, which
      // would log out every other machine on that account too.
      clearTokens();
      printSuccess('Logged out. OAuth tokens cleared.');
    })
  );

  return cmd;
}
