// Runs against a throwaway database: TEST_DATABASE_URL=postgres://... npm test
// It deletes everything in that database's "heyteam" schema.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { fakeStripe } from './stripe.ts';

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

  const stripe = await fakeStripe(); Object.assign(process.env, { STRIPE_API_BASE: stripe.url, STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test', MODEL_PRICES: '{"my-model":{"in":1,"out":2},"gpt-5.5":{"in":5,"out":30}}', USD_TO_GBP: '0.8' });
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

  const db = await import('../server/db.ts'); const { sys, sysOne, closeDb, migrate } = db;
  await db.pool.query('DROP SCHEMA IF EXISTS heyteam CASCADE');
  await migrate();
  const { prepareAll } = await import('../server/setup.ts'); await prepareAll();
  const { inWorkspace } = await import('../server/workspaces.ts'); await import('../server/jobs.ts');
  const org = (await sysOne(`SELECT id FROM organisations`)).id as string, hey = (await sysOne(`SELECT id FROM workspaces WHERE legacy`)).id as string, ins = (await sysOne(`SELECT id FROM workspaces WHERE NOT legacy`)).id as string;
  const q = (s: string, p: unknown[] = [], w = hey) => inWorkspace(w, () => db.q(s, p)), one = (s: string, p: unknown[] = [], w = hey) => inWorkspace(w, () => db.one(s, p));
  await sys(`UPDATE workspaces SET checks='{"channels":["email"]}' WHERE id=$1`, [hey]);
  const { app } = await import('../server/api.ts');
  const { withClock } = await import('../server/clock.ts');
  const tools = await import('../server/tools.ts'); const sendDue = () => inWorkspace(hey, () => tools.sendDue());
  const day = new Date('2027-01-05T10:00:00Z'); // a Tuesday morning
  after(async () => { globalThis.fetch = realFetch; ai.close(); stripe.close(); await closeDb(); });

  let cookie = ''; const W = `/api/w/${hey}`;
  const call = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}, at = day) => withClock(at, async () => app.request(path, { method, headers: { 'content-type': 'application/json', cookie, ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }));
  const hook = { 'x-webhook-secret': SECRET };
  const event = (id: string, type: string, account: string, data = {}, at = day) => { const raw = JSON.stringify({ id, type, account_id: account, occurred_at: at.toISOString(), data }); return call('/webhooks/app', 'POST', raw, { 'x-heyteam-signature': `sha256=${createHmac('sha256', SECRET).update(raw).digest('hex')}` }, at); };
  const approveFor = async (id: string, at = day) => { const m = await q(`SELECT id, subject, body FROM messages WHERE contact_id=$1 AND status='pending_approval' ORDER BY step`, [id]); return call(W + '/approvals/approve', 'POST', { messages: m }, {}, at); };

  await t.test('the dashboard needs a password', async () => {
    assert.equal((await call(W + '/overview')).status, 401);
    assert.equal((await call('/api/login', 'POST', { email: 'boss@firm.co.uk', password: 'wrong' })).status, 401);
    assert.equal((await call('/api/login', 'POST', { email: 'other@firm.co.uk', password: 'test-password' })).status, 401);
    const r = await call('/api/login', 'POST', { email: 'boss@firm.co.uk', password: 'test-password' }); assert.equal(r.status, 200);
    cookie = r.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await call(W + '/overview')).status, 200);
    assert.equal((await call(W + '/overview', 'GET', undefined, { cookie: cookie.replace('session=', 'session=9x') })).status, 401);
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
    assert.equal(sent.length, 1); assert.match(sent[0].body.html, /AI first email[\s\S]*Reply "stop" or use <a href="http:\/\/localhost\/u\/[0-9a-f-]+\/[0-9a-f-]+/);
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
    assert.match(ghlCalls.filter((c) => c.path === '/conversations/messages').at(-1)!.body.html, new RegExp(`/r/${hey}/${lead}`));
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
    const c = await withClock(day, () => inWorkspace(hey, () => createContact({ source: 'apollo', first_name: 'Al', email: 'al@cold.co.uk', company: 'Cold Ltd' }, 'HUNTER', 'test')));
    await withClock(day, () => inWorkspace(hey, () => runScribe(c.id)));
    const no = await approveFor(c.id); assert.equal(no.status, 409); assert.match(((await no.json()) as any).error, /limited company/);
    await call(`${W}/contacts/${c.id}`, 'PATCH', { corporate_status: 'verified' });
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
    assert.equal((await call(W + '/agents/SCRIBE', 'PATCH', { autopilot: true })).status, 409);
    assert.equal((await call(W + '/agents/ATLAS', 'PATCH', { autopilot: true })).status, 409);
    assert.equal((await call(W + '/agents/CONDUCTOR', 'PATCH', { enabled: false })).status, 409);
  });
  await t.test('keys saved in the app are encrypted, masked, used at once and survive a restart', async () => {
    const { getCtx, forget } = await import('../server/workspaces.ts');
    assert.equal((await call(W + '/settings', 'GET', undefined, { cookie: '' })).status, 401);
    assert.equal((await call(W + '/settings', 'PUT', { values: { OPENAI_API_KEY: 'sk-test-abcdefgh9876', OPENAI_MODEL_FAST: 'my-model' } })).status, 200);
    const shown = await (await call(W + '/settings')).text(); assert.ok(!shown.includes('abcdefgh')); assert.match(shown, /ends in 9876/); assert.ok(!shown.includes(SECRET));
    const row = await one(`SELECT sealed FROM app_keys WHERE key='OPENAI_API_KEY'`); assert.ok(!Buffer.from(row.sealed, 'base64').toString().includes('sk-test'));
    assert.equal((await call(W + '/system/test/openai', 'POST')).status, 200); assert.ok(aiCalls.some((x) => x.model === 'my-model'));
    forget(hey); assert.equal((await getCtx(hey)).config.openai.apiKey, 'sk-test-abcdefgh9876'); assert.equal((await getCtx(ins)).config.openai.apiKey, 'k');
    // A sealed row copied into another business cannot be opened there.
    await q(`INSERT INTO app_keys (key, sealed) VALUES ('GHL_TOKEN',$1)`, [row.sealed], ins); forget(ins); assert.equal((await getCtx(ins)).config.ghl.token, ''); await q(`DELETE FROM app_keys WHERE key='GHL_TOKEN'`, [], ins); forget(ins);
    assert.equal((await call(W + '/settings', 'PUT', { values: { SIGNUP_URL: 'javascript:alert(1)' } })).status, 409);
    assert.equal((await call(W + '/settings', 'PUT', { values: { SESSION_SECRET: 'x' } })).status, 409);
    await call(W + '/settings', 'PUT', { values: { OPENAI_API_KEY: '', OPENAI_MODEL_FAST: '' } }); assert.equal((await getCtx(hey)).config.openai.apiKey, 'k');
    const flow = (await (await call(W + '/flow')).json()) as any; assert.ok(flow.entries.length > 0 && flow.stages.length === 10);
    assert.equal(((await (await call(`${W}/flow?after=${flow.entries.at(-1).id}`)).json()) as any).entries.length, 0);
  });
  const { totp } = await import('../server/auth.ts'); const { getCtx } = await import('../server/workspaces.ts');
  const json = async (r: Response | Promise<Response>) => (await r).json() as Promise<any>;
  let mfaSecret = '', step = Math.floor(Date.now() / 30000) - 1; const code = () => totp(mfaSecret, step++);
  await t.test('real sending needs two-step sign-in, the password, every check done, GHL and demo mode off', async () => {
    const live = (more: object = {}) => call(W + '/settings/live', 'POST', { on: true, password: 'test-password', ...more });
    await call(W + '/settings/live', 'POST', { on: false }); assert.equal((await getCtx(hey)).config.sendLive, false);
    assert.equal((await call(W + '/settings', 'PUT', { values: { SEND_MODE: 'live' } })).status, 409);
    assert.match((await json(live())).error, /two-step/);
    assert.equal((await call('/api/account/mfa/start', 'POST', { password: 'nope' })).status, 403);
    mfaSecret = (await json(call('/api/account/mfa/start', 'POST', { password: 'test-password' }))).secret;
    assert.equal((await call('/api/account/mfa/confirm', 'POST', { code: '000000' })).status, 403); assert.equal((await call('/api/account/mfa/confirm', 'POST', { code: code() })).status, 200);
    assert.equal((await live({ password: 'nope', code: code() })).status, 403);
    assert.match((await json(live({ code: code() }))).error, /Not ready yet/);
    const setup = await json(call(W + '/setup')); setup.profile.legalName = 'HeyTeam Ltd';
    const { version } = await json(call(W + '/setup/profile', 'PUT', setup.profile)); assert.deepEqual((await json(call(W + '/setup/publish', 'POST', { version }))).gaps, []);
    await call(W + '/setup/checks', 'PUT', Object.fromEntries(Object.keys(setup.questions).map((k) => [k, true])));
    const sim = await json(call(W + '/setup/simulate', 'POST')); assert.equal(sim.scenes.length, 5); assert.match(JSON.stringify(sim), /Opted out/); assert.equal((await one(`SELECT count(*)::int n FROM contacts WHERE is_sample`)).n, 0);
    // The sign-in code window is 90 seconds wide, so allow this one to be used again.
    await sys(`UPDATE users SET mfa_last=NULL`); step = Math.floor(Date.now() / 30000);
    assert.equal((await live({ code: code() })).status, 200); assert.equal((await getCtx(hey)).config.sendLive, true);
    assert.equal((await call(W + '/settings/demo', 'POST', { on: true })).status, 409);
    (await getCtx(hey)).config.ghl.token = ''; await call(W + '/settings', 'PUT', { values: { HUNTER_MIN_SCORE: '75' } }); assert.equal((await getCtx(hey)).config.sendLive, false); (await getCtx(hey)).config.ghl.token = 't';
    assert.equal((await call(W + '/settings', 'PUT', { values: { SEND_UNTIL_HOUR: '5' } })).status, 409);
  });
  await t.test('model health check reports a bad model and costs no credits', async () => {
    assert.equal((await call(W + '/system/test/openai', 'POST')).status, 200); aiMode = 'down'; assert.equal((await call(W + '/system/test/openai', 'POST')).status, 409); aiMode = 'ok';
    assert.equal((await call(W + '/system/test/ghl', 'POST')).status, 200); assert.equal((await sysOne(`SELECT coalesce(sum(credits),0)::int n FROM usage_ledger WHERE activity='test'`)).n, 0);
  });

  // ---- More than one business -----------------------------------------------------------------------------
  const I = `/api/w/${ins}`, O = `/api/org/${org}`, owner = () => cookie;
  const as = (ck: string, path: string, method = 'GET', body?: unknown) => call(path, method, body, { cookie: ck });
  const signIn = async (email: string, password: string) => (await call('/api/login', 'POST', { email, password }, { cookie: '' })).headers.get('set-cookie')!.split(';')[0];
  const join = async (d: object, password = 'a-long-password') => { const { link } = await json(call(O + '/invites', 'POST', d)); const tok = link.split('/join/')[1]; const r = await call(`/api/invite/${tok}`, 'POST', { name: 'Pat', password }, { cookie: '' }); return { tok, ck: r.headers.get('set-cookie')!.split(';')[0] }; };
  let viewer = '', approver = '';
  await t.test('tenant isolation: one business cannot reach another by any route', async () => {
    viewer = (await join({ email: 'view@x.co.uk', org_role: 'member', workspace_id: ins, ws_role: 'viewer' })).ck;
    approver = (await join({ email: 'app@x.co.uk', org_role: 'member', workspace_id: hey, ws_role: 'approver' })).ck;
    for (const path of ['/overview', '/contacts', `/contacts/${lead}`, '/approvals', '/tasks', '/kb', '/content', '/imports', '/flow', '/timeline', '/settings', '/setup', '/export', '/agents', '/system']) assert.equal((await as(viewer, W + path)).status, 404, path);
    assert.equal((await as(viewer, I + '/overview')).status, 200);
    assert.equal((await call(`${I}/contacts/${lead}`)).status, 404); // right person, wrong business
    assert.equal(((await json(call(I + '/contacts?q=jo'))).contacts).length, 0); assert.equal((await json(call(I + '/kb'))).length, 0); assert.ok(!(await (await call(I + '/export')).text()).includes('jo@firm.co.uk'));
    assert.equal((await one(`SELECT count(*)::int n FROM contacts`, [], ins)).n, 0);
    await assert.rejects(q(`INSERT INTO timeline (contact_id, actor, action, at) VALUES ($1,'x','x',now())`, [lead], ins), /foreign key/);
    await assert.rejects(q(`INSERT INTO contacts (workspace_id, source, stage_changed_at, created_at) VALUES ($1,'x',now(),now())`, [hey], ins), /row-level security/);
    if ((await sysOne(`SELECT rolsuper s FROM pg_roles WHERE rolname=current_user`)).s) await assert.rejects(q(`SELECT * FROM users`), /permission denied/); await assert.rejects(db.q('SELECT 1'), /No business selected/);
    const before = aiCalls.length; await inWorkspace(ins, async () => { const { searchKb } = await import('../server/kb.ts'); assert.equal((await searchKb('How do I offer a shift?')).articles.length, 0); }); assert.ok(aiCalls.length >= before);
    const both = await Promise.all(Array.from({ length: 40 }, (_, i) => one(`SELECT count(*)::int n, current_setting('app.workspace_id') w FROM contacts`, [], i % 2 ? hey : ins))); both.forEach((r, i) => { assert.equal(r.w, i % 2 ? hey : ins); if (!(i % 2)) assert.equal(r.n, 0); });
  });
  await t.test('roles: each does its own job, and removal is immediate', async () => {
    assert.equal((await as(approver, W + '/approvals')).status, 200); assert.equal((await as(approver, W + '/settings', 'PUT', { values: {} })).status, 403); assert.equal((await as(approver, W + '/agents/PILOT', 'PATCH', { enabled: false })).status, 403); assert.equal((await as(approver, W + '/connections')).status, 403); assert.equal((await as(approver, W + '/settings/live', 'POST', { on: true })).status, 403);
    assert.equal((await as(viewer, I + '/contacts', 'POST', {})).status, 403); assert.equal((await as(viewer, I + '/approvals/approve', 'POST', { messages: [] })).status, 403);
    for (const p of ['/summary', '/people', '/usage', '/audit', '/ledger.csv', '/businesses']) assert.equal((await as(approver, O + p)).status, 403, p);
    assert.equal((await as(approver, '/api/admin')).status, 404); assert.ok(!(await (await as(approver, W + '/settings')).text()).includes('ends in'));
    const s = await json(as(approver, '/api/session')); assert.deepEqual(s.orgs[0].businesses.map((b: any) => b.id), [hey]);
    const again = await join({ email: 'app@x.co.uk', org_role: 'member', workspace_id: ins, ws_role: 'viewer' }); approver = again.ck; assert.equal((await call(`/api/invite/${again.tok}`, 'POST', { name: 'P', password: 'a-long-password' }, { cookie: '' })).status, 409); // once only
    const p = (await json(call(O + '/people'))).people.find((x: any) => x.email === 'view@x.co.uk'); assert.equal((await call(`${O}/people/${p.id}`, 'DELETE')).status, 200); assert.equal((await as(viewer, I + '/overview')).status, 401);
    assert.ok((await json(call(O + '/audit'))).some((a: any) => a.action === 'Removed someone'));
    const k = await json(call(W + '/agents')); assert.ok(k.length === 12);
  });
  const secretFor = async (w: string, kind: string) => ({ id: (await json(call(`/api/w/${w}/connections`))).connections.find((x: any) => x.kind === kind).id, secret: (await json(call(`/api/w/${w}/connections/${kind}/secret`, 'POST'))).value });
  const send = (k: { id: string; secret: string }, body: object, t = Math.floor(Date.now() / 1000), secret = k.secret) => { const raw = JSON.stringify(body); return call(`/webhooks/v1/${k.id}/events`, 'POST', raw, { cookie: '', 'x-vortiq-timestamp': String(t), 'x-vortiq-signature': `sha256=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}` }); };
  await t.test('events reach the business that owns the connection, once, and nobody else', async () => {
    const draft = await json(call(I + '/setup')); await call(I + '/setup/publish', 'POST', { version: draft.draft.version });
    const a = await secretFor(ins, 'app'), b = await secretFor(hey, 'app'), e = { event_id: 'same-id', event_type: 'account.created', occurred_at: day.toISOString(), subject_id: 'acc1', data: {} };
    assert.equal((await send(a, e)).status, 202); assert.equal((await json(send(a, e))).duplicate, true); assert.equal((await json(send(b, e))).duplicate, false); // the same id in two businesses is two events
    assert.equal((await one(`SELECT count(*)::int n FROM contacts WHERE account_id='acc1'`, [], ins)).n, 1);
    assert.equal((await send(a, e, undefined, b.secret)).status, 401); assert.equal((await send(a, { ...e, event_id: 'x1' }, Math.floor(Date.now() / 1000) - 400)).status, 401);
    assert.equal((await send(a, { ...e, event_id: 'x2', event_type: 'job.created' })).status, 422); assert.equal((await send(a, { ...e, event_id: 'x3', data: { email: 'a@b.co' } })).status, 422); assert.equal((await send(a, { ...e, event_id: 'x4', connection_id: b.id })).status, 409);
    assert.equal((await send({ id: lead, secret: 'x' }, e)).status, 404);
    const g = await secretFor(hey, 'ghl'); assert.equal((await call(`/webhooks/v1/${g.id}/events`, 'POST', { contact_id: 'z', body: 'hi', location_id: 'someone-else' }, { 'x-vortiq-secret': g.secret })).status, 409); assert.equal((await call(`/webhooks/v1/${g.id}/events`, 'POST', { contact_id: 'z', body: 'hi' }, { 'x-vortiq-secret': 'no' })).status, 401);
    // Inspect360 has its own activation: an inspection and a report.
    for (const [n, type] of [['i1', 'inspection.completed'], ['i2', 'report.generated']]) assert.equal((await send(a, { ...e, event_id: n, event_type: type })).status, 202);
    assert.equal((await one(`SELECT stage FROM contacts WHERE account_id='acc1'`, [], ins)).stage, 'activated');
    const drafts = JSON.stringify(await q(`SELECT subject, body FROM messages`, [], ins)); assert.ok(drafts.length > 20); assert.doesNotMatch(drafts, /heyteam|vortiq/i);
  });
  await t.test('agents are set up separately, and a new version has to be published', async () => {
    const d = { objective: 'Win letting agents', instructions: 'Mention inventories.', daily_limit: 5, tier: 'fast' };
    const { version } = await json(call(I + '/agents/SCRIBE/draft', 'PUT', d)); assert.equal((await one(`SELECT objective FROM agents WHERE name='SCRIBE'`, [], ins)).objective, '');
    await call(I + '/agents/SCRIBE/publish', 'POST', { version }); assert.equal((await one(`SELECT objective FROM agents WHERE name='SCRIBE'`, [], ins)).objective, d.objective); assert.equal((await one(`SELECT objective FROM agents WHERE name='SCRIBE'`)).objective, '');
    const n = aiCalls.length; await call(I + '/setup/simulate', 'POST'); const said = JSON.stringify(aiCalls.slice(n)); assert.match(said, /Mention inventories/); assert.doesNotMatch(said, /heyteam/i);
  });
  const contact = (email: string, w = hey) => withClock(day, () => inWorkspace(w, () => tools.createContact({ source: 'apollo', first_name: 'Al', email, company: 'Cold Ltd', corporate_status: 'verified' }, 'HUNTER', 'test')));
  const scribe = async (id: string, w = hey) => { const { runScribe } = await import('../server/agents/find.ts'); return withClock(day, () => inWorkspace(w, () => runScribe(id))); };
  const status = async (id: string) => (await one(`SELECT status FROM messages WHERE contact_id=$1 AND step=1`, [id])).status;
  const outbox = () => ghlCalls.filter((c) => c.path === '/conversations/messages').length;
  await t.test('emergency stop halts sending at once; replies and opt-outs carry on', async () => {
    const cfg = (await getCtx(hey)).config; cfg.sendLive = true;
    const k = await contact('stopme@firm9.co.uk'); await scribe(k.id);
    await call(W + '/stop', 'POST', { on: true }); const n = outbox(); assert.equal((await approveFor(k.id)).status, 200); assert.equal(outbox(), n); assert.equal(await status(k.id), 'scheduled'); assert.match((await json(call(W + '/me'))).halt, /emergency stop/);
    assert.equal((await call(W + '/agents/BRIDGE/run', 'POST')).status, 409);
    const before = aiCalls.length; assert.equal((await call('/webhooks/ghl', 'POST', { contact_id: 'ghl-di@firm2.co.uk', body: 'Is this still on?' }, hook)).status, 202); assert.equal(aiCalls.filter((x) => x.text).length, aiCalls.slice(0, before).filter((x) => x.text).length);
    await call(W + '/stop', 'POST', { on: false }); await call(O, 'PATCH', { stopped: true }); await withClock(day, () => sendDue()); assert.equal(await status(k.id), 'scheduled');
    await call(O, 'PATCH', { stopped: false }); await call(W + '/agents/SCRIBE', 'PATCH', { enabled: false }); await withClock(day, () => sendDue()); assert.equal(await status(k.id), 'scheduled');
    await call(W + '/agents/SCRIBE', 'PATCH', { enabled: true, simulate: true }); await withClock(day, () => sendDue()); assert.equal(await status(k.id), 'simulated'); assert.equal(outbox(), n);
    await call(W + '/agents/SCRIBE', 'PATCH', { simulate: false });
  });
  await t.test('an approval does not survive a change to the rules, and an opt-out survives deletion', async () => {
    const k = await contact('stale@firm10.co.uk'); await scribe(k.id); await approveFor(k.id, new Date('2027-01-08T21:00:00Z')); assert.equal(await status(k.id), 'scheduled');
    await call(W + '/settings', 'PUT', { values: { WEEKLY_CAP: '2' } }); await withClock(new Date('2027-01-11T10:00:00Z'), () => sendDue()); assert.equal(await status(k.id), 'pending_approval');
    await call(`${W}/contacts/${k.id}/optout`, 'POST'); await q(`DELETE FROM contacts WHERE id=$1`, [k.id]); assert.equal((await contact('Stale@firm10.co.uk')).opted_out, true);
    assert.equal((await contact('stale@firm10.co.uk', ins)).opted_out, false); await q(`DELETE FROM contacts WHERE email='stale@firm10.co.uk'`, [], ins);
    await call(O, 'PATCH', { shared_optout: true }); assert.equal((await contact('stale@firm10.co.uk', ins)).opted_out, true); await call(O, 'PATCH', { shared_optout: false });
  });
  await t.test('the group view adds up, and never averages percentages', async () => {
    await call(`${W}/contacts/${lead}`, 'PATCH', { deal: { value: 1000, currency: 'GBP', won: false } }); const other = (await one(`SELECT id FROM contacts WHERE account_id='acc1'`, [], ins)).id; await call(`${I}/contacts/${other}`, 'PATCH', { deal: { value: 500, currency: 'USD', won: true } });
    const s = await json(call(O + '/summary')); assert.equal(s.businesses.length, 2);
    for (const key of ['leads', 'approvals', 'tasks', 'accounts', 'activated', 'contacted', 'replied']) assert.equal(s.total[key], s.businesses.reduce((a: number, b: any) => a + b[key], 0), key);
    assert.deepEqual(s.total.money.map((m: any) => m.currency).sort(), ['GBP', 'USD']);
    assert.equal(s.businesses.find((b: any) => b.id === hey).approvals, (await json(call(W + '/counts'))).approvals);
  });

  await t.test('history can be narrowed by result, and a cold email says which company sent it', async () => {
    const rows = async (k: string) => (await json(call(`${W}/timeline?status=${k}`))).map((r: any) => r.action) as string[];
    const sent = await rows('sent'), held = await rows('held');
    assert.ok(sent.length && sent.every((x) => /^(Sent|Simulated)/.test(x) && !/back for approval|us a message/.test(x))); assert.ok(held.length && !held.some((x) => sent.includes(x)));
    const { renderForSending } = await import('../server/tools.ts'), { readContact } = await import('../server/tools.ts');
    const text = (kind: string) => inWorkspace(hey, async () => renderForSending(await readContact(lead), { body: 'Hello', channel: 'email', kind }));
    assert.match(await text('cold'), /Sent by HeyTeam Ltd\.\nDon't want these emails/); assert.doesNotMatch(await text('reply'), /Sent by/); assert.doesNotMatch(await text('cold'), /vortiq/i);
  });

  // ---- Credits ------------------------------------------------------------------------------------------------
  const credits = await import('../server/credits.ts');
  await t.test('credits: parallel work cannot overspend, retries are free, failures cost nothing', async () => {
    const { withTrace } = await import('../server/context.ts'); const spent = { model: 'my-model', tokensIn: 1e6, tokensOut: 1e6 };
    await sys(`UPDATE credit_grants SET remaining=10 WHERE org_id=$1`, [org]);
    const tickets = await Promise.all(Array.from({ length: 12 }, () => inWorkspace(hey, () => credits.reserve('SCRIBE', 'sequence')))); const good = tickets.filter((x) => x.ok); assert.equal(good.length, 3); // 3 credits each, 10 left
    await inWorkspace(hey, async () => { await credits.settle(good[0], 'SCRIBE', spent, true); await credits.settle(good[0], 'SCRIBE', spent, true); await credits.settle(good[1], 'SCRIBE', spent, false); await credits.settle(good[2], 'SCRIBE', spent, false); });
    assert.equal((await credits.creditSummary(org)).remaining, 7);
    for (let i = 0; i < 2; i++) await inWorkspace(hey, () => withTrace('job-1', async () => { const r = await credits.reserve('SENTRY', 'support', 'same'); await credits.settle(r, 'SENTRY', spent, true); })); assert.equal((await credits.creditSummary(org)).remaining, 5);
    const row = await sysOne(`SELECT * FROM usage_ledger WHERE note LIKE 'Failed%' AND model='my-model' LIMIT 1`); assert.equal(row.credits, 0); assert.equal(Number(row.cost), 3); assert.equal(Number(row.fx_to_gbp), 0.8);
    await assert.rejects(sys(`UPDATE usage_ledger SET credits=0`), /cannot be changed/);
    const g = (await sysOne(`SELECT coalesce(sum(remaining),0)::int n FROM credit_grants WHERE org_id=$1`, [org])).n; assert.ok(g >= 0);
    await sys(`UPDATE workspaces SET monthly_credit_cap=0 WHERE id=$1`, [ins]); const no = await inWorkspace(ins, () => credits.reserve('PILOT', 'onboarding')); assert.ok(!no.ok && /monthly credit budget/.test(no.reason)); await sys(`UPDATE workspaces SET monthly_credit_cap=NULL WHERE id=$1`, [ins]);
    assert.equal(await credits.grant(org, 'topup', 5, 'once', null), true); assert.equal(await credits.grant(org, 'topup', 5, 'once', null), false);
    assert.ok((await sys(`SELECT 1 FROM alerts WHERE kind='credits'`)).length > 0);
    assert.match(await (await call(O + '/ledger.csv?agent=SENTRY')).text(), /support/);
  });
  await t.test('out of credits: a labelled template for a person, opt-outs still work', async () => {
    await sys(`UPDATE credit_grants SET remaining=0 WHERE org_id=$1`, [org]); const n = aiCalls.filter((x) => x.text).length;
    const r = await json(call('/webhooks/lead', 'POST', { first_name: 'No', email: 'no@credit.co.uk', company: 'Credit Ltd' }, hook)); const m = await one(`SELECT written_by, review_reason FROM messages WHERE contact_id=$1`, [r.contact_id]); assert.match(m.written_by, /no AI credits/); assert.match(m.review_reason, /credits are used up/); assert.equal(aiCalls.filter((x) => x.text).length, n);
    await call('/webhooks/ghl', 'POST', { contact_id: 'ghl-no@credit.co.uk', body: 'unsubscribe' }, hook); assert.equal((await one(`SELECT opted_out FROM contacts WHERE id=$1`, [r.contact_id])).opted_out, true);
    await credits.grant(org, 'adjustment', 5000, 'refill', null);
  });

  // ---- Billing --------------------------------------------------------------------------------------------------
  await t.test('billing: signup, upgrade, smaller plan at month end, failed payment, top-up, refund and cancel', async () => {
    assert.equal((await call(O + '/billing/checkout', 'POST', { plan: 'launch' })).status, 409); // internal organisation
    await sys(`UPDATE users SET mfa_last=NULL`); const made = await json(call('/api/admin/orgs', 'POST', { name: 'Customer Co', owner_email: 'cust@co.co.uk' })); const B = `/api/org/${made.id}`;
    const ck = (await call(`/api/invite/${made.link.split('/join/')[1]}`, 'POST', { name: 'Cus Tomer', password: 'a-long-password' }, { cookie: '' })).headers.get('set-cookie')!.split(';')[0];
    assert.equal((await as(ck, `/api/w/${hey}/overview`)).status, 404); assert.equal((await as(ck, O + '/summary')).status, 404);
    assert.equal((await as(ck, B + '/businesses', 'POST', { name: 'First' })).status, 409); // nothing paid, nothing provided
    const ev = (type: string, object: object, id = `evt_${Math.random()}`) => { const raw = JSON.stringify({ id, type, livemode: false, data: { object } }), t = Math.floor(Date.now() / 1000); return call('/webhooks/stripe', 'POST', raw, { cookie: '', 'stripe-signature': `t=${t},v1=${createHmac('sha256', 'whsec_test').update(`${t}.${raw}`).digest('hex')}` }); };
    const state = () => sysOne(`SELECT * FROM organisations WHERE id=$1`, [made.id]), left = async () => (await credits.creditSummary(made.id)).remaining;
    assert.match((await json(as(ck, B + '/billing/checkout', 'POST', { plan: 'growth' }))).url, /checkout/);
    assert.equal((await state()).billing_state, 'none'); const s1 = stripe.payLast();
    assert.equal((await ev('checkout.session.completed', { id: s1.id }, 'evt_1')).status, 200); assert.equal((await json(ev('checkout.session.completed', { id: s1.id }, 'evt_1'))).result, 'duplicate'); await ev('customer.subscription.updated', { customer: s1.customer });
    assert.equal((await state()).plan_id, 'growth'); assert.equal(await left(), 5000);
    assert.equal((await call('/webhooks/stripe', 'POST', '{}', { 'stripe-signature': 't=1,v1=aa' })).status, 401);
    const many = await Promise.all(['A', 'B', 'C', 'D', 'E'].map((name) => as(ck, B + '/businesses', 'POST', { name }))); assert.equal(many.filter((r) => r.status === 200).length, 3); // three places, whoever presses first
    const first = (await sysOne(`SELECT id FROM workspaces WHERE org_id=$1 ORDER BY created_at LIMIT 1`, [made.id])).id;
    // Half way through the month, upgrading adds half the difference, once.
    stripe.age(0.5); const p = await json(as(ck, B + '/billing/change', 'POST', { plan: 'scale', extras: 0, preview: true })); assert.equal(p.now, true); assert.equal((await as(ck, B + '/billing/change', 'POST', { plan: 'scale', extras: 0 })).status, 200);
    assert.equal((await state()).plan_id, 'scale'); const up = await left(); assert.ok(up >= 8495 && up <= 8500, String(up)); await ev('customer.subscription.updated', { customer: s1.customer }); assert.equal(await left(), up);
    // A smaller plan waits for the end of the month, then freezes what does not fit.
    await as(ck, B + '/billing/keep', 'PUT', { businesses: [first], people: [] }); await as(ck, B + '/billing/change', 'POST', { plan: 'launch', extras: 0 }); assert.equal((await state()).plan_id, 'scale'); assert.equal((await state()).next_plan, 'launch');
    stripe.renew('draft'); await ev('customer.subscription.updated', { customer: s1.customer }); assert.equal((await state()).plan_id, 'scale'); // month turned, not yet paid
    stripe.renew('paid', false); await ev('invoice.paid', { customer: s1.customer }); await ev('invoice.paid', { customer: s1.customer }); assert.equal((await state()).plan_id, 'launch'); assert.equal(await left(), 1500);
    assert.deepEqual((await sys(`SELECT id FROM workspaces WHERE org_id=$1 AND status='draft'`, [made.id])).map((x) => x.id), [first]); assert.equal((await sys(`SELECT 1 FROM workspaces WHERE org_id=$1 AND status='frozen'`, [made.id])).length, 2);
    // Failed payment: seven days' grace, then paused.
    stripe.sub().status = 'past_due'; await ev('invoice.payment_failed', { customer: s1.customer }); assert.equal((await state()).billing_state, 'grace');
    await sys(`UPDATE organisations SET grace_until=now() - interval '1 minute' WHERE id=$1`, [made.id]); const { billingUpkeep } = await import('../server/billing.ts'); await billingUpkeep(); assert.equal((await state()).billing_state, 'paused'); assert.match((await json(as(ck, `/api/w/${first}/me`))).halt, /subscription/); assert.equal((await as(ck, `/api/w/${first}/export`)).status, 200);
    stripe.sub().status = 'active'; await ev('invoice.paid', { customer: s1.customer }); assert.equal((await state()).billing_state, 'active');
    await as(ck, B + '/billing/topup', 'POST', { addon: 'credits-2000' }); const s2 = stripe.payLast(); await ev('checkout.session.completed', { id: s2.id }); await ev('checkout.session.async_payment_succeeded', { id: s2.id }); assert.equal(await left(), 3500);
    await ev('charge.refunded', { id: stripe.charge(s2.id) }); assert.equal(await left(), 1500);
    stripe.sub().status = 'canceled'; await ev('customer.subscription.deleted', { customer: s1.customer }); assert.equal((await state()).billing_state, 'paused');
    const usage = await json(as(ck, B + '/usage')); assert.equal(usage.billing.billing_state, 'paused'); assert.equal((await json(call('/api/admin'))).orgs.length, 2);
  });
  await t.test('a live billing key is refused unless real billing is switched on', async () => {
    const { config } = await import('../server/config.ts'); const { billingProblem } = await import('../server/billing.ts'); config.stripe.key = 'sk_live_x'; assert.match(billingProblem()!, /switched off/); config.stripe.key = 'sk_test_x'; assert.equal(billingProblem(), undefined);
  });
  await t.test('archiving frees a place; erasing removes the records but keeps opt-outs', async () => {
    const { id } = await json(call(O + '/businesses', 'POST', { name: 'Short Lived' })); const S = `/api/w/${id}`;
    assert.equal((await json(call(S + '/me'))).live, false); assert.equal((await json(call(S + '/setup'))).status, 'draft'); await call(S + '/suppressions', 'POST', { list: 'gone@x.co.uk, +447700900123' });
    assert.equal((await call(`${O}/businesses/${id}/erase`, 'POST', { password: 'test-password', name: 'Short Lived' })).status, 409);
    await call(`${O}/businesses/${id}`, 'PATCH', { status: 'archived' }); assert.equal((await call(S + '/stop', 'POST', { on: true })).status, 409);
    assert.equal((await call(`${O}/businesses/${id}/erase`, 'POST', { password: 'test-password', name: 'Short Lived' })).status, 200); assert.equal((await sysOne(`SELECT count(*)::int n FROM suppressions WHERE workspace_id=$1`, [id])).n, 2);
  });
  await t.test('sign-in asks for the code once two-step is on, and a new password signs others out', async () => {
    await sys(`UPDATE users SET mfa_last=NULL WHERE lower(email)='boss@firm.co.uk'`); step = Math.floor(Date.now() / 30000);
    assert.equal((await json(call('/api/login', 'POST', { email: 'boss@firm.co.uk', password: 'test-password' }))).code, true);
    const one1 = code(); assert.equal((await call('/api/login', 'POST', { email: 'boss@firm.co.uk', password: 'test-password', code: one1 })).status, 200); assert.equal((await call('/api/login', 'POST', { email: 'boss@firm.co.uk', password: 'test-password', code: one1 })).status, 401);
    const other = owner(); const ch = await call('/api/account/password', 'POST', { current: 'test-password', next: 'another-password' }); assert.equal(ch.status, 200);
    assert.equal((await as(other, W + '/overview')).status, 401); cookie = ch.headers.get('set-cookie')!.split(';')[0]; assert.equal((await call(W + '/overview')).status, 200);
    assert.ok(await signIn('app@x.co.uk', 'a-long-password'));
  });
  await t.test('first run: only someone with the server log can claim it, once', async () => {
    const { setupCode } = await import('../server/setup.ts'); await sys('DELETE FROM users');
    const start = (d: object) => call('/api/setup', 'POST', { code: setupCode.toLowerCase(), password: 'a-long-password', ...d }, { cookie: '' });
    assert.equal((await json(call('/api/setup'))).needed, true); assert.equal((await start({ code: 'AAAA-BBBB-CCCC' })).status, 409); assert.equal((await start({ password: 'short' })).status, 409);
    const ok = await start({}); assert.equal(ok.status, 200); cookie = ok.headers.get('set-cookie')!.split(';')[0]; assert.equal((await call(W + '/overview')).status, 200); assert.equal((await start({ password: 'someone-else-1' })).status, 409);
  });
});
