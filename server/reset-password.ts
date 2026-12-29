// Forgotten password: docker compose exec app node server/reset-password.ts && docker compose restart app
import { pool, q } from './db.ts';
await q(`DELETE FROM settings WHERE key='admin'`);
await pool.end();
console.log('Password reset. Restart the app, then sign in with ADMIN_PASSWORD from .env, or the default password if that is not set. Nothing else has changed.');
