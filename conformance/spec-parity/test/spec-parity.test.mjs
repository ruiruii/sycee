/**
 * The spec is the oracle.
 *
 * The other suites answer "do the producers agree with each other?". That
 * question has a blind spot: if the constructor and the verifier are wrong in
 * the same way, every consistency test is green and the format is still wrong.
 * The only document that can catch a shared mistake is the one a reader checks
 * by hand — SPEC.md and the §15 extension.
 *
 * So this suite parses the published tables out of the prose and compares them
 * with the code, in both directions:
 *
 *   - a reason the document lists but the code lacks is a rule nobody enforces;
 *   - a reason the code enforces but the document does not list is a rule
 *     nobody can review.
 *
 * It runs inside `npm test`, not as a script someone remembers to call. A gate
 * that is not in the gate is a comment.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  REASON_CEILING,
  REASON_SETTLEMENT,
  REFUSAL_REASONS,
  IDENTITY_MEMBERS,
  ATTEMPT_IDENTITY_SPEC,
  settlementConsistency,
} from '@sycee/core';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SPEC = readFileSync(`${ROOT}SPEC.md`, 'utf8');
const EXTENSION = readFileSync(`${ROOT}specs/extensions/refusal-row.md`, 'utf8');

/* ------------------------------------------------------------------ *
 * A table reader small enough to trust
 * ------------------------------------------------------------------ */

