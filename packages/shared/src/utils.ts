import crypto from 'node:crypto';
import path from 'node:path';

export function generateId(prefix: string): string {
  const rand = crypto.randomBytes(6).toString('hex');
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${rand}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Deterministic canonical JSON stringification with sorted keys.
 * Excludes undefined values so hashing is stable across serialization.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return (
    '{' +
    keys
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(',') +
    '}'
  );
}

export function sha256(input: string | Buffer): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function sha256Canonical(value: unknown): string {
  return `sha256:${sha256(canonicalJson(value))}`;
}

/**
 * Secret redaction patterns to prevent API keys, tokens, and credentials
 * from entering Genome, Trace, Database logs, or Export artifacts (Spec 12.2).
 */
const SECRET_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED_OPENAI_KEY]' },
  { pattern: /\bghp_[A-Za-z0-9]{20,}\b/g, replacement: '[REDACTED_GITHUB_TOKEN]' },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replacement: '[REDACTED_GITHUB_PAT]' },
  { pattern: /\bAIza[0-9A-Za-z_-]{30,}\b/g, replacement: '[REDACTED_GOOGLE_KEY]' },
  { pattern: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi, replacement: 'Bearer [REDACTED_TOKEN]' },
  {
    pattern: /(["']?(?:api[_-]?key|secret|token|password|passwd|authorization|access[_-]?token|private[_-]?key)["']?\s*[:=]\s*["']?)([^\s"',;}{]+)(["']?)/gi,
    replacement: '$1[REDACTED]$3',
  },
];

const SENSITIVE_KEY_RE = /^(api[_-]?key|secret|token|password|passwd|authorization|access[_-]?token|private[_-]?key|credential|cookie)$/i;

export function redactString(input: string): string {
  let out = input;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function redactSecrets<T>(value: T): T {
  if (typeof value === 'string') {
    return redactString(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item)) as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecrets(v);
      }
    }
    return out as T;
  }
  return value;
}

export function truncateOutput(text: string, maxBytes = 65536): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false };
  }
  const sliced = buf.subarray(0, maxBytes).toString('utf8');
  return { text: `${sliced}\n...[TRUNCATED ${buf.byteLength - maxBytes} bytes]`, truncated: true };
}

export function resolveSafePath(rootDir: string, targetPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, targetPath);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Path traversal denied: "${targetPath}" escapes root "${resolvedRoot}"`);
  }
  return resolvedTarget;
}
