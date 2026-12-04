# Analisa Infisical & Implementasi Secret Manager di Molebila

## 1. Hasil Analisa Repository `Infisical/infisical`

**Infisical** (`https://github.com/Infisical/infisical`) adalah platform *open-source* untuk manajemen secret, sertifikat, dan konfigurasi aplikasi secara terpusat. Berdasarkan analisa terhadap arsitektur dan konsep intinya, berikut adalah pilar utama Infisical yang diadaptasi ke dalam `molebila`:

### A. Model Hierarki Data
1. **Projects**: Batas isolasi utama per aplikasi/layanan (misalnya `billing-api`, `orders-service`). Setiap project memiliki environments, folders, secrets, dan audit logs masing-masing.
2. **Environments**: Pemisahan konfigurasi berdasarkan siklus deployment, standar bawaan meliputi `dev` (Development), `staging` (Staging), dan `prod` (Production), serta mendukung environment kustom.
3. **Folders (Path-Based Storage)**: Struktur folder bertingkat di dalam setiap environment (misalnya `/`, `/database`, `/services/billing`) untuk mengelompokkan secret pada arsitektur monorepo atau microservices.
4. **Secrets & References**: Pasangan key-value yang mendukung:
   - Masking/reveal nilai secret di UI.
   - **Tags** (label kategorisasi seperti `#database`, `#auth`) dan **Comments**.
   - **Secret References** (`${OTHER_KEY}` atau `${env.OTHER_KEY}`) untuk mereferensikan secret lain secara dinamis.
5. **Versioning & Rollback (PITR)**: Setiap perubahan nilai secret tercatat sebagai versi baru (`v1`, `v2`, dst.) beserta histori lengkap sehingga admin dapat melakukan *1-click rollback* ke versi sebelumnya.
6. **Cross-Environment Comparison**: Matriks perbandingan antar environment (`dev` vs `staging` vs `prod`) untuk mendeteksi key yang belum tersedia di environment tertentu.
7. **Audit Logs**: Jejak aktivitas lengkap (`secret.create`, `secret.update`, `secret.delete`, `secret.rollback`, `secret.import`, `secret.export`, `folder.create`, `env.create`, dll.) tanpa pernah menyimpan nilai plaintext secret.
8. **Application-Layer Encryption at Rest**: Nilai secret dienkripsi di lapisan aplikasi sebelum disimpan ke penyimpanan persisten (ciphertext di disk, didekripsi saat dibaca oleh server).

---

## 2. Arsitektur Implementasi di `molebila`

Implementasi mengikuti konvensi `molebila`: logika bersama di `shared/`, backend Express 5 di `server/` (mendukung mode single-user `AUTH_MODE=off` maupun multi-user `AUTH_MODE=multi`), dan frontend React 19 + Tailwind CSS di `src/`.

### A. Shared Logic ([`shared/secrets.ts`](../shared/secrets.ts))
- Tipe data utama: `SecretProject`, `SecretProjectSummary`, `SecretEnvironment`, `SecretFolder`, `SecretItem`, `SecretVersion`, `SecretAuditLog`.
- `parseDotEnv()` & `formatDotEnv()`: Parser dan formatter file `.env` (mendukung komentar `#`, prefix `export `, single/double quotes, dan escape newline).
- `resolveSecretValue()`: Resolver referensi `${KEY}` dan `${env.KEY}` dengan proteksi siklus (*cycle detection*).
- `normalizeFolderPath()` & `slugifyEnv()`.

### B. Backend API & Enkripsi ([`server/secrets.ts`](../server/secrets.ts))
- **`SecretStore`**:
  - Enkripsi **AES-256-GCM** untuk seluruh nilai secret dan histori versinya sebelum ditulis secara atomik (`atomicWriteJson`) ke file JSON.
  - Kunci enkripsi diambil dari `process.env.SECRET_MANAGER_KEY` atau otomatis dibuat ke file `.master.key` (permission `0600`) di folder `secrets/`.
  - Terintegrasi di kedua mode server:
    - Single-user ([`server/app.ts`](../server/app.ts)): menyimpan data di `<dataRoot>/secrets/`.
    - Multi-user ([`server/userScope.ts`](../server/userScope.ts)): terisolasi per user via `storage.workDir(userId, 'secrets')` (diperbarui pada [`server/storage/types.ts`](../server/storage/types.ts) dan [`server/storage/localProvider.ts`](../server/storage/localProvider.ts)).
- **`secretsRouter`**:
  - `GET /api/secrets/projects` & `POST /api/secrets/projects`
  - `GET /api/secrets/projects/:id`, `PATCH /api/secrets/projects/:id`, `DELETE /api/secrets/projects/:id`
  - `POST /api/secrets/projects/:id/environments` & `DELETE /api/secrets/projects/:id/environments/:slug`
  - `POST /api/secrets/projects/:id/folders` & `DELETE /api/secrets/projects/:id/folders/:folderId`
  - `POST /api/secrets/projects/:id/secrets`, `PATCH /api/secrets/projects/:id/secrets/:secretId`, `DELETE /api/secrets/projects/:id/secrets/:secretId`
  - `POST /api/secrets/projects/:id/secrets/:secretId/rollback`
  - `POST /api/secrets/projects/:id/import` & `POST /api/secrets/projects/:id/export-log`

### C. Frontend Menu & Dashboard
- **Menu Landing Page ([`src/menus.ts`](../src/menus.ts))**: Menambahkan entry `Secret Manager` dengan route `/secret-manager` (otomatis terdaftar di React Router via `src/App.tsx`).
- **API Client ([`src/lib/secretsApi.ts`](../src/lib/secretsApi.ts))**: Wrapper typed `fetch` untuk seluruh endpoint `/api/secrets`.
- **Dashboard ([`src/pages/SecretManager.tsx`](../src/pages/SecretManager.tsx))**:
  - Sidebar daftar Project (Create, Rename, Delete).
  - Tab Environment (`dev`, `staging`, `prod`, + custom environment).
  - Navigasi Folder bertingkat (breadcrumb + create/delete folder).
  - Tabel Secrets ala Infisical: mask/reveal per baris maupun global, copy value (sudah teresolusi), tag filter, pencarian, inline preview `${ref}`.
  - Modal **Version History & Rollback** untuk melihat versi terdahulu dan mengembalikan nilai dengan 1 klik.
  - Modal **Import `.env`** dan tombol **Export `.env`** (mengunduh file `.env` + mencatat audit log).
  - Tab **Compare Environments** untuk membandingkan ketersediaan secret antar environment dan menambah key yang hilang.
  - Tab **Audit Logs** dengan filter pencarian.

---

## 3. Verifikasi & Pengujian

Pengujian otomatis ditambahkan pada [`tests/secrets.test.ts`](../tests/secrets.test.ts) dan [`tests/lib.test.ts`](../tests/lib.test.ts) diperbarui untuk registry menu.

Hasil eksekusi setelah perubahan terakhir:
- `npm test`: **20 file test lulus (356/356 test passed)**, termasuk 4 test baru di `tests/secrets.test.ts` yang memverifikasi parser `.env`, resolusi referensi & deteksi siklus, enkripsi AES-256-GCM di disk (plaintext tidak tersimpan di file JSON), versioning, rollback, bulk import, dan audit log.
- `npm run typecheck`: **Lulus** (`tsc -p tsconfig.json --noEmit` & `tsc -p tsconfig.server.json --noEmit`).
- `npm run build`: **Lulus** (Vite client bundle + server TypeScript build).
