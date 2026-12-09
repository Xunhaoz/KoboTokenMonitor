import { Resvg } from '@resvg/resvg-js';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeSnapshot, timestamp } from './usage-model.mjs';

// A fixed-resolution e-paper layout: no Chromium, remote fonts, or model calls.
const WIDTH = 1072;
const HEIGHT = 1448;
const BODY_TOP = 207;
const BODY_BOTTOM = 1372;
const BODY_HEIGHT = BODY_BOTTOM - BODY_TOP;

const colors = {
  bg: '#FFFFFF',
  ink: '#171717',
  muted: '#555555',
  line: '#D3D3D3',
  hairline: '#E6E6E6',
  track: '#EBEBEB',
  green: '#42836B',
  orange: '#B66E45',
  slate: '#4B6B8A',
  plum: '#7A5C88',
  red: '#AE4940',
};

const GROUP_PALETTE = [colors.green, colors.orange, colors.slate, colors.plum];
const ALERT_STATES = new Set(['error', 'authentication_required', 'stale', 'quota_reached']);

const LAYOUTS = {
  standard: {
    height: 510,
    stripeW: 12,
    cx: 98,
    cw: 910,
    titleY: 40,
    titleSize: 38,
    titleMaxUnits: 30,
    captionY: 38,
    captionSize: 26,
    modelsY: 76,
    modelsSize: 22,
    modelsMaxUnits: 70,
    hairlineY: 96,
    fiveLabelY: 148,
    fiveLabelSize: 30,
    heroY: 278,
    heroSize: 128,
    heroMetaLabelY: 224,
    heroMetaLabelSize: 26,
    heroResetY: 272,
    heroResetSize: 28,
    fiveBarY: 304,
    fiveBarH: 30,
    fiveBarTextSize: 21,
    fiveBarTextOffset: 22,
    weekLabelY: 408,
    weekLabelSize: 30,
    weekPctSize: 42,
    weekBarY: 430,
    weekBarH: 24,
    weekBarTextSize: 19,
    weekBarTextOffset: 18,
    weekResetY: 496,
    weekResetSize: 26,
  },
  medium: {
    height: 342,
    stripeW: 10,
    cx: 94,
    cw: 914,
    titleY: 32,
    titleSize: 32,
    titleMaxUnits: 34,
    captionY: 30,
    captionSize: 23,
    modelsY: 60,
    modelsSize: 19,
    modelsMaxUnits: 80,
    hairlineY: 74,
    fiveLabelY: 108,
    fiveLabelSize: 24,
    heroY: 194,
    heroSize: 82,
    heroMetaLabelY: 158,
    heroMetaLabelSize: 22,
    heroResetY: 190,
    heroResetSize: 24,
    fiveBarY: 210,
    fiveBarH: 22,
    fiveBarTextSize: 17,
    fiveBarTextOffset: 17,
    weekLabelY: 278,
    weekLabelSize: 24,
    weekPctSize: 32,
    weekBarY: 292,
    weekBarH: 18,
    weekBarTextSize: 15,
    weekBarTextOffset: 14,
    weekResetY: 336,
    weekResetSize: 21,
  },
  compact: {
    height: 266,
    stripeW: 10,
    cx: 94,
    cw: 914,
    titleY: 26,
    titleSize: 28,
    titleMaxUnits: 38,
    captionY: 25,
    captionSize: 21,
    modelsY: 50,
    modelsSize: 17,
    modelsMaxUnits: 88,
    hairlineY: 62,
    fiveLabelY: 90,
    fiveLabelSize: 21,
    heroY: 150,
    heroSize: 58,
    heroMetaLabelY: 122,
    heroMetaLabelSize: 19,
    heroResetY: 148,
    heroResetSize: 21,
    fiveBarY: 162,
    fiveBarH: 16,
    fiveBarTextSize: 14,
    fiveBarTextOffset: 13,
    weekLabelY: 212,
    weekLabelSize: 21,
    weekPctSize: 26,
    weekBarY: 222,
    weekBarH: 14,
    weekBarTextSize: 13,
    weekBarTextOffset: 11,
    weekResetY: 262,
    weekResetSize: 18,
  },
};

