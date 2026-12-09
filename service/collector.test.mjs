import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { Collector, sanitize, classify } from './collector.mjs';
import { normalizeSnapshot } from '../usage-model.mjs';

const now = Date.parse('2026-12-09T09:28:14.000Z');

const agyPayload = {
  status: 'SUCCESS',
  command: {
    name: 'usage',
    data: {
      accountEmail: 'private@example.com',
      token: 'secret-token',
      groups: [
        {
          name: 'Gemini Models',
          description:
            'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen',
          extra: 'should-not-persist',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.3296864,
              reset_time: '2026-12-13T02:06:50Z',
              secret: 'bucket-secret',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.9661987,
              reset_time: '2026-12-09T10:32:52Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.0872059,
              reset_time: '2026-12-12T04:42:25Z',
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 1,
              reset_time: '2026-12-09T14:28:16Z',
            },
          ],
        },
      ],
    },
  },
};

const okResponse = (payload = agyPayload) => ({
  code: 0,
  stdout: JSON.stringify(payload),
  stderr: '',
});

test('classify maps auth, rate limit, timeout, and generic failures', () => {
  for (const text of [
    'HTTP 401 Unauthorized',
    'Not logged in. Run agy login.',
    'Please sign in to Antigravity',
    'Missing credentials in keyring',
    'OAuth token has expired',
    'expired token',
    'GEMINI_API_KEY mode does not support /usage',
  ]) {
    assert.equal(classify(text), 'authentication_required', text);
  }
  assert.equal(classify('429 Too Many Requests'), 'rate_limited');
  assert.equal(classify('rate limit exceeded'), 'rate_limited');
  assert.equal(classify('request timed out'), 'timeout');
  assert.equal(classify('unexpected network failure'), 'query_failed');
});

test('sanitize converts real agy output, strips secrets, and handles round-trip restore', () => {
  const clean = sanitize(agyPayload, new Date(now).toISOString());
  assert.equal(clean.schemaVersion, 2);
  assert.equal(clean.provider, 'antigravity');
  assert.equal(clean.usage.updatedAt, '2026-12-09T09:28:14.000Z');
  assert.equal(clean.usage.groups.length, 2);

  assert.equal(clean.usage.groups[0].id, 'gemini');
  assert.deepEqual(clean.usage.groups[0].models, [
    'Gemini 4 Neon',
    'Gemini 4 Carbon',
    'Gemini 4 Hydrogen',
  ]);
  assert.equal(clean.usage.groups[0].fiveHour.usedPercent, 3.38);
  assert.equal(clean.usage.groups[0].fiveHour.windowMinutes, 300);
  assert.equal(clean.usage.groups[0].fiveHour.resetsAt, '2026-12-09T10:32:52.000Z');
  assert.equal(clean.usage.groups[0].weekly.usedPercent, 67.03);
  assert.equal(clean.usage.groups[0].weekly.windowMinutes, 10080);

  assert.equal(clean.usage.groups[1].id, 'claude-gpt');
  assert.deepEqual(clean.usage.groups[1].models, ['Claude Opus 5.5', 'Claude Sonnet 5.5']);
  assert.equal(clean.usage.groups[1].fiveHour.usedPercent, 0);
  assert.equal(clean.usage.groups[1].weekly.usedPercent, 91.28);

  assert.doesNotMatch(JSON.stringify(clean), /private@example|secret|should-not-persist|command/);

  // Re-sanitizing an already-sanitized snapshot preserves all data identically.
  assert.deepEqual(sanitize(clean), clean);
});

test('sanitize preserves exact 0 and 100 without faking boundaries or invalid fractions', () => {
  const raw = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Custom Experimental Models',
            description: 'Unrelated description containing private@example.com',
            buckets: [
              { id: 'c-5h', window: '5h', remaining_fraction: 0, reset_time: 'not-a-timestamp' },
              { id: 'c-w', window: 'weekly', remaining_fraction: 0.00001 },
            ],
          },
          {
            name: 'Edge Fraction Group',
            description:
              'Models within this group: ' +
              Array.from({ length: 15 }, (_, i) => `Model-${i}-${'x'.repeat(80)}`).join(', '),
            buckets: [
              { id: 'e-5h', window: '5h', remaining_fraction: 0.99999 },
              { id: 'e-w', window: 'weekly', remaining_fraction: 1.5 },
            ],
          },
        ],
      },
    },
  };
  const clean = sanitize(raw, new Date(now).toISOString());
  assert.equal(clean.usage.groups[0].id, 'custom-experimental-models');
  assert.deepEqual(clean.usage.groups[0].models, []);
  assert.equal(clean.usage.groups[0].fiveHour.usedPercent, 100);
  assert.equal('resetsAt' in clean.usage.groups[0].fiveHour, false);
  assert.equal(clean.usage.groups[0].weekly.usedPercent, 99.99);

  assert.equal(clean.usage.groups[1].models.length, 12);
  assert.equal(clean.usage.groups[1].models[0].length, 64);
  assert.equal(clean.usage.groups[1].fiveHour.usedPercent, 0.01);
  assert.equal(clean.usage.groups[1].weekly.usedPercent, null);
  assert.doesNotMatch(JSON.stringify(clean), /private@example/);
});

