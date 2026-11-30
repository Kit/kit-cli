import { BLOCKED_MARKER } from './block-network.js';

// Loopback requests still go through, for tests that run a local server.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const realFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (LOOPBACK_HOSTS.has(url.hostname)) return realFetch(input, init);

  const target = `${url.origin}${url.pathname}`;
  process.stderr.write(`${BLOCKED_MARKER} to ${target}. Mock fetch in this test.\n`);
  throw new TypeError(`${BLOCKED_MARKER} to ${target}`);
};
