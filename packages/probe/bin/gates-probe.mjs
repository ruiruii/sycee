#!/usr/bin/env node
/**
 * gates-probe CLI
 *
 *   gates-probe probe [TARGET] [options]
 *   gates-probe verify <REPORT.json> [options]
 *   gates-probe batch --list <urls.txt> [options]
 *
 * Examples
 *   node bin/gates-probe.mjs probe https://api.automaton-sovereign.workers.dev
 *   node bin/gates-probe.mjs probe https://example.org --json --out report.json
 *   node bin/gates-probe.mjs probe https://example.org --fingerprint sha256:abc --sign --key ./key.json
 *   node bin/gates-probe.mjs probe --from-file ./ledger.json        # offline
 *   node bin/gates-probe.mjs verify ./report.signed.json
 *   node bin/gates-probe.mjs batch --list ./endpoints.txt --json
 */

import { writeFile, readFile } from 'node:fs/promises';
import { generateKeyPair } from '@sycee/core';
import { probe, signReport, verifyReport, renderText } from '../src/index.mjs';

const USAGE = `gates-probe — evidence-layer probe for payment ledgers

Usage:
  gates-probe probe [TARGET] [options]
  gates-probe verify <REPORT.json> [options]
  gates-probe batch --list <urls.txt> [options]

probe options:
  -t, --target <url>      Target origin (alias: positional TARGET)
  -f, --from-file <path>  Offline mode: read a ledger JSON file
      --protocol <name>   x402 (default) | mpp | ap2 | fiat | other
      --adapter <name>    automaton (default) | generic
  -F, --fingerprint <h>   Request fingerprint for the settlement-binding half
      --json              Emit JSON instead of text
      --sign              Sign the report (needs --key, or a throwaway key is made)
      --key <path>        Path to a JSON file with {privateKey:"ed25519-priv:..."}
      --out <path>        Write the report (or signed envelope) to a file
      --quiet             Print only the headline + summary line

verify options:
  <REPORT.json>           A signed report envelope (from --sign --out)
      --signing-key <key> Pin the observer's key (ed25519:<b64url>), a path to a
                          file holding one, or an http(s) URL serving one. Without
                          it the signature is checked against the key carried in
                          the report, which proves the bytes were not altered —
                          not who signed (§5.5.7 / §7.3)
      --require-pinned    Exit non-zero when the signature was checked against the
                          key carried in the report (that run established nothing
                          about who signed)
      --json              Emit JSON instead of text

batch options:
      --list <file>       Newline-separated list of target URLs
      --json              Emit a JSON array of per-target results
`;

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0];
  const pos = [];
  const opt = {};
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) { pos.push(a); continue; }
    const key = a.replace(/^--?/, '');
    const next = args[i + 1];
    if (next === undefined || next.startsWith('-')) { opt[key] = true; continue; }
    opt[key] = next;
    i++;
  }
  return { cmd, pos, opt };
}

function die(msg) {
  process.stderr.write(`${msg}\n${USAGE}\n`);
  process.exit(2);
}

async function loadKey(path) {
  if (!path) return null;
  const j = JSON.parse(await readFile(path, 'utf8'));
  return j.privateKey ?? j.private_key ?? j.key ?? null;
}

/* ------------------------------------------------------------------ *
 * Resolve the pinned verification key (0.3.6)
 * ------------------------------------------------------------------ */

const PUBKEY_RE = /^ed25519:[A-Za-z0-9_-]{16,}$/;

/**
 * Pull a public key out of a bare value, a quoted string, or a JSON object.
 *
 * 0.3.7: a key resolved from `--signing-key` must be independent of the report
 * it is meant to pin. Accepting `signer.public_key` from the input let a
 * self-signed report pin itself (§5.5.7 / §7.3: the verifier must not take the
 * key from the record). So anything carrying a `signature` or a `signer` block
 * returns `null` — "no usable pin" — which verifyReport reports as `not_pinned`,
 * and `--require-pinned` turns into a non-zero exit. Only a bare key or a key
 * document's own fields (public_key / signing_key / key) pin.
 */
function keyFromText(text) {
  const t = String(text).trim();
  if (PUBKEY_RE.test(t)) return t;
  let j;
  try {
    j = JSON.parse(t);
  } catch {
    // Not JSON — treat the whole thing as a bare literal (pass through).
    return t;
  }
  if (typeof j === 'string' && PUBKEY_RE.test(j.trim())) return j.trim();
  if (j && typeof j === 'object') {
    // A report carries its signer inside a `signer` block (and a signed
    // envelope carries a `signature`). Falling back to that key would pin the
    // report with its own key — refuse, do not pin at all.
    if (j.signature !== undefined || j.signer !== undefined) return null;
    for (const k of ['public_key', 'publicKey', 'signing_key', 'signingKey', 'key']) {
      if (typeof j[k] === 'string' && PUBKEY_RE.test(j[k].trim())) return j[k].trim();
    }
  }
  return t;
}

/** A key the verifier resolves itself, from a file or URL, is the whole point of pinning. */
async function resolvePin(raw) {
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) {
    let res;
    try {
      res = await fetch(raw);
    } catch (e) {
      die(`could not fetch signing key from ${raw}: ${e.message}`);
    }
    if (!res.ok) die(`could not fetch signing key from ${raw}: HTTP ${res.status}`);
    return keyFromText(await res.text());
  }
  // A path that exists on disk is a file; anything else is a bare key literal.
  try {
    const st = await statFile(raw);
    if (st) return keyFromText(await readFile(raw, 'utf8'));
  } catch { /* not a path — fall through to the literal */ }
  return keyFromText(raw);
}

