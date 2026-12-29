import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { probeSurfaces } from './surface.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));

test('receipt-key JSON is a candidate only on 2xx; HTTP errors and redirect count only as responses', async () => {
  for (const status of [200, 302, 404, 503]) {
    const result = await probeSurfaces('https://example.invalid',
      async (url, opts) => {
        assert.equal(opts.redirect, 'manual');
        return { status: url.includes('receipt-key') ? status : 404, text: async () => '{"test":1}' };
      }, { knownFacilitator: true });
    assert.equal(result.reachable, true);
    assert.equal(result.surfaces.receiptKey.present, status === 200);
    assert.equal(result.posture, status === 200 ? 'signed-receipt' : 'settlement-only');
  }
});

test('all timed-out observations remain unknown, not online or settled', async () => {
  const r = await probeSurfaces('https://example.invalid', async () => { throw new Error('synthetic failure'); }, { knownFacilitator: true });
  assert.equal(r.reachable, false);
  assert.equal(r.posture, 'unreachable');
});

test('report uses frozen sample, separates response from coverage, and does not claim market size', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sycee-w1-report-'));
  try {
    execFileSync(process.execPath, [join(here, 'report.mjs'), '--in', join(here, 'w1-raw.json'), '--out', join(temp, 'w1.md')]);
    const raw = JSON.parse(await readFile(join(here, 'w1-raw.json'), 'utf8'));
    const report = await readFile(join(temp, 'w1.md'), 'utf8');
    const machine = JSON.parse(await readFile(join(temp, 'w1.json'), 'utf8'));
    const unique = new Map();
    for (const r of [...raw.authority.results, ...raw.seller.results]) {
      unique.set(r.origin, Boolean(unique.get(r.origin) || r.reachable));
    }
    const responders = [...unique.values()].filter(Boolean).length;
    assert.match(report, new RegExp('\\*\\*' + responders + '/' + unique.size + '\\*\\*'));
    assert.match(report, /未分页、未按资源去重/);
    assert.match(report, /并非市场规模、活跃付费调用、客户需求、签名有效性、采用率/);
    assert.doesNotMatch(report, /个资源在卖|其余全部|只结算、不存证/);
    assert.equal(machine.generated_at, raw.generated_at);
    assert.equal(machine.authority.reachable, raw.authority.reachable);
    assert.equal(machine.seller.reachable, raw.seller.reachable);
    assert.match(machine.discovery_scope, /no pagination/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
