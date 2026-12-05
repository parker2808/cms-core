import { randomBytes } from 'node:crypto';
import { lstat, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';

import * as age from 'age-encryption';

const identityPrefix = /^AGE-SECRET-KEY-(?:PQ-)?1/;

export async function assertAgeIdentityFile(file) {
  const stat = await lstat(file);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) {
    throw new TypeError('Age identity file must be owner-only (0600)');
  }
}

export function parseAgeIdentity(text) {
  const secrets = text.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  if (secrets.length !== 1 || !identityPrefix.test(secrets[0])) {
    throw new TypeError('Unsupported age identity file');
  }
  return secrets[0];
}

export async function readAgeIdentity(file) {
  await assertAgeIdentityFile(file);
  return parseAgeIdentity(await readFile(file, 'utf8'));
}

export async function createEphemeralIdentityFile(directory) {
  const identity = await age.generateX25519Identity();
  const file = path.join(directory, `age-identity-${randomBytes(4).toString('hex')}`);
  await writeFile(file, `${identity}\n`, { mode: 0o600 });
  return file;
}

export async function encryptPlaintext(plaintext, ageIdentityFile) {
  const identity = await readAgeIdentity(ageIdentityFile);
  const recipient = await age.identityToRecipient(identity);
  const encrypter = new age.Encrypter();
  encrypter.addRecipient(recipient);
  return age.armor.encode(await encrypter.encrypt(plaintext));
}

export async function decryptArmored(armored, ageIdentityFile) {
  const identity = await readAgeIdentity(ageIdentityFile);
  const decrypter = new age.Decrypter();
  decrypter.addIdentity(identity);
  return decrypter.decrypt(age.armor.decode(armored), 'text');
}