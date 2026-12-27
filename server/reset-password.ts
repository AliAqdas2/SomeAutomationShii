// Forgotten password: docker compose exec app node server/reset-password.ts && docker compose restart app
import { pool, q } from './db.ts';
await q(`DELETE FROM settings WHERE key='admin'`);
await pool.end();
console.log('Password removed. Restart the app, then run ./deploy.sh to get a new setup code. Nothing else has changed.');
