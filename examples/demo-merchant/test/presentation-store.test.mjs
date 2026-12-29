import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATION_SQL, PRESENTATION_MIGRATION_SQL, REDEMPTION_HISTORY_MIGRATION_SQL } from '../src/schema.mjs';
import { d1Store, memoryStore } from '../src/store.mjs';
// Node 18/20 remain supported. Only the SQLite-specific cases are skipped
// if the built-in is absent; unexpected adapter import errors still fail.
let DatabaseSync, sqliteAsD1;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch (err) {
  if (err?.code !== 'ERR_UNKNOWN_BUILTIN_MODULE') throw err;
}
if (DatabaseSync) ({ sqliteAsD1 } = await import('../src/node-store.mjs'));
const sqliteSkip = DatabaseSync ? false : 'node:sqlite not available on this Node version';

const ID_A = `sha256:${'a'.repeat(64)}`;
const ID_B = `sha256:${'b'.repeat(64)}`;
const PROOF = `sha256:${'c'.repeat(64)}`;

function record(presentation, attempt_identity = ID_A) {
  return { proof_hash: PROOF, redeem_count: 1, decision: 'refused', reason: 'facilitator_timeout', settlement: 'in_flight', delivery: 'none', traffic: 'self-test', at: '2026-12-28T00:00:00Z', attempt_identity, presentation };
}

async function exerciseStore(store) {
  const got = await Promise.all(Array.from({ length: 12 }, () => store.nextPresentation(ID_A)));
  assert.deepEqual(got.sort((a, b) => a - b), Array.from({ length: 12 }, (_, i) => i + 1));
  assert.equal(await store.nextPresentation(ID_B), 1, 'different request identity starts its own count');
  assert.equal(await store.nextPresentation(ID_A), 13);
  await assert.rejects(() => store.nextPresentation('/private?token=secret'), /hashed attempt identity/);

  await store.addAttempt(record(1));
  await store.addAttempt(record(1, ID_B));
  await assert.rejects(() => store.addAttempt(record(1)), /duplicate|UNIQUE/i);
  const { attempts } = await store.dump();
  assert.deepEqual(attempts.map((row) => [row.attempt_identity, row.presentation]), [[ID_A, 1], [ID_B, 1]]);

  await store.incr(PROOF, 'resource');
  assert.equal((await store.get(PROOF)).settlement, null);
  await store.recordSettlement(PROOF, 'unknown');
  assert.equal((await store.get(PROOF)).settlement, null, 'unknown is not a negative settlement observation');
  await store.recordSettlement(PROOF, 'absent');
  assert.equal((await store.get(PROOF)).settlement, 'absent');
  await store.recordSettlement(PROOF, 'in_flight');
  await store.recordSettlement(PROOF, 'absent');
  assert.equal((await store.get(PROOF)).settlement, 'in_flight', 'a late no-submission observation cannot erase pending settlement');
  await Promise.all([
    store.recordSettlement(PROOF, 'settled'),
    store.recordSettlement(PROOF, 'absent'),
    store.recordSettlement(PROOF, 'in_flight'),
    store.recordSettlement(PROOF, 'unknown'),
  ]);
  assert.equal((await store.get(PROOF)).settlement, 'settled');
}

