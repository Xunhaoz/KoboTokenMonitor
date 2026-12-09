import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GROUPS,
  normalizeSnapshot,
  percentage,
  timestamp,
} from './usage-model.mjs';

const now = new Date('2026-12-09T09:30:00.000Z');

const sampleGroups = [
  {
    id: 'gemini',
    name: 'Gemini Models',
    models: ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Gemini 4 Hydrogen'],
    fiveHour: {
      usedPercent: 3.38,
      windowMinutes: 300,
      resetsAt: '2026-12-09T10:32:52Z',
    },
    weekly: {
      usedPercent: 67.03,
      windowMinutes: 10080,
      resetsAt: '2026-12-13T02:06:50Z',
    },
  },
  {
    id: 'claude-gpt',
    name: 'Claude and GPT models',
    models: ['Claude Opus 5.5', 'Claude Sonnet 5.5'],
    fiveHour: {
      usedPercent: 0,
      windowMinutes: 300,
      resetsAt: '2026-12-09T14:28:16Z',
    },
    weekly: {
      usedPercent: 91.28,
      windowMinutes: 10080,
      resetsAt: '2026-12-12T04:42:25Z',
    },
  },
];

const validRecord = {
  schemaVersion: 2,
  provider: 'antigravity',
  usage: {
    updatedAt: now.toISOString(),
    groups: sampleGroups,
  },
  retained: false,
};

test('percentage validates 0..100 finite numbers and rejects invalid values', () => {
  assert.equal(percentage({ usedPercent: 0 }), 0);
  assert.equal(percentage({ usedPercent: 100 }), 100);
  assert.equal(percentage({ usedPercent: 3.38 }), 3.38);
  for (const usedPercent of [null, undefined, '0', -0.01, -1, 100.01, 101, NaN, Infinity]) {
    assert.equal(percentage({ usedPercent }), null);
  }
  assert.equal(percentage(null), null);
});

test('timestamp parses valid ISO strings and rejects invalid inputs', () => {
  assert.equal(timestamp('2026-12-09T09:30:00.000Z'), +now);
  for (const bad of [null, undefined, 123456, '', 'not-a-date']) {
    assert.equal(timestamp(bad), null);
  }
});

test('DEFAULT_GROUPS exposes Gemini and Claude/GPT defaults', () => {
  assert.equal(DEFAULT_GROUPS.length, 2);
  assert.deepEqual(
    DEFAULT_GROUPS.map(g => ({ id: g.id, name: g.name, models: [...g.models] })),
    [
      { id: 'gemini', name: 'Gemini Models', models: [] },
      { id: 'claude-gpt', name: 'Claude and GPT models', models: [] },
    ],
  );
});

test('missing, null, array, or wrong-provider snapshots never fake zero', () => {
  for (const bad of [null, undefined, {}, [], [{ provider: 'codex' }], { provider: 'codex', usage: validRecord.usage }]) {
    const model = normalizeSnapshot(bad, now);
    assert.equal(model.provider, 'antigravity');
    assert.equal(model.state, 'missing');
    assert.equal(model.caption, '尚無額度資料');
    assert.equal(model.updatedAt, null);
    assert.equal(model.quotaReached, false);
    assert.equal(model.groups.length, 2);
    assert.equal(model.groups[0].fiveHour.usedPercent, null);
    assert.equal(model.groups[0].weekly.usedPercent, null);
    assert.equal(model.groups[1].state, 'missing');
  }
});

