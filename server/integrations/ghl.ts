// GoHighLevel API v2. Runs from the queue, so a GHL outage delays syncing but loses nothing.
import { config, ghlReady } from '../config.ts';
import { ctx } from '../context.ts';
import { one, q } from '../db.ts';
import { stageLabel } from '../conductor.ts';

async function call(method: string, path: string, body?: object, version = '2021-07-28') {
  const res = await fetch(`https://services.leadconnectorhq.com${path}`, {
    method, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${config.ghl.token}`, Version: version, 'Content-Type': 'application/json', Accept: 'application/json' },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GHL ${method} ${path.split('?')[0]} returned ${res.status}: ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

const pipelines = new Map<string, { id: string; stages: Map<string, string> }>();
async function getPipeline() {
  const ws = ctx().ws.id, known = pipelines.get(ws);
  if (known) return known;
  const { pipelines: found = [] } = await call('GET', `/opportunities/pipelines?locationId=${config.ghl.locationId}`);
  const p = found.find((x: any) => x.name.toLowerCase() === config.ghl.pipelineName.toLowerCase());
  if (!p) throw new Error(`No GHL pipeline called "${config.ghl.pipelineName}". Create it with the ten stages in DEPLOY.md.`);
  const pipeline = { id: p.id as string, stages: new Map<string, string>(p.stages.map((s: any) => [s.name.toLowerCase(), s.id])) };
  pipelines.set(ws, pipeline);
  return pipeline;
}

/** Upsert the contact and put its opportunity in the right stage. Returns the GHL id. */
export async function syncContact(contactId: string): Promise<string | null> {
  const c = await one(`SELECT * FROM contacts WHERE id=$1`, [contactId]);
  if (!c || c.is_sample || !ghlReady()) return null;
  if (!c.email && !c.phone && !c.ghl_id) return null; // GHL needs something to match on
  const fields = {
    firstName: c.first_name, lastName: c.last_name, companyName: c.company,
    ...(c.email && { email: c.email }), ...(c.phone && { phone: c.phone }), ...(c.website && { website: c.website }), ...(c.opted_out && { dnd: true }),
  };
  let ghlId = c.ghl_id as string | null;
  if (ghlId) await call('PUT', `/contacts/${ghlId}`, fields);
  else {
    ghlId = (await call('POST', '/contacts/upsert', { ...fields, locationId: config.ghl.locationId, source: `${ctx().profile.businessName} automation (${c.source})` })).contact.id;
    await q(`UPDATE contacts SET ghl_id=$2 WHERE id=$1`, [contactId, ghlId]);
  }
  if (c.tags.length) await call('POST', `/contacts/${ghlId}/tags`, { tags: c.tags });
  const p = await getPipeline();
  const stageId = p.stages.get(stageLabel(c.stage).toLowerCase());
  if (!stageId) throw new Error(`GHL pipeline has no stage called "${stageLabel(c.stage)}"`);
  await call('POST', '/opportunities/upsert', {
    pipelineId: p.id, locationId: config.ghl.locationId, contactId: ghlId, name: c.company || c.first_name || `${ctx().profile.businessName} contact`, status: 'open', pipelineStageId: stageId,
  });
  return ghlId;
}

async function ghlIdFor(contactId: string) {
  return (await one(`SELECT ghl_id FROM contacts WHERE id=$1`, [contactId]))?.ghl_id ?? (await syncContact(contactId));
}
export async function addNote(contactId: string, body: string) {
  const id = await ghlIdFor(contactId);
  if (id) await call('POST', `/contacts/${id}/notes`, { body });
}
export async function addTask(contactId: string, title: string, body: string) {
  const id = await ghlIdFor(contactId);
  if (id) await call('POST', `/contacts/${id}/tasks`, { title, body, dueDate: new Date(Date.now() + 86400_000).toISOString(), completed: false });
}
export async function sendMessage(contactId: string, m: { channel: string; subject: string | null; body: string }) {
  const id = await ghlIdFor(contactId);
  if (!id) throw new Error('Contact is not in GHL');
  const html = m.body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>');
  const payload = m.channel === 'email'
    ? { type: 'Email', contactId: id, subject: m.subject, html, ...(config.ghl.fromEmail && { emailFrom: config.ghl.fromEmail }) }
    : { type: 'SMS', contactId: id, message: m.body };
  const r = await call('POST', '/conversations/messages', payload, '2021-04-15');
  return (r.messageId ?? r.emailMessageId ?? null) as string | null;
}
export const resetGhl = () => void pipelines.delete(ctx().ws.id);
export async function testConnection() {
  resetGhl();
  const p = await getPipeline();
  const { STAGES } = await import('../conductor.ts');
  const missing = STAGES.filter((s) => !p.stages.has(s.label.toLowerCase())).map((s) => s.label);
  if (missing.length) throw new Error(`Connected, but these stages are missing: ${missing.join(', ')}`);
}
