/**
 * Enumerate the "exits" a reviewer can point at and ask "is there a test?".
 *
 * An exit here is a public decision point: an `export function` in a published
 * package, or a `def` in the Python verifier. The companion test
 * (`conformance/exits/test/exits.test.mjs`) fails the build when any exit has no
 * test that names it — which is the property "every exit has an oracle" made
 * into a check, instead of a promise the author has to remember.
 *
 * The scope is explicit so it can be widened deliberately. The four helper
 * packages (`conformance`, `probe`, `middleware`, `adapter-automaton`) are test
 * and tooling infrastructure, not the protocol under review; add their `src`
 * directories to LIB_DIRS to bring them inside the gate.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** Published package sources whose public functions must each have an oracle. */
export const LIB_DIRS = ['packages/core/src', 'packages/agent-sdk/src'];

/** The independent Python verifier gets the same treatment. */
export const PY_DIR = 'python/sycee_verify';

/** Every file whose contents count as "a test that may name an exit". */
export const TEST_DIRS = ['packages', 'conformance', 'python/tests'];

function listFiles(dir, ext, out = []) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry === 'node_modules') continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) listFiles(path, ext, out);
    else if (path.endsWith(ext)) out.push(path);
  }
  return out;
}

/** Public JavaScript functions declared with `export function name`. */
export function jsExports(file) {
  const src = readFileSync(file, 'utf8');
  const names = [];
  for (const m of src.matchAll(/^export\s+function\s+([A-Za-z0-9_]+)/gm)) names.push(m[1]);
  return names;
}

/** Public Python functions: a top-level `def name` whose name is not private. */
export function pyExports(file) {
  const src = readFileSync(file, 'utf8');
  const names = [];
  for (const m of src.matchAll(/^def\s+([A-Za-z0-9_]+)\s*\(/gm)) {
    if (!m[1].startsWith('_')) names.push(m[1]);
  }
  return names;
}

/** Every library exit in scope, as `{ lang, file, symbol }`. */
export function libraryExits() {
  const exits = [];
  for (const dir of LIB_DIRS) {
    for (const file of listFiles(join(ROOT, dir), '.mjs')) {
      for (const symbol of jsExports(file)) exits.push({ lang: 'js', file, symbol });
    }
  }
  for (const file of listFiles(join(ROOT, PY_DIR), '.py')) {
    for (const symbol of pyExports(file)) exits.push({ lang: 'py', file, symbol });
  }
  return exits;
}

/** The concatenated source of every test file that may name an exit. */
export function testCorpus() {
  const chunks = [];
  for (const dir of TEST_DIRS) {
    for (const ext of ['.test.mjs', '.py']) {
      for (const file of listFiles(join(ROOT, dir), ext)) {
        chunks.push(readFileSync(file, 'utf8'));
      }
    }
  }
  return chunks.join('\n');
}
