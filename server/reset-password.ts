// Forgotten password: docker compose exec app node server/reset-password.ts someone@example.com
// Prints a new password once, signs the person out everywhere and turns off their two-step sign-in.
import { randomBytes } from 'node:crypto';
import { hashed } from './auth.ts';
import { config } from './config.ts';
import { closeDb, sys } from './db.ts';

const email = process.argv[2] ?? config.adminEmail, next = randomBytes(12).toString('base64url'), h = hashed(next);
const u = await sys(`UPDATE users SET salt=$2, hash=$3, mfa_on=false, mfa_sealed=NULL WHERE lower(email)=lower($1) RETURNING id`, [email, h.salt, h.hash]);
if (u.length) await sys(`DELETE FROM sessions WHERE user_id=$1`, [u[0].id]);
await closeDb();
console.log(u.length ? `New password for ${email}: ${next}\nSign in and change it under Your account.` : `There is no account for ${email}.`);
process.exit(u.length ? 0 : 1);
