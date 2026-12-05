import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createEphemeralIdentityFile, decryptArmored, encryptPlaintext } from './age-crypto.mjs';

test('round-trips plaintext with an ephemeral identity and rejects a wrong key', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'cms-age-test-'));
  try {
    const identityFile = await createEphemeralIdentityFile(parent);
    const otherIdentityFile = await createEphemeralIdentityFile(parent);
    const armored = await encryptPlaintext('synthetic\n', identityFile);
    assert.equal(await decryptArmored(armored, identityFile), 'synthetic\n');
    await assert.rejects(decryptArmored(armored, otherIdentityFile), /no identity matched/);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});

test('failed decrypt does not create plaintext bundle artifacts', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'cms-age-test-'));
  try {
    const identityFile = await createEphemeralIdentityFile(parent);
    const wrongIdentityFile = await createEphemeralIdentityFile(parent);
    const armored = await encryptPlaintext('row\n', identityFile);
    await assert.rejects(decryptArmored(`${armored.slice(0, -8)}zzzz====`, wrongIdentityFile));
    const names = await readdir(parent);
    assert.ok(names.every((name) => !name.endsWith('.ndjson')));
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
});