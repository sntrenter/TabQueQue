// node run-tests.mjs  (needs a package.json with "type": "module", which this repo includes)
import { runPureTests } from './tests.js';
const res = runPureTests();
for (const r of res) console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.error ? '\n      ' + r.error : ''));
const bad = res.filter((r) => !r.ok).length;
console.log(`\n${res.length - bad}/${res.length} passed`);
process.exit(bad ? 1 : 0);