test('valid two-group snapshot preserves zero, decimals, models, and ok state', () => {
  const model = normalizeSnapshot(validRecord, now);
  assert.equal(model.state, 'ok');
  assert.equal(model.caption, '額度正常');
  assert.equal(model.updatedAt, +now);
  assert.equal(model.retained, false);
  assert.equal(model.quotaReached, false);
  assert.equal(model.groups.length, 2);
  assert.equal(model.groups[0].id, 'gemini');
  assert.deepEqual(model.groups[0].models, ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Gemini 4 Hydrogen']);
  assert.equal(model.groups[0].fiveHour.usedPercent, 3.38);
  assert.equal(model.groups[0].weekly.usedPercent, 67.03);
  assert.equal(model.groups[1].fiveHour.usedPercent, 0);
  assert.equal(model.groups[1].weekly.usedPercent, 91.28);
});

test('auth failure without retained hides unconfirmed usage values', () => {
  const model = normalizeSnapshot(
    { ...validRecord, error: { code: 401, message: 'Unauthorized' }, retained: false },
    now,
  );
  assert.equal(model.state, 'authentication_required');
  assert.equal(model.caption, '需要重新登入');
  assert.equal(model.updatedAt, null);
  assert.equal(model.quotaReached, false);
  for (const group of model.groups) {
    assert.equal(group.state, 'authentication_required');
    assert.equal(group.caption, '需要重新登入');
    assert.equal(group.fiveHour.usedPercent, null);
    assert.equal(group.fiveHour.resetsAt, null);
    assert.equal(group.weekly.usedPercent, null);
    assert.equal(group.weekly.resetsAt, null);
  }
});

test('input error produces error state with default groups and null values', () => {
  const model = normalizeSnapshot(null, now, 'Unable to read usage data');
  assert.equal(model.state, 'error');
  assert.equal(model.caption, '查詢失敗');
  assert.equal(model.groups.length, 2);
  assert.equal(model.groups[0].fiveHour.usedPercent, null);
});

test('stale threshold (> 600s) marks data stale while keeping values visible', () => {
  const atBoundary = normalizeSnapshot(validRecord, new Date(+now + 600_000));
  assert.equal(atBoundary.state, 'ok');

  const stale = normalizeSnapshot(validRecord, new Date(+now + 600_001));
  assert.equal(stale.state, 'stale');
  assert.equal(stale.caption, '資料已過期');
  assert.equal(stale.groups[0].state, 'stale');
  assert.equal(stale.groups[0].fiveHour.usedPercent, 3.38);
  assert.equal(stale.groups[1].fiveHour.usedPercent, 0);
});

test('future skew (> 300s), missing timestamp, or missing window produces partial state', () => {
  const atBoundary = normalizeSnapshot(validRecord, new Date(+now - 300_000));
  assert.equal(atBoundary.state, 'ok');

  const future = normalizeSnapshot(validRecord, new Date(+now - 300_001));
  assert.equal(future.state, 'partial');
  assert.equal(future.caption, '資料不完整');

  const noStamp = normalizeSnapshot(
    { provider: 'antigravity', usage: { groups: sampleGroups } },
    now,
  );
  assert.equal(noStamp.state, 'partial');

  const missingWindow = normalizeSnapshot(
    {
      provider: 'antigravity',
      usage: {
        updatedAt: now.toISOString(),
        groups: [
          {
            id: 'gemini',
            name: 'Gemini Models',
            models: [],
            fiveHour: { usedPercent: 60, windowMinutes: 300 },
            weekly: null,
          },
        ],
      },
    },
    now,
  );
  assert.equal(missingWindow.state, 'partial');
  assert.equal(missingWindow.groups[0].fiveHour.usedPercent, 60);
  assert.equal(missingWindow.groups[0].weekly.usedPercent, null);
});

test('quota exhaustion distinguishes weekly vs five-hour captions on groups', () => {
  const weeklyFull = normalizeSnapshot(
    {
      provider: 'antigravity',
      usage: {
        updatedAt: now.toISOString(),
        groups: [
          {
            id: 'gemini',
            name: 'Gemini Models',
            models: [],
            fiveHour: { usedPercent: 0, windowMinutes: 300 },
            weekly: { usedPercent: 100, windowMinutes: 10080 },
          },
          sampleGroups[1],
        ],
      },
    },
    now,
  );
  assert.equal(weeklyFull.state, 'quota_reached');
  assert.equal(weeklyFull.caption, '額度已滿');
  assert.equal(weeklyFull.quotaReached, true);
  assert.equal(weeklyFull.groups[0].state, 'quota_reached');
  assert.equal(weeklyFull.groups[0].caption, '週額度已滿');
  assert.equal(weeklyFull.groups[0].fiveHour.usedPercent, 0);
  assert.equal(weeklyFull.groups[1].state, 'ok');

  const fiveHourFull = normalizeSnapshot(
    {
      provider: 'antigravity',
      usage: {
        updatedAt: now.toISOString(),
        groups: [
          {
            id: 'gemini',
            name: 'Gemini Models',
            models: [],
            fiveHour: { usedPercent: 100, windowMinutes: 300 },
            weekly: { usedPercent: 40, windowMinutes: 10080 },
          },
        ],
      },
    },
    now,
  );
  assert.equal(fiveHourFull.state, 'quota_reached');
  assert.equal(fiveHourFull.caption, '額度已滿');
  assert.equal(fiveHourFull.groups[0].caption, '五小時額度已滿');
  assert.equal(fiveHourFull.groups.length, 1);
});

test('retained snapshot preserves measurements under auth and non-auth errors', () => {
  const original = '2026-12-09T09:00:00.000Z';
  const base = {
    provider: 'antigravity',
    retained: true,
    usage: { updatedAt: original, groups: sampleGroups },
  };

  const authModel = normalizeSnapshot(
    { ...base, error: { code: 'authentication_required' } },
    now,
  );
  assert.equal(authModel.state, 'authentication_required');
  assert.equal(authModel.retained, true);
  assert.equal(authModel.updatedAt, Date.parse(original));
  assert.equal(authModel.groups[0].fiveHour.usedPercent, 3.38);
  assert.equal(authModel.groups[0].fiveHour.resetsAt, '2026-12-09T10:32:52.000Z');

  const netModel = normalizeSnapshot(
    { ...base, error: { code: 'query_failed' } },
    now,
  );
  assert.equal(netModel.state, 'stale');
  assert.equal(netModel.caption, '資料已過期');
  assert.equal(netModel.retained, true);
  assert.equal(netModel.groups[1].weekly.usedPercent, 91.28);
});
