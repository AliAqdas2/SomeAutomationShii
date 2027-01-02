// The screens before you are inside: sign in, first setup and accepting an invitation.
import { useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Logo } from './brand';
import { ApiError, Field, Load, ROLE, top } from './lib';

const STAGES = [['Find', 'find'], ['Convert', 'convert'], ['Onboard', 'onboard'], ['Support', 'support'], ['Grow', 'grow']];
const Split = ({ children }: { children: ReactNode }) => <main className="min-h-screen grid lg:grid-cols-[1.1fr_1fr]">
  <section className="bg-navy text-white p-8 lg:p-14 flex flex-col justify-between gap-10">
    <Logo width={150} />
    <div><h1 className="text-[32px] lg:text-[44px] leading-[1.12] font-semibold max-w-[14ch]">Agents do the chasing. You make the calls.</h1>
      <div className="hidden lg:grid grid-cols-5 gap-1.5 mt-12 max-w-xl">{STAGES.map(([l, c]) => <div key={l}><i className="block h-1.5 rounded-sm" style={{ background: `var(--color-${c})` }} /><span className="block mt-2 text-[13px] font-medium">{l}</span></div>)}</div></div>
    <p className="hidden lg:block text-white/75">Intelligence in motion.</p>
  </section><section className="flex items-center p-8 lg:p-14">{children}</section></main>;

/** Runs a form, showing what went wrong under it. */
function useForm(run: () => Promise<unknown>) {
  const [err, setErr] = useState<ApiError | null>(null), [busy, setBusy] = useState(false);
  return { err, busy, go: async (e: FormEvent) => { e.preventDefault(); setBusy(true); setErr(null); try { await run(); } catch (x) { setErr(x as ApiError); } setBusy(false); } };
}
const Oops = ({ e }: { e: ApiError | null }) => (e ? <p role="alert" className="text-red-700">{e.message}</p> : null);

export function Setup() {
  const [code, setCode] = useState(new URLSearchParams(location.hash.slice(1)).get('code') ?? ''), [password, setPw] = useState('');
  const f = useForm(async () => { await top('/setup', 'POST', { code, password }); location.replace('/'); });
  return <Split><form onSubmit={f.go} className="w-full max-w-sm space-y-4"><div><h2 className="text-[20px] font-semibold">Create the first account</h2><p className="text-soft">This happens once. It becomes the owner of this site.</p></div>
    <Field id="code" label="Setup code" help="Shown at the end of ./deploy.sh and in the server log"><input id="code" className="field h-11" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></Field>
    <Field id="newpw" label="Choose a password" help="10 or more characters"><input id="newpw" type="password" autoComplete="new-password" minLength={10} className="field h-11" value={password} onChange={(e) => setPw(e.target.value)} /></Field>
    <Oops e={f.err} /><button className="btn-main h-11 w-full" disabled={f.busy || !code || password.length < 10}>{f.busy ? 'Setting up' : 'Finish setup'}</button></form></Split>;
}

export function Login() {
  const [email, setEmail] = useState(''), [password, set] = useState(''), [code, setCode] = useState(''), [ask, setAsk] = useState(false);
  const f = useForm(async () => { try { await top('/login', 'POST', { email, password, ...(ask && { code }) }); location.reload(); } catch (e) { if (e instanceof ApiError && e.code) setAsk(true); throw e; } });
  return <Split><form onSubmit={f.go} className="w-full max-w-sm space-y-4"><h2 className="text-[20px] font-semibold">Sign in</h2>
    <Field id="email" label="Email"><input id="email" type="email" autoFocus autoComplete="username" className="field h-11" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
    <Field id="pw" label="Password"><input id="pw" type="password" autoComplete="current-password" className="field h-11" value={password} onChange={(e) => set(e.target.value)} /></Field>
    {ask && <Field id="otp" label="Code from your authenticator app"><input id="otp" autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} className="field h-11 tracking-[.3em]" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} /></Field>}
    <Oops e={f.err} /><button className="btn-main h-11 w-full" disabled={f.busy || !email || !password || (ask && code.length !== 6)}>{f.busy ? 'Signing in' : 'Sign in'}</button></form></Split>;
}

export function Join({ token }: { token: string }) {
  const q = useQuery<any>({ queryKey: ['invite', token], queryFn: () => top(`/invite/${token}`), retry: false }), i = q.data;
  const [name, setName] = useState(''), [password, set] = useState('');
  const f = useForm(async () => { await top(`/invite/${token}`, 'POST', { name, password }); location.replace('/'); });
  return <Split><div className="w-full max-w-sm"><Load q={q}>{i && <form onSubmit={f.go} className="space-y-4">
    <div><h2 className="text-[20px] font-semibold">Join {i.business ?? i.org}</h2><p className="text-soft">{i.business && `Part of ${i.org}. `}You will be {/^[AEIO]/.test(ROLE[i.ws_role ?? i.org_role]) ? 'an' : 'a'} {ROLE[i.ws_role ?? i.org_role].toLowerCase()}. Signing in as {i.email}.</p></div>
    {!i.has_account && <Field id="name" label="Your name"><input id="name" autoFocus autoComplete="name" className="field h-11" value={name} onChange={(e) => setName(e.target.value)} /></Field>}
    <Field id="pw" label={i.has_account ? 'Your password' : 'Choose a password'} help={i.has_account ? 'You already have an account with this email, so use its password' : '10 or more characters'}><input id="pw" type="password" autoComplete={i.has_account ? 'current-password' : 'new-password'} className="field h-11" value={password} onChange={(e) => set(e.target.value)} /></Field>
    <Oops e={f.err} /><button className="btn-main h-11 w-full" disabled={f.busy || !password || (!i.has_account && (!name.trim() || password.length < 10))}>{f.busy ? 'Joining' : 'Join'}</button></form>}</Load></div></Split>;
}
