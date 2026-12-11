/**
 * 脚本门禁：package.json 里宣告的每一条命令，都必须真的能跑通。
 *
 * 这一条来自第 0.5.2 轮的教训。Romeo 报的问题不是「某个函数算错了」，
 * 而是「按文档用起来会得到错误结果」。同样的事在仓库里发生过：
 *
 *   verify:l2 —— 一个从没成功过的脚本，因为单信封向量集里不可能有 L2
 *                （L2 是 linkReceipts 对一对收据的判定）。它存在了很久，
 *                没有任何测试注意到它。
 *
 * 一个脚本没人跑过、也跑不通，就是文档里的一条假承诺。这里的门禁把它变成
 * 一条会失败的事实：`npm run <name>` 返回非零就是不通过。
 *
 * 例外必须显式登记，并写明为什么——和 exits 门禁用同一个纪律。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

/**
 * 不在这个门禁里跑的脚本，以及原因。
 * 每一项都必须是一次「跑不起来不是因为坏了」的说明。
 */
const EXEMPT = new Map([
  ['test', 'this suite is run by npm test itself; running it from inside npm test would recurse'],
  ['test:near', 'needs the near-workspaces dev dependency and a local NEAR sandbox'],
  ['test:examples', 'runs walkthrough demos that print output and take longer than a unit test; covered by demo scripts below'],
  ['verify:mutants', 'it mutates source files and re-runs suites; run deliberately, not on every test pass'],
  ['verify:receipt', 'it expects receipt file arguments or --example; without them it is a usage error by design'],
  ['demo:merchant', 'starts a long-running dev server and never exits'],
  ['verify:publishable', 'queries the npm registry for each declared dependency; needs network and is a pre-publish check, not a per-pass one'],
]);

test('every npm script either runs to exit 0 or is a registered exemption', () => {
  const failures = [];
  const checked = [];

  for (const [name, command] of Object.entries(pkg.scripts)) {
    if (EXEMPT.has(name)) continue;
    // `try` needs no input and is the documented first command; it must work.
    const r = spawnSync('npm', ['run', '--silent', name], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, PYTHONPATH: join(ROOT, 'python'), NO_COLOR: '1' },
      shell: false,
    });
    checked.push(name);
    if (r.status !== 0) {
      failures.push(`${name} (exit ${r.status}): ${command}\n${(r.stdout + r.stderr).slice(0, 400)}`);
    }
  }

  assert.ok(checked.length > 5, 'the gate should have run most of the scripts');
  assert.deepEqual(failures, [], `these declared scripts do not run:\n\n${failures.join('\n\n')}`);
});

test('every exemption names a script that still exists', () => {
  const dangling = [...EXEMPT.keys()].filter((name) => !(name in pkg.scripts));
  assert.deepEqual(dangling, [], 'these exemptions name scripts that are gone; delete the exemption');
});
