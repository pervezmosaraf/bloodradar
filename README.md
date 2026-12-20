# BloodRadar — Emergency Blood Response Network

> **Course:** CSE 3292 – Website Development  
> **Team:** Digital Pioneers (Individual Project)  
> **Institution:** Department of Computer Science & Engineering  

BloodRadar is a full-stack emergency blood donation response platform designed to connect patients with nearby eligible blood donors in Dhaka, Bangladesh, within minutes.

---

## 1. Core Technical Differentiators

1. **Cascading Geolocation Notification (3 km → 5 km → 10 km):**  
   Uses **PostGIS `ST_DWithin`** to identify donors in expanding concentric radius rings. Automated by PostgreSQL `pg_cron` background jobs without external cron dependencies.
2. **Emergency Deadline & Live Countdown:**  
   Calculated and enforced strictly by server-side `now()` timestamps to prevent expired request fulfillment.
3. **Atomic Response Locking (`SELECT ... FOR UPDATE`):**  
   Guarantees that when a donor accepts a single-donor request, the request locks atomically in one database transaction, preventing double-bookings.
4. **90-Day Donation Cooldown:**
   Automatically calculated upon donation confirmation, excluding donors from search and broadcasts during the configured interval. Donors can resume alerts after cooldown. Hospital screening is still required.

---

## Current release

[Public site](https://bloodradar-tau.vercel.app) · [Register as a donor](https://bloodradar-tau.vercel.app/become-a-donor) · [Project state](docs/CURRENT_PROJECT_STATE.md) · [Handover](HANDOVER.md)

Next.js 16, React 19, TypeScript, Zod 4, Tailwind, Leaflet, Supabase Auth, PostGIS and pg_cron. Exact versions are pinned in package-lock.json.

## Local setup

Use a current Node.js 22 or 24 installation and npm. For development use a separate configured Supabase project. Never seed or reset the hosted production project.

```sh
git clone https://github.com/pervezmosaraf/bloodradar.git
cd bloodradar
npm ci
cp .env.example .env.local
```

Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local. Use the HTTPS project origin without a trailing slash. No privileged key belongs in browser settings. Run `npm run dev` and open [localhost](http://localhost:3000).

## Verification

| Command | Scope |
| --- | --- |
| `npm run health:test` | Unit, authentication and release tests, ESLint and production build |
| `npm run health:database` | Read-only statistics RPC and anonymous permission checks using the configured public project |
| `npm run health:check` | Both checks above |
| `npm run test:database` | Disposable PostgreSQL 17 and PostGIS 3 cluster on Linux or WSL. Run as a non-root user with PostgreSQL binaries in /usr/lib/postgresql/17/bin. No hosted connection required. |
| `npm audit` | Dependency advisories at the time of execution |

The former health:repair alias had no repair script in this checkout. Production repair and cron activation remain separate guarded operations. See [schema notes](supabase/migrations/README.md). Deployment uses Vercel preflight and automatic builds from main. Historical course material is retained for context.
