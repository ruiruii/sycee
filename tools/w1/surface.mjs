#!/usr/bin/env node
/**
 * w1-surface — classify an origin's evidence-layer posture.
 *
 * SYCEE samples candidate public evidence surfaces. A path response does not
 * establish that settlement occurs, that a receipt signature verifies, or
 * that unobserved evidence is absent.
 *
 * This module probes a small set of candidate "surfaces" per origin and
 * classifies the posture:
 *
 *   attestation-ledger  — candidate ledger JSON at /v2/ledger
 *   signed-receipt      — candidate key JSON at /v1/receipt-key
 *                         (bsvkey-style /v1/receipt-key)
 *   settlement-only     — authority sample with an HTTP response, but no ledger
 *                         or receipt-key surface detected
 *   no-evidence         — HTTP response, but no checked evidence path detected
 *   unreachable         — could not connect at all
 *
 * It is intentionally schema-agnostic: it does not assume any one ledger
 * shape. The full SYCEE predicates are run separately, only on
 * attestation-ledger origins.
 */

const SURFACES = [
  { id: 'ledger', url: (o) => `${o.replace(/\/$/, '')}/v2/ledger?from=0&limit=1`, kind: 'attestation-ledger' },
  { id: 'keyring', url: (o) => `${o.replace(/\/$/, '')}/v2/pubkey`, kind: 'attestation-ledger' },
  { id: 'receiptKey', url: (o) => `${o.replace(/\/$/, '')}/v1/receipt-key`, kind: 'signed-receipt' },
  { id: 'facilitatorSupported', url: (o) => `${o.replace(/\/$/, '')}/supported`, kind: 'settlement-only' },
  { id: 'facilitatorHealth', url: (o) => `${o.replace(/\/$/, '')}/health`, kind: 'settlement-only' },
];

async function timedGet(fetchImpl, url, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { method: 'GET', signal: ctrl.signal, redirect: 'manual' });
    let body = null;
    let isJson = false;
    try {
      body = await r.text();
      JSON.parse(body);
      isJson = true;
    } catch {
      /* non-JSON body (HTML landing page, plain text, etc.) */
    }
    const ok = r.status >= 200 && r.status < 300;
    const responded = r.status > 0; // HTTP response observed, including errors
    // A surface "exists" only if it returns a 2xx *JSON* document — an HTML
    // landing/error page at a guessed path must not be counted as evidence.
    return { ok, isJson, present: ok && isJson, responded, status: r.status };
  } catch (e) {
    return { ok: false, isJson: false, present: false, responded: false, status: 0, error: e.name === 'AbortError' ? 'timeout' : e.message };
  } finally {
    clearTimeout(t);
  }
}

/**
 * @param {string} origin
 * @param {(url:string)=>Promise<any>} [fetchImpl]
 * @param {{timeoutMs?:number, knownFacilitator?:boolean, evidenceOnly?:boolean}} [opts]
 */
export async function probeSurfaces(origin, fetchImpl = globalThis.fetch, opts = {}) {
  const timeoutMs = opts.timeoutMs || 8000;
  const surfaces = {};
  // Sellers (resource servers) are not facilitators; for them we only ask the
  // evidence question ("do you run your own ledger / receipt key?") and skip the
  // facilitator-specific /supported and /health probes.
  const active = opts.evidenceOnly
    ? SURFACES.filter((s) => s.kind !== 'settlement-only')
    : SURFACES;
  for (const s of active) {
    const res = await timedGet(fetchImpl, s.url(origin), timeoutMs);
    surfaces[s.id] = { present: res.present, status: res.status, kind: s.kind, responded: res.responded };
  }

  const ledgerPresent = surfaces.ledger?.present;
  const receiptPresent = surfaces.receiptKey?.present;
  const facilitatorPresent = surfaces.facilitatorSupported?.present || surfaces.facilitatorHealth?.present;
  // "reachable" = we got an HTTP response from at least one probed surface.
  // A host that answers 404 to every evidence path returned HTTP, but no
  // evidence was detected there. No response is not proof of global downtime.
  const reachable = Object.values(surfaces).some((s) => s.responded);

  let posture;
  if (ledgerPresent) posture = 'attestation-ledger';
  else if (receiptPresent) posture = 'signed-receipt';
  else if (facilitatorPresent) posture = 'settlement-only';
  else if (!reachable) posture = 'unreachable';
  else if (opts.knownFacilitator) posture = 'settlement-only';
  else posture = 'no-evidence';

  return { origin, posture, reachable, surfaces, evidenceOnly: !!opts.evidenceOnly };
}

export const POSTURE_LABEL = {
  'attestation-ledger': '账本候选面（JSON）',
  'signed-receipt': '回执密钥候选面（JSON）',
  'settlement-only': '权威层已响应，所查证据面未检出',
  'no-evidence': '已响应，所查证据面未检出',
  unreachable: '所查路径均无 HTTP 响应',
};
