// Admin-only, protected by a hardcoded admin login (HTTP Basic auth from /admin).
// Only the scrypt hash of the password is stored here, because this repo is public.
// To change the password: node -e "import('./api/_lib.js').then(m=>console.log(m.hashPassword('NEW')))"
// and paste the output into ADMIN_PASSWORD_HASH.
// GET  /api/admin                                  -> { users: [{ username, hasCode }] }
// POST /api/admin { action: 'reset', username, password } -> sets a new password
// POST /api/admin { action: 'clearprogress', username }    -> erases the user's synced progress
// GET  /api/admin?progress=<username>                       -> { progress } for that user
// POST /api/admin { action: 'setprogress', username, progress } -> replaces it exactly
import { redis, hashPassword, checkPassword, send, fail } from './_lib.js';

const ADMIN_USERNAME = 'admin';
const ADMIN_PASSWORD_HASH = 'f2182c0adfc968853719be711fbbd8d8:3fd5f0abb26db00fde0d64f9f1d505e1b4bea231d67ace38e2477339bcd8b1632f4dcf3c4db6f857d23a174478bd4d7fd098740245c4ec97e67fce300650ac12';

function isAdmin(req) {
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m) return false;
  const raw = Buffer.from(m[1], 'base64').toString();
  const i = raw.indexOf(':');
  return raw.slice(0, i) === ADMIN_USERNAME && checkPassword(raw.slice(i + 1), ADMIN_PASSWORD_HASH);
}

async function scanNames(prefix) {
  const names = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis('SCAN', cursor, 'MATCH', `${prefix}*`, 'COUNT', 1000);
    cursor = String(next);
    for (const k of keys) names.push(k.slice(prefix.length));
  } while (cursor !== '0');
  return names;
}

export default async function handler(req, res) {
  try {
    // Brute-force protection: 20 wrong admin logins per 15 minutes.
    const fails = Number(await redis('GET', 'tries:__admin')) || 0;
    if (fails >= 20) return send(res, 429, { error: 'Too many wrong attempts. Try again in 15 minutes.' });
    if (!isAdmin(req)) {
      if ((await redis('INCR', 'tries:__admin')) === 1) await redis('EXPIRE', 'tries:__admin', 900);
      return send(res, 401, { error: 'Wrong admin username or password' });
    }

    if (req.method === 'GET' && req.query?.progress) {
      const u = String(req.query.progress).toLowerCase();
      const flat = (await redis('HGETALL', `progress:${u}`)) || [];
      const progress = {};
      for (let i = 0; i < flat.length; i += 2) progress[flat[i]] = JSON.parse(flat[i + 1]);
      return send(res, 200, { progress, resetAt: Number(await redis('GET', `progress-reset:${u}`)) || 0 });
    }
    if (req.method === 'GET') {
      const [users, codes] = await Promise.all([scanNames('user:'), scanNames('recovery:')]);
      const withCode = new Set(codes);
      users.sort();
      return send(res, 200, { users: users.map(username => ({ username, hasCode: withCode.has(username) })) });
    }
    if (req.method !== 'POST') return send(res, 405, { error: 'Method not allowed' });

    const { action, password } = req.body || {};
    const username = String(req.body?.username || '').trim().toLowerCase();
    if (action === 'clearprogress' || action === 'setprogress') {
      if (!(await redis('EXISTS', `user:${username}`))) return send(res, 404, { error: `No user named "${username}"` });
      await redis('DEL', `progress:${username}`);
      const entries = action === 'setprogress' ? Object.entries(req.body.progress || {}) : [];
      if (entries.length) await redis('HSET', `progress:${username}`, ...entries.flatMap(([id, v]) => [id, JSON.stringify(v)]));
      await redis('SET', `progress-reset:${username}`, Date.now()); // their devices drop older local copies too
      console.log(`admin ${action} for ${username}: ${entries.length} entries`);
      return send(res, 200, { ok: true, count: entries.length });
    }
    if (action !== 'reset') return send(res, 400, { error: 'Unknown action' });
    if (typeof password !== 'string' || password.length < 6 || password.length > 200)
      return send(res, 400, { error: 'Password must be at least 6 characters' });
    if (!(await redis('EXISTS', `user:${username}`))) return send(res, 404, { error: `No user named "${username}"` });

    await redis('SET', `user:${username}`, hashPassword(password));
    await redis('DEL', `tries:${username}`);
    await redis('DEL', `recovery:${username}`); // they lost it; a fresh one is shown on their next sign-in
    console.log(`admin reset the password for ${username}`);
    send(res, 200, { ok: true });
  } catch (err) {
    fail(res, err);
  }
}
