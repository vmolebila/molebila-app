export type DayPart = 'pagi' | 'siang' | 'sore' | 'malam';

/** 04-10 pagi, 11-14 siang, 15-17 sore, otherwise malam. */
export function dayPart(hour: number): DayPart {
  if (hour >= 4 && hour <= 10) return 'pagi';
  if (hour >= 11 && hour <= 14) return 'siang';
  if (hour >= 15 && hour <= 17) return 'sore';
  return 'malam';
}

/** "Selamat pagi, Nurvadli." With no name (e.g. single-user mode) the neutral form is "Selamat pagi." */
export const greetingText = (date: Date, name: string | null): string => {
  const who = name?.trim();
  return `Selamat ${dayPart(date.getHours())}${who ? `, ${who}` : ''}.`;
};

export const SUBLINES = [
  'Sistem siap. Mari bangun sesuatu yang keren hari ini.',
  'Semua modul online dan menunggu perintahmu.',
  'Semoga harimu semulus API yang kamu uji.',
  'Pusat kendali sudah menyala. Silakan pilih menu.',
  'Selamat datang kembali. Mari kita mulai bereksperimen.',
  'Koneksi stabil, ide mengalir. Ayo mulai.',
];

export const pickSubline = (rand: () => number = Math.random): string =>
  SUBLINES[Math.min(SUBLINES.length - 1, Math.floor(rand() * SUBLINES.length))];
