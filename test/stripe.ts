// A stand-in for Stripe with just enough behaviour to test subscriptions. It keeps one subscription at a time.
import http from 'node:http';

export async function fakeStripe() {
  let n = 0; const sessions = new Map<string, any>(), prices = new Map<string, any>(); let sub: any, last: any;
  const MONTH = 30 * 86400, secs = () => Math.floor(Date.now() / 1000), invoice = (status: string) => ({ id: `in_${++n}`, status, created: secs() });
  const read = (b: string) => { const o: any = {}; for (const [k, v] of new URLSearchParams(b)) { const path = k.split(/\[|\]\[|\]/).filter(Boolean); let at = o; path.forEach((p, i) => { if (i === path.length - 1) at[p] = v; else at = at[p] ??= {}; }); } return o; };
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => {
      const path = req.url!.split('?')[0].replace('/v1', ''), d = read(b), reply = (x: object) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(x)); };
      if (path === '/prices') { const id = `price_${++n}`; prices.set(id, d); return reply({ id }); }
      if (path === '/customers') return reply({ id: `cus_${++n}` });
      if (path === '/checkout/sessions' && req.method === 'POST') { last = { id: `cs_${++n}`, mode: d.mode, customer: d.customer, metadata: d.metadata, payment_status: 'unpaid', created: secs(), price: d.line_items[0].price, payment_intent: `pi_${n}` }; sessions.set(last.id, last); return reply({ id: last.id, url: `https://checkout.test/${last.id}` }); }
      if (path === '/checkout/sessions') return reply({ data: [...sessions.values()].filter((s) => req.url!.includes(s.payment_intent)) });
      if (path.startsWith('/checkout/sessions/')) return reply(sessions.get(path.split('/')[3]));
      if (path.startsWith('/charges/')) return reply({ id: path.split('/')[2], refunded: true, payment_intent: path.split('ch_')[1] });
      if (path === '/invoices/create_preview') return reply({ amount_due: 20000 });
      if (path.startsWith('/subscriptions/')) {
        if (req.method === 'POST') {
          for (const i of Object.values<any>(d.items)) { const old = sub.items.data.find((x: any) => x.id === i.id); if (old && i.deleted) sub.items.data = sub.items.data.filter((x: any) => x !== old); else if (old) { if (i.price) old.price = { id: i.price }; if (i.quantity) old.quantity = Number(i.quantity); } else sub.items.data.push({ ...sub.items.data[0], id: `si_${++n}`, price: { id: i.price }, quantity: Number(i.quantity) }); }
          if (d.proration_behavior === 'always_invoice') sub.latest_invoice = invoice('paid');
        }
        return reply(sub);
      }
      res.statusCode = 404; reply({ error: { type: 'not_found', code: path } });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as any).port}`, close: () => server.close(), sub: () => sub,
    payLast() { last.payment_status = 'paid'; if (last.mode === 'subscription') { last.subscription = `sub_${++n}`; sub = { id: last.subscription, status: 'active', cancel_at_period_end: false, latest_invoice: invoice('paid'), items: { data: [{ id: `si_${++n}`, price: { id: last.price }, quantity: 1, current_period_start: secs(), current_period_end: secs() + MONTH }] } }; } return last; },
    /** Pretend this share of the month has passed. */
    age(f: number) { for (const i of sub.items.data) { i.current_period_start = Math.floor(secs() - MONTH * f); i.current_period_end = i.current_period_start + MONTH; } },
    renew(status: string, turn = true) { if (turn) for (const i of sub.items.data) { i.current_period_start = i.current_period_end; i.current_period_end += MONTH; } sub.latest_invoice = invoice(status); },
    charge: (session: string) => `ch_${sessions.get(session).payment_intent}`,
  };
}
