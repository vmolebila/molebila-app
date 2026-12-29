import { useState, type FormEvent, type ReactNode } from 'react';
import { ThemeToggle } from '../components/shell/AppShell';
import { useAuth } from '../lib/auth';

type Mode = 'login' | 'register';
const inputCls = 'w-full rounded-[10px] border border-outline-variant bg-surface-lowest px-3 py-2 text-sm text-on-surface placeholder:text-outline focus:border-accent focus:outline-none focus:ring-1 focus:ring-accent';
const primary = 'w-full rounded-[10px] bg-primary-container px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface';
const link = 'text-neon-cyan underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-neon-cyan';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-left text-xs font-medium text-on-surface">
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
    <div className="relative flex min-h-screen items-center justify-center bg-surface px-4 font-sans text-on-surface" data-testid="auth-page">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>
      <main className="w-full max-w-sm rounded-[10px] border border-outline-variant bg-surface-lowest p-6">
        <h1 className="mb-1 text-center font-display text-[28px] font-semibold leading-9">molebila</h1>
        <p className="mb-5 text-center text-xs text-on-surface-variant">{mode === 'login' ? 'Sign in with a one-time code' : 'Create your account'}</p>

        {error && (
          <p role="alert" data-testid="auth-error" className="mb-3 rounded border border-error/40 bg-error/10 px-3 py-2 text-xs text-error">
            {error}
          </p>
        )}
        {info && !error && (
          <p role="status" data-testid="auth-info" className="mb-3 rounded border border-accent/30 bg-accent/5 px-3 py-2 text-xs text-on-surface">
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

        <p className="mt-5 text-center text-xs text-on-surface-variant">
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
