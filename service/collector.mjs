import { tmpdir } from 'node:os';
import { percentage, timestamp } from '../usage-model.mjs';
import { run } from './process.mjs';

const AUTH_ERROR_RE =
  /401|unauthori|authenticat|not[\s._-]*logged[\s._-]*in|\bsign[\s._-]*in\b|\blog[\s._-]*in\b|credentials|keyring|expired.{0,30}token|token.{0,30}expired|api[\s._-]*key/i;

export function classify(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  if (AUTH_ERROR_RE.test(text)) return 'authentication_required';
  if (/429|too.many.requests|rate.limit/i.test(text)) return 'rate_limited';
  if (/timeout|timed.out/i.test(text)) return 'timeout';
  return 'query_failed';
}

function slugify(value, fallback) {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

function fractionToUsedPercent(fraction) {
  if (typeof fraction !== 'number' || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
    return null;
  }
  if (fraction === 1) return 0;
  if (fraction === 0) return 100;
  const raw = Math.min(100, Math.max(0, (1 - fraction) * 100));
  const rounded = Math.round(raw * 100) / 100;
  if (rounded <= 0) return 0.01;
  if (rounded >= 100) return 99.99;
  return rounded;
}

function extractModels(group) {
  if (Array.isArray(group?.models)) {
    return group.models
      .filter(item => typeof item === 'string')
      .map(item => item.trim().slice(0, 64))
      .filter(Boolean)
      .slice(0, 12);
  }
  if (typeof group?.description !== 'string') return [];
  const match = group.description.trim().match(/^Models within this group:\s*(.+)$/i);
  if (!match) return [];
  return match[1]
    .split(',')
    .map(item => item.trim().slice(0, 64))
    .filter(Boolean)
    .slice(0, 12);
}

function deriveGroupId(group, index, seen) {
  const name = typeof group?.name === 'string' ? group.name.trim() : '';
  const rawId = typeof group?.id === 'string' ? group.id.trim() : '';
  const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
  const bucketIds = buckets.map(bucket => (typeof bucket?.id === 'string' ? bucket.id : ''));

  let base;
  if (
    /gemini/i.test(name) ||
    /^gemini$/i.test(rawId) ||
    bucketIds.some(id => /^gemini-/i.test(id))
  ) {
    base = 'gemini';
  } else if (
    /claude|gpt/i.test(name) ||
    /^claude-gpt$/i.test(rawId) ||
    bucketIds.some(id => /^3p-/i.test(id))
  ) {
    base = 'claude-gpt';
  } else {
    base = slugify(rawId || name, `group-${index + 1}`);
  }

  let candidate = base;
  let suffix = 2;
  while (seen.has(candidate)) {
    candidate = `${base}-${suffix++}`;
  }
  seen.add(candidate);
  return candidate;
}

function sanitizeBucket(bucket, windowMinutes) {
  if (!bucket || typeof bucket !== 'object') return null;
  const usedPercent = fractionToUsedPercent(bucket.remaining_fraction);
  const ts = timestamp(bucket.reset_time);
  return {
    usedPercent,
    windowMinutes,
    ...(ts !== null ? { resetsAt: new Date(ts).toISOString() } : {}),
  };
}

function sanitizeWindow(window, defaultMinutes) {
  if (!window || typeof window !== 'object') return null;
  const usedPercent = percentage(window);
  const windowMinutes =
    typeof window.windowMinutes === 'number' &&
    Number.isFinite(window.windowMinutes) &&
    window.windowMinutes > 0
      ? window.windowMinutes
      : defaultMinutes;
  const ts = timestamp(window.resetsAt);
  return {
    usedPercent,
    windowMinutes,
    ...(ts !== null ? { resetsAt: new Date(ts).toISOString() } : {}),
  };
}

function bucketKind(bucket) {
  if (!bucket || typeof bucket !== 'object') return null;
  const win = typeof bucket.window === 'string' ? bucket.window.trim().toLowerCase() : '';
  const label = `${win} ${typeof bucket.id === 'string' ? bucket.id : ''} ${typeof bucket.name === 'string' ? bucket.name : ''}`;
  if (win === '5h' || /5h|five.?hour/i.test(label)) return 'fiveHour';
  if (win === 'weekly' || /week/i.test(label)) return 'weekly';
  return null;
}

function resolveUpdatedAt(value) {
  if (value instanceof Date && Number.isFinite(+value)) return value.toISOString();
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value).toISOString();
  const ts = timestamp(value);
  return ts !== null ? new Date(ts).toISOString() : null;
}