test('0002 migration matches the D1 file and does not rewrite 0001', () => {
  assert.equal(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'), MIGRATION_SQL);
  assert.equal(readFileSync(new URL('../migrations/0002_presentation_counters.sql', import.meta.url), 'utf8'), PRESENTATION_MIGRATION_SQL);
  assert.equal(readFileSync(new URL('../migrations/0003_legacy_redemption_history.sql', import.meta.url), 'utf8'), REDEMPTION_HISTORY_MIGRATION_SQL);
});

test('demo memory store allocates separately by identity and preserves settled proofs', async () => {
  await exerciseStore(memoryStore());
});

test('SQLite/D1 counters survive independent instances and restart', { skip: sqliteSkip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sycee-presentation-'));
  const file = join(dir, 'local.sqlite');
  let first, second, reopened;
  try {
    first = sqliteAsD1(file);
    second = sqliteAsD1(file);
    const a = d1Store(first);
    const b = d1Store(second);
    await exerciseStore(a);
    assert.equal(await b.nextPresentation(ID_A), 14);
    assert.deepEqual(await Promise.all([a.nextPresentation(ID_A), b.nextPresentation(ID_A)]), [15, 16]);
    first.close(); first = null;
    second.close(); second = null;
    reopened = sqliteAsD1(file);
    const c = d1Store(reopened);
    assert.equal(await c.nextPresentation(ID_A), 17);
    assert.equal(await c.nextPresentation(ID_B), 2);
    assert.equal((await c.get(PROOF)).settlement, 'settled');
  } finally {
    first?.close(); second?.close(); reopened?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('legacy migration fails closed, preserves old rows, and cannot fabricate ordinal one', { skip: sqliteSkip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sycee-presentation-legacy-'));
  const file = join(dir, 'local.sqlite');
  let legacy, migrated, reopened;
  try {
    legacy = new DatabaseSync(file);
    legacy.exec(MIGRATION_SQL);
    legacy.prepare(`INSERT INTO attempts (proof_hash, redeem_count, decision, settlement, delivery, traffic, at)
      VALUES (?, 1, 'refused', 'absent', 'none', 'self-test', '2026-12-27T00:00:00Z')`).run(PROOF);
    legacy.close(); legacy = null;
    migrated = sqliteAsD1(file);
    const a = d1Store(migrated);
    await assert.rejects(() => a.nextPresentation(ID_A), { code: 'presentation_history_unavailable' });
    const { attempts } = await a.dump();
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].proof_hash, PROOF);
    assert.equal(attempts[0].attempt_identity, null);
    assert.equal(attempts[0].presentation, null);
    migrated.close(); migrated = null;
    reopened = sqliteAsD1(file);
    await assert.rejects(() => d1Store(reopened).nextPresentation(ID_B), { code: 'presentation_history_unavailable' });
  } finally {
    legacy?.close(); migrated?.close(); reopened?.close();
    rmSync(dir, { recursive: true, force: true });
  }
});


test('memory allocator refuses history without presentation fields', async () => {
  const store = memoryStore();
  assert.equal(await store.nextPresentation(ID_A), 1);
  await store.addAttempt(record(null, null));
  await assert.rejects(() => store.nextPresentation(ID_A), { code: 'presentation_history_unavailable' });
});

test('allocator detects a legacy writer that inserts NULL history after migration', { skip: sqliteSkip }, async () => {
  const binding = sqliteAsD1(':memory:');
  try {
    const store = d1Store(binding);
    assert.equal(await store.nextPresentation(ID_A), 1);
    await binding.prepare(`INSERT INTO attempts (proof_hash, redeem_count, decision, settlement, delivery, traffic, at)
      VALUES (?1, 1, 'refused', 'absent', 'none', 'self-test', '2026-12-28T00:00:00Z')`).bind(PROOF).run();
    await assert.rejects(() => store.nextPresentation(ID_A), { code: 'presentation_history_unavailable' });
    await assert.rejects(() => store.nextPresentation(ID_B), { code: 'presentation_history_unavailable' });
  } finally {
    binding.close();
  }
});

test('legacy paid endpoint fails closed with HTTP 503 before any facilitator call', { skip: sqliteSkip }, async () => {
  const {createMerchant} = await import('../src/merchant.mjs');
  const {generateKeyPair} = await import('@sycee/core');
  const dir = mkdtempSync(join(tmpdir(), 'sycee-presentation-http-'));
  const file = join(dir, 'legacy.sqlite');
  let legacy, migrated;
  try {
    legacy = new DatabaseSync(file);
    legacy.exec(MIGRATION_SQL);
    legacy.prepare("INSERT INTO attempts (proof_hash,redeem_count,decision,settlement,delivery,traffic,at) VALUES (?,1,'refused','absent','none','self-test','2026-12-27T00:00:00Z')").run(PROOF);
    legacy.close(); legacy = null;
    migrated = sqliteAsD1(file);
    let calls = 0;
    const merchant = await createMerchant({DB:migrated, PAY_TO:'0x2222222222222222222222222222222222222222', NETWORK:'eip155:84532', SYCEE_SIGNING_KEY:generateKeyPair().privateKey, fetchImpl:async()=>{calls++; throw new Error('network forbidden')}});
    const res = await merchant.fetch(new Request('http://merchant.test/v1/base/tip',{headers:{'payment-signature':'synthetic-proof'}}));
    assert.equal(res.status,503);
    assert.equal((await res.json()).error,'presentation_history_unavailable');
    assert.equal(calls,0);
    const rows = await d1Store(migrated).dump();
    assert.equal(rows.attempts.length,1);
    assert.equal(rows.redemptions.length,0);
  } finally { legacy?.close(); migrated?.close(); rmSync(dir,{recursive:true,force:true}); }
});

test('failed migration rolls back schema and data; offline backup restores original legacy database', { skip: sqliteSkip }, () => {
  const dir=mkdtempSync(join(tmpdir(),'sycee-rollback-'));
  let db, migrated;
  const snapshot=d=>JSON.stringify({schema:d.prepare("SELECT type,name,sql FROM sqlite_master ORDER BY name").all(),rows:d.prepare("SELECT * FROM attempts ORDER BY id").all()});
  try {
    const seed=join(dir,'legacy.sqlite'), backup=join(dir,'backup.sqlite'), malformed=join(dir,'malformed.sqlite');
    db=new DatabaseSync(seed); db.exec(MIGRATION_SQL);
    db.prepare("INSERT INTO attempts (proof_hash,redeem_count,decision,settlement,delivery,traffic,at) VALUES (?,1,'refused','absent','none','self-test','2026-12-27T00:00:00Z')").run(PROOF);
    const original=snapshot(db); db.close(); db=null;
    copyFileSync(seed,backup); copyFileSync(seed,malformed);
    // Force the second ALTER of migration 0002 to fail after earlier DDL.
    db=new DatabaseSync(malformed); db.exec('ALTER TABLE attempts ADD COLUMN presentation INTEGER');
    const before=snapshot(db); db.close(); db=null;
    assert.throws(()=>sqliteAsD1(malformed),/duplicate column/i);
    db=new DatabaseSync(malformed); assert.equal(snapshot(db),before);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('presentation_history','presentation_counters')").get().n,0);
    db.close(); db=null;
    migrated=sqliteAsD1(seed); migrated.close(); migrated=null;
    copyFileSync(backup,seed);
    db=new DatabaseSync(seed); assert.equal(snapshot(db),original);
  } finally {db?.close(); migrated?.close(); rmSync(dir,{recursive:true,force:true});}
});


for (const prior0002 of [false, true]) {
  test('redemptions-only legacy history blocks payment before hook, preserves data and survives restart (prior 0002=' + prior0002 + ')', {skip: sqliteSkip}, async () => {
    const {createMerchant} = await import('../src/merchant.mjs');
    const {generateKeyPair} = await import('@sycee/core');
    const dir = mkdtempSync(join(tmpdir(), 'sycee-orphan-legacy-'));
    const file = join(dir, 'legacy.sqlite');
    let old, migrated;
    try {
      old = new DatabaseSync(file);
      old.exec(MIGRATION_SQL);
      old.prepare("INSERT INTO redemptions (proof_hash,count,resources,first_seen,settlement) VALUES (?,1,'resource','2026-12-27T00:00:00Z','settled')").run(PROOF);
      if (prior0002) {
        old.exec(PRESENTATION_MIGRATION_SQL);
        assert.equal(old.prepare('SELECT legacy_attempt_count FROM presentation_history').get().legacy_attempt_count, 0);
      }
      old.close(); old = null;
      migrated = sqliteAsD1(file);
      let calls = 0;
      const merchant = await createMerchant({DB:migrated, PAY_TO:'0x2222222222222222222222222222222222222222', NETWORK:'eip155:84532', SYCEE_SIGNING_KEY:generateKeyPair().privateKey, fetchImpl:async()=>{calls++; throw new Error('network forbidden')}});
      const response = await merchant.fetch(new Request('http://merchant.test/v1/base/tip',{headers:{'payment-signature':'synthetic-proof'}}));
      assert.equal(response.status,503);
      assert.equal((await response.json()).error,'presentation_history_unavailable');
      assert.equal(calls,0);
      const rows = await d1Store(migrated).dump();
      assert.equal(rows.attempts.length,0);
      assert.equal(rows.redemptions.length,1);
      assert.equal(rows.redemptions[0].proof_hash,PROOF);
      assert.equal((await d1Store(migrated).get(PROOF)).settlement,'settled');
      migrated.close(); migrated = sqliteAsD1(file);
      await assert.rejects(() => d1Store(migrated).nextPresentation(ID_A), {code:'presentation_history_unavailable'});
      assert.equal((await d1Store(migrated).get(PROOF)).settlement,'settled');
    } finally {old?.close(); migrated?.close(); rmSync(dir,{recursive:true,force:true});}
  });
}

test('0003 rollback leaves already-applied 0002 and legacy data unchanged', {skip: sqliteSkip}, () => {
  const dir = mkdtempSync(join(tmpdir(),'sycee-legacy-redemption-rollback-'));
  const file = join(dir,'legacy.sqlite');
  let db;
  try {
    db = new DatabaseSync(file);
    db.exec(MIGRATION_SQL);
    db.exec(PRESENTATION_MIGRATION_SQL);
    db.prepare("INSERT INTO redemptions (proof_hash,count,resources,first_seen,settlement) VALUES (?,1,'resource','2026-12-27T00:00:00Z','settled')").run(PROOF);
    // Deliberately malformed historical schema forces 0003 to fail after ALTER.
    db.exec('ALTER TABLE redemptions RENAME COLUMN count TO old_count');
    const snapshot = (x) => JSON.stringify({schema:x.prepare('SELECT name, sql FROM sqlite_master ORDER BY name').all(), proof:x.prepare('SELECT * FROM redemptions').all(), history:x.prepare('SELECT * FROM presentation_history').all()});
    const before = snapshot(db);
    db.close(); db=null;
    assert.throws(() => sqliteAsD1(file), /no such column/i);
    db = new DatabaseSync(file);
    assert.equal(snapshot(db),before);
  } finally {db?.close(); rmSync(dir,{recursive:true,force:true});}
});
