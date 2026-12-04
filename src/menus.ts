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
  {
    id: 'secret-manager',
    title: 'Secret Manager',
    description: 'Kelola secret, environment, folder, versioning & rollback, serta audit log ala Infisical.',
    icon: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'M9 12l2 2 4-4'],
    route: '/secret-manager',
    page: () => import('./pages/SecretManager'),
  },
  {
    id: 'code-review',
    title: 'Code Review',
    description: 'Review perubahan kode antar branch Git dengan AI (9router / OpenAI-compatible) & diff explorer.',
    icon: ['M18 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M6 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M6 12v6a3 3 0 0 0 3 3h6', 'M18 12v9'],
    route: '/code-review',
    page: () => import('./pages/CodeReview'),
  },
];
