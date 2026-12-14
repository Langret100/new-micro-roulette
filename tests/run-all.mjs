// Runs every offline test (no server needed): node tests/run-all.mjs
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
const dir = new URL('.', import.meta.url).pathname;
const files = readdirSync(dir).filter(f => /\.test\.(m?js)$/.test(f)).sort();
let failed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, [dir + f], { stdio: 'inherit' });
  if (r.status !== 0) { failed++; console.error('FAIL', f); }
}
console.log(failed ? `${failed} test file(s) failed` : `All ${files.length} test files passed`);
process.exit(failed ? 1 : 0);
