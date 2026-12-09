import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  BASELINE_GZIP,
  capFromMeasured,
  caps,
  CORE_CAP_BYTES,
} from '../scripts/measure-builder.mjs';

const builderDir = dirname(dirname(fileURLToPath(import.meta.url)));
const repoRoot = dirname(dirname(builderDir));

const MEASURED_BY_CAP = new Map([
  [BASELINE_GZIP.coreEsm, caps.coreEsm],
  [BASELINE_GZIP.coreCjs, caps.coreCjs],
  [BASELINE_GZIP.reactEsm, caps.reactEsm],
  [BASELINE_GZIP.reactCjs, caps.reactCjs],
  [BASELINE_GZIP.reactCss, caps.reactCss],
]);

const CAP_ARTIFACTS = [
  { measured: BASELINE_GZIP.coreEsm, cap: caps.coreEsm },
  { measured: BASELINE_GZIP.coreCjs, cap: caps.coreCjs },
  { measured: BASELINE_GZIP.reactEsm, cap: caps.reactEsm },
  { measured: BASELINE_GZIP.reactCjs, cap: caps.reactCjs },
  { measured: BASELINE_GZIP.reactCss, cap: caps.reactCss },
];

function assertCapArithmetic() {
  assert.equal(CORE_CAP_BYTES, 8715);
  assert.equal(caps.coreEsm, CORE_CAP_BYTES);
  assert.equal(caps.coreCjs, CORE_CAP_BYTES);
  assert.equal(caps.reactEsm, capFromMeasured(BASELINE_GZIP.reactEsm));
  assert.equal(caps.reactCjs, capFromMeasured(BASELINE_GZIP.reactCjs));
  assert.equal(caps.reactCss, capFromMeasured(BASELINE_GZIP.reactCss));
  assert.equal(caps.reactEsm, 29825);
  assert.equal(caps.reactCjs, 30822);
  assert.equal(caps.reactCss, 4748);
}

const DRIFT_GUARD_CAPS = [29826, 30823, 4749, 8716];

/** Every documented measured/cap integer must match measure-builder constants (mutation: tweak one doc digit -> RED). */
function assertDocumentedCaps(text, label) {
  for (const drift of DRIFT_GUARD_CAPS) {
    assert.ok(!text.includes(String(drift)), `${label}: drift digit ${drift} (mutation guard)`);
  }
  for (const { measured, cap } of CAP_ARTIFACTS) {
    assert.ok(
      text.includes(String(measured)),
      `${label}: missing measured baseline ${measured} B`,
    );
    assert.ok(text.includes(String(cap)), `${label}: missing cap ${cap} B`);
  }
  for (const match of text.matchAll(/\b(\d{4,5})\b/g)) {
    const value = Number(match[1]);
    if (MEASURED_BY_CAP.has(value)) {
      continue;
    }
    if ([...MEASURED_BY_CAP.values()].includes(value)) {
      continue;
    }
    if (value === 8715) {
      assert.equal(value, caps.coreEsm, `${label}: stray cap number ${value}`);
    }
  }
}

test('documented gzip caps and baselines match measure-builder constants', () => {
  assertCapArithmetic();

  const builderReadme = readFileSync(join(builderDir, 'README.md'), 'utf8');
  assertDocumentedCaps(builderReadme, 'packages/builder/README.md');

  const rootReadme = readFileSync(join(repoRoot, 'README.md'), 'utf8');
  if (/\b(6366|6972|23860|24657|3798|8715|29825|30822|4748)\b/.test(rootReadme)) {
    assertDocumentedCaps(rootReadme, 'README.md');
  }

  const plan = readFileSync(
    join(repoRoot, 'docs/plans/studio-v2/01-kien-truc-tong.md'),
    'utf8',
  );
  const p1n4Row = plan.split('\n').find((line) => line.includes('| P1-N4 |')) ?? '';
  assert.ok(p1n4Row.length > 0, 'P1-N4 row missing from plan');
  assertDocumentedCaps(p1n4Row, 'P1-N4 row');

  const allowedNumbers = new Set([
    ...Object.values(BASELINE_GZIP),
    caps.coreEsm,
    caps.coreCjs,
    caps.reactEsm,
    caps.reactCjs,
    caps.reactCss,
  ]);

  const optionalDocs = [
    join(repoRoot, 'CHANGELOG.md'),
    join(repoRoot, 'PROJECT_CONTEXT.md'),
    join(repoRoot, 'STRUCTURE.md'),
    join(repoRoot, 'docs/agent-rules.md'),
  ];
  for (const docPath of optionalDocs) {
    const content = readFileSync(docPath, 'utf8');
    for (const match of content.matchAll(/\b(\d{4,5})\b/g)) {
      const value = Number(match[1]);
      if (allowedNumbers.has(value)) {
        continue;
      }
      if ([29826, 30823, 4749, 8716, 29824].includes(value)) {
        assert.fail(`${docPath}: drift cap or measured digit ${value} (mutation guard)`);
      }
    }
    for (const { measured, cap } of CAP_ARTIFACTS) {
      if (content.includes(String(measured))) {
        assert.ok(
          content.includes(String(cap)),
          `${docPath}: measured ${measured} quoted without cap ${cap}`,
        );
      }
    }
  }
});