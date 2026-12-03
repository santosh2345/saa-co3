// Admin: set a new password for a user who is locked out and has no recovery code.
//   KV_REST_API_URL=... KV_REST_API_TOKEN=... node scripts/reset-password.mjs <username> <new-password>
// (get the two values with `vercel env pull` or from Vercel → Storage → your Upstash database)
import { redis, hashPassword } from '../api/_lib.js';

const [username, password] = process.argv.slice(2).map(String);
const user = (username || '').trim().toLowerCase();
if (!user || !password || password.length < 6) {
  console.error('Usage: node scripts/reset-password.mjs <username> <new-password (min 6 chars)>');
  process.exit(1);
}
if (!(await redis('EXISTS', `user:${user}`))) {
  console.error(`No user named "${user}"`);
  process.exit(1);
}
await redis('SET', `user:${user}`, hashPassword(password));
await redis('DEL', `tries:${user}`);
console.log(`Password for "${user}" reset. They get a recovery code when they sign in.`);
