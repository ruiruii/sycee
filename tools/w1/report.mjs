#!/usr/bin/env node
/**
 * w1-report — render the two-layer evidence-layer census bundle into Markdown.
 *
 * Reads w1-raw.json (produced by scan.mjs) and emits reports/w1.md.
 *
 * Two layers:
 *   - authority: settlement authorities (facilitators + ledgers/receipts)
 *   - seller:    resource servers from the public x402 discovery directories
 *
 * Report catalog rows and candidate evidence paths observed in this sample,
 * not a census of active services or a signature verification.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const IN = process.argv.includes('--in')
  ? process.argv[process.argv.indexOf('--in') + 1]
  : join(HERE, 'w1-raw.json');
const OUT = process.argv.includes('--out')
  ? process.argv[process.argv.indexOf('--out') + 1]
  : join(HERE, '..', '..', 'reports', 'w1.md');

import { POSTURE_LABEL } from './surface.mjs';

const POSTURE_ORDER = ['attestation-ledger', 'signed-receipt', 'settlement-only', 'no-evidence', 'unreachable'];

// ── Reproducibility contract ────────────────────────────────────────────────
// We demand that measured parties publish verifiable evidence. We therefore
// hold our own output to the same standard: every verdict we publish must ship
// with the measurement that supports it, the method version that produced it,
// and a way for anyone to reproduce it. A verdict with no measured value is
// NOT silently published — it is marked `unsubstantiated`.
const METHOD_VERSION = '1.2';
const RAW_BUNDLE_PATH = 'tools/w1/w1-raw.json';
const RAW_BUNDLE_URL = `../${RAW_BUNDLE_PATH}`;
const JSON_OUT_REL = 'reports/w1.json';

function postureCounts(results) {
  const c = {};
  for (const r of results) c[r.posture || 'unreachable'] = (c[r.posture || 'unreachable'] || 0) + 1;
  return c;
}

function render(bundle) {
  const authority = bundle.authority || { results: [], origins_scanned: 0, reachable: 0 };
  const seller = bundle.seller || { results: [], origins_scanned: 0, reachable: 0 };
  const aResults = authority.results || [];
  const sResults = seller.results || [];
  const d = bundle.discovery || {};
  const gen = bundle.generated_at ? bundle.generated_at.replace('T', ' ').slice(0, 16) + ' UTC' : '未知';
  const scanMethod = bundle.scan_method_version || '1.1（历史产物未单列扫描版本）';

  const aCounts = postureCounts(aResults);
  const sCounts = postureCounts(sResults);

  // ── Evidence ledger for our own verdicts (computed up front so the
  //    reproducibility header can self-audit it) ────────────────────────────
  const ledgerResults = aResults.filter((r) => r.posture === 'attestation-ledger' && r.predicates);
  const detailRows = [];
  let unsubstantiated = 0;
  for (const r of ledgerResults) {
    const host = r.origin.replace(/^https?:\/\//, '');
    for (const p of r.predicates || []) {
      if (!p || p.status === 'pass') continue;
      const ev = p.evidence || {};
      let measured;
      if (typeof ev.empty === 'number' && typeof ev.total === 'number' && ev.total > 0) {
        const pct = ((ev.empty / ev.total) * 100).toFixed(1);
        measured = `**${ev.empty}/${ev.total}（${pct}%）** 条目签空对象 —— ${String(p.message || '').replace(/\|/g, '\\|')}`;
      } else if (p.message) {
        measured = String(p.message).replace(/\|/g, '\\|');
      } else {
        // No measured value behind this verdict. Per our own contract we must
        // not present it as a finding — mark it and count it.
        measured = '⚠️ **unsubstantiated** —— 该判定无实测数值支撑，按判定纪律公开标注，不作为结论使用。';
        unsubstantiated += 1;
      }
      detailRows.push(`| ${host} | ${p.id} | ${p.status} | ${measured} |`);
    }
  }
  const verdictsPublished = detailRows.length;

  // Population = union of authority origins + seller origins (dedupe overlap).
  const popSet = new Set();
  for (const r of aResults) popSet.add(r.origin);
  for (const r of sResults) popSet.add(r.origin);
  const population = popSet.size;

  // Count observed responses and candidate surfaces, not live services.
  const reachable = new Set([...aResults, ...sResults].filter((r) => r.reachable).map((r) => r.origin)).size;
  const evidenceExposing = new Set([...aResults, ...sResults].filter((r) => ['attestation-ledger', 'signed-receipt'].includes(r.posture)).map((r) => r.origin)).size;

  const lines = [];
  lines.push('# x402 证据层现状报告 · W1');
  lines.push('');
  lines.push(
    `> 原始扫描时间：${gen} · 工具：gates-probe · 样本端点：权威层 ${authority.origins_scanned}（有 HTTP 响应 ${authority.reachable}）｜卖家层 ${seller.origins_scanned}（有 HTTP 响应 ${seller.reachable}）`,
  );
  if (d.total_listed !== undefined && d.total_listed !== null) {
    lines.push(
      `> 目录样本：${d.total_listed} 条返回记录（未分页、未按资源去重），来自 ${d.sources?.filter((s) => s.ok).length ?? "?"} 个成功响应目录、${d.distinct_origins ?? "?"} 个可解析卖家 origin`,
    );
  }
  lines.push('');

  // ── Reproducibility declaration (published BEFORE any conclusion) ─────────
  lines.push('## 0. 可复现性声明（先于一切结论）');
  lines.push('');
  lines.push('我们要求被测量方公开可验证的证据；因此本报告对自己的每一个判定，同样公开**支撑它的实测数值、产生它的方法版本、以及任何人复现它的方式**。');
  lines.push('');
  lines.push('| 项 | 值 |');
  lines.push('|---|---|');
  lines.push(`| 方法版本 | \`v${METHOD_VERSION}\` |`);
  lines.push(`| 扫描时间 | ${gen} |`);
  lines.push(`| 原始扫描方法 | ${scanMethod} |`);
  lines.push(`| 报告解释版本 | v${METHOD_VERSION}（历史数据重渲染不表示重新扫描） |`);
  lines.push(`| 原始扫描产物（含每个谓词的实测数值） | [\`${RAW_BUNDLE_PATH}\`](${RAW_BUNDLE_URL}) |`);
  lines.push(`| 机器可读输出 | \`${JSON_OUT_REL}\` |`);
  lines.push(`| 谓词级判定数 | ${verdictsPublished}（其中无数值支撑而**主动标注**者：${unsubstantiated}） |`);
  lines.push(`| 覆盖度结论数 | 3（§1 抽样覆盖、§2 权威层形态、§3 卖家层形态；支撑数值见各节计数表与 §5 逐端点明细） |`);
  lines.push('');
  lines.push(
    ledgerResults.length
      ? '谓词级判定逐条列于 §4.1；§1–§3 的覆盖度结论另计，两者不混在同一计数里。'
      : '本次权威样本中没有可用的账本谓词输出，因此本报告没有谓词级判定；这不证明总体无账本。§1–§3 的覆盖度结论另计，支撑数值就在各节计数表和 §5 逐端点明细中。',
  );
  lines.push('');
  lines.push('**判定纪律（对我们自己同样适用）：**');
  lines.push('');
  lines.push('- 任何 `gap` / `fail` / `pending` 判定**必须同时发布支撑它的实测数值**（见 §4.1）；');
  lines.push('- **无法给出实测数值的判定，一律公开标注 `unsubstantiated`，不得静默发布**——宁可不结论，不可无据而断；');
  lines.push('- 只测量**公开可验证**的证据面：HTML 落地页、错误页一律不计为证据，避免误报;');
  lines.push('- 方法版本变更会写入报告，保证时间序列可比（不同版本的判定不混入同一趋势线）。');
  lines.push('');
  lines.push('复现：');
  lines.push('');
  lines.push('```bash');
  lines.push('node tools/w1/discover.mjs --out endpoints.txt --sellers-out sellers.txt --discovery-out discovery.json');
  lines.push('node tools/w1/scan.mjs     --list endpoints.txt --sellers sellers.txt --out w1-raw.json');
  lines.push('node tools/w1/report.mjs');
  lines.push('```');
  lines.push('');

  lines.push('## 0.1 判定对象');
  lines.push('');
  lines.push(
    "本报告仅记录抽样端点的**指定公开路径响应及候选证据面**，不对实现者排名或打分。SYCEE 既不拥有标准，也不托管资产。候选面不是签名验证结果，未检出不等于不存在。",
  );
  lines.push('');
  lines.push('| 形态 | 含义 |');
  lines.push('|---|---|');
  lines.push("| `attestation-ledger` | 指定账本路径返回候选 JSON；哈希链等性质需单独验证 |");
  lines.push("| `signed-receipt` | 指定 receipt-key 路径返回候选 JSON；未验证回执签名或逐笔交付 |");
  lines.push("| `settlement-only` | 权威样本有 HTTP 响应，但未检出所查账本/回执密钥候选面（历史机器标签，不证明只结算） |");
  lines.push("| `no-evidence` | 有 HTTP 响应，但未检出所查证据面 |");
  lines.push("| `unreachable` | 本次所查路径均未返回 HTTP 响应 |");
  lines.push('');

  // ── Punchline: ecosystem size vs evidence coverage ────────────────────────
  lines.push("## 1. 样本规模与候选证据面覆盖");
  lines.push('');
  lines.push('| 维度 | 数量 |');
  lines.push('|---|--:|');
  lines.push(`| 公开目录返回记录（未分页、未去重） | ${d.total_listed ?? "?"} |`);
  lines.push(`| 可解析去重卖家 origin | ${d.distinct_origins ?? "?"} |`);
  lines.push(`| 结算权威（facilitator + 账本/回执服务） | ${authority.origins_scanned} |`);
  lines.push(`| **抽样总端点（去重并集）** | **${population}** |`);
  lines.push(`| **至少一个路径有 HTTP 响应（含错误响应）** | **${reachable}/${population}** |`);
  lines.push(`| **检出候选账本或回执密钥面** | **${evidenceExposing}** |`);
  lines.push('');
  const coveragePct = population ? Math.round((evidenceExposing / population) * 100) : 0;
  lines.push(
    `**结论**：本次 ${population} 个抽样端点中，${reachable} 个至少有一个所查路径返回 HTTP 响应（含错误响应），${population - reachable} 个未获响应；${evidenceExposing} 个（约 ${coveragePct}% 的抽样端点）检出候选账本或回执密钥面。这是后续访谈和技术验证的线索，并非市场规模、活跃付费调用、客户需求、签名有效性、采用率或其他端点没有内部账目的证明。`,
  );
  lines.push('');

  // ── Authority layer distribution ───────────────────────────────────────────
  lines.push(`## 2. 权威层形态分布（${authority.origins_scanned} 个候选 facilitator / 账本 / 回执服务）`);
  lines.push('');
  lines.push('下表统计结算权威各自的证据形态。');
  lines.push('');
  lines.push('| 形态 | 端点数 | 占比 |');
  lines.push('|---|--:|--:|');
  for (const p of POSTURE_ORDER) {
    const n = aCounts[p] || 0;
    if (!n) continue;
    const pct = authority.origins_scanned ? Math.round((n / authority.origins_scanned) * 100) : 0;
    lines.push(`| ${POSTURE_LABEL[p] || p} | ${n} | ${pct}% |`);
  }
  lines.push('');
  lines.push(
    `**测量结果**：权威样本中，${(aCounts["attestation-ledger"] || 0)} 个检出账本候选面、${(aCounts["signed-receipt"] || 0)} 个检出回执密钥候选面。${(aCounts["settlement-only"] || 0)} 个归入历史 settlement-only 标签（已响应、所查证据面未检出），${(aCounts["unreachable"] || 0)} 个未获 HTTP 响应。`,
  );
  lines.push('');

  // ── Seller layer distribution ──────────────────────────────────────────────
  lines.push("## 3. 卖家层抽样（公开 discovery 目录所列资源服务器）");
  lines.push('');
  if (seller.origins_scanned) {
    lines.push(
      `对 ${seller.origins_scanned} 个去重卖家 origin 探测指定账本及回执密钥候选路径；不判断其内部架构、存证归属或是否委托结算。`,
    );
    lines.push('');
    lines.push('| 形态 | 端点数 | 占比 |');
    lines.push('|---|--:|--:|');
    for (const p of POSTURE_ORDER) {
      const n = sCounts[p] || 0;
      if (!n) continue;
      const pct = seller.origins_scanned ? Math.round((n / seller.origins_scanned) * 100) : 0;
      lines.push(`| ${POSTURE_LABEL[p] || p} | ${n} | ${pct}% |`);
    }
    lines.push('');
    const sEvidence = (sCounts['attestation-ledger'] || 0) + (sCounts['signed-receipt'] || 0);
    lines.push(
      `**结论**：本次卖家样本中 **${sEvidence}** 个端点检出候选证据面。${seller.reachable} 个收到 HTTP 响应。未检出只适用于所查路径，不表示没有其他公开接口、内部记录、存证能力或外部服务。`,
    );
  } else {
    lines.push('_本次 discovery 未返回可解析的卖家清单（端点不可达或格式变更），卖家层暂缺。_');
  }
  lines.push('');

  // ── Ledger depth table (authority attestation-ledger only) ─────────────────
  if (ledgerResults.length) {
    lines.push('## 4. 哈希链账本谓词深度（仅 attestation-ledger 形态）');
    lines.push('');
    lines.push('以下为 SYCEE 针对哈希链账本形态的全部谓词。状态：`pass` 成立 · `gap` 预期缺口 · `fail` 真实缺陷 · `pending` 缺信息（如未公布 fingerprint）· `info` 陈述。');
    lines.push('');
    const ids = [...new Set(ledgerResults.flatMap((r) => r.predicates.map((p) => p.id)))];
    lines.push('| 谓词 | ' + ledgerResults.map((r) => r.origin.replace(/^https?:\/\//, '')).join(' | ') + ' |');
    lines.push('|---|' + ledgerResults.map(() => '--:').join('|') + '|');
    for (const id of ids) {
      const row = ledgerResults.map((r) => {
        const p = r.predicates.find((x) => x.id === id);
        return p ? p.status : '—';
      });
      lines.push(`| ${id} | ${row.join(' | ')} |`);
    }
    lines.push('');
    lines.push('*覆盖率 = pass / 可达账本数。这是"覆盖度"，不是质量评分。*');
    lines.push('');

    // ── Measured figures for non-pass predicates (precomputed above) ────────
    // Every verdict we publish must ship with the measurement behind it.
    if (detailRows.length) {
      lines.push('### 4.1 非 pass 谓词实测数值');
      lines.push('');
      lines.push('状态列只给出判定；本节给出**支撑该判定的实测数值**，便于第三方独立复核。');
      lines.push('');
      lines.push('| 端点 | 谓词 | 状态 | 实测数值 |');
      lines.push('|---|---|---|---|');
      lines.push(...detailRows);
      lines.push('');
    }
  }

  // ── Per-endpoint detail ────────────────────────────────────────────────────
  lines.push('## 5. 逐端点明细');
  lines.push('');
  lines.push('**权威层**');
  lines.push('');
  lines.push('| 端点 | 形态 | 关键面 |');
  lines.push('|---|---|---|');
  for (const r of aResults) {
    const surf = r.surfaces || {};
    const present = Object.entries(surf)
      .filter(([, v]) => v.present)
      .map(([k]) => k)
      .join(', ');
    const label = POSTURE_LABEL[r.posture] || r.posture || 'unreachable';
    lines.push(`| ${r.origin} | ${label} | ${present || '—'} |`);
  }
  lines.push('');
  if (seller.origins_scanned) {
    lines.push("**卖家层**（仅列收到 HTTP 响应者；按本次目录返回记录数降序取前 30，非流量或销售排名）");
    lines.push('');
    lines.push("| 端点 | 形态 | 返回记录数 | 目录披露的 facilitator |");
    lines.push('|---|---|--:|---|');
    const sellersMeta = (d.sellers || []).reduce((m, s) => ((m[s.origin] = s), m), {});
    const shown = sResults
      .filter((r) => r.posture !== 'unreachable')
      .sort((x, y) => (sellersMeta[y.origin]?.resourceCount || 0) - (sellersMeta[x.origin]?.resourceCount || 0))
      .slice(0, 30);
    for (const r of shown) {
      const meta = sellersMeta[r.origin] || {};
      const label = POSTURE_LABEL[r.posture] || r.posture || 'unreachable';
      const facs = (meta.facilitators || []).map((f) => f.replace(/^https?:\/\//, '')).join(', ') || '—';
      lines.push(`| ${r.origin} | ${label} | ${meta.resourceCount || '?'} | ${facs} |`);
    }
    lines.push('');
  }

  // ── Method ─────────────────────────────────────────────────────────────────
  lines.push('## 6. 判定方法');
  lines.push('');
  lines.push("- **形态分类**：探测 `/v2/ledger`、`/v2/pubkey`、`/v1/receipt-key`（权威层另加 `/supported`、`/health`）。v1.2 新扫描仅将 **2xx 且可解析为 JSON** 的响应计为候选面；旧扫描允许 2xx/3xx，历史原始值保留。分类未检查文档 schema 或签名，不能排除全部误报。");
  lines.push("- **可达性**：任一被探路径返回 HTTP 响应（含 404）即算已响应；未获响应不代表全局离线，收到响应亦不代表可结算。");
  lines.push("- **卖家层**仅探指定账本及回执密钥候选面，不探 facilitator 专属路径。");
  lines.push("- **目录样本**：Circle / CDP 公开 discovery 各请求一次，未翻页，资源记录未去重；origin 按可解析 URL 去重。");
  lines.push('- **哈希链账本谓词**：同《现状报告》原 7 条（hashIntegrity / chainContinuity / keyring.historyAware / contentBinding / settlementLinkage / redeemCountDerivable / settlementTrivalued）。');
  lines.push('- **contentBinding**：统计 `dataHash === sha256("{}")` 的条目占比——"签空对象"测量来源。');
  lines.push('- **settlementLinkage / redeemCountDerivable**：需请求 fingerprint；缺省报 `pending`（已知缺口，非失败）。');
  lines.push('');

  lines.push('## 7. 数据来源与复现');
  lines.push('');
  lines.push('- 端点清单：公开 x402 facilitator + ledger/receipt 服务种子（`discover.mjs` 的 `EVIDENCE_SEED`）。');
  lines.push('- 卖家清单：Circle / CDP 公开 discovery 目录所列资源服务器的去重 origin。');
  lines.push('- 目录样本：`GET https://api.circle.com/v2/x402/discovery/resources` 等公开目录。');
  lines.push('- 复现：');
  lines.push('  ```');
  lines.push('  node tools/w1/discover.mjs --out endpoints.txt --sellers-out sellers.txt --discovery-out discovery.json');
  lines.push('  node tools/w1/scan.mjs --list endpoints.txt --sellers sellers.txt --out w1-raw.json');
  lines.push('  node tools/w1/report.mjs');
  lines.push('  ```');
  lines.push('');

  lines.push('## 8. 已知限制');
  lines.push('');
  lines.push('- 沙箱无法直连大多数端点（DNS 被占位），真实扫描由 GitHub Actions 官方 runner 每周执行并回写本报告。');
  lines.push("- 账本结算绑定依赖对方公布 request fingerprint；未公布前可为 `pending`，代表信息缺口。");
  lines.push('- "settlement-only" / "no-evidence" 仅表示在所查路径未检测到候选面；不能判断其他公开路径、内部账目或结算行为。');

  return lines.join('\n') + '\n';
}

/**
 * Machine-readable companion to the Markdown report. Anyone should be able to
 * diff our conclusions programmatically, not just read prose.
 */
