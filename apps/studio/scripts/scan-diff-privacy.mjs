import { execSync } from 'node:child_process';

const diff = execSync('git diff origin/main...HEAD', { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
const pattern = /sk-[a-z0-9]{10,}|BEGIN (RSA |OPENSSH )?PRIVATE KEY/i;
if (pattern.test(diff)) {
  process.exit(1);
}
process.exit(0);