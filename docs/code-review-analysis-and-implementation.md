# Analisa & Implementasi Fitur Code Review di Molebila

## 1. Hasil Analisa Kebutuhan & Arsitektur

### A. Pola Dashboard & Integrasi `molebila`
- **Menu Registry ([`src/menus.ts`](../src/menus.ts))**: Menjadi *single source of truth* untuk kartu menu di Landing Page (`/`) sekaligus lazy route di `src/App.tsx`.
- **Style Dashboard**: Konsisten dengan dashboard `Secret Manager` (`bg-pm-bg`, `bg-pm-panel`, `border-pm-border`, `pm-orange`, `neon-cyan`, `neon-violet`, serta sidebar navigasi di sisi kiri dan `AccountMenu` di header).
- **Dual-Mode Server**: Backend `molebila` mendukung single-user (`AUTH_MODE=off` di `server/app.ts`) dan multi-user (`AUTH_MODE=multi` di `server/userScope.ts`), sehingga API dan penyimpanan pengaturan Code Review dipasang di keduanya.

### B. Integrasi Git & AI Provider (9router / OpenAI-Compatible)
- **Git Compare**: Menggunakan `execFile('git', ...)` tanpa shell interpolation untuk keamanan, mendeteksi branch aktif (`git rev-parse --abbrev-ref HEAD`), daftar branch lokal/remote (`git for-each-ref`), dan diff PR-style (`destination...source` dengan fallback `destination..source`).
- **9router / OpenAI-Compatible**:
  - Endpoint standar: `GET <baseUrl>/models` (mengambil daftar model maupun *combo* yang tersedia di 9router) dan `POST <baseUrl>/chat/completions` dengan `Authorization: Bearer <apiKey>`.
  - `baseUrl` dinormalisasi otomatis apabila user memasukkan URL lengkap `/chat/completions` atau `/models`.
  - `apiKey` disimpan terenkripsi **AES-256-GCM** di server dan hanya dikirim dalam bentuk termasking (`hasApiKey`, `apiKeyMasked`) ke client.

---

## 2. Detail Implementasi

### A. Shared Module ([`shared/codeReview.ts`](../shared/codeReview.ts))
- Definisi tipe `CodeReviewSettings`, `RepoEntry`, `FileChange`, `DiffCompareResult`, dan `CodeReviewResult`.
- `normalizeOpenAIBaseUrl()`: Membersihkan trailing slash maupun suffix `/chat/completions` & `/models`.
- `parseUnifiedDiff()`: Mem-parsing output `git diff --numstat` dan `git diff --patch --no-color` menjadi daftar perubahan per file (`status`: `A`/`M`/`D`/`R`, `additions`, `deletions`, `patch`).

### B. Backend API ([`server/codeReview.ts`](../server/codeReview.ts))
- **`CodeReviewStore`**: Menyimpan `settings.json` secara atomik dengan enkripsi AES-256-GCM untuk `apiKey` (default `reposRoot` mengarah ke parent folder workspace saat ini, default `baseUrl` `http://localhost:20128/v1`).
- **Endpoints (`/api/code-review`)**:
  - `GET /settings` & `PUT /settings`: Baca/simpan `reposRoot`, `baseUrl`, `apiKey`, `model`, `systemPrompt`.
  - `GET /repos`: Memindai folder Git repository di `reposRoot` beserta branch aktif masing-masing.
  - `GET /branches?repo=...`: Mengambil `currentBranch` dan daftar semua branch.
  - `GET /compare?repo=...&source=...&destination=...`: Menghasilkan diff terstruktur per file.
  - `POST /models`: Mengambil daftar model/combo dari `<baseUrl>/models`.
  - `POST /review`: Menjalankan AI code review terhadap diff dan mengembalikan hasil review + diff.
- Terpasang di [`server/app.ts`](../server/app.ts), [`server/userScope.ts`](../server/userScope.ts), [`server/storage/types.ts`](../server/storage/types.ts), dan [`server/storage/localProvider.ts`](../server/storage/localProvider.ts).

### C. Frontend Dashboard ([`src/pages/CodeReview.tsx`](../src/pages/CodeReview.tsx) & [`src/lib/codeReviewApi.ts`](../src/lib/codeReviewApi.ts))
- **Sidebar Navigasi**:
  - **Code Review**: Halaman utama yang fokus ke proses review.
  - **Settings / Pengaturan**: Mengatur **Default Path Repositories** (`reposRoot`), **Provider Base URL** (misalnya 9router), **API Key**, **Model / Combo** (dilengkapi tombol **Fetch Models / Combos** untuk memilih langsung dari daftar yang tersedia), dan **System Prompt**.
- **Halaman Utama Code Review**:
  - Pilih **Repository Folder** (otomatis dimuat dari `reposRoot`, atau bisa beralih ke custom path).
  - Pilih **Source Branch** (otomatis mendeteksi branch yang sedang aktif di repository).
  - Pilih **Destination Branch** (default cerdas ke `main`/`master`/`develop` bila tersedia).
  - Tombol **Review** aktif hanya ketika repository, source branch, dan destination branch sudah terisi.
  - Tombol **File Changes** menampilkan perubahan file sesuai `git diff` dengan badge status (`A`, `M`, `D`, `R`), statistik `+additions / -deletions`, pencarian file, dan diff viewer berwarna.
  - **Split View Fleksibel**: Ketika **AI Review Result** dan **File Changes** aktif bersamaan, tampilan otomatis terbagi dua (*split view* berdampingan di desktop) agar user dapat membaca hasil review sambil memeriksa diff file secara langsung.

---

## 3. Hasil Verifikasi
Pengujian unit & integrasi ditambahkan pada [`tests/codeReview.test.ts`](../tests/codeReview.test.ts) dan [`tests/lib.test.ts`](../tests/lib.test.ts):
- `npm test`: **21 file test lulus** (termasuk `tests/codeReview.test.ts` yang menguji normalisasi URL, parsing unified diff, enkripsi API key di disk, deteksi repository & current branch, serta compare antar branch pada repository Git nyata).
- `npm run typecheck`: **Lulus** (`tsconfig.json` & `tsconfig.server.json`).
- `npm run build`: **Lulus** (`dist/` & `dist-server/`).
