import { hash } from 'argon2';

import { Database } from './database.js';

const email = process.env.CMS_NEW_ADMIN_EMAIL?.trim().toLowerCase();
const password = process.env.CMS_NEW_ADMIN_PASSWORD;
if (!email || !password || password.length < 16) throw new Error('New admin credentials required');
const database = new Database();
try {
  await database.adminUser.create({ data: { email, passwordHash: await hash(password) } });
  console.log('New CMS admin created');
} finally {
  await database.$disconnect();
}
