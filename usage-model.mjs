export function percentage(window) {
  const value = window?.usedPercent;
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? value
    : null;
}

export function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
}

export const DEFAULT_GROUPS = Object.freeze([
  Object.freeze({ id: 'gemini', name: 'Gemini Models', models: Object.freeze([]) }),
  Object.freeze({ id: 'claude-gpt', name: 'Claude and GPT models', models: Object.freeze([]) }),
]);

const STALE_MS = 600_000;
const FUTURE_MS = 300_000;

const CAPTIONS = {
  ok: '額度正常',
  missing: '尚無額度資料',
  error: '查詢失敗',
  authentication_required: '需要重新登入',
  stale: '資料已過期',
  partial: '資料不完整',
  quota_reached: '額度已滿',
};

const AUTH_ERROR_RE =
  /401|unauthori|authenticat|not[\s._-]*logged[\s._-]*in|\bsign[\s._-]*in\b|\blog[\s._-]*in\b|credentials|keyring|expired.{0,30}token|token.{0,30}expired|api[\s._-]*key/i;

function validIso(value) {
  const ts = timestamp(value);
  return ts !== null ? new Date(ts).toISOString() : null;
}

function validMinutes(window) {
  const value = window?.windowMinutes;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function safeSlug(value, fallback) {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return slug || fallback;
}

function normalizeModels(models) {
  if (!Array.isArray(models)) return [];
  return models
    .filter(item => typeof item === 'string')
    .map(item => item.trim().slice(0, 64))
    .filter(Boolean)
    .slice(0, 12);
}

export function normalizeSnapshot(record, now = new Date(), inputError = null) {
  const validRecord =
    record &&
    typeof record === 'object' &&
    !Array.isArray(record) &&
    (!record.provider || record.provider === 'antigravity')
      ? record
      : null;
  const usage =
    validRecord?.usage && typeof validRecord.usage === 'object' && !Array.isArray(validRecord.usage)
      ? validRecord.usage
      : {};
  const error = inputError || validRecord?.error || null;
  const message = typeof error === 'string' ? error : JSON.stringify(error || '');
  const authError = Boolean(error) && AUTH_ERROR_RE.test(message);
  const retained = !inputError && validRecord?.retained === true;
  const hide = Boolean(error && !retained);
  const nowMs = +now;
  const updatedAt = hide ? null : timestamp(usage.updatedAt);
  const stale = updatedAt !== null && nowMs - updatedAt > STALE_MS;
  const future = updatedAt !== null && updatedAt - nowMs > FUTURE_MS;

  const rawGroups = Array.isArray(usage.groups)
    ? usage.groups.filter(group => group && typeof group === 'object' && !Array.isArray(group))
    : [];
  const sourceGroups = rawGroups.length > 0 ? rawGroups : DEFAULT_GROUPS;

  const groups = sourceGroups.map((group, index) => {
    const id =
      typeof group.id === 'string' && group.id.trim()
        ? safeSlug(group.id, `group-${index + 1}`)
        : safeSlug(group.name, `group-${index + 1}`);
    const name =
      typeof group.name === 'string' && group.name.trim()
        ? group.name.trim().slice(0, 80)
        : id;
    const models = normalizeModels(group.models);
    const fiveHourPercent = hide ? null : percentage(group.fiveHour);
    const weeklyPercent = hide ? null : percentage(group.weekly);
    const fiveHour = {
      usedPercent: fiveHourPercent,
      resetsAt: hide ? null : validIso(group.fiveHour?.resetsAt),
      windowMinutes: hide ? null : validMinutes(group.fiveHour),
    };
    const weekly = {
      usedPercent: weeklyPercent,
      resetsAt: hide ? null : validIso(group.weekly?.resetsAt),
      windowMinutes: hide ? null : validMinutes(group.weekly),
    };
    const quotaReached = fiveHourPercent === 100 || weeklyPercent === 100;

    let state = 'ok';
    if (error) {
      state = authError ? 'authentication_required' : retained ? 'stale' : 'error';
    } else if (fiveHourPercent === null && weeklyPercent === null) {
      state = 'missing';
    } else if (stale) {
      state = 'stale';
    } else if (future || updatedAt === null || fiveHourPercent === null || weeklyPercent === null) {
      state = 'partial';
    } else if (quotaReached) {
      state = 'quota_reached';
    }

    const caption =
      state === 'quota_reached'
        ? weeklyPercent === 100
          ? '週額度已滿'
          : '五小時額度已滿'
        : CAPTIONS[state];

    return {
      id,
      name,
      models,
      state,
      caption,
      quotaReached,
      fiveHour,
      weekly,
    };
  });

  const quotaReached = groups.some(group => group.quotaReached);
  let state = 'ok';
  if (error) {
    state = authError ? 'authentication_required' : retained ? 'stale' : 'error';
  } else if (groups.every(group => group.state === 'missing')) {
    state = 'missing';
  } else if (stale) {
    state = 'stale';
  } else if (
    future ||
    updatedAt === null ||
    groups.some(group => group.state === 'partial' || group.state === 'missing')
  ) {
    state = 'partial';
  } else if (groups.some(group => group.state === 'quota_reached')) {
    state = 'quota_reached';
  }

  return {
    provider: 'antigravity',
    state,
    caption: CAPTIONS[state],
    updatedAt,
    retained,
    quotaReached,
    groups,
  };
}
