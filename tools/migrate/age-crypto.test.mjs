import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  createEphemeralIdentityFile, decryptArmored, encryptPlaintext, readAgeIdentity,
} from './age-crypto.mjs';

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

test('age-keygen comment header still decrypts and is not logged', async () => {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'cms-age-test-'));
  try {
    const rawFile = await createEphemeralIdentityFile(parent);
    const secret = await readAgeIdentity(rawFile);
    const commented = path.join(parent, 'page-migrate.age');
    await writeFile(commented, `# created: 2026-12-05T00:00:00Z\n# public key: age1synthetic\n\n${secret}\n`, { mode: 0o600 });
    const armored = await encryptPlaintext('synthetic\n', commented);
    assert.equal(await decryptArmored(armored, commented), 'synthetic\n');
    await writeFile(commented, '# only a comment\n', { mode: 0o600 });
    await assert.rejects(readAgeIdentity(commented), (error) => {
      assert.match(error.message, /Unsupported age identity/);
      assert.equal(error.message.includes(secret), false);
      return true;
    });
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