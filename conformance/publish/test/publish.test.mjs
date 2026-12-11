/**
 * A published package that depends on something not published is not a package.
 *
 * `@sycee/probe@0.3.3` went to the registry with
 * `"@sycee/adapter-automaton": "^0.3.0"` in its dependencies. That package had
 * never been published, so `npm i @sycee/probe` failed with a 404 — for every
 * user, on every platform. Nothing in the suite noticed: the workspace resolves
 * the dependency locally, so tests pass, and `publish` reports success because
 * the upload did succeed. The failure exists exactly in the gap between "the
 * code runs here" and "someone else can install it".
 *
 * Two checks:
 *
 *   1. Offline, part of `npm test`: every `@sycee/*` runtime dependency of a
 *      publishable package must name a workspace package that is itself
 *      publishable and whose current version satisfies the declared range.
 *      This catches a typo, a private dependency, and a version skew.
 *
 *   2. Network, `npm run verify:publishable`: each such dependency must
 *      actually resolve on the registry at that range. This is the one that
 *      would have caught the probe failure. It needs network, so it is not in
 *      the default run — but it is one command, and it is what to run before
 *      any publish.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = new URL('../../../', import.meta.url).pathname;
const PACKAGES = join(ROOT, 'packages');

/** Every workspace package that declares a non-private package.json. */
function workspacePackages() {
  const out = [];
  for (const dir of readdirSync(PACKAGES, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const file = join(PACKAGES, dir.name, 'package.json');
    if (!existsSync(file)) continue;
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    if (!pkg.name) continue;
    out.push({ dir: dir.name, ...pkg });
  }
  return out;
}

/** Semver range check good enough for "^x.y.z" and "x.y.z", which is all we use. */
function satisfies(version, range) {
  const v = version.split('.').map(Number);
  const m = /^[\^~]?(\d+)\.(\d+)\.(\d+)$/.exec(String(range).trim());
  if (!m) return false;
  const r = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (r[0] !== v[0]) return false;            // no 0.x cross-minor ranges here
  if (r[1] > v[1]) return false;
  if (r[1] === v[1] && r[2] > v[2]) return false;
  return true;
}

const all = workspacePackages();
const byName = new Map(all.map((p) => [p.name, p]));
const publishable = all.filter((p) => p.private !== true);

test('every publishable package declares only publishable workspace dependencies', () => {
  const problems = [];
  for (const pkg of publishable) {
    for (const [dep, range] of Object.entries(pkg.dependencies ?? {})) {
      if (!dep.startsWith('@sycee/')) continue;
      const target = byName.get(dep);
      if (!target) {
        problems.push(`${pkg.name} depends on ${dep}, which is not a workspace package`);
        continue;
      }
      if (target.private === true) {
        problems.push(`${pkg.name} depends on ${dep}, which is private and cannot be installed`);
        continue;
      }
      if (!satisfies(target.version, range)) {
        problems.push(
          `${pkg.name} wants ${dep}@${range}, the workspace has ${target.version} — `
          + 'publishing this would resolve to an older published version or fail',
        );
      }
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('a package that others depend on is not private', () => {
  // The inverse direction: a workspace package declared private, but imported at
  // runtime by a publishable one, ships as an unresolvable dependency whatever
  // the version says.
  const dependedOn = new Set();
  for (const pkg of publishable) {
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      if (dep.startsWith('@sycee/')) dependedOn.add(dep);
    }
  }
  for (const name of dependedOn) {
    const target = byName.get(name);
    if (target) assert.notEqual(target.private, true, `${name} is depended on but marked private`);
  }
});

test('every workspace package declares a version and a files list', () => {
  // `files` is what decides whether the published tarball contains the thing the
  // `exports` map points at. A package with `exports` but no `files` publishes
  // whatever happens to be in the directory.
  for (const pkg of publishable) {
    assert.match(pkg.version, /^\d+\.\d+\.\d+$/, `${pkg.name} version`);
    if (pkg.exports) assert.ok(pkg.files, `${pkg.name} has exports but no files list`);
  }
});

test('the resolver check runs when asked, and would fail on a missing package', { skip: process.env.SYCEE_CHECK_REGISTRY !== '1' }, () => {
  const problems = [];
  for (const pkg of publishable) {
    for (const [dep, range] of Object.entries(pkg.dependencies ?? {})) {
      if (!dep.startsWith('@sycee/')) continue;
      try {
        execFileSync('npm', ['view', `${dep}@${range}`, 'version'], { stdio: 'pipe' });
      } catch {
        problems.push(`${pkg.name} depends on ${dep}@${range}, which does not resolve on npm`);
      }
    }
  }
  assert.deepEqual(problems, [], problems.join('\n'));
});
