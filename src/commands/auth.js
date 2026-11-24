import { Command } from 'commander';
import chalk from 'chalk';
import { login } from '../auth.js';
import { clearTokens, getOAuthClientId, setOAuthClientId, getOAuthRedirectUri } from '../config.js';
import { printSuccess, withErrorHandler } from '../output.js';

export function loginCommand({ loginFn = login } = {}) {
  const cmd = new Command('login')
    .description('Authenticate with Kit via OAuth (PKCE)')
    .option('--client-id <id>', 'Use another OAuth app instead of the Kit CLI app (or set KIT_CLIENT_ID)');

  cmd.action(
    withErrorHandler(async (opts) => {
      const flagClientId = opts.clientId?.trim();
      const clientId = flagClientId || getOAuthClientId();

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
      clearTokens();
      printSuccess('Logged out. OAuth tokens cleared.');
    })
  );

  return cmd;
}
