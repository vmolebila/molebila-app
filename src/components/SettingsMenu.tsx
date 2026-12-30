import { useAuth } from '../lib/auth';
import { download } from '../lib/api';
import { Dropdown, type DropdownItem } from './Dropdown';

/**
 * Gear button of the TEST API header. Opens a menu with the existing Workspace settings dialog
 * and, when signed in, "Download my data" (same export as before: GET /api/account/export).
 */
export default function SettingsMenu({ onOpenSettings }: { onOpenSettings: () => void }) {
  const { status } = useAuth();
  const items: DropdownItem[] = [{ id: 'settings-open', label: 'Workspace settings…', onSelect: onOpenSettings }];
  if (status === 'authed') items.push({ id: 'account-export', label: 'Download my data', onSelect: () => download('/api/account/export') });
  return (
    <Dropdown
      testId="settings-menu"
      triggerTestId="settings-btn"
      label="Settings"
      triggerClassName="flex h-7 w-8 items-center justify-center rounded border border-pm-border text-pm-mute hover:bg-surface-high hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pm-orange aria-expanded:bg-surface-high aria-expanded:text-on-surface"
      trigger={
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
        </svg>
      }
      items={items}
    />
  );
}