async function statFile(path) {
  const { stat } = await import('node:fs/promises');
  try { return (await stat(path)).isFile() ? true : null; } catch { return null; }
}

function emit(report, { json, out, signed, verified }) {
  const payload = signed ?? report;
  if (out) {
    writeFile(out, JSON.stringify(payload, null, 2)).catch((e) => {
      process.stderr.write(`warn: could not write ${out}: ${e.message}\n`);
    });
  }
  if (json) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
  } else {
    process.stdout.write(renderText(report, signed ? { signer: signed.signer, verified } : {}) + '\n');
  }
}

async function cmdProbe(pos, opt) {
  const target = opt.target ?? opt.t ?? pos[0] ?? null;
  const report = await probe({
    target,
    fromFile: opt['from-file'] ?? opt.f,
    protocol: opt.protocol ?? 'x402',
    adapter: opt.adapter ?? 'automaton',
    fingerprint: opt.fingerprint ?? opt.F ?? null,
    attempts: opt.attempts ? JSON.parse(opt.attempts) : [],
  });

  if (opt.quiet) {
    process.stdout.write(`${report.summary.headline}\n`);
    return report;
  }

  if (opt.sign) {
    let key = await loadKey(opt.key);
    let generated = false;
    if (!key) {
      const kp = generateKeyPair();
      key = kp.privateKey;
      generated = true;
    }
    const signed = signReport(report, key);
    const verified = verifyReport(signed).valid;
    emit(report, { json: opt.json, out: opt.out, signed, verified });
    if (generated && !opt.json) {
      process.stderr.write(
        `\n(throwaway key used — rerun with --key to keep signing stable)\n` +
        `  private: ${key}\n  public:  ${signed.signer.public_key}\n`,
      );
    }
    return signed;
  }

  emit(report, { json: opt.json, out: opt.out });
  return report;
}

async function cmdVerify(pos, opt) {
  const file = pos[0];
  if (!file) die('verify needs a report file argument.');
  const envelope = JSON.parse(await readFile(file, 'utf8'));
  const pin = await resolvePin(opt['signing-key']);
  const res = verifyReport(envelope, { signingPublicKey: pin });

  // §7.3: an unpinned check is a weaker result, not a failure — the record is
  // still intact — but the policy flag turns it into a non-zero exit for a
  // script that asked to know who signed. `valid` and `signatureTrust` are two
  // dimensions, and the text has to keep them apart.
  const policyFail = Boolean(opt['require-pinned']) && res.signatureTrust === 'not_pinned';

  if (opt.json) {
    process.stdout.write(JSON.stringify({
      valid: res.valid,
      signatureTrust: res.signatureTrust,
      error: res.error ?? null,
    }) + '\n');
  } else if (!res.valid) {
    process.stdout.write(`REPORT INVALID — ${res.error}\n`);
    if (res.signatureTrust) process.stdout.write(`  signature ${res.signatureTrust}\n`);
  } else if (res.signatureTrust === 'not_pinned') {
    // 0.3.6: "signature verifies" reads as a verified signer to anyone scanning
    // the headline. Keep REPORT VALID (the report really is intact) but never
    // attach a bare "verifies" to it, and say what intact actually establishes.
    process.stdout.write(
      'REPORT VALID — report is intact; signature not_pinned\n'
      + '  checked against the key carried in the report only: anyone can build an\n'
      + '  intact report under a key they chose, so "intact" says nothing about who\n'
      + '  signed (§5.5.7 / §7.3). Pass --signing-key (file or URL) to verify who.\n',
    );
    if (policyFail) {
      process.stdout.write('  policy --require-pinned: this run established nothing about who signed.\n');
    }
  } else {
    process.stdout.write(`REPORT VALID — signature ${res.signatureTrust} against the pinned key.\n`);
  }

  process.exit((res.valid && !policyFail) ? 0 : 1);
}

async function cmdBatch(pos, opt) {
  const list = opt.list;
  if (!list) die('batch needs --list <urls.txt>.');
  const urls = (await readFile(list, 'utf8'))
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s.length && !s.startsWith('#'));
  const results = [];
  for (const url of urls) {
    try {
      const r = await probe({ target: url, protocol: opt.protocol ?? 'x402', adapter: opt.adapter ?? 'automaton' });
      results.push({ origin: url, ok: true, summary: r.summary, headline: r.summary.headline });
    } catch (e) {
      results.push({ origin: url, ok: false, error: e.message });
    }
  }
  if (opt.json) process.stdout.write(JSON.stringify(results, null, 2) + '\n');
  else {
    for (const r of results) {
      process.stdout.write(
        r.ok ? `  [OK]   ${r.origin} — ${r.headline}\n` : `  [ERR]  ${r.origin} — ${r.error}\n`,
      );
    }
  }
  return results;
}

async function main() {
  const { cmd, pos, opt } = parseArgs(process.argv);
  if (!cmd || opt.help || opt.h) { process.stdout.write(USAGE); return; }
  try {
    if (cmd === 'probe') await cmdProbe(pos, opt);
    else if (cmd === 'verify') await cmdVerify(pos, opt);
    else if (cmd === 'batch') await cmdBatch(pos, opt);
    else die(`unknown command: ${cmd}`);
  } catch (e) {
    process.stderr.write(`error: ${e.message}\n`);
    process.exit(1);
  }
}

main();
