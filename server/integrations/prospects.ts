import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { config } from '../config.ts';
import { profile } from '../context.ts';

export type Prospect = {
  apolloId?: string; first_name: string; last_name: string; email: string | null; job_title: string; linkedin_url: string | null;
  company: string; company_size: number | null; website: string | null; location: string; industry: string;
};

async function apollo(path: string, body: object) {
  const res = await fetch(`https://api.apollo.io/api/v1${path}`, {
    method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(30_000),
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': config.apollo.apiKey },
  });
  if (!res.ok) throw new Error(`Apollo ${path} returned ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<any>;
}
const filters = () => ({
  person_titles: config.hunter.titles,
  organization_locations: config.hunter.locations,
  organization_num_employees_ranges: [`${Math.floor((profile().fit.sizeMin * 2) / 3) || 1},${Math.ceil((profile().fit.sizeMax * 5) / 3)}`],
  q_organization_keyword_tags: config.hunter.keywords,
});
export const searchApollo = async (page: number): Promise<{ id: string }[]> =>
  (await apollo('/mixed_people/api_search', { ...filters(), page, per_page: 25 })).people ?? [];
/** Uses one Apollo credit. */
export async function enrichApollo(id: string): Promise<Prospect | null> {
  const p = (await apollo('/people/match', { id })).person;
  if (!p?.organization) return null;
  return {
    apolloId: id, first_name: p.first_name ?? '', last_name: p.last_name ?? '', email: p.email ?? null, job_title: p.title ?? '', linkedin_url: p.linkedin_url ?? null,
    company: p.organization.name, company_size: p.organization.estimated_num_employees ?? null, website: p.organization.website_url ?? null,
    location: p.organization.city ?? '', industry: p.organization.industry ?? '',
  };
}

const privateIp = (ip: string) => /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|::|fc|fd|fe80)/i.test(ip);
/** Read a company's public homepage. Refuses internal addresses, including after redirects. */
export async function readWebsite(site: string | null, hops = 3): Promise<string> {
  if (!site) return '';
  try {
    const u = new URL(/^https?:/i.test(site) ? site : `https://${site}`);
    if (!/^https?:$/.test(u.protocol) || u.port || isIP(u.hostname.replace(/[[\]]/g, ''))) return '';
    if ((await lookup(u.hostname, { all: true })).some((a) => privateIp(a.address))) return '';
    const res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'Mozilla/5.0 (compatible; company-research)' } });
    if (res.status >= 300 && res.status < 400) return hops ? readWebsite(new URL(res.headers.get('location') ?? '', u).href, hops - 1) : '';
    if (!res.ok || !/text\/html/.test(res.headers.get('content-type') ?? '')) return '';
    return (await res.text()).slice(0, 400_000).replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&\w+;/g, ' ').replace(/\s+/g, ' ').slice(0, 6000);
  } catch { return ''; }
}

const norm = (s: string) => s.toLowerCase().replace(/&/g, 'and').replace(/\b(limited|ltd|llp|plc|the|uk)\b/g, '').replace(/[^a-z0-9]/g, '');
/** Is this an active limited company, LLP or PLC? Unknown stays "unverified" and a person decides. */
export async function checkCompaniesHouse(name: string): Promise<'verified' | 'unverified'> {
  if (!config.companiesHouseKey || !norm(name)) return 'unverified';
  const res = await fetch(`https://api.company-information.service.gov.uk/search/companies?items_per_page=10&q=${encodeURIComponent(name)}`, {
    headers: { Authorization: `Basic ${Buffer.from(`${config.companiesHouseKey}:`).toString('base64')}` }, signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!res?.ok) return 'unverified';
  const { items = [] } = (await res.json()) as any;
  return items.some((i: any) => norm(i.title) === norm(name) && i.company_status === 'active' && ['ltd', 'llp', 'plc'].includes(i.company_type)) ? 'verified' : 'unverified';
}

export async function testApollo() {
  const res = await fetch('https://api.apollo.io/v1/auth/health', { headers: { 'X-Api-Key': config.apollo.apiKey }, signal: AbortSignal.timeout(15_000) });
  const j = (await res.json().catch(() => ({}))) as any;
  if (!res.ok || j.is_logged_in === false) throw new Error(`Apollo did not accept the key (${res.status}).`);
}
export async function testCompaniesHouse() {
  const res = await fetch('https://api.company-information.service.gov.uk/search/companies?q=cleaning&items_per_page=1', { headers: { Authorization: `Basic ${Buffer.from(`${config.companiesHouseKey}:`).toString('base64')}` }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`Companies House did not accept the key (${res.status}).`);
}
