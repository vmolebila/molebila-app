import { useState, type FormEvent, type ReactNode } from 'react';
import ParticleCanvas from '../components/ParticleCanvas';
import { useAuth } from '../lib/auth';

type Mode = 'login' | 'register';
const inputCls = 'w-full rounded border border-slate-700 bg-black/40 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:border-neon-cyan focus:outline-none focus:ring-1 focus:ring-neon-cyan';
const primary = 'w-full rounded bg-neon-cyan/90 px-4 py-2 text-sm font-semibold text-black hover:bg-neon-cyan disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white';
const link = 'text-neon-cyan underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-left text-xs font-medium text-slate-300">
      <span className="mb-1 block">{label}</span>
      {children}
    </label>
  );
}

export default function AuthPage() {
  const auth = useAuth();
  const [mode, setMode] = useState<Mode>('login');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [reg, setReg] = useState({ name: '', email: '', phoneNo: '', expertise: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const onRequest = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      setInfo(await auth.requestCode(email));
      setStep('code');
    });
  };
  const onVerify = (e: FormEvent) => {
    e.preventDefault();
    void run(() => auth.verify(email, code.trim()));
  };
  const onRegister = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await auth.register(reg);
      setEmail(reg.email);
      setMode('login');
      setStep('email');
      setInfo('Registration received. Enter your email to get a sign-in code.');
    });
  };
  const switchMode = (m: Mode) => {
    setMode(m);
    setStep('email');
    setError('');
    setInfo('');
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#04050b] px-4 text-slate-200" data-testid="auth-page">
      <ParticleCanvas />
      <main className="relative z-10 w-full max-w-sm rounded-lg border border-slate-800 bg-[#0b0d18]/90 p-6 shadow-2xl">
        <h1 className="mb-1 text-center font-display text-3xl font-black lowercase tracking-[0.12em] text-neon-cyan">molebila</h1>
        <p className="mb-5 text-center text-xs text-slate-400">{mode === 'login' ? 'Sign in with a one-time code' : 'Create your account'}</p>

        {error && (
          <p role="alert" data-testid="auth-error" className="mb-3 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {error}
          </p>
        )}
        {info && !error && (
          <p role="status" data-testid="auth-info" className="mb-3 rounded border border-neon-cyan/30 bg-neon-cyan/5 px-3 py-2 text-xs text-slate-300">
            {info}
          </p>
        )}

        {mode === 'login' && step === 'email' && (
          <form onSubmit={onRequest} className="space-y-3">
            <Field label="Email">
              <input className={inputCls} type="email" autoComplete="email" required autoFocus value={email} onChange={(e) => setEmail(e.target.value)} data-testid="login-email" />
            </Field>
            <button className={primary} disabled={busy} data-testid="login-request">
              {busy ? 'Sending…' : 'Send code'}
            </button>
          </form>
        )}

        {mode === 'login' && step === 'code' && (
          <form onSubmit={onVerify} className="space-y-3">
            <Field label="6-digit code">
              <input className={`${inputCls} text-center font-mono text-lg tracking-[0.4em]`} inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} data-testid="login-code" />
            </Field>
            <button className={primary} disabled={busy || code.length !== 6} data-testid="login-verify">
              {busy ? 'Checking…' : 'Sign in'}
            </button>
            <button type="button" className={`${link} block w-full text-center text-xs`} onClick={() => { setStep('email'); setCode(''); setError(''); }}>
              Use a different email or resend
            </button>
          </form>
        )}

        {mode === 'register' && (
          <form onSubmit={onRegister} className="space-y-3">
            <Field label="Name">
              <input className={inputCls} required maxLength={200} autoComplete="name" value={reg.name} onChange={(e) => setReg({ ...reg, name: e.target.value })} data-testid="reg-name" />
            </Field>
            <Field label="Email">
              <input className={inputCls} type="email" required autoComplete="email" value={reg.email} onChange={(e) => setReg({ ...reg, email: e.target.value })} data-testid="reg-email" />
            </Field>
            <Field label="Phone (international format, e.g. +628123456789)">
              <input className={inputCls} type="tel" required autoComplete="tel" placeholder="+628123456789" value={reg.phoneNo} onChange={(e) => setReg({ ...reg, phoneNo: e.target.value })} data-testid="reg-phone" />
            </Field>
            <Field label="Expertise">
              <input className={inputCls} required maxLength={200} value={reg.expertise} onChange={(e) => setReg({ ...reg, expertise: e.target.value })} data-testid="reg-expertise" />
            </Field>
            <button className={primary} disabled={busy} data-testid="reg-submit">
              {busy ? 'Creating…' : 'Create account'}
            </button>
          </form>
        )}

        <p className="mt-5 text-center text-xs text-slate-400">
          {mode === 'login' ? (
            <>
              No account?{' '}
              <button className={link} onClick={() => switchMode('register')} data-testid="to-register">
                Register
              </button>
            </>
          ) : (
            <>
              Already registered?{' '}
              <button className={link} onClick={() => switchMode('login')} data-testid="to-login">
                Sign in
              </button>
            </>
          )}
        </p>
      </main>
    </div>
  );
}