function machineReadable(bundle) {
  const aResults = bundle.authority?.results || [];
  const sResults = bundle.seller?.results || [];
  const posture = (rs) =>
    rs.reduce((m, r) => ((m[r.posture || 'unreachable'] = (m[r.posture || 'unreachable'] || 0) + 1), m), {});
  const verdicts = [];
  for (const r of aResults) {
    for (const p of r.predicates || []) {
      verdicts.push({
        origin: r.origin,
        predicate: p.id,
        status: p.status,
        level: p.level ?? null,
        // A verdict without a measured value is declared, not hidden.
        substantiated: Boolean(p.message || p.evidence),
        evidence: p.evidence ?? null,
        message: p.message ?? null,
      });
    }
  }
  return {
    method_version: METHOD_VERSION,
    scan_method_version: bundle.scan_method_version ?? "1.1 (legacy raw bundle unversioned)",
    interpretation_version: METHOD_VERSION,
    observation_scope: "sampled paths only; HTTP response includes errors; candidate JSON is not verified evidence",
    discovery_scope: "one response per directory; no pagination or resource deduplication; not market size or demand",
    generated_at: bundle.generated_at ?? null,
    tool: bundle.tool ?? 'gates-probe',
    ecosystem: bundle.discovery ?? null,
    authority: { scanned: bundle.authority?.origins_scanned ?? 0, reachable: bundle.authority?.reachable ?? 0, posture: posture(aResults) },
    seller: { scanned: bundle.seller?.origins_scanned ?? 0, reachable: bundle.seller?.reachable ?? 0, posture: posture(sResults) },
    verdicts,
    verdicts_total: verdicts.length,
    verdicts_unsubstantiated: verdicts.filter((v) => !v.substantiated).length,
    verdicts_note: aResults.some((r) => r.posture === 'attestation-ledger')
      ? 'Predicate-level verdicts are listed above. Coverage conclusions are reported separately in reports/w1.md §1–§3.'
      : 'No attestation-ledger posture was found in the authority sample, so the predicate-level verdict list is empty. Coverage conclusions are reported separately in reports/w1.md §1–§3 and backed by the posture tables and §5 per-endpoint detail.',
    coverage_conclusions: 3,
    reproduce: 'node tools/w1/discover.mjs && node tools/w1/scan.mjs && node tools/w1/report.mjs',
  };
}

async function main() {
  const bundle = JSON.parse(await readFile(IN, 'utf8'));
  const md = render(bundle);
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, md);
  process.stderr.write(`[report] wrote ${OUT} (${md.length} bytes)\n`);

  const jsonPath = join(dirname(OUT), 'w1.json');
  await writeFile(jsonPath, JSON.stringify(machineReadable(bundle), null, 2));
  process.stderr.write(`[report] wrote ${jsonPath} (machine-readable)\n`);
}

main().catch((e) => {
  process.stderr.write(`[report] error: ${e.message}\n`);
  process.exit(1);
});
