// Runs against a throwaway database: TEST_DATABASE_URL=postgres://... npm test
// It deletes everything in that database's "heyteam" schema.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';

const url = process.env.TEST_DATABASE_URL;
const SECRET = 's'.repeat(40);
const ghlCalls: { method: string; path: string; body: any }[] = [];
let aiMode: 'ok' | 'down' = 'ok'; const aiCalls: any[] = [];

test('service', { skip: url ? false : 'set TEST_DATABASE_URL to run' }, async (t) => {
  const answers: Record<string, any> = {
    subject: 'AI subject', first: 'AI first email', followup_subject: 'AI again', followup_1: 'AI f1', followup_2: 'AI f2', linkedin_note: 'AI note',
    bucket: 'Interested', answered: true, reply: 'AI reply {{signup_link}}', type: 'question', bug_title: '', did: '', happened: '', expected: '', device: '', body: 'AI body', ok: true,
  };
  const ai = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const j = JSON.parse(b); aiCalls.push(j); res.setHeader('content-type', 'application/json');
      if (aiMode === 'down') { res.statusCode = 400; return res.end('{"error":{"message":"down","type":"x"}}'); }
      if (req.url!.endsWith('/embeddings')) return res.end(JSON.stringify({ object: 'list', model: 'e', data: [{ object: 'embedding', index: 0, embedding: Array.from({ length: 1536 }, (_, i) => Math.sin(i + String(j.input).length)) }], usage: { prompt_tokens: 1, total_tokens: 1 } }));
      const keys = Object.keys(j.text.format.schema.properties);
      res.end(JSON.stringify({ id: 'r1', object: 'response', created_at: 1, model: j.model, status: 'completed', output: [{ type: 'message', id: 'm1', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: JSON.stringify(Object.fromEntries(keys.map((k) => [k, answers[k]]))), annotations: [] }] }], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } }));
    });
  });
  await new Promise<void>((r) => ai.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { DATABASE_URL: url, ADMIN_EMAIL: 'Boss@firm.co.uk', ADMIN_PASSWORD: 'test-password', SESSION_SECRET: SECRET, WEBHOOK_SECRET: SECRET, DEMO_MODE: 'false', SEND_MODE: 'live', PUBLIC_URL: 'http://localhost', OPENAI_API_KEY: 'k', OPENAI_BASE_URL: `http://127.0.0.1:${(ai.address() as any).port}/v1`, GHL_TOKEN: 't', GHL_LOCATION_ID: 'loc' });

  const { STAGES } = await import('../server/conductor.ts');
  const realFetch = globalThis.fetch; let ghlDown = false;
  globalThis.fetch = (async (input: any, init: any) => {
    const u = new URL(typeof input === 'string' ? input : input.url ?? input.href);
    if (u.hostname !== 'services.leadconnectorhq.com') return realFetch(input, init);
    if (ghlDown && u.pathname === '/conversations/messages') return new Response('nope', { status: 500 });
    ghlCalls.push({ method: init.method, path: u.pathname, body: init.body && JSON.parse(init.body) });
    const body = u.pathname === '/opportunities/pipelines' ? { pipelines: [{ id: 'p', name: 'HeyTeam', stages: STAGES.map((s) => ({ id: s.key, name: s.label })) }] }
      : u.pathname === '/contacts/upsert' ? { contact: { id: `ghl-${JSON.parse(init.body).email ?? 'x'}` } } : u.pathname === '/conversations/messages' ? { messageId: `out-${ghlCalls.length}` } : {};
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;

  const { pool, migrate, q, one } = await import('../server/db.ts');
  await pool.query('DROP SCHEMA IF EXISTS heyteam CASCADE');
  await migrate();
  const { seedAgents } = await import('../server/jobs.ts'); await seedAgents();
  const { seedKb } = await import('../server/kb.ts'); await seedKb();
  const { app } = await import('../server/api.ts');
  const { withClock } = await import('../server/clock.ts');
  const { sendDue } = await import('../server/tools.ts');
  const day = new Date('2027-01-05T10:00:00Z'); // a Tuesday morning
  after(async () => { globalThis.fetch = realFetch; ai.close(); await pool.end(); });

  let cookie = '';
  const call = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}, at = day) => withClock(at, async () => app.request(path, { method, headers: { 'content-type': 'application/json', cookie, ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }));
  const hook = { 'x-webhook-secret': SECRET };
  const event = (id: string, type: string, account: string, data = {}, at = day) => { const raw = JSON.stringify({ id, type, account_id: account, occurred_at: at.toISOString(), data }); return call('/webhooks/app', 'POST', raw, { 'x-heyteam-signature': `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}` }, at); };
  const approveFor = async (id: string, at = day) => { const m = await q(`SELECT id, subject, body FROM messages WHERE contact_id=$1 AND status='pending_approval' ORDER BY step`, [id]); return call('/api/approvals/approve', 'POST', { messages: m }, {}, at); };

  await t.test('the dashboard needs a password', async () => {
    assert.equal((await call('/api/overview')).status, 401);
    assert.equal((await call('/api/login', 'POST', { email: 'boss@firm.co.uk', password: 'wrong' })).status, 401);
    assert.equal((await call('/api/login', 'POST', { email: 'other@firm.co.uk', password: 'test-password' })).status, 401);
    const r = await call('/api/login', 'POST', { email: 'boss@firm.co.uk', password: 'test-password' }); assert.equal(r.status, 200);
    cookie = r.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await call('/api/overview')).status, 200);
    assert.equal((await call('/api/overview', 'GET', undefined, { cookie: cookie.replace('session=', 'session=9') })).status, 401);
  });

  let lead = '';
  await t.test('a website form reaches GHL in the right stage, and nothing sends without approval', async () => {
    assert.equal((await call('/webhooks/lead', 'POST', { first_name: 'Jo', email: 'jo@firm.co.uk' })).status, 401);
    const r = await call('/webhooks/lead', 'POST', { first_name: 'Jo', email: 'jo@firm.co.uk', company: 'Firm Ltd' }, hook);
    assert.equal(r.status, 202); lead = ((await r.json()) as any).contact_id;
    assert.ok(ghlCalls.some((c) => c.path === '/opportunities/upsert' && c.body.pipelineStageId === 'new_lead'));
    const m = await q(`SELECT * FROM messages WHERE contact_id=$1 ORDER BY step`, [lead]);
    assert.equal(m[0].body, 'AI first email'); assert.ok(m.every((x) => x.status === 'pending_approval'));
    assert.ok(!ghlCalls.some((c) => c.path === '/conversations/messages'));
  });
  await t.test('approving sends through GHL with a way to opt out; follow-ups wait', async () => {
    assert.equal((await approveFor(lead)).status, 200);
    const sent = ghlCalls.filter((c) => c.path === '/conversations/messages');
    assert.equal(sent.length, 1); assert.match(sent[0].body.html, /AI first email[\s\S]*Reply "stop" or use <a href="http:\/\/localhost\/u\//);
    assert.deepEqual((await q(`SELECT status FROM messages WHERE contact_id=$1 ORDER BY step`, [lead])).map((x) => x.status), ['sent', 'scheduled', 'scheduled']);
    await withClock(day, () => sendDue()); assert.equal(ghlCalls.filter((c) => c.path === '/conversations/messages').length, 1);
  });
  await t.test('a reply stops the sequence, is sorted once, and gets a drafted answer', async () => {
    const body = { contact_id: 'ghl-jo@firm.co.uk', message_id: 'in-1', body: 'Sounds good, tell me more', channel: 'Email' };
    assert.equal((await call('/webhooks/ghl', 'POST', { customData: body }, hook)).status, 202);
    assert.equal(((await (await call('/webhooks/ghl', 'POST', body, hook)).json()) as any).duplicate, true);
    assert.equal((await one(`SELECT count(*)::int n FROM messages WHERE contact_id=$1 AND direction='in'`, [lead])).n, 1);
    assert.equal((await one(`SELECT count(*)::int n FROM messages WHERE contact_id=$1 AND status='scheduled'`, [lead])).n, 0);
    assert.equal((await one(`SELECT stage FROM contacts WHERE id=$1`, [lead])).stage, 'replied');
    assert.equal((await approveFor(lead)).status, 200);
    assert.match(ghlCalls.filter((c) => c.path === '/conversations/messages').at(-1)!.body.html, new RegExp(`/r/${lead}`));
  });
  await t.test('sign-up is matched to the lead; duplicates and personal data are refused', async () => {
    const r = await call(`/r/${lead}`); assert.match(r.headers.get('location')!, new RegExp(`signup\\?ref=${lead}`));
    assert.equal((await event('e1', 'account.created', 'acc1', { ref: lead })).status, 202);
    assert.equal(((await (await event('e1', 'account.created', 'acc1', { ref: lead })).json()) as any).duplicate, true);
    const c = await one(`SELECT stage, account_id FROM contacts WHERE id=$1`, [lead]); assert.deepEqual(c, { stage: 'free_account', account_id: 'acc1' });
    assert.equal((await event('e2', 'worker.added', 'acc1', { name: 'Ann' })).status, 422);
    assert.equal((await call('/webhooks/app', 'POST', '{}', { 'x-heyteam-signature': 'sha256=bad' })).status, 401);
  });
  await t.test('one onboarding message per step, then activation cancels the rest', async () => {
    const pilot = () => q(`SELECT status FROM messages WHERE contact_id=$1 AND agent='PILOT' ORDER BY created_at`, [lead]);
    assert.equal((await pilot()).length, 1);
    await event('e3', 'company.updated', 'acc1', {}, new Date(+day + 1e6)); await event('e4', 'worker.added', 'acc1', { worker_count: 5 }, new Date(+day + 2e6)); await event('e5', 'worker.added', 'acc1', { worker_count: 6 }, new Date(+day + 3e6));
    assert.equal((await pilot()).length, 3); assert.equal((await pilot()).filter((x) => x.status === 'pending_approval').length, 1);
    await event('e6', 'job.offered', 'acc1', {}, new Date(+day + 4e6)); await event('e7', 'job.offer_replied', 'acc1', {}, new Date(+day + 5e6));
    assert.equal((await one(`SELECT stage FROM contacts WHERE id=$1`, [lead])).stage, 'activated'); assert.equal((await pilot()).filter((x) => x.status === 'pending_approval').length, 0);
  });
  await t.test('support: pricing goes to a person, even though the model answered', async () => {
    await call('/webhooks/support', 'POST', { account_id: 'acc1', message: 'How much would a refund be?' }, hook);
    const m = await one(`SELECT review_reason FROM messages WHERE contact_id=$1 AND agent='SENTRY'`, [lead]); assert.match(m.review_reason, /always goes to a person/);
    assert.ok(await one(`SELECT 1 FROM tasks WHERE contact_id=$1 AND agent='SENTRY' AND urgent`, [lead]));
  });
  await t.test('cold outreach is blocked until the company is confirmed, then waits for quiet hours to end', async () => {
    const { createContact } = await import('../server/tools.ts'); const { runScribe } = await import('../server/agents/find.ts');
    const c = await withClock(day, () => createContact({ source: 'apollo', first_name: 'Al', email: 'al@cold.co.uk', company: 'Cold Ltd' }, 'HUNTER', 'test'));
    await withClock(day, () => runScribe(c.id));
    const no = await approveFor(c.id); assert.equal(no.status, 409); assert.match(((await no.json()) as any).error, /limited company/);
    await call(`/api/contacts/${c.id}`, 'PATCH', { corporate_status: 'verified' });
    const night = new Date('2027-01-08T21:00:00Z'); const r = (await (await approveFor(c.id, night)).json()) as any;
    assert.equal(r.status, 'scheduled'); assert.equal(r.scheduled_at, '2027-01-11T08:00:00.000Z');
    // Opt out by unsubscribe page: opening it changes nothing, pressing the button stops everything.
    await call(`/u/${c.id}`); assert.equal((await one(`SELECT opted_out FROM contacts WHERE id=$1`, [c.id])).opted_out, false);
    await call(`/u/${c.id}`, 'POST'); const n = ghlCalls.filter((x) => x.path === '/conversations/messages').length;
    await withClock(new Date('2027-02-01T10:00:00Z'), () => sendDue()); assert.equal(ghlCalls.filter((x) => x.path === '/conversations/messages').length, n);
    assert.ok(ghlCalls.some((x) => x.method === 'PUT' && x.body.dnd === true));
  });
  await t.test('"stop" never reaches the model', async () => {
    const r = await call('/webhooks/ghl', 'POST', { contact_id: 'new-1', email: 'stop@x.co.uk', first_name: 'Sam' , body: 'STOP' }, hook, day); assert.equal(r.status, 202);
    const before = aiCalls.length; await call('/webhooks/ghl', 'POST', { contact_id: 'new-1', body: 'please unsubscribe me' }, hook); assert.equal(aiCalls.length, before);
    assert.equal((await one(`SELECT opted_out FROM contacts WHERE ghl_id='new-1'`)).opted_out, true);
  });
  await t.test('if OpenAI is down the draft is a labelled template that a person must check', async () => {
    aiMode = 'down'; const r = await call('/webhooks/lead', 'POST', { first_name: 'Di', email: 'di@firm2.co.uk', company: 'Firm Two Ltd' }, hook); aiMode = 'ok';
    const m = await one(`SELECT written_by, review_reason FROM messages WHERE contact_id=$1`, [((await r.json()) as any).contact_id]);
    assert.match(m.written_by, /OpenAI unavailable/); assert.match(m.review_reason, /template/);
  });
  await t.test('if GHL refuses a message it is marked failed and a person is told, not retried', async () => {
    const id = (await one(`SELECT id FROM contacts WHERE email='di@firm2.co.uk'`)).id;
    ghlDown = true; await approveFor(id); ghlDown = false;
    const first = () => one(`SELECT status FROM messages WHERE contact_id=$1 AND step=1`, [id]);
    assert.equal((await first()).status, 'failed'); assert.ok(await one(`SELECT 1 FROM tasks WHERE contact_id=$1 AND title LIKE '%failed to send'`, [id]));
    await withClock(day, () => sendDue()); assert.equal((await first()).status, 'failed');
  });
  await t.test('autopilot has to be earned', async () => {
    assert.equal((await call('/api/agents/SCRIBE', 'PATCH', { autopilot: true })).status, 409);
    assert.equal((await call('/api/agents/ATLAS', 'PATCH', { autopilot: true })).status, 409);
    assert.equal((await call('/api/agents/CONDUCTOR', 'PATCH', { enabled: false })).status, 409);
  });
  await t.test('keys saved in the app are encrypted, masked, used at once and survive a restart', async () => {
    const { loadSettings } = await import('../server/settings.ts'); const { config } = await import('../server/config.ts'); await loadSettings();
    assert.equal((await call('/api/settings', 'GET', undefined, { cookie: '' })).status, 401);
    assert.equal((await call('/api/settings', 'PUT', { values: { OPENAI_API_KEY: 'sk-test-abcdefgh9876', OPENAI_MODEL_FAST: 'my-model' } })).status, 200);
    const shown = await (await call('/api/settings')).text(); assert.ok(!shown.includes('abcdefgh')); assert.match(shown, /ends in 9876/); assert.ok(!shown.includes(SECRET));
    const row = await one(`SELECT sealed FROM app_keys WHERE key='OPENAI_API_KEY'`); assert.ok(!Buffer.from(row.sealed, 'base64').toString().includes('sk-test'));
    assert.equal((await call('/api/system/test/openai', 'POST')).status, 200); assert.ok(aiCalls.some((x) => x.model === 'my-model'));
    config.openai.apiKey = ''; await loadSettings(); assert.equal(config.openai.apiKey, 'sk-test-abcdefgh9876');
    assert.equal((await call('/api/settings', 'PUT', { values: { SIGNUP_URL: 'javascript:alert(1)' } })).status, 409);
    assert.equal((await call('/api/settings', 'PUT', { values: { SESSION_SECRET: 'x' } })).status, 409);
    await call('/api/settings', 'PUT', { values: { OPENAI_API_KEY: '', OPENAI_MODEL_FAST: '' } }); assert.equal(config.openai.apiKey, 'k');
    const flow = (await (await call('/api/flow')).json()) as any; assert.ok(flow.entries.length > 0 && flow.stages.length === 10);
    assert.equal(((await (await call(`/api/flow?after=${flow.entries.at(-1).id}`)).json()) as any).entries.length, 0);
  });
  await t.test('real sending needs the password, GHL and demo mode off; losing GHL turns it off', async () => {
    const { config } = await import('../server/config.ts');
    await call('/api/settings/live', 'POST', { on: false }); assert.equal(config.sendLive, false);
    assert.equal((await call('/api/settings', 'PUT', { values: { SEND_MODE: 'live' } })).status, 409);
    assert.equal((await call('/api/settings/live', 'POST', { on: true, password: 'nope' })).status, 403);
    config.demoMode = true; assert.equal((await call('/api/settings/live', 'POST', { on: true, password: 'test-password' })).status, 409); config.demoMode = false;
    assert.equal((await call('/api/settings/live', 'POST', { on: true, password: 'test-password' })).status, 200); assert.equal(config.sendLive, true);
    assert.equal((await call('/api/settings/demo', 'POST', { on: true })).status, 409);
    config.ghl.token = ''; await call('/api/settings', 'PUT', { values: { HUNTER_MIN_SCORE: '75' } }); assert.equal(config.sendLive, false); config.ghl.token = 't';
    assert.equal((await call('/api/settings', 'PUT', { values: { SEND_UNTIL_HOUR: '5' } })).status, 409);
  });
  await t.test('first run: only someone with the server log can claim it, once; a new password signs others out', async () => {
    const { config } = await import('../server/config.ts'); const { setupCode } = await import('../server/setup.ts'); config.adminPassword = ''; config.adminDefault = null;
    const start = (d: object) => call('/api/setup', 'POST', { code: setupCode.toLowerCase(), password: 'a-long-password', public_url: 'https://auto.example.com', demo: false, ...d }, { cookie: '' });
    assert.equal(((await (await call('/api/setup')).json()) as any).needed, true); assert.equal((await call('/api/overview')).status, 401);
    assert.equal((await start({ code: 'AAAA-BBBB-CCCC' })).status, 409); assert.equal((await start({ password: 'short' })).status, 409); assert.equal((await start({ public_url: 'ftp://x' })).status, 409);
    const ok = await start({}); assert.equal(ok.status, 200); cookie = ok.headers.get('set-cookie')!.split(';')[0]; assert.equal((await call('/api/overview')).status, 200);
    assert.equal((await start({ password: 'someone-else-1' })).status, 409); assert.equal(config.publicUrl, 'https://auto.example.com');
    assert.ok(!JSON.stringify(await one(`SELECT value FROM settings WHERE key='admin'`)).includes('a-long-password'));
    const other = cookie; const ch = await call('/api/settings/password', 'POST', { current: 'a-long-password', next: 'another-password' }); assert.equal(ch.status, 200);
    assert.equal((await call('/api/overview', 'GET', undefined, { cookie: other })).status, 401); cookie = ch.headers.get('set-cookie')!.split(';')[0]; assert.equal((await call('/api/overview')).status, 200);
  });
  await t.test('model health check reports a bad model', async () => {
    assert.equal((await call('/api/system/test/openai', 'POST')).status, 200); aiMode = 'down'; assert.equal((await call('/api/system/test/openai', 'POST')).status, 409); aiMode = 'ok';
    assert.equal((await call('/api/system/test/ghl', 'POST')).status, 200);
  });
});
