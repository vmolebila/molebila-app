import { useAuth } from '../lib/auth';
import { displayName } from '../lib/user';
import { Dropdown } from './Dropdown';

/** Username trigger with an account dropdown (Sign out). Renders nothing when the server runs single-user. */
export default function AccountMenu({ className = '' }: { className?: string }) {
  const { status, user, logout } = useAuth();
  if (status !== 'authed' || !user) return null;
  const name = displayName(user) ?? 'Account';
  return (
    <div className={className} data-testid="account-menu">
      <Dropdown
        testId="account-dropdown"
        triggerTestId="account-btn"
        label={`Account: ${name}`}
        triggerClassName="flex h-7 max-w-[9rem] items-center gap-1 rounded border border-pm-border px-2 text-[12px] text-pm-mute hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pm-orange aria-expanded:bg-white/10 aria-expanded:text-white sm:max-w-[12rem]"
        trigger={
          <>
            <span className="truncate" title={name} data-testid="account-name">
              {name}
            </span>
            <svg viewBox="0 0 24 24" className="h-3 w-3 shrink-0" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
              <path d="M6 9l6 6 6-6" />
            </svg>
          </>
        }
        items={[{ id: 'logout-btn', label: 'Sign out', onSelect: () => void logout() }]}
      />
    </div>
  );
}