export function escapeXml(value) {
  return String(value).replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;',
  }[c]));
}

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function charWidthUnits(char) {
  const code = char.codePointAt(0);
  if (code === undefined) return 0;
  // CJK & fullwidth characters are roughly ~1.85x the width of average Latin glyphs.
  if (
    (code >= 0x1100 && code <= 0x11ff) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7af) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6)
  ) {
    return 1.85;
  }
  return 1;
}

export function truncateVisual(value, maxUnits) {
  const raw = cleanText(value);
  if (!raw) return '';
  let units = 0;
  let result = '';
  for (const ch of raw) {
    const w = charWidthUnits(ch);
    if (units + w > maxUnits) {
      return result.trimEnd() + '…';
    }
    result += ch;
    units += w;
  }
  return result;
}

export function formatPercent(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  if (n >= 100) return '100%';
  if (n > 99) return '99%';
  if (n <= 0) return '0%';
  return `${Math.round(n)}%`;
}

function groupAccent(group, index) {
  const id = String(group?.id || '').toLowerCase();
  const name = String(group?.name || '').toLowerCase();
  if (id === 'gemini' || id.includes('gemini') || name.includes('gemini')) return colors.green;
  if (id === 'claude-gpt' || /claude|gpt|3p/.test(id) || /claude|gpt/.test(name)) return colors.orange;
  return GROUP_PALETTE[index % GROUP_PALETTE.length];
}

function taipeiParts(date) {
  return Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date).map(p => [p.type, p.value]),
  );
}

function text(x, y, value, size = 32, weight = 400, fill = colors.ink, anchor = 'start', extra = '') {
  const attrs = extra ? ` ${extra}` : '';
  return `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${attrs}>${escapeXml(value)}</text>`;
}

function rect(x, y, w, h, fill, rx = 0) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}"/>`;
}

function rule(y) {
  return rect(64, y, 944, 2, colors.line);
}

function meter(x, y, width, height, value, color, emptyTextSize, emptyTextOffset) {
  const track = rect(x, y, width, height, colors.track, 4);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return track + text(x + width / 2, y + emptyTextOffset, '無資料', emptyTextSize, 400, colors.muted, 'middle');
  }
  const clamped = Math.max(0, Math.min(100, value));
  const fillW = Number(((width * clamped) / 100).toFixed(2));
  if (fillW <= 0) return track;
  return track + rect(x, y, fillW, height, color, 4);
}

function formatReset(stamp, now, dateParts) {
  const ms = timestamp(stamp);
  if (ms === null) return '重置時間未提供';
  if (ms <= +now) return '重置時間已到 · 等待新資料';
  const p = taipeiParts(new Date(ms));
  const sameDay = p.day === dateParts.day && p.month === dateParts.month && p.year === dateParts.year;
  return `${sameDay ? '今天' : `${Number(p.month)}/${Number(p.day)}`} ${p.hour}:${p.minute} 重置`;
}

function formatMeasured(updatedAt) {
  const ms = typeof updatedAt === 'number' && Number.isFinite(updatedAt) ? updatedAt : timestamp(updatedAt);
  if (ms === null) return '更新時間未提供';
  const p = taipeiParts(new Date(ms));
  return `資料 ${p.month}/${p.day} ${p.hour}:${p.minute}`;
}

