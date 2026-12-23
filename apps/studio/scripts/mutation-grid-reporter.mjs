// Node test reporter for the mutation grid: one JSON line per finished test.
// Passed only on the child command line (--test-reporter), never in package.json.
import { realpathSync } from 'node:fs';

const realpathOrNull = (file) => {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
};

export default async function* mutationGridReporter(source) {
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    yield `${JSON.stringify({
      type,
      file: realpathOrNull(data.file),
      name: data.name,
      skip: data.skip !== undefined && data.skip !== false,
      todo: data.todo !== undefined && data.todo !== false,
      code: data.details?.error?.cause?.code ?? null,
      failureType: data.details?.error?.failureType ?? null,
    })}\n`;
  }
}