test('Collector invokes agy with json flag, auto-update disabled, and tmpdir cwd', async () => {
  let seen;
  const c = new Collector({
    agy: '/custom/bin/agy',
    execute: async (command, args, options) => {
      seen = { command, args, options };
      return okResponse();
    },
  });
  const snap = await c.collect(now);
  assert.equal(seen.command, '/custom/bin/agy');
  assert.deepEqual(seen.args, ['-p', '/usage', '--output-format', 'json']);
  assert.equal(seen.options.cwd, tmpdir());
  assert.equal(seen.options.env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  assert.equal(snap.retained, false);
  assert.equal(snap.collection.lastSuccessAt, new Date(now).toISOString());
  assert.equal(snap.collection.nextAttemptAt, null);
});

test('network failure retains original measurement and applies exponential backoff (2/4/8/15m)', async () => {
  let calls = 0;
  const c = new Collector({
    execute: async () =>
      ++calls === 1 ? okResponse() : { code: 1, stdout: '', stderr: 'network failure' },
  });
  await c.collect(now);

  // Failure 1 -> 2 min backoff
  let t = now + 60_000;
  let r = await c.collect(t);
  assert.equal(r.retained, true);
  assert.equal(r.error.code, 'query_failed');
  assert.equal(r.usage.updatedAt, new Date(now).toISOString());
  assert.equal(Date.parse(r.collection.nextAttemptAt), t + 120_000);
  assert.equal(normalizeSnapshot(r, new Date(t)).state, 'stale');

  // Calling before nextAttemptAt skips CLI execution
  await c.collect(t + 119_999);
  assert.equal(calls, 2);

  // Failure 2 -> 4 min
  t += 120_000;
  r = await c.collect(t);
  assert.equal(calls, 3);
  assert.equal(Date.parse(r.collection.nextAttemptAt), t + 240_000);

  // Failure 3 -> 8 min
  t += 240_000;
  r = await c.collect(t);
  assert.equal(Date.parse(r.collection.nextAttemptAt), t + 480_000);

  // Failure 4 -> capped at 15 min
  t += 480_000;
  r = await c.collect(t);
  assert.equal(Date.parse(r.collection.nextAttemptAt), t + 900_000);
});

test('authentication failure backs off 15 minutes immediately without retrying early', async () => {
  let calls = 0;
  const c = new Collector({
    execute: async () => {
      calls++;
      return {
        code: 1,
        stdout: JSON.stringify({ status: 'ERROR', error: { code: 401, message: 'Not logged in' } }),
        stderr: '',
      };
    },
  });
  const r = await c.collect(now);
  assert.equal(r.error.code, 'authentication_required');
  assert.equal(r.retained, false);
  assert.equal(r.usage, undefined);
  assert.equal(Date.parse(r.collection.nextAttemptAt), now + 900_000);

  await c.collect(now + 120_000);
  assert.equal(calls, 1);
  await c.collect(now + 900_000);
  assert.equal(calls, 2);
});

test('rate limits respect Retry-After (capped at 24h) and malformed JSON stays unavailable', async () => {
  const c = new Collector({
    execute: async () => ({ code: 1, stdout: 'not json', stderr: '429 Retry-After: 600' }),
  });
  const r = await c.collect(now);
  assert.equal(r.error.code, 'rate_limited');
  assert.equal(Date.parse(r.collection.nextAttemptAt), now + 600_000);
  assert.equal(r.usage, undefined);

  const capped = new Collector({
    execute: async () => ({ code: 1, stdout: '', stderr: '429 Retry-After: 999999' }),
  });
  const r2 = await capped.collect(now);
  assert.equal(Date.parse(r2.collection.nextAttemptAt), now + 86_400_000);
});

test('restore keeps lastGood across restarts without setting lastSuccessAt and timeout retains it', async () => {
  const saved = sanitize(agyPayload, new Date(now).toISOString());
  const retainedOnDisk = { ...saved, error: { code: 'query_failed' }, retained: true };

  const c = new Collector({ execute: async () => ({ reason: 'timeout' }) });
  c.restore(retainedOnDisk);
  assert.equal(c.snapshot().usage.updatedAt, saved.usage.updatedAt);
  assert.equal(c.snapshot().collection.lastSuccessAt, null);

  const afterTimeout = await c.collect(now + 60_000);
  assert.equal(afterTimeout.error.code, 'timeout');
  assert.equal(afterTimeout.retained, true);
  assert.equal(afterTimeout.usage.updatedAt, saved.usage.updatedAt);
  assert.equal(Date.parse(afterTimeout.collection.nextAttemptAt), now + 180_000);

  // Unretained error snapshot on disk must never be restored as lastGood.
  const c2 = new Collector();
  c2.restore({ ...saved, error: { code: 'authentication_required' }, retained: false });
  assert.equal(c2.snapshot().usage, undefined);
});