// Whitelist Antigravity quota groups and windows; never persist emails, tokens, or raw CLI output.
export function sanitize(raw, updatedAt) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.error && raw.retained !== true) return null;

  let rawGroups = null;
  let isAlreadySanitized = false;
  let resolvedUpdatedAt = null;

  if (Array.isArray(raw.command?.data?.groups)) {
    if (raw.status !== undefined && raw.status !== 'SUCCESS') return null;
    rawGroups = raw.command.data.groups;
    resolvedUpdatedAt = resolveUpdatedAt(updatedAt);
  } else if (
    (!raw.provider || raw.provider === 'antigravity') &&
    Array.isArray(raw.usage?.groups)
  ) {
    isAlreadySanitized = true;
    rawGroups = raw.usage.groups;
    resolvedUpdatedAt = resolveUpdatedAt(raw.usage.updatedAt) ?? resolveUpdatedAt(updatedAt);
  } else {
    return null;
  }

  const seenIds = new Set();
  const groups = [];
  for (const [index, group] of rawGroups.slice(0, 16).entries()) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
    const id = deriveGroupId(group, index, seenIds);
    const name =
      typeof group.name === 'string' && group.name.trim()
        ? group.name.trim().slice(0, 80)
        : id;
    const models = extractModels(group);

    let fiveHour = null;
    let weekly = null;
    if (isAlreadySanitized && !Array.isArray(group.buckets)) {
      fiveHour = sanitizeWindow(group.fiveHour, 300);
      weekly = sanitizeWindow(group.weekly, 10080);
    } else if (Array.isArray(group.buckets)) {
      for (const bucket of group.buckets) {
        const kind = bucketKind(bucket);
        if (kind === 'fiveHour' && !fiveHour) fiveHour = sanitizeBucket(bucket, 300);
        else if (kind === 'weekly' && !weekly) weekly = sanitizeBucket(bucket, 10080);
      }
    }

    groups.push({ id, name, models, fiveHour, weekly });
  }

  const hasValidMetric = groups.some(
    group => percentage(group.fiveHour) !== null || percentage(group.weekly) !== null,
  );
  if (groups.length === 0 || !hasValidMetric) return null;

  return {
    schemaVersion: 2,
    provider: 'antigravity',
    usage: {
      ...(resolvedUpdatedAt ? { updatedAt: resolvedUpdatedAt } : {}),
      groups,
    },
  };
}

export class Collector {
  constructor({
    execute = run,
    timeout = 45000,
    agy = process.env.AGY_BIN || 'agy',
    cwd = tmpdir(),
  } = {}) {
    Object.assign(this, { execute, timeout, agy, cwd });
    this.state = {
      failures: 0,
      nextAttempt: 0,
      lastGood: null,
      error: null,
      lastAttemptAt: null,
      lastSuccessAt: null,
    };
  }

  restore(snapshot) {
    this.state.lastGood = sanitize(snapshot);
  }

  async query(now = Date.now()) {
    const result = await this.execute(
      this.agy,
      ['-p', '/usage', '--output-format', 'json'],
      {
        timeout: this.timeout,
        cwd: this.cwd,
        env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
      },
    );
    if (result.reason) {
      return { error: result.reason === 'timeout' ? 'timeout' : 'query_failed' };
    }
    try {
      const data = JSON.parse(result.stdout);
      if (data && typeof data === 'object' && !Array.isArray(data)) {
        if (data.error || (data.status !== undefined && data.status !== 'SUCCESS')) {
          const payload = data.error || data;
          return { error: classify(payload), retryAfter: this.retryAfter(payload) };
        }
        if (result.code === 0) {
          const clean = sanitize(data, new Date(now).toISOString());
          if (clean) return { record: clean };
        }
      }
    } catch {}
    const combined = `${result.stderr || ''} ${result.stdout || ''}`;
    return { error: classify(combined), retryAfter: this.retryAfter(combined) };
  }

  retryAfter(value) {
    const match = String(typeof value === 'string' ? value : JSON.stringify(value ?? '')).match(
      /retry[ _-]?after["':=\s]+(\d+)/i,
    );
    return match ? Math.min(86400000, Number(match[1]) * 1000) : 0;
  }

  async collect(now = Date.now()) {
    const s = this.state;
    if (now < s.nextAttempt) return this.snapshot();
    const result = await this.query(now);
    s.lastAttemptAt = new Date(now).toISOString();
    if (result.record) {
      s.lastGood = result.record;
      s.error = null;
      s.failures = 0;
      s.nextAttempt = 0;
      s.lastSuccessAt = new Date(now).toISOString();
    } else {
      s.error = result.error;
      s.failures++;
      const delay =
        result.error === 'authentication_required'
          ? 900000
          : Math.min(900000, 120000 * 2 ** Math.min(s.failures - 1, 4));
      s.nextAttempt = now + Math.max(delay, result.retryAfter || 0);
    }
    return this.snapshot();
  }

  snapshot() {
    const s = this.state;
    return {
      schemaVersion: 2,
      provider: 'antigravity',
      ...(s.lastGood ? { usage: s.lastGood.usage } : {}),
      ...(s.error ? { error: { code: s.error } } : {}),
      collection: {
        lastAttemptAt: s.lastAttemptAt || null,
        lastSuccessAt: s.lastSuccessAt || null,
        nextAttemptAt: s.nextAttempt ? new Date(s.nextAttempt).toISOString() : null,
      },
      retained: Boolean(s.error && s.lastGood),
    };
  }
}
