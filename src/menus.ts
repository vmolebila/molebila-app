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
  {
    id: 'lite-dba',
    title: 'Lite DBA',
    description: 'Database Admin dashboard ringan ala DBeaver: koneksi, SQL editor, results grid, DBA monitor & import DBeaver.',
    icon: [
      'M12 3c4.97 0 9 1.34 9 3s-4.03 3-9 3-9-1.34-9-3 4.03-3 9-3z',
      'M3 6v12c0 1.66 4.03 3 9 3s9-1.34 9-3V6',
      'M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3',
    ],
    route: '/lite-dba',
    page: () => import('./pages/LiteDba'),
  },
  {
    id: 'task',
    title: 'Task',
    description: 'To-do pribadi dengan list dan kanban, filter & pencarian, pengingat, serta ekspor CSV.',
    icon: ['M9 11l3 3 8-8', 'M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h9'],
    route: '/task',
    page: () => import('./pages/Task'),
  },
  {
    id: 'server-monitoring',
    title: 'Server Monitoring',
    description: 'Monitoring log OpenSearch: dashboard tren error 7 hari per cluster, plus Discover untuk menelusuri log, filter, dan kolom.',
    icon: ['M3 3v18h18', 'M7 15l4-4 3 3 5-6'],
    route: '/server-monitoring',
    page: () => import('./pages/ServerMonitoring'),
  },
];
