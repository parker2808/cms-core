// Node test reporter: every test file passed to the runner must execute at least one test.
// Usage: node --test --test-reporter=./scripts/executed-tests-reporter.mjs <files...>
// A file counts as executed when its per-file summary has passed or failed tests.
// Skipped, todo and suite-only files fail. Argv lists the expected files, realpath'd.
import { realpathSync } from 'node:fs';

const expected = process.argv.slice(1).map((file) => realpathSync(file));

export default async function* executedTestsReporter(source) {
  const executed = new Set();
  for await (const event of source) {
    if (event.type !== 'test:summary' || event.data.file === undefined) continue;
    const { passed, failed } = event.data.counts;
    if (passed + failed > 0) executed.add(realpathSync(event.data.file));
  }
  if (expected.length === 0) {
    yield 'executed check: no test files were listed\n';
    process.exitCode = 1;
    return;
  }
  const missing = expected.filter((file) => !executed.has(file));
  for (const file of missing) yield `executed check: no executed test in ${file}\n`;
  if (missing.length > 0) {
    process.exitCode = 1;
    return;
  }
  yield `executed check: ${expected.length} test files executed\n`;
}
