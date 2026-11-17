import type { ComponentType } from 'react';

export interface MenuItem {
  id: string;
  title: string;
  description: string;
  /** SVG path data(s) drawn in a 24x24 stroke icon. */
  icon: string[];
  route: string;
  /** Lazy page loader. The router is generated from this registry. */
  page: () => Promise<{ default: ComponentType }>;
}

/**
 * Single source of truth for the landing menu AND the router.
 * Adding a feature = add one entry here (and create its page component).
 */
export const menus: MenuItem[] = [
  {
    id: 'test-api',
    title: 'TEST API',
    description: 'Playground ala Postman: kirim request, kelola koleksi, dan cek CORS sebuah API.',
    icon: ['M4 17l6-6-6-6', 'M12 19h8'],
    route: '/test-api',
    page: () => import('./pages/TestApi'),
  },
];
