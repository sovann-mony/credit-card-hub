// Supabase Edge Function: admin-users
// Admin-only user management (needs the service-role key, so the browser can't do it).
//
//   action "create" (default): create a login with an AUTO-GENERATED password.
//       Returns { ok, id, staff_id, email, password } so the admin can copy the
//       Staff ID + password and hand them to the new user.
//   action "reset": give an existing user a new AUTO-GENERATED password.
//       Returns { ok, staff_id, email, full_name, password }.
//
// The password is shown to the admin once (in the app pop-up) and is never stored
// anywhere except as Supabase's normal password hash. Users can change it later
// in My profile -> Change password. Both actions set profiles.must_change_password,
// so the app asks the user to create a new password the first time they sign in.
//
// Deploy:  supabase functions deploy admin-users --no-verify-jwt
// (we verify the caller's session token ourselves below)

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const str = (v: unknown, n = 200) => (typeof v === "string" ? v.trim().slice(0, n) : "");

// 10-character password, easy to read aloud/type: no 0/O, 1/l/I.
// Always contains upper case, lower case and digits.
function genPassword(len = 10): string {
  const U = "ABCDEFGHJKLMNPQRSTUVWXYZ", L = "abcdefghijkmnpqrstuvwxyz", D = "23456789";
  const ALL = U + L + D;
  const rnd = (n: number) => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
  const pick = (set: string) => set[rnd(set.length)];
  const chars = [pick(U), pick(L), pick(D)];
  while (chars.length < len) chars.push(pick(ALL));
  for (let i = chars.length - 1; i > 0; i--) { const j = rnd(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join("");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  // 1) who is calling? (real user session token, not the publishable key)
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u, error: ue } = await admin.auth.getUser(token);
  if (ue || !u?.user) return json({ error: "Please sign in." }, 401);

  // 2) must be an active admin
  const { data: me } = await admin.from("profiles").select("role,active").eq("id", u.user.id).single();
  if (!me || me.role !== "admin" || me.active === false) return json({ error: "Admins only." }, 403);

  let b: any;
  try { b = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  const action = b.action === "reset" ? "reset" : "create";

  // ---- reset an existing user's password ----
  if (action === "reset") {
    const id = str(b.user_id, 64);
    if (!id) return json({ error: "No user selected." }, 400);
    const { data: p } = await admin.from("profiles").select("full_name,staff_id,email").eq("id", id).maybeSingle();
    if (!p) return json({ error: "User not found." }, 404);
    const password = genPassword();
    const { error } = await admin.auth.admin.updateUserById(id, { password });
    if (error) return json({ error: "Could not reset the password: " + error.message }, 500);
    await admin.from("profiles").update({ must_change_password: true }).eq("id", id);
    return json({ ok: true, full_name: p.full_name, staff_id: p.staff_id, email: p.email, password });
  }

  // ---- create a new user ----
  const email = str(b.email, 200).toLowerCase();
  const full_name = str(b.full_name, 100);
  const staff_id = str(b.staff_id, 50);
  const role = b.role === "admin" ? "admin" : b.role === "visitor" ? "visitor" : "officer";
  if (!full_name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ error: "Enter a name and a valid email." }, 400);
  if (!staff_id) return json({ error: "Enter a Staff ID — the new user signs in with it." }, 400);

  // duplicates (the database also enforces these)
  const { data: dupS } = await admin.from("profiles").select("full_name").eq("staff_id", staff_id).limit(1);
  if (dupS && dupS.length) return json({ error: "Staff ID " + staff_id + " is already used by " + (dupS[0].full_name || "another user") + "." }, 409);
  const { data: dupE } = await admin.from("profiles").select("full_name").ilike("email", email.replace(/[%_\\]/g, (c) => "\\" + c)).limit(1);
  if (dupE && dupE.length) return json({ error: "That email already has a login." }, 409);

  // 3) create the auth user; the handle_new_user trigger creates the profile row
  const password = genPassword();
  const { data: created, error } = await admin.auth.admin.createUser({
    email, password, email_confirm: true,
    user_metadata: { full_name, staff_id },
  });
  if (error || !created?.user) {
    return json({ error: /already|registered/i.test(error?.message || "") ? "That email already has a login." : "Could not create the user: " + (error?.message || "unknown error") }, 400);
  }
  const { error: pe } = await admin.from("profiles").update({ role, full_name, staff_id, must_change_password: true }).eq("id", created.user.id);
  if (pe) return json({ error: "User created, but setting the role failed: " + pe.message }, 500);
  return json({ ok: true, id: created.user.id, full_name, staff_id, email, password });
});
