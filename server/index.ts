import { readFile } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { config } from './config.ts';
import { closeDb, migrate } from './db.ts';
import { app } from './api.ts';
import { billingProblem } from './billing.ts';
import { backfillEmbeddings } from './kb.ts';
import { CRONS } from './jobs.ts';
import { startQueue, stopQueue } from './queue.ts';
import { loadMasterKey, prepareAll, setupCode, setupNeeded } from './setup.ts';
import { eachWorkspace } from './workspaces.ts';

loadMasterKey();
await migrate();
await prepareAll();
await startQueue(CRONS);
void eachWorkspace('embeddings', backfillEmbeddings);

app.use('/assets/*', async (c, next) => { await next(); if (c.res.ok) c.header('Cache-Control', 'public, max-age=31536000, immutable'); });
app.use('*', serveStatic({ root: './dist' }));
app.get('*', async (c) => c.html(await readFile('./dist/index.html', 'utf8').catch(() => 'The dashboard has not been built. Run npm run build.')));

const server = serve({ fetch: app.fetch, port: config.port }, async () => {
  console.log(`Vortiq on port ${config.port} | billing ${billingProblem() ?? (config.stripe.live ? 'LIVE' : 'test mode')}`);
  if (await setupNeeded()) console.log(`Setup code: ${setupCode}`);
});

for (const sig of ['SIGTERM', 'SIGINT'] as const) process.once(sig, async () => {
  server.close();
  await stopQueue().catch(() => {});
  await closeDb().catch(() => {});
  process.exit(0);
});
