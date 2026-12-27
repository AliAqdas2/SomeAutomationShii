import test from 'node:test';
import assert from 'node:assert/strict';
import { agentMayMove, canSend, humanTopic, isOptOut, riskyWording } from '../server/conductor.ts';
import { inSendWindow, nextSendWindow } from '../server/clock.ts';
import { healthScore } from '../server/agents/grow.ts';
import { parseCsv, prepareImport, toCsv } from '../server/agents/onboard.ts';
import { scoreLead } from '../server/agents/find.ts';

const person = { opted_out: false, email: 'a@firm.co.uk', phone: null, corporate_status: 'verified' };
const cold = { kind: 'cold', channel: 'email' };
const tue10 = new Date('2027-01-05T10:00:00Z');
const daysBefore = (n: number) => new Date(+tue10 - n * 86400_000);

test('opt-outs are recognised, ordinary replies are not', () => {
  for (const t of ['STOP', 'stop.', 'Please unsubscribe me', 'Not interested thanks', 'remove me from your list', "don't email me again", 'Stop emailing us']) assert.ok(isOptOut(t), t);
  for (const t of ['Yes, interested', 'Can it stop people double booking?', 'We never stop hiring', 'Sounds good\n\nOn Mon, 4 Jan 2027 at 10:00, Nadeem wrote:\n> Reply "stop" to opt out']) assert.ok(!isOptOut(t), t);
});
test('opted-out people are never messaged', () => assert.equal(canSend({ ...person, opted_out: true }, cold, [], tue10).ok, false));
test('cold outreach needs a confirmed company and a work address', () => {
  assert.equal(canSend(person, cold, [], tue10).ok, true);
  assert.equal(canSend({ ...person, corporate_status: 'unverified' }, cold, [], tue10).ok, false);
  assert.equal(canSend({ ...person, email: 'x@gmail.com' }, cold, [], tue10).ok, false);
});
test('three messages a week at most, and answers do not count against people waiting', () => {
  const three = [daysBefore(1), daysBefore(3), daysBefore(5)];
  const r = canSend(person, cold, three, tue10);
  assert.ok(!r.ok && r.action === 'defer' && r.until! > new Date(+daysBefore(5) + 7 * 86400_000));
  assert.equal(canSend(person, { kind: 'reply', channel: 'email' }, three, tue10).ok, true);
  assert.equal(canSend(person, cold, [daysBefore(1), daysBefore(3), daysBefore(8)], tue10).ok, true);
});
test('quiet hours follow London time, including summer', () => {
  assert.equal(inSendWindow(new Date('2027-01-05T07:59:00Z')), false);
  assert.equal(inSendWindow(new Date('2027-01-05T08:00:00Z')), true);
  assert.equal(inSendWindow(new Date('2027-01-05T19:00:00Z')), false);
  assert.equal(inSendWindow(new Date('2027-07-06T07:00:00Z')), true); // 8am BST
  assert.equal(inSendWindow(new Date('2027-01-09T12:00:00Z')), false); // Saturday
  assert.equal(nextSendWindow(new Date('2027-01-08T19:30:00Z')).toISOString(), '2027-01-11T08:00:00.000Z');
  const late = canSend(person, { kind: 'support_reply', channel: 'email' }, [], new Date('2027-01-05T22:00:00Z'));
  assert.equal(late.ok, true);
});
test('agents only move people forward', () => {
  assert.ok(agentMayMove('replied', 'free_account')); assert.ok(!agentMayMove('paid', 'replied'));
  assert.ok(agentMayMove('paid', 'at_risk')); assert.ok(!agentMayMove('new_lead', 'at_risk')); assert.ok(!agentMayMove('paid', 'nurture'));
});
test('sensitive topics and risky wording go to a person', () => {
  assert.equal(humanTopic('Is there a discount?'), 'Pricing question'); assert.equal(humanTopic('I want a refund'), 'Billing or refund'); assert.equal(humanTopic('How do I add a site?'), undefined);
  assert.ok(riskyWording('We guarantee cover')); assert.ok(riskyWording('It is £29')); assert.ok(riskyWording('Hi {{first_name}}')); assert.equal(riskyWording('Start here {{signup_link}}'), undefined);
});
test('health falls when jobs halve', () => {
  const good = { logins7: 5, jobs14: 12, jobsPrev14: 12, offers28: 20, replies28: 18, docs28: 5 };
  assert.equal(healthScore(good).band, 'green');
  assert.equal(healthScore({ ...good, jobsPrev14: 30 }).band, 'amber');
  assert.equal(healthScore({ logins7: 0, jobs14: 0, jobsPrev14: 6, offers28: 6, replies28: 3, docs28: 0 }).band, 'red');
});
test('lead score is capped and explainable', () => {
  const r = scoreLead({ company_size: 60, job_title: 'Operations Manager', email: 'a@b.co', linkedin_url: 'x', industry: 'cleaning', company: 'A' }, 99);
  assert.deepEqual(r, { score: 100, parts: { fit: 40, pain: 40, reach: 20 } });
});
test('crew import maps columns, fixes phones and flags problems', () => {
  const r = prepareImport('crew', 'First name,Last name,Phone number,Job title\r\n"Ada, Jr",Obi,07700 900001,Cleaner\r\nSam,Lee,+44 (0)7700 900001,Cleaner\r\n,Fox,123,Cleaner\r\n');
  assert.deepEqual(r.rows[0], { name: 'Ada, Jr Obi', phone: '+447700900001', role: 'Cleaner' });
  assert.ok(r.issues.some((i) => i.row === 3 && /duplicate/.test(i.problem))); assert.ok(r.issues.some((i) => i.row === 4 && /Phone/.test(i.problem)));
  assert.equal(parseCsv('a;b\n1;"x""y"')[1][1], 'x"y');
  assert.match(toCsv([{ name: '=HYPERLINK("x")', phone: '+447700900001' }]), /"'=HYPERLINK/); assert.match(toCsv([{ phone: '+447700900001' }]), /"\+447700900001"/);
});
