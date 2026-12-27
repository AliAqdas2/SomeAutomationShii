import { readFile } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { config, ghlReady, openaiReady } from './config.ts';
import { migrate, pool } from './db.ts';
import { app } from './api.ts';
import { backfillEmbeddings, seedKb } from './kb.ts';
import { CRONS, seedAgents } from './jobs.ts';
import { startQueue, stopQueue } from './queue.ts';
import { loadSettings } from './settings.ts';
import { applyDemo, loadAdmin, loadMasterKey, setupCode, setupNeeded } from './setup.ts';

loadMasterKey();
await migrate();
await loadSettings();
await loadAdmin();
await seedAgents();
await seedKb();
await applyDemo();
await startQueue(CRONS);
void backfillEmbeddings().catch((e) => console.error('embeddings:', e.message));

app.use('/assets/*', async (c, next) => { await next(); if (c.res.ok) c.header('Cache-Control', 'public, max-age=31536000, immutable'); });
app.use('*', serveStatic({ root: './dist' }));
app.get('*', async (c) => c.html(await readFile('./dist/index.html', 'utf8').catch(() => 'The dashboard has not been built. Run npm run build.')));

const server = serve({ fetch: app.fetch, port: config.port }, () => {
  console.log(`HeyTeam automation on port ${config.port} | demo ${config.demoMode ? 'on' : 'off'} | sending ${config.sendLive && ghlReady() ? 'LIVE' : 'dry run'} | OpenAI ${openaiReady() ? 'on' : 'off'}`);
  if (setupNeeded()) console.log(`Setup code: ${setupCode}`);
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, async () => {
  server.close();
  await stopQueue().catch(() => {});
  await pool.end().catch(() => {});
  process.exit(0);
});
