# Credit Card Hub

Internal tool for the credit-card delivery process: delivery/other teams submit
card-delivery records (no account needed), and admins manage everything from a
sign-in. Replaces the old Excel dashboard. Built as a single static web page
(`index.html`) backed by Supabase, hostable on GitHub Pages and/or as a Telegram
mini app.

It solves two problems with the old MSF process:
1. **Wrong cardholder name** — the name is *picked* from the uploaded card list,
   never typed, and the match is enforced in the database (a submission with no
   matching card record is rejected).
2. **Duplicate submissions** — one submission per card record, enforced by a
   unique index.

---

## Files
| File | What it is |
|------|------------|
| `index.html` | The whole app (HTML + CSS + JS, one file). Runs in **demo mode** until you add Supabase keys. |
| `supabase_schema.sql` | Database tables, security rules, triggers. Paste into Supabase SQL Editor once. |
| `supabase_lockdown.sql` | Security patch: removes public read/insert, blocks self-promotion to admin. Run after the Edge Function is deployed. |
| `supabase/functions/tg/index.ts` | Edge Function that verifies Telegram `initData` and performs the public card search / submit. |
| `supabase/functions/admin-users/index.ts` | Edge Function behind Settings → Add user (admin-only; creates the login + role). |
| `README.md` | This guide. |

---

## Deploy — Part A: Supabase (the backend)

1. Go to **supabase.com** → sign in → **New project**. Pick a name, a strong
   database password, and a region close to Cambodia (e.g. Singapore). Wait ~2 min.
2. Open **SQL Editor → New query**, paste all of `supabase_schema.sql`, click **Run**.
   You should see "Success". This creates every table, rule and the sample test data.
3. Create your admin login: **Authentication → Users → Add user** → enter your
   email + a password → **Create user**.
4. Make that user an admin: **SQL Editor → New query** →
   ```sql
   update public.profiles set role = 'admin' where email = 'YOUR_EMAIL_HERE';
   ```
   Run it.
5. Get your keys: **Project Settings → API**. Copy the **Project URL** and the
   **anon / public** key.

## Deploy — Part B: wire the app

In `index.html`, near the top (the `CONFIG` block), replace:
```js
const SUPABASE_URL      = "YOUR_SUPABASE_URL";      // ← paste Project URL
const SUPABASE_ANON_KEY = "YOUR_SUPABASE_ANON_KEY"; // ← paste anon/public key
```
That's the only change needed — the app switches itself from demo mode to the live
backend as soon as real keys are present. (Branch / Unit / Card-status dropdowns
then come from the database, editable in **Settings**.)

## Deploy — Part C: GitHub Pages (hosting)

1. On **github.com**, create a new repository (e.g. `credit-card-hub`), Public or
   Private (Pages works on both for most plans).
2. Upload `index.html` (the version with your keys) to the repo — drag-and-drop in
   the GitHub web UI is fine.
3. **Settings → Pages → Build and deployment → Source: Deploy from a branch →**
   branch `main`, folder `/ (root)` → **Save**.
4. Wait ~1 min. Your site is live at
   `https://<your-username>.github.io/<repo-name>/`.

## Optional — Part D: Telegram mini app
Create a bot with **@BotFather**, then set its Web App URL to your GitHub Pages
link. The app already loads the Telegram WebApp SDK and expands to fill the mini
app when opened inside Telegram.

---

## Deploy — Part E: Telegram gate (required before real data)

The public submit form has no login, and the Supabase anon key is public. So the
form must **not** talk to the database directly. Instead it calls the `tg` Edge
Function, which checks Telegram's signature and then does the work server-side.

1. Install the Supabase CLI and link the project: `supabase link --project-ref <ref>`
2. Set secrets:
   ```
   supabase secrets set BOT_TOKEN=<token from @BotFather>
   supabase secrets set TG_ALLOWED_CHAT_ID=<group chat id>   # optional: members only
   ```
3. Deploy (no JWT check — the Telegram signature is the authentication):
   ```
   supabase functions deploy tg --no-verify-jwt
   ```
4. Test the form from inside Telegram (search + one submit).
5. **Then** run `supabase_lockdown.sql` in the SQL Editor. This drops the
   `anon_read_mcd` / `anon_insert_sub` policies (until you do, anyone can read the
   full cardholder list), adds `tg_user_id` / `tg_username` to submissions, and stops
   users promoting themselves to admin.

6. Deploy the admin helper too: `supabase functions deploy admin-users --no-verify-jwt`.
   It powers **Settings → Add user** (creates the login; the new user sets a
   password via "Forgot password?").

Outside Telegram the public form shows "Open in Telegram"; admins use
**Admin sign in** and talk to Supabase directly under row-level security.

Keep the rule that submissions store **only `card_last4`, never the full
card number, CVV or PIN**.

---

## Submission validation rules
Enforced on the form, in the `tg` Edge Function, and in the database trigger
(`enforce_submission`), so they can't be bypassed from the UI or the API:
- **Branch Code** and **Staff ID** must be numbers (digits only). Keep the
  `ref_branch` list numeric (e.g. `100`, `101`, `102`).
- **Delivery Date** must be the same as or later than the card's **create date**
  (creating in TWCMS).
- **Remark** is required whenever **Credit Card Status** is anything other than
  **Delivered**.

---

## Data model (quick reference)
- **merchant_card_detail** — the uploaded card list (source of truth): customer /
  cardholder name, address, create date (TWCMS), reason for reissue. Blank reason =
  a **new** card (only one allowed per customer); filled reason = a **reissue**
  (unlimited). The same cardholder name may appear many times legitimately.
- **submissions** — the delivery form; `status = SUBMITTED` on submit (no approval
  step). One per card record.
- **profiles** — users, role (`officer` / `admin`) and `active` flag. A deactivated
  user loses all access immediately (enforced in the database).
- **ref_branch / ref_unit / ref_card_status** — the editable dropdown lists, managed
  by admins in **Settings**.
