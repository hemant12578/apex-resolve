import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const PIN_WINDOW_MS = 10 * 60 * 1000;
const PIN_MAX_FAILURES = 5;
const ACCEPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type AttemptBucket = number[];

const globalStore = globalThis as typeof globalThis & {
  __apexPinFailures?: Map<string, AttemptBucket>;
};

function attemptMap(): Map<string, AttemptBucket> {
  if (!globalStore.__apexPinFailures) {
    globalStore.__apexPinFailures = new Map();
  }
  return globalStore.__apexPinFailures;
}

function signingSecret(override?: string): string {
  const secret = override ?? process.env.NEXCONN_APP_SECRET ?? process.env.SUPABASE_SECRET_KEY ?? '';
  if (!secret) {
    throw new Error('Server signing secret is not configured.');
  }
  return secret;
}

function pruneBucket(timestamps: AttemptBucket, now: number): AttemptBucket {
  const cutoff = now - PIN_WINDOW_MS;
  return timestamps.filter((t) => t > cutoff);
}

export function checkPinAttempt(userId: string, peerId: string, now = Date.now()): {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
} {
  const map = attemptMap();
  const key = `${userId}:${peerId}`;
  const active = pruneBucket(map.get(key) ?? [], now);
  if (active.length === 0) {
    map.delete(key);
  } else {
    map.set(key, active);
  }
  if (active.length >= PIN_MAX_FAILURES) {
    const oldest = active[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + PIN_WINDOW_MS - now) / 1000));
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }
  return {
    allowed: true,
    remaining: PIN_MAX_FAILURES - active.length,
    retryAfterSeconds: 0,
  };
}

export function recordPinFailure(userId: string, peerId: string, now = Date.now()): {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
} {
  const map = attemptMap();
  if (map.size > 4000) {
    for (const [k, v] of map.entries()) {
      if (pruneBucket(v, now).length === 0) map.delete(k);
    }
  }
  const key = `${userId}:${peerId}`;
  const active = pruneBucket(map.get(key) ?? [], now);
  active.push(now);
  map.set(key, active);
  return checkPinAttempt(userId, peerId, now);
}

export function clearPinFailures(userId: string, peerId: string): void {
  attemptMap().delete(`${userId}:${peerId}`);
}

export function signValue(payload: string, secret?: string): string {
  return createHmac('sha256', signingSecret(secret)).update(payload).digest('base64url');
}

export function createAcceptToken(
  ownerId: string,
  displayName: string,
  options?: { secret?: string; now?: number; ttlMs?: number },
): string {
  const now = options?.now ?? Date.now();
  const ttlMs = options?.ttlMs ?? ACCEPT_TTL_MS;
  const payloadObj = {
    v: 1,
    o: ownerId,
    n: displayName.trim().slice(0, 60) || 'Member',
    e: now + ttlMs,
    r: randomBytes(6).toString('base64url'),
  };
  const encoded = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = signValue(`dm:${encoded}`, options?.secret);
  return `dm_${encoded}.${sig}`;
}

export function extractAcceptToken(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('dm_')) return trimmed;
  try {
    const url = new URL(trimmed);
    const paramToken = url.searchParams.get('accept');
    if (paramToken && paramToken.startsWith('dm_')) return paramToken;
    const parts = url.pathname.split('/').filter(Boolean);
    const inviteIdx = parts.indexOf('invite');
    if (inviteIdx !== -1 && parts[inviteIdx + 1]) {
      return decodeURIComponent(parts[inviteIdx + 1]);
    }
  } catch {
    const match = trimmed.match(/dm_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    if (match) return match[0];
  }
  return trimmed;
}

export function verifyAcceptToken(
  rawInput: string,
  options?: { secret?: string; now?: number },
): { owner: string; name: string; exp: number } | null {
  const token = extractAcceptToken(rawInput);
  if (!token.startsWith('dm_')) return null;
  const body = token.slice(3);
  const dot = body.indexOf('.');
  if (dot <= 0) return null;
  const encoded = body.slice(0, dot);
  const providedSig = body.slice(dot + 1);
  if (!encoded || !providedSig) return null;

  let expectedSig: string;
  try {
    expectedSig = signValue(`dm:${encoded}`, options?.secret);
  } catch {
    return null;
  }

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as {
      v?: unknown;
      o?: unknown;
      n?: unknown;
      e?: unknown;
    };
    const now = options?.now ?? Date.now();
    if (
      parsed.v !== 1 ||
      typeof parsed.o !== 'string' ||
      !UUID_RE.test(parsed.o) ||
      typeof parsed.e !== 'number' ||
      parsed.e < now
    ) {
      return null;
    }
    return {
      owner: parsed.o,
      name: typeof parsed.n === 'string' && parsed.n.trim() ? parsed.n.trim().slice(0, 60) : 'Team member',
      exp: parsed.e,
    };
  } catch {
    return null;
  }
}