function renderGroupCard(group, index, layout, now, dateParts) {
  const accent = groupAccent(group, index);
  const title = truncateVisual(group.name || group.id || `Group ${index + 1}`, layout.titleMaxUnits);
  const modelsList = Array.isArray(group.models)
    ? group.models.map(cleanText).filter(Boolean)
    : [];
  const modelsText = modelsList.length
    ? truncateVisual(modelsList.join(' · '), layout.modelsMaxUnits)
    : '';
  const alert = ALERT_STATES.has(group.state);
  const caption = cleanText(group.caption || '');

  const fiveVal = typeof group.fiveHour?.usedPercent === 'number' && Number.isFinite(group.fiveHour.usedPercent)
    ? group.fiveHour.usedPercent
    : null;
  const weekVal = typeof group.weekly?.usedPercent === 'number' && Number.isFinite(group.weekly.usedPercent)
    ? group.weekly.usedPercent
    : null;
  const fiveFull = fiveVal !== null && fiveVal >= 100;
  const weekFull = weekVal !== null && weekVal >= 100;

  const rightX = 1008;
  const cx = layout.cx;
  const cw = layout.cw;

  return [
    rect(64, 0, layout.stripeW, layout.height, accent, 3),
    text(cx, layout.titleY, title, layout.titleSize, 500, colors.ink, 'start'),
    caption ? text(rightX, layout.captionY, caption, layout.captionSize, 500, alert ? colors.red : colors.muted, 'end') : '',
    modelsText ? text(cx, layout.modelsY, modelsText, layout.modelsSize, 400, colors.muted, 'start') : '',
    rect(cx, layout.hairlineY, cw, 1, colors.hairline),

    text(cx, layout.fiveLabelY, '五小時額度', layout.fiveLabelSize, 500, colors.ink, 'start'),
    text(cx, layout.heroY, formatPercent(fiveVal), layout.heroSize, 500, colors.ink, 'start'),
    text(rightX, layout.heroMetaLabelY, fiveVal === null ? '等待有效資料' : '已使用', layout.heroMetaLabelSize, 400, colors.muted, 'end'),
    text(rightX, layout.heroResetY, fiveVal === null ? '—' : formatReset(group.fiveHour?.resetsAt, now, dateParts), layout.heroResetSize, 400, colors.ink, 'end'),
    meter(cx, layout.fiveBarY, cw, layout.fiveBarH, fiveVal, fiveFull ? colors.red : accent, layout.fiveBarTextSize, layout.fiveBarTextOffset),

    text(cx, layout.weekLabelY, '本週額度', layout.weekLabelSize, 500, colors.ink, 'start'),
    text(rightX, layout.weekLabelY, weekVal === null ? '—' : `${formatPercent(weekVal)} 已使用`, layout.weekPctSize, 500, colors.ink, 'end'),
    meter(cx, layout.weekBarY, cw, layout.weekBarH, weekVal, weekFull ? colors.red : accent, layout.weekBarTextSize, layout.weekBarTextOffset),
    text(cx, layout.weekResetY, weekVal === null ? '等待下一次成功更新' : formatReset(group.weekly?.resetsAt, now, dateParts), layout.weekResetSize, 400, colors.muted, 'start'),
  ].filter(Boolean).join('\n    ');
}