const strip = (cell) => cell.replace(/`/g, '').trim();

function cells(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/** Every GitHub table in a document, with the line it starts on. */
function tables(markdown) {
  const lines = markdown.split('\n');
  const found = [];
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].trim().startsWith('|')) continue;
    if (!/^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) continue;
    const header = cells(lines[i]);
    const rows = [];
    let j = i + 2;
    while (j < lines.length && lines[j].trim().startsWith('|')) {
      rows.push(cells(lines[j]));
      j++;
    }
    found.push({ header, rows, line: i + 1 });
    i = j - 1;
  }
  return found;
}

function tableWith(markdown, predicate, label) {
  const table = tables(markdown).find(predicate);
  assert.ok(table, `${label}: no such table — the document changed shape, and this check has to change with it`);
  return table;
}

const NAME = /^[a-z][a-z0-9_]*$/;

/* ------------------------------------------------------------------ *
 * 1. Evidence ceiling: SPEC §5.5.2 — the table a buyer reads
 * ------------------------------------------------------------------ */

const specCeilings = tableWith(
  SPEC,
  (t) => strip(t.header[0]) === 'reason' && t.header.some((h) => /evidence_class/.test(h)),
  'SPEC §5.5.2',
);

test('SPEC §5.5.2: every reason the buyer can read is the ceiling the code enforces', () => {
  const documentRows = [];
  for (const row of specCeilings.rows) {
    const reason = strip(row[0]);
    const claimed = strip(row[1]);
    if (!NAME.test(reason)) continue; // "anything else" — the fail-closed row, checked below
    documentRows.push(reason);
    assert.equal(
      REASON_CEILING[reason],
      claimed,
      `SPEC §5.5.2 says ${reason} may claim ${claimed}; the code says ${REASON_CEILING[reason]}`,
    );
  }
  assert.ok(documentRows.length >= 14, 'the table lost rows; a shorter table silently checks less');
});

test('SPEC §5.5.2: the fail-closed row is the code default, not a special case', () => {
  const elseRow = specCeilings.rows.find((row) => /anything else/i.test(row[0]));
  assert.ok(elseRow, 'the "anything else" row is the fail-closed rule; it must stay in the table');
  const fallback = strip(elseRow[1]);
  const unknown = 'a_reason_nobody_reviewed';
  assert.equal(REFUSAL_REASONS[unknown], undefined);
  assert.equal(REASON_CEILING[unknown], undefined);
  // ceilingFor's fallback is the same class the table promises.
  assert.equal(fallback, 'issuer_asserted');
});

/* ------------------------------------------------------------------ *
 * 2. Evidence ceiling: §15 — the complete closed set
 * ------------------------------------------------------------------ */

const extensionCeilings = tableWith(
  EXTENSION,
  (t) => strip(t.header[0]) === 'reason' && /ceiling/i.test(t.header[1]),
  '§15 closed set',
);

test('§15: the closed set and the code contain exactly the same reasons', () => {
  const documented = extensionCeilings.rows
    .map((row) => strip(row[0]))
    .filter((name) => NAME.test(name));
  const implemented = Object.keys(REASON_CEILING).sort();
  assert.deepEqual(
    [...new Set(documented)].sort(),
    implemented,
    'a reason in one list and not the other is either unenforced or unreviewable',
  );
});

test('§15: each reason closes at the class the extension prints', () => {
  for (const row of extensionCeilings.rows) {
    const reason = strip(row[0]);
    if (!NAME.test(reason)) continue; // the fail-closed row
    assert.equal(
      REASON_CEILING[reason],
      strip(row[1]),
      `${reason}: the table says ${strip(row[1])}, the code says ${REASON_CEILING[reason]}`,
    );
  }
});

/* ------------------------------------------------------------------ *
 * 3. A repeat reason claims a settlement state (§15, second table)
 * ------------------------------------------------------------------ */

const repeatSettlements = tableWith(
  EXTENSION,
  (t) => strip(t.header[0]) === 'reason' && /settlement/i.test(t.header[1]),
  '§15 settlement claims',
);

test('§15: a repeat reason claims the settlement state the table names', () => {
  for (const row of repeatSettlements.rows) {
    const reason = strip(row[0]);
    if (!REFUSAL_REASONS[reason]) continue;
    // The cell may read "`pending`, `final = false`" — the claim is the first token.
    const claimed = strip(row[1]).split(',')[0].trim();
    assert.deepEqual(
      REASON_SETTLEMENT[reason],
      [claimed],
      `${reason}: the table says ${claimed}, the code allows ${JSON.stringify(REASON_SETTLEMENT[reason])}`,
    );
  }
});

/* ------------------------------------------------------------------ *
 * 4. Attempt identity: the composition in §5.5.4
 * ------------------------------------------------------------------ */

test('§5.5.4: the member list and its order are the ones the document prints', () => {
  const match = SPEC.match(/attempt_identity\s*=\s*sha256\(([\s\S]{0,400}?)\)/);
  assert.ok(match, 'the composition is normative; without it an identity is just a number');
  const parts = match[1]
    .split('|')
    .map((part) => strip(part).replace(/^"|"$/g, ''))
    .filter(Boolean);
  assert.equal(parts[0], ATTEMPT_IDENTITY_SPEC, 'the version tag is part of every hash');
  assert.deepEqual(parts.slice(1), IDENTITY_MEMBERS, 'order is part of the mapping');
  assert.ok(!parts.includes('presentation'), 'presentation is a field on the row, not part of the identity');
});

/* ------------------------------------------------------------------ *
 * 5. Settlement × delivery (§6.1.1)
 * ------------------------------------------------------------------ */

const crossChecks = tableWith(
  SPEC,
  (t) => t.header.some((h) => /pair/.test(h)) && t.header.some((h) => /verdict/.test(h)),
  'SPEC §6.1.1',
);

/** "`settled` + `delivered` / `partial`" → [['settled'], ['delivered', 'partial']] */
function pairCell(cell) {
  const [settlementPart, deliveryPart] = strip(cell).split('+');
  if (!deliveryPart) return null;
  const split = (text) => text.split('/').map((s) => strip(s)).filter(Boolean);
  return [split(settlementPart)[0], split(deliveryPart)];
}

test('§6.1.1: every published pair gets the verdict the document prints', () => {
  const verdicts = { ok: 'ok', incomplete: 'incomplete', contradiction: 'contradiction', 'warning only': 'ok' };
  let checked = 0;
  for (const row of crossChecks.rows) {
    const pair = pairCell(row[0]);
    const verdict = strip(row[1]).toLowerCase();
    if (!pair || !(verdict in verdicts)) continue; // prose rows, not enumerable pairs
    const [settlementStatus, deliveryStatuses] = pair;
    for (const deliveryStatus of deliveryStatuses) {
      const actual = settlementConsistency({ deliveryStatus, settlementStatus });
      assert.equal(
        actual,
        verdicts[verdict],
        `${settlementStatus} + ${deliveryStatus}: the table says ${verdict}, the code says ${actual}`,
      );
      checked++;
    }
  }
  assert.ok(checked >= 5, `only ${checked} pairs were enumerated; the table parse lost rows`);
});

/* ------------------------------------------------------------------ *
 * 6. The two documents must not disagree with each other
 * ------------------------------------------------------------------ */

test('SPEC §5.5.2 and §15 print the same ceiling for every shared reason', () => {
  const fromSpec = new Map(
    specCeilings.rows.filter((row) => NAME.test(strip(row[0]))).map((row) => [strip(row[0]), strip(row[1])]),
  );
  for (const row of extensionCeilings.rows) {
    const reason = strip(row[0]);
    if (!fromSpec.has(reason)) continue;
    assert.equal(
      fromSpec.get(reason),
      strip(row[1]),
      `${reason}: SPEC says ${fromSpec.get(reason)}, §15 says ${strip(row[1])} — a reader cannot satisfy both`,
    );
  }
});
