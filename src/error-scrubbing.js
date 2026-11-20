/**
 * Strips sensitive data from a crash report before it leaves the machine.
 *
 * Kit's DPA with Sentry forbids sending it sensitive data, so error-reporting.js
 * runs every event through scrubEvent() right before serializing it. This is
 * the hand-rolled equivalent of the Sentry SDK's beforeSend hook. There are no
 * breadcrumbs to scrub, since nothing records them.
 *
 * Two layers:
 *
 * 1. An allowlist of event fields. Anything not listed (user, request, extra,
 *    contexts, breadcrumbs, server_name, …) is dropped, so a field added to the
 *    event later can't leak by default.
 * 2. Redaction of the free text that's left: the exception message and the
 *    stack frames. Messages keep their template and lose interpolated values,
 *    such as quoted strings, URLs' query strings, tokens, emails, file paths,
 *    secret env var values and command-line argument values. Frames keep paths
 *    relative to this package, or to node_modules, and nothing else.
 */
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';

const REDACTED = '[REDACTED]';
const PATH = '[PATH]';
const EMAIL = '[EMAIL]';
const USER = '[USER]';

const EVENT_FIELDS = ['event_id', 'timestamp', 'platform', 'release'];
const COMMAND_PATH = /^[a-z0-9][a-z0-9 -]*$/;
const ERROR_TYPE = /^[A-Za-z_$][\w$]{0,99}$/;
const UNKNOWN_COMMAND = '(unknown)';

const SENSITIVE_ENV_NAME = /^KIT_|KEY|TOKEN|SECRET|PASS|AUTH|CRED|DSN|SESSION|COOKIE|PRIVATE/i;
// Short values like KIT_NO_TELEMETRY=1 would redact every "1" in a message.
const MIN_ENV_SECRET_LENGTH = 8;
const MIN_ARG_VALUE_LENGTH = 3;
const MIN_USERNAME_LENGTH = 3;

// Bounds the regex work on a pathological message. Truncating drops the
// cut-off word, so a token or email can't survive half-redacted.
const MAX_TEXT_LENGTH = 2048;

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

const NODE_INTERNAL_FRAME = /^(?:node:|internal\/|native$|<anonymous>$)/;
const PATH_CHARS = String.raw`[^\s'"\`<>|,;()]`;

