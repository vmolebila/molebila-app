import { ShellTitle } from '../components/shell/ShellContext';
import { btnGhost } from '../components/ui';
import { download } from '../lib/api';
import { useAuth } from '../lib/auth';
const initials = (name: string) =>
  name
    .split(/[\s@._-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('') || '?';
/** Account Settings: who you are signed in as, your data download and sign out. */
export default function Account() {
  const { user, logout } = useAuth();
  if (!user) {
    return (
      <div className="p-6">
        <ShellTitle title="Account settings" />
        <p className="text-on-surface-variant">There is no account in single-user mode.</p>
      </div>
    );
  }
  const rows: [string, string][] = [
    ['Name', user.name],
    ['Email', user.email],
    ['Phone', user.phoneNo],
    ['Expertise', user.expertise],
  ];
  return (
    <div className="mx-auto max-w-3xl space-y-5 p-6" data-testid="account-page">
      <ShellTitle title="Account settings" />
      <div>
        <h2 className="font-display text-[28px] font-semibold leading-9">Account settings</h2>
        <p className="text-[14px] text-on-surface-variant">The account you are signed in with.</p>
      </div>
      <section aria-label="Profile" className="rounded-[10px] border border-outline-variant bg-surface-lowest p-6">
        <div className="mb-5 flex items-center gap-4">
          <span aria-hidden="true" className="flex h-14 w-14 items-center justify-center rounded-full bg-secondary-container text-[18px] font-medium text-on-secondary-container">
            {initials(user.name)}
          </span>
          <div className="min-w-0">
            <p className="truncate font-display text-[18px] font-semibold">{user.name}</p>
            <p className="truncate text-[13px] text-on-surface-variant">{user.email}</p>
          </div>
        </div>
        <dl className="divide-y divide-outline-variant text-[14px]">
          {rows.map(([k, v]) => (
            <div key={k} className="flex gap-4 py-3">
              <dt className="w-28 shrink-0 text-on-surface-variant">{k}</dt>
              <dd className="min-w-0 flex-1 break-words">{v || '-'}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section aria-label="Your data" className="rounded-[10px] border border-outline-variant bg-surface-lowest p-6">
        <h3 className="font-display text-[16px] font-semibold">Your data</h3>
        <p className="mb-4 mt-1 text-[13px] text-on-surface-variant">Download your profile, preferences, collections and environments as one .zip file.</p>
        <button type="button" className={btnGhost} data-testid="account-export" onClick={() => download('/api/account/export')}>
          Download my data
        </button>
      </section>
      <section aria-label="Session" className="rounded-[10px] border border-outline-variant bg-surface-lowest p-6">
        <h3 className="font-display text-[16px] font-semibold">Session</h3>
        <p className="mb-4 mt-1 text-[13px] text-on-surface-variant">Signing out ends this browser session.</p>
        <button type="button" className={btnGhost} onClick={() => void logout()}>
          Sign Out
        </button>
      </section>
    </div>
  );
}
