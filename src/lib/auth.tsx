import { LS_KEY } from './autosave';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

export interface AccountUser {
  name: string;
  email: string;
  phoneNo: string;
  expertise: string;
}
/** `off` = the server runs single-user (AUTH_MODE=off): no login UI. */
export type AuthStatus = 'loading' | 'off' | 'anon' | 'authed';

export interface RegisterInput {
  name: string;
  email: string;
  phoneNo: string;
  expertise: string;
}
interface AuthApi {
  status: AuthStatus;
  user: AccountUser | null;
  register(input: RegisterInput): Promise<string>;
  requestCode(email: string): Promise<string>;
  verify(email: string, code: string): Promise<void>;
  logout(): Promise<void>;
}

const Ctx = createContext<AuthApi | null>(null);

async function post(url: string, body?: unknown): Promise<any> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* 204 */
  }
  if (!res.ok) throw new Error(res.status === 429 ? 'Too many attempts. Please wait a moment and try again.' : data?.error || `Request failed (${res.status})`);
  return data;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>('loading');
  const [user, setUser] = useState<AccountUser | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me');
      if (res.ok) {
        const d = await res.json();
        // The workspace mirror in localStorage is per browser, not per account: drop it when another account signs in.
        const marker = localStorage.getItem('molebila.auth.account');
        if (marker && marker !== d.user.createdAt) {
          localStorage.removeItem(LS_KEY);
          localStorage.removeItem(`${LS_KEY}.bak`);
        }
        localStorage.setItem('molebila.auth.account', d.user.createdAt);
        setUser(d.user);
        setStatus('authed');
      } else if (res.status === 401) {
        setUser(null);
        setStatus('anon');
      } else {
        setStatus('off'); // single-user server: the route does not exist
      }
    } catch {
      setStatus('off');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // A 401 from any API call (expired or revoked session) sends the user back to the sign-in form.
  useEffect(() => {
    if (status !== 'authed') return;
    const orig = window.fetch;
    window.fetch = async (...args) => {
      const res = await orig(...args);
      const url = typeof args[0] === 'string' ? args[0] : args[0] instanceof Request ? args[0].url : String(args[0]);
      if (res.status === 401 && url.includes('/api/') && !url.includes('/api/auth/')) {
        setUser(null);
        setStatus('anon');
      }
      return res;
    };
    return () => {
      window.fetch = orig;
    };
  }, [status]);

  const api = useMemo<AuthApi>(
    () => ({
      status,
      user,
      register: async (input) => (await post('/api/auth/register', input)).message as string,
      requestCode: async (email) => (await post('/api/auth/login/request', { email })).message as string,
      verify: async (email, code) => {
        await post('/api/auth/login/verify', { email, code });
        await load();
      },
      logout: async () => {
        await post('/api/auth/logout').catch(() => {});
        localStorage.removeItem(LS_KEY); // the local mirror belongs to the signed-out user
        localStorage.removeItem(`${LS_KEY}.bak`);
        setUser(null);
        setStatus('anon');
      },
    }),
    [status, user, load],
  );
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthApi {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth must be used inside <AuthProvider>.');
  return c;
}
