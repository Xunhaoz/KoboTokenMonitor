import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeXml, formatPercent, truncateVisual } from '../render-dashboard.mjs';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const rendererScript = resolve(root, 'render-dashboard.mjs');
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readPngDimensions(buffer) {
  assert.ok(buffer.length >= 24, 'PNG buffer must be at least 24 bytes');
  assert.ok(buffer.subarray(0, 8).equals(PNG_SIGNATURE), 'Output must have valid PNG signature');
  assert.equal(buffer.subarray(12, 16).toString('ascii'), 'IHDR', 'PNG must begin with IHDR chunk');
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

async function runRenderer(args) {
  const { stdout, stderr } = await execFileAsync(process.execPath, [rendererScript, ...args], {
    cwd: root,
    timeout: 30000,
  });
  return { meta: JSON.parse(stdout), stderr };
}

test('formatPercent avoids fake 100% rounding and distinguishes null from 0%', () => {
  assert.equal(formatPercent(null), '—');
  assert.equal(formatPercent(undefined), '—');
  assert.equal(formatPercent(NaN), '—');
  assert.equal(formatPercent(0), '0%');
  assert.equal(formatPercent(3.38), '3%');
  assert.equal(formatPercent(67.03), '67%');
  assert.equal(formatPercent(91.28), '91%');
  assert.equal(formatPercent(99.4), '99%');
  assert.equal(formatPercent(99.5), '99%');
  assert.equal(formatPercent(99.8), '99%');
  assert.equal(formatPercent(99.99), '99%');
  assert.equal(formatPercent(100), '100%');
});

test('escapeXml and truncateVisual safely handle special characters and long text', () => {
  assert.equal(
    escapeXml(`Claude & GPT <Beta> "v5" 'test'`),
    'Claude &amp; GPT &lt;Beta&gt; &quot;v5&quot; &apos;test&apos;',
  );
  assert.equal(truncateVisual('Gemini Models', 30), 'Gemini Models');
  const truncated = truncateVisual('Very Long Model Group Name That Exceeds Maximum Visual Width Limit', 20);
  assert.ok(truncated.endsWith('…'));
  assert.ok(truncated.length <= 21);
});

test('renders valid 2-group Antigravity snapshot at 1072x1448 with models, percentages, and XML escaping', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kobo-render-valid-'));
  try {
    const inputPath = join(dir, 'usage.json');
    const outputPath = join(dir, 'usage.png');
    const svgPath = join(dir, 'usage.svg');

    const snapshot = {
      schemaVersion: 2,
      provider: 'antigravity',
      usage: {
        updatedAt: '2026-12-09T09:28:14.000Z',
        groups: [
          {
            id: 'gemini',
            name: 'Gemini Models',
            models: ['Gemini 4 Neon', 'Gemini 4 Carbon', 'Gemini 4 Hydrogen'],
            fiveHour: { usedPercent: 3.38, windowMinutes: 300, resetsAt: '2026-12-09T10:32:52Z' },
            weekly: { usedPercent: 99.8, windowMinutes: 10080, resetsAt: '2026-12-13T02:06:50Z' },
          },
          {
            id: 'claude-gpt',
            name: 'Claude & GPT <Preview>',
            models: ['Claude Opus 5.5', 'Claude Sonnet "5.5"'],
            fiveHour: { usedPercent: 0, windowMinutes: 300, resetsAt: '2026-12-09T14:28:16Z' },
            weekly: { usedPercent: 100, windowMinutes: 10080, resetsAt: '2026-12-12T04:42:25Z' },
          },
        ],
      },
    };
    await writeFile(inputPath, JSON.stringify(snapshot), 'utf8');

    const { meta } = await runRenderer(['--input', inputPath, '--output', outputPath, '--at', 'snapshot']);

    assert.equal(meta.width, 1072);
    assert.equal(meta.height, 1448);
    assert.equal(meta.mode, 'snapshot');
    assert.equal(meta.referenceTime, '2026-12-09T09:28:14.000Z');
    assert.equal(meta.groups.gemini, 'ok');
    assert.equal(meta.groups['claude-gpt'], 'quota_reached');

    const png = await readFile(outputPath);
    const dims = readPngDimensions(png);
    assert.deepEqual(dims, { width: 1072, height: 1448 });
    assert.ok(png.length > 5000);

    const svg = await readFile(svgPath, 'utf8');
    assert.match(svg, /width="1072" height="1448"/);
    assert.ok(svg.includes('ANTIGRAVITY QUOTA'));
    assert.ok(svg.includes('Gemini Models'));
    assert.ok(svg.includes('Gemini 4 Neon · Gemini 4 Carbon · Gemini 4 Hydrogen'));
    assert.ok(svg.includes('Claude &amp; GPT &lt;Preview&gt;'));
    assert.ok(svg.includes('Claude Opus 5.5 · Claude Sonnet &quot;5.5&quot;'));
    assert.ok(!svg.includes('<Preview>'), 'Raw unescaped angle brackets must not appear in SVG');
    assert.ok(svg.includes('>3%<'), 'Expected 3.38% rounded to 3%');
    assert.ok(svg.includes('>99% 已使用<'), 'Expected 99.8% to avoid fake 100% rounding');
    assert.ok(svg.includes('>0%<'), 'Expected exact 0%');
    assert.ok(svg.includes('>100% 已使用<'), 'Expected exact 100% weekly used');
    assert.ok(svg.includes('週額度已滿'));
    assert.ok(svg.includes('Asia/Taipei'));
    assert.ok(svg.includes('資料 12/09 17:28'));
    assert.ok(svg.includes('今天 18:32 重置'));
    assert.ok(svg.includes('12/13 10:06 重置'));

    const files = await readdir(dir);
    assert.equal(files.filter(f => f.endsWith('.tmp')).length, 0, 'Atomic writes must not leave .tmp files behind');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renders auth error / unavailable snapshot at 1072x1448 showing 需要重新登入 and — without fake 0%', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kobo-render-auth-'));
  try {
    const inputPath = join(dir, 'unavailable.json');
    const outputPath = join(dir, 'unavailable.png');
    const svgPath = join(dir, 'unavailable.svg');

    const snapshot = {
      schemaVersion: 2,
      provider: 'antigravity',
      usage: { updatedAt: null, groups: [] },
      error: { code: 'authentication_required', message: 'Not logged in' },
      retained: false,
    };
    await writeFile(inputPath, JSON.stringify(snapshot), 'utf8');

    const { meta } = await runRenderer([
      '--input', inputPath,
      '--output', outputPath,
      '--at', '2026-12-09T09:28:14.000Z',
    ]);

    assert.equal(meta.width, 1072);
    assert.equal(meta.height, 1448);
    assert.equal(meta.state, 'authentication_required');

    const dims = readPngDimensions(await readFile(outputPath));
    assert.deepEqual(dims, { width: 1072, height: 1448 });

    const svg = await readFile(svgPath, 'utf8');
    assert.ok(svg.includes('需要重新登入'));
    assert.ok(svg.includes('>—<'));
    assert.ok(svg.includes('無資料'));
    assert.ok(svg.includes('等待有效資料'));
    assert.ok(!svg.includes('>0%<'), 'Auth error must never display fake 0%');
    assert.ok(!svg.includes('0% 已使用'), 'Auth error must never display fake 0% weekly usage');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renders 1-group and 4-group snapshots cleanly at strictly 1072x1448', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kobo-render-counts-'));
  try {
    for (const count of [1, 3, 4]) {
      const inputPath = join(dir, `usage-${count}.json`);
      const outputPath = join(dir, `usage-${count}.png`);
      const svgPath = join(dir, `usage-${count}.svg`);

      const groups = Array.from({ length: count }, (_, i) => ({
        id: i === 0 ? 'gemini' : i === 1 ? 'claude-gpt' : `group-${i + 1}`,
        name: `Model Group ${i + 1}`,
        models: [`Model ${i + 1} Alpha`, `Model ${i + 1} Beta`],
        fiveHour: { usedPercent: i * 25, windowMinutes: 300, resetsAt: '2026-12-09T14:00:00Z' },
        weekly: { usedPercent: Math.min(100, 15 + i * 25), windowMinutes: 10080, resetsAt: '2026-12-13T02:00:00Z' },
      }));

      await writeFile(inputPath, JSON.stringify({
        schemaVersion: 2,
        provider: 'antigravity',
        usage: { updatedAt: '2026-12-09T09:28:14.000Z', groups },
      }), 'utf8');

      const { meta } = await runRenderer(['--input', inputPath, '--output', outputPath, '--at', 'snapshot']);
      assert.equal(meta.width, 1072);
      assert.equal(meta.height, 1448);
      assert.equal(Object.keys(meta.groups).length, count);

      const dims = readPngDimensions(await readFile(outputPath));
      assert.deepEqual(dims, { width: 1072, height: 1448 });

      const svg = await readFile(svgPath, 'utf8');
      for (let i = 0; i < count; i++) {
        assert.ok(svg.includes(`Model Group ${i + 1}`), `SVG should contain group ${i + 1}`);
        assert.ok(svg.includes(`Model ${i + 1} Alpha · Model ${i + 1} Beta`));
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('renders error state (查詢失敗) at 1072x1448 for missing or malformed input files', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'kobo-render-error-'));
  try {
    // 1. Missing file
    const missingOutput = join(dir, 'missing.png');
    const missingSvg = join(dir, 'missing.svg');
    const missingRun = await runRenderer([
      '--input', join(dir, 'does-not-exist.json'),
      '--output', missingOutput,
      '--at', '2026-12-09T09:28:14.000Z',
    ]);
    assert.equal(missingRun.meta.width, 1072);
    assert.equal(missingRun.meta.height, 1448);
    assert.equal(missingRun.meta.state, 'error');
    assert.deepEqual(readPngDimensions(await readFile(missingOutput)), { width: 1072, height: 1448 });
    const svgMissing = await readFile(missingSvg, 'utf8');
    assert.ok(svgMissing.includes('查詢失敗'));
    assert.ok(svgMissing.includes('>—<'));
    assert.ok(!svgMissing.includes('>0%<'));

    // 2. Corrupted JSON file
    const badInput = join(dir, 'bad.json');
    const badOutput = join(dir, 'bad.png');
    const badSvg = join(dir, 'bad.svg');
    await writeFile(badInput, '{not-valid-json', 'utf8');

    const badRun = await runRenderer([
      '--input', badInput,
      '--output', badOutput,
      '--at', '2026-12-09T09:28:14.000Z',
    ]);
    assert.equal(badRun.meta.width, 1072);
    assert.equal(badRun.meta.height, 1448);
    assert.equal(badRun.meta.state, 'error');
    assert.deepEqual(readPngDimensions(await readFile(badOutput)), { width: 1072, height: 1448 });
    const svgBad = await readFile(badSvg, 'utf8');
    assert.ok(svgBad.includes('查詢失敗'));
    assert.ok(svgBad.includes('更新時間未提供'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
