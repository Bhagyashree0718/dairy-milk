# Milk Ledger + Supabase

Project URL and publishable key are already set in `config.js`.

## Setup, once (about 10 minutes)
1. Supabase dashboard > SQL Editor: paste all of `schema.sql`, Run.
2. Authentication > Sign In / Providers: turn OFF "Allow new users to sign up".
3. Authentication > Users > Add user: your email and a strong password, "Auto Confirm User" ticked.
4. SQL Editor: open `make_first_admin.sql`, change the email, Run.
5. In this folder: `python -m http.server 8000 --bind 127.0.0.1` then open http://localhost:8000
   (Do not double-click index.html.)
6. Log in > Rate chart > Farmers > Milk entry.

To use it from phones, upload this folder to an HTTPS static host (Netlify, Vercel, Cloudflare Pages).

## Rules
- Never put an `sb_secret_...` key or database password in these files.
- Needs internet. With no connection nothing is saved: write it on paper, admin enters it later.
- Check what backups your Supabase plan includes. Export the tables regularly; do not assume.
- Change the project URL in BOTH `config.js` and the Content-Security-Policy line in `index.html`.

## Tested / not tested
Tested against a local PostgreSQL 16 with a stand-in for Supabase's login and API.
NOT tested against your live project. After setup, do one test entry, bill and payment.