const HTTP_STATUS_THEN_PAYLOAD = /\((\d{3})\):[\s\S]*$/;
// A quote left open runs to the end of the text, so an unbalanced quote fails
// closed. An apostrophe inside a word ("can't") neither opens nor closes one.
const DOUBLE_QUOTED = /"(?:[^"\\]|\\[\s\S])*(?:"|$)/g;
const SINGLE_QUOTED = /(?<!\w)'((?:[^'\\]|\\[\s\S]|'(?=\w))*)(?:'(?!\w)|$)/g;
const HARMLESS_SINGLE_QUOTED = /^[\w$.-]{1,64}$/;
const FILE_URL = /\bfile:\/\/[^\s'"`<>|,;()]+/gi;
const URL_WITH_PARTS = /\b([a-z][a-z0-9+.-]*:\/\/)(?:[^\s/?#@'"]*@)?([^\s/?#'"]*)([^\s?#'"]*)(\?[^\s#'"]*)?(#[^\s'"]*)?/gi;
const BEARER = /\b(Bearer)\s+[^\s'",;]+/gi;
const BASIC_AUTH = /\b(Basic)\s+[A-Za-z0-9+/=]{8,}/gi;
const SECRET_ASSIGNMENT =
  /\b((?:x-kit-)?api[_\s-]?(?:key|secret)|(?:access|refresh|id)[_\s-]?token|client[_\s-]?secret|authorization|password|passwd|secret|private[_\s-]?key)(\s*["']?\s*[:=]\s*["']?\s*)([^\s"',;&}]+)/gi;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const OPAQUE_TOKEN_CANDIDATE = /[\w-]{24,}/g;
const EMAIL_ADDRESS = /[\w.%+-]+@[\w-]+(?:\.[\w-]+)*\.[A-Za-z]{2,}/g;
const WINDOWS_PATH = new RegExp(String.raw`(?<!\w)[A-Za-z]:[\\/]${PATH_CHARS}*`, 'g');
const UNC_PATH = new RegExp(String.raw`\\\\${PATH_CHARS}+`, 'g');
// Not after a word character or a slash, which skips "and/or" and the path
// part of a URL. A relative ./path becomes .[PATH].
const POSIX_PATH = new RegExp(String.raw`(?<![\w/\\~])/(?=[^\s/])${PATH_CHARS}+`, 'g');
const TILDE_PATH = new RegExp(String.raw`(?<!\w)~[\\/]${PATH_CHARS}*`, 'g');

function toSlashes(path) {
  return path.replace(/\\/g, '/');
}

function withTrailingSlash(path) {
  return path.endsWith('/') ? path : `${path}/`;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function replaceLiteral(text, literal, replacement) {
  return text.split(literal).join(replacement);
}

function fileUrlToPath(url) {
  try {
    return fileURLToPath(url);
  } catch {
    return null;
  }
}

function localUsernames(env) {
  const names = [env.USER, env.USERNAME, env.LOGNAME];
  try {
    names.push(userInfo().username);
  } catch {
    // No passwd entry for this uid, which happens in some containers.
  }
  return names;
}

function sensitiveEnvValues(env) {
  return Object.entries(env)
    .filter(([name]) => SENSITIVE_ENV_NAME.test(name))
    .map(([, value]) => String(value ?? '').trim());
}

/**
 * Option values and positional arguments, but not flag names or the words of
 * the command path itself. `--name=value` contributes its value.
 */
function argumentValues(argv, command) {
  const commandWords = new Set(String(command || '').split(' '));
  return argv
    .map((arg) => {
      const s = String(arg);
      if (!s.startsWith('-')) return s;
      const eq = s.indexOf('=');
      return eq === -1 ? '' : s.slice(eq + 1);
    })
    .filter((value) => !commandWords.has(value));
}

function longestFirst(values, minLength) {
  return [...new Set(values)]
    .filter((value) => typeof value === 'string' && value.length >= minLength)
    .sort((a, b) => b.length - a.length);
}

/**
 * Everything the scrubber needs to know about this machine and invocation.
 * Every input is overridable so tests can feed in fabricated values.
 */
export function scrubContext({
  env = process.env,
  argv = process.argv.slice(2),
  command = '',
  usernames = localUsernames(env),
  packageRoot = PACKAGE_ROOT,
} = {}) {
  const root = withTrailingSlash(toSlashes(packageRoot));
  return {
    packageRoot: root,
    packageRootBackslashed: root.replace(/\//g, '\\'),
    envSecrets: longestFirst(sensitiveEnvValues(env), MIN_ENV_SECRET_LENGTH),
    argValues: longestFirst(argumentValues(argv, command), MIN_ARG_VALUE_LENGTH),
    usernames: longestFirst(usernames, MIN_USERNAME_LENGTH),
  };
}

function truncate(text) {
  if (text.length <= MAX_TEXT_LENGTH) return text;
  return `${text.slice(0, MAX_TEXT_LENGTH).replace(/\S+$/, '')}…`;
}

function scrubSingleQuoted(match, content) {
  const closed = match.length > 1 && match.endsWith("'");
  return closed && HARMLESS_SINGLE_QUOTED.test(content) ? match : `'${REDACTED}'`;
}

function scrubUrl(match, scheme, host, path, query, fragment) {
  return `${scheme}${host}${path}${query ? `?${REDACTED}` : ''}${fragment ? `#${REDACTED}` : ''}`;
}

function scrubOpaqueToken(candidate) {
  return /\d/.test(candidate) && /[A-Za-z]/.test(candidate) ? REDACTED : candidate;
}

/**
 * Redacts sensitive values from free text, such as an error message.
 *
 * Order matters. Exact secret values go first, before any other rule can
 * change their shape. URLs go before emails, so `user:pass@host` loses its
 * userinfo instead of becoming an email. Package paths go before the generic
 * path rules, so text inside this package keeps a useful relative path.
 * Argument values go last, after emails and paths have collapsed to
 * placeholders, so a first name can't split an email in two.
 */
export function scrubText(text, ctx) {
  let out = truncate(String(text ?? ''));

  for (const secret of ctx.envSecrets) out = replaceLiteral(out, secret, REDACTED);

  out = out.replace(HTTP_STATUS_THEN_PAYLOAD, `($1): ${REDACTED}`);
  out = out.replace(DOUBLE_QUOTED, `"${REDACTED}"`);
  out = out.replace(SINGLE_QUOTED, scrubSingleQuoted);

  out = out.replace(FILE_URL, (url) => {
    const path = fileUrlToPath(url);
    return path === null ? PATH : toSlashes(path);
  });
  out = out.replace(URL_WITH_PARTS, scrubUrl);

  out = out.replace(BEARER, `$1 ${REDACTED}`);
  out = out.replace(BASIC_AUTH, `$1 ${REDACTED}`);
  out = out.replace(SECRET_ASSIGNMENT, `$1$2${REDACTED}`);
  out = out.replace(JWT, REDACTED);
  out = out.replace(OPAQUE_TOKEN_CANDIDATE, scrubOpaqueToken);
  out = out.replace(EMAIL_ADDRESS, EMAIL);

  out = replaceLiteral(out, ctx.packageRoot, '');
  out = replaceLiteral(out, ctx.packageRootBackslashed, '');
  out = out.replace(WINDOWS_PATH, PATH);
  out = out.replace(UNC_PATH, PATH);
  out = out.replace(POSIX_PATH, PATH);
  out = out.replace(TILDE_PATH, PATH);

  for (const name of ctx.usernames) {
    out = out.replace(new RegExp(String.raw`(?<![A-Za-z0-9])${escapeRegExp(name)}(?![A-Za-z0-9])`, 'gi'), USER);
  }
  for (const value of ctx.argValues) {
    out = out.replace(new RegExp(String.raw`(?<!\w)${escapeRegExp(value)}(?!\w)`, 'g'), REDACTED);
  }

  return out;
}

/**
 * A frame inside this package keeps its package-relative path (src/client.js),
 * and a dependency keeps its path from node_modules on. Node's own frames
 * (node:internal/…) carry no local path. Anything else goes through
 * scrubText(), which redacts the path.
 */
export function scrubFilename(filename, ctx) {
  if (typeof filename !== 'string') return undefined;
  if (NODE_INTERNAL_FRAME.test(filename)) return filename;

  const path = toSlashes(filename.startsWith('file:') ? fileUrlToPath(filename) ?? '' : filename);
  if (path.startsWith(ctx.packageRoot)) return path.slice(ctx.packageRoot.length);

  const nodeModules = path.lastIndexOf('/node_modules/');
  if (nodeModules !== -1) return path.slice(nodeModules + 1);

  return scrubText(filename, ctx);
}

function scrubFrame(frame, ctx) {
  return {
    function: typeof frame?.function === 'string' ? scrubText(frame.function, ctx) : undefined,
    filename: scrubFilename(frame?.filename, ctx),
    lineno: Number.isInteger(frame?.lineno) ? frame.lineno : undefined,
    colno: Number.isInteger(frame?.colno) ? frame.colno : undefined,
  };
}

function scrubException(exception, ctx) {
  const type = exception?.type;
  const frames = exception?.stacktrace?.frames;
  return {
    type: typeof type === 'string' && ERROR_TYPE.test(type) ? type : 'Error',
    value: scrubText(exception?.value, ctx),
    stacktrace: Array.isArray(frames) ? { frames: frames.map((frame) => scrubFrame(frame, ctx)) } : undefined,
  };
}

/**
 * Returns a new event holding only allowlisted fields, with free text
 * redacted. The input is left untouched.
 */
export function scrubEvent(event, ctx = scrubContext({ command: event?.tags?.command })) {
  const clean = {};
  for (const field of EVENT_FIELDS) {
    if (event?.[field] !== undefined) clean[field] = event[field];
  }

  const command = event?.tags?.command;
  clean.tags = { command: typeof command === 'string' && COMMAND_PATH.test(command) ? command : UNKNOWN_COMMAND };

  const values = event?.exception?.values;
  if (Array.isArray(values)) {
    clean.exception = { values: values.map((value) => scrubException(value, ctx)) };
  }

  return clean;
}
