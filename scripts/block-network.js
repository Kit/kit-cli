/**
 * Keeps the test suite off the network. A test that forgets to mock fetch
 * would otherwise send a real request, with a fake token, to the production
 * Kit API on every CI run.
 *
 * run-tests.js and run-single-test.js add blockNetworkEnv() to each test
 * process, which preloads block-network-preload.js there and in every CLI
 * subprocess a test spawns. run-tests.js fails a file whose output contains
 * BLOCKED_MARKER, even when the code under test swallowed the error.
 *
 * It also blanks the Segment write key and Sentry DSN, so no test can send
 * usage events or crash reports to Kit's real Segment source or Sentry
 * project. A test that needs a key sets a fake one itself.
 */
export const BLOCKED_MARKER = 'kit-cli tests: blocked a real network request';

const PRELOAD = new URL('./block-network-preload.js', import.meta.url).href;

// CI already skips the npm registry check (isCI() in update-check.js). Skip it
// locally too, or every test that spawns the CLI trips the guard.
export function blockNetworkEnv(env = process.env) {
  return {
    NODE_OPTIONS: [env.NODE_OPTIONS, `--import=${PRELOAD}`].filter(Boolean).join(' '),
    KIT_NO_UPDATE_CHECK: '1',
    KIT_SEGMENT_WRITE_KEY: '',
    KIT_SENTRY_DSN: '',
  };
}
