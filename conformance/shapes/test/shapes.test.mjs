/**
 * 返回值形状门禁：一个验证函数，无论输入是什么，返回的字段集合必须一致。
 *
 * Romeo 的两轮发现是同一类：
 *   1. verifyClaim 在 pin 不匹配时报告了 *错误的值*（verified 而非 failed）。
 *   2. 审计发现 verifyClaim / verifyVSR 在畸形输入时 *缺少字段*，
 *      调用者读到 undefined，而 Python 实现返回 "absent"。
 *
 * 第 2 类不会让任何测试变红，因为测试只断言 valid；它也不会让类型检查变红，
 * 因为这些是运行时对象。所以用一个门禁：枚举每个公开验证函数的典型输入，
 * 断言每次返回都带同一组 key，并且信任字段永远不是 undefined。
 *
 * 这不是「跑一遍看看」，是「以后不会再退化」。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { verifyClaim, verifyVSR } from '../../../packages/core/src/index.mjs';
import { verifyReport } from '../../../packages/probe/src/index.mjs';

/** 一个返回对象的字段集合快照，用来比较不同输入路径。 */
function shapeOf(value) {
  assert.equal(typeof value, 'object', 'a verifier must return an object');
  assert.notEqual(value, null, 'a verifier must return an object');
  return Object.keys(value).sort().join(',');
}

const CLAIM_INPUTS = [
  ['null', null],
  ['undefined', undefined],
  ['number', 42],
  ['empty object', {}],
  ['refusal not an object', { refusal: 'x' }],
  ['refusal null', { refusal: null }],
];

const VSR_INPUTS = [
  ['undefined', undefined],
  ['null', null],
  ['empty object', {}],
  ['vsr null', { vsr: null, signature: 'x' }],
  ['vsr string', { vsr: 'x', signature: 'x' }],
];

test('verifyClaim returns the same fields on every malformed input', () => {
  const shapes = new Map();
  for (const [label, input] of CLAIM_INPUTS) {
    const r = verifyClaim(input);
    shapes.set(label, shapeOf(r));
    assert.equal(
      typeof r.signatureTrust,
      'string',
      `verifyClaim(${label}) must carry signatureTrust; a caller reading it got ${typeof r.signatureTrust}`,
    );
  }
  const distinct = new Set(shapes.values());
  assert.equal(
    distinct.size,
    1,
    `verifyClaim returns ${distinct.size} different field sets on malformed input:\n  `
      + [...shapes].map(([k, v]) => `${k}: ${v}`).join('\n  '),
  );
});

test('verifyVSR returns the same fields on every malformed input', () => {
  const shapes = new Map();
  for (const [label, input] of VSR_INPUTS) {
    const r = verifyVSR(input);
    shapes.set(label, shapeOf(r));
    assert.equal(
      typeof r.signatureTrust,
      'string',
      `verifyVSR(${label}) must carry signatureTrust; a caller reading it got ${typeof r.signatureTrust}`,
    );
    assert.equal(
      typeof r.level,
      'string',
      `verifyVSR(${label}) must carry level; a caller reading it got ${typeof r.level}`,
    );
  }
  const distinct = new Set(shapes.values());
  assert.equal(
    distinct.size,
    1,
    `verifyVSR returns ${distinct.size} different field sets on malformed input:\n  `
      + [...shapes].map(([k, v]) => `${k}: ${v}`).join('\n  '),
  );
});

test('a malformed input reports absent, not a missing field or a pass', () => {
  // §7.3 的同一原则：没有可验证的签名，答案就是 absent，不是一个空位。
  // 一个空位会让 `if (r.signatureTrust === "verified")` 静默为 false，
  // 而 `if (!r.signatureTrust)` 为 true —— 两种读法都得不到 absent 的语义。
  assert.equal(verifyClaim(null).signatureTrust, 'absent');
  assert.equal(verifyClaim({}).signatureTrust, 'absent');
  assert.equal(verifyVSR({ vsr: null, signature: 'x' }).signatureTrust, 'absent');
  assert.equal(verifyVSR({}).signatureTrust, 'absent');
  assert.equal(verifyReport(null).signatureTrust, 'absent');
  assert.equal(verifyReport({}).signatureTrust, 'absent');
});

/* ------------------------------------------------------------------ *
 * Every producer that answers "is this signed" belongs here. The probe was
 * the third one and the last to be brought into the vocabulary; if a future
 * producer appears, this list is where it has to be added.
 * ------------------------------------------------------------------ */

test('every signature-checking producer reports a trust verdict, not just a boolean', () => {
  const producers = [
    ['verifyClaim', verifyClaim],
    ['verifyVSR', verifyVSR],
    ['verifyReport', verifyReport],
  ];
  const missing = [];
  for (const [name, fn] of producers) {
    for (const input of [null, undefined, {}, { refusal: 'x' }, { report: {}, signature: 'x' }]) {
      let r;
      try { r = fn(input); } catch { continue; }
      if (!r || typeof r !== 'object') continue;
      if (!('signatureTrust' in r)) missing.push(`${name} on ${JSON.stringify(input)}`);
    }
  }
  assert.deepEqual(
    missing,
    [],
    `these producers answer without a signatureTrust field:\n  ${missing.join('\n  ')}\n\n`
      + 'a boolean alone cannot distinguish "not checked" from "checked against the record\'s own key"',
  );
});