export function renderDashboardSvg(model, now) {
  const dateParts = taipeiParts(now);
  const groups = Array.isArray(model?.groups) ? model.groups : [];
  const count = groups.length;

  let body = '';
  if (count === 0) {
    body = text(WIDTH / 2, 780, cleanText(model?.caption) || '尚無額度資料', 40, 500, colors.muted, 'middle');
  } else {
    const layout = count <= 2 ? LAYOUTS.standard : count === 3 ? LAYOUTS.medium : LAYOUTS.compact;
    const cell = BODY_HEIGHT / count;
    const scale = Math.min(1, (cell * 0.94) / layout.height);
    const offsetX = Number(((WIDTH - WIDTH * scale) / 2).toFixed(2));

    body = groups.map((group, index) => {
      const cellTop = BODY_TOP + index * cell;
      const offsetY = Number((cellTop + (cell - layout.height * scale) / 2).toFixed(2));
      const transform = scale === 1
        ? `translate(0 ${offsetY})`
        : `translate(${offsetX} ${offsetY}) scale(${scale.toFixed(4)})`;
      const card = `<g transform="${transform}">\n    ${renderGroupCard(group, index, layout, now, dateParts)}\n  </g>`;
      const divider = index < count - 1 ? `\n  ${rule(Math.round(BODY_TOP + (index + 1) * cell))}` : '';
      return card + divider;
    }).join('\n  ');
  }

  const footerLeft = `Antigravity 額度 · 已使用百分比 · ${formatMeasured(model?.updatedAt)}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="Antigravity 額度一覽">
  <rect width="${WIDTH}" height="${HEIGHT}" fill="${colors.bg}"/>
  <g font-family="Arial, Noto Sans CJK TC, Heiti TC, sans-serif">
    ${text(64, 76, 'ANTIGRAVITY QUOTA', 26, 500, colors.muted, 'start', 'letter-spacing="4"')}
    ${text(1008, 76, `${dateParts.year} / ${dateParts.month} / ${dateParts.day}`, 27, 400, colors.muted, 'end')}
    ${text(64, 162, '額度一覽', 64, 500, colors.ink, 'start')}
    ${text(1008, 158, `${dateParts.hour}:${dateParts.minute}`, 51, 500, colors.ink, 'end')}
    ${rule(205)}
    ${body}
    ${rule(1372)}
    ${text(64, 1418, footerLeft, 24, 400, colors.muted, 'start')}
    ${text(1008, 1418, 'Asia/Taipei', 24, 400, colors.muted, 'end')}
  </g>
</svg>`;
}

function parseOption(argv, name, fallback) {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  if (!argv[index + 1] || argv[index + 1].startsWith('--')) throw Error(`Missing ${name}`);
  return argv[index + 1];
}

async function main() {
  const argv = process.argv.slice(2);
  const input = parseOption(argv, '--input', 'fixtures/usage.json');
  const output = resolve(parseOption(argv, '--output', 'output/usage.png'));
  const at = parseOption(argv, '--at', 'snapshot');

  let record = null;
  let inputError = null;
  try {
    const raw = JSON.parse(await readFile(input, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid input shape');
    record = raw;
  } catch (error) {
    inputError = 'Unable to read usage data';
    console.error(`Usage input unavailable (${error.code || error.name}); rendering error state.`);
  }

  const snapshotStamp = timestamp(record?.usage?.updatedAt);
  const now = at === 'now'
    ? new Date()
    : at === 'snapshot'
      ? new Date(snapshotStamp ?? Date.now())
      : new Date(at);
  if (!Number.isFinite(+now)) throw Error('Invalid --at timestamp');

  const model = normalizeSnapshot(record, now, inputError);
  const svg = renderDashboardSvg(model, now);

  const fontPaths = [
    process.env.KOBO_FONT,
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
    '/System/Library/Fonts/STHeiti Light.ttc',
    '/System/Library/Fonts/STHeiti Medium.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc',
  ].filter(p => p && existsSync(p));

  const renderer = new Resvg(svg, {
    font: { fontFiles: fontPaths, loadSystemFonts: false, defaultFontFamily: 'Arial' },
  });
  const rendered = renderer.render();

  await mkdir(dirname(output), { recursive: true });
  const pngTmp = `${output}.${process.pid}.tmp`;
  await writeFile(pngTmp, rendered.asPng());
  await rename(pngTmp, output);

  const svgPath = /\.png$/i.test(output) ? output.replace(/\.png$/i, '.svg') : `${output}.svg`;
  const svgTmp = `${svgPath}.${process.pid}.tmp`;
  await writeFile(svgTmp, svg);
  await rename(svgTmp, svgPath);

  console.log(JSON.stringify({
    output,
    width: rendered.width,
    height: rendered.height,
    referenceTime: now.toISOString(),
    mode: at,
    state: model.state,
    groups: Object.fromEntries((model.groups || []).map(g => [g.id, g.state])),
  }, null, 2));
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  await main();
}
