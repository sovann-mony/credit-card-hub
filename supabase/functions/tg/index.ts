// Supabase Edge Function: tg
// Gate for the public (no-account) submit flow. The mini app sends the Telegram
// `initData` string; we verify its signature with the bot token, then perform the
// card search / submission with the service-role key. The browser never gets
// direct anon access to merchant_card_detail or submissions.
//
// Secrets (supabase secrets set ...):
//   BOT_TOKEN             required  - token from @BotFather
//   TG_ALLOWED_CHAT_ID    optional  - if set, caller must be a member of this group/chat
//                                     (delivery team group: -1003334177043; the bot must be in it)
//   TG_MAX_AGE_SECONDS    optional  - max age of initData (default 86400)
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided automatically.
//
// Deploy:  supabase functions deploy tg --no-verify-jwt
// (--no-verify-jwt because the app sends the publishable key, which is not a JWT;
//  authentication here is the Telegram signature, not the Supabase JWT.)

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const enc = new TextEncoder();
async function hmac(key: ArrayBuffer | Uint8Array, msg: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(msg));
}
const toHex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// Verify Telegram WebApp initData. Returns the Telegram user or null.
async function verifyInitData(initData: string, botToken: string, maxAge: number) {
  if (!initData) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const secret = await hmac(enc.encode("WebAppData"), botToken);
  const entries = [...params.entries()];
  const calcFor = async (es: [string, string][]) =>
    toHex(await hmac(secret, es.map(([k, v]) => `${k}=${v}`).sort().join("\n")));
  // Validate with all fields; if that fails, retry without the newer `signature` field.
  let ok = safeEqual(await calcFor(entries), hash);
  if (!ok) ok = safeEqual(await calcFor(entries.filter(([k]) => k !== "signature")), hash);
  if (!ok) return null;
  const authDate = Number(params.get("auth_date") || 0);
  if (!authDate || Date.now() / 1000 - authDate > maxAge) return null;
  try {
    const user = JSON.parse(params.get("user") || "null");
    return user && user.id ? user : null;
  } catch {
    return null;
  }
}

async function isChatMember(botToken: string, chatId: string, userId: number) {
  const r = await fetch(`https://api.telegram.org/bot${botToken}/getChatMember`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, user_id: userId }),
  });
  const j = await r.json().catch(() => null);
  const st = j?.result?.status;
  const ok = !!j?.ok && (["creator", "administrator", "member"].includes(st) || (st === "restricted" && j?.result?.is_member !== false));
  // log why someone was refused (no secrets: only the Telegram answer)
  if (!ok) console.log("member check refused", JSON.stringify({ user_id: userId, chat_id: chatId, ok: j?.ok, status: st, error: j?.description }));
  return ok;
}

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const botToken = Deno.env.get("BOT_TOKEN");
  if (!botToken) return json({ error: "Server is not configured (BOT_TOKEN missing)." }, 500);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Bad request." }, 400); }

  const maxAge = Number(Deno.env.get("TG_MAX_AGE_SECONDS") || 86400);
  const user = await verifyInitData(str(body.initData, 4096), botToken, maxAge);
  if (!user) return json({ error: "Please open this form from the Telegram bot." }, 401);

  const chatId = Deno.env.get("TG_ALLOWED_CHAT_ID");
  if (chatId && !(await isChatMember(botToken, chatId, user.id))) {
    return json({ error: "You are not authorised to use this form.", code: "not_member" }, 403);
  }

  // ---- access check when the mini app opens ----
  if (body.action === "check") return json({ ok: true });


  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  // ---- Staff ID -> name / branch / unit (Settings -> Staff Information), for auto-fill ----
  if (body.action === "staff") {
    const id = str(body.staff_id, 20);
    if (!/^\d+$/.test(id)) return json({ data: null });
    const { data } = await db.from("staff_info").select("staff_id,full_name,branch_code,unit")
      .eq("staff_id", id).eq("active", true).maybeSingle();
    return json({ data: data || null });
  }

  // ---- search the uploaded card list (names picked, never typed) ----
  if (body.action === "search") {
    const q = str(body.q, 80).replace(/[%_\\]/g, (c) => "\\" + c);
    if (q.length < 2) return json({ data: [] });
    // Search by customer name, or by contact digits (3+ digits typed).
    // Addresses are never read or sent; the contact is masked here on the server
    // so the phone only ever receives the last 3 digits.
    const digits = q.replace(/\D/g, "");
    const byPhone = /^[\d\s\-+]+$/.test(q) && digits.length >= 3;
    const { data, error } = await db
      .from("merchant_card_detail")
      .select("id,cardholder_name,contact,region,create_date,reason_for_reissue,assignee_external")
      .ilike(byPhone ? "contact" : "cardholder_name", `%${byPhone ? digits : q}%`)
      .order("cardholder_name")
      .limit(20);
    if (error) return json({ error: "Search failed." }, 500);
    const mask = (v: unknown) => {
      const d = String(v ?? "").replace(/\D/g, "");
      return !d ? "" : d.length <= 3 ? d : "••• ••• " + d.slice(-3);
    };
    // External cards (assignee not in our team) are never submittable: list them separately as a note.
    const external = (data || []).filter((c) => c.assignee_external)
      .map((c) => ({ cardholder_name: c.cardholder_name, assignee_external: c.assignee_external }));
    const cards = (data || []).filter((c) => !c.assignee_external).map((c) => ({
      id: c.id,
      cardholder_name: c.cardholder_name,
      contact_masked: mask(c.contact),
      region: c.region,
      create_date: c.create_date,
      reason_for_reissue: c.reason_for_reissue,
    }));
    // Hide cards already finalised: a card is submittable only if it has no
    // submission yet, or its most recent submission is still "On Hold".
    const ids = cards.map((c) => String(c.id));
    const blocked = new Set<string>();
    if (ids.length) {
      const { data: subs } = await db
        .from("submissions")
        .select("card_ref,delivery_card_status,created_at")
        .in("card_ref", ids)
        .order("created_at", { ascending: false });
      const seen = new Set<string>();
      for (const s of subs || []) {
        const ref = String(s.card_ref);
        if (seen.has(ref)) continue; // first row per card = latest
        seen.add(ref);
        if (String(s.delivery_card_status || "").trim().toLowerCase() !== "on hold") blocked.add(ref);
      }
    }
    return json({ data: cards.filter((c) => !blocked.has(String(c.id))).slice(0, 10), external: external.slice(0, 5) });
  }

  // ---- submit a delivery record ----
  if (body.action === "submit") {
    const r = body.record || {};
    const cardRef = str(r.card_ref, 20);
    if (!/^\d+$/.test(cardRef)) return json({ error: "Please pick a valid card holder from the list." }, 400);
    const row = {
      card_ref: cardRef,
      card_holder_name: str(r.card_holder_name), // overwritten by the DB trigger from the card record
      branch_code: str(r.branch_code, 100),
      delivery_name: str(r.delivery_name, 100),
      staff_id: str(r.staff_id, 50),
      delivery_unit: str(r.delivery_unit, 100),
      delivery_date: /^\d{4}-\d{2}-\d{2}$/.test(str(r.delivery_date, 10)) ? str(r.delivery_date, 10) : null,
      delivery_card_status: str(r.delivery_card_status, 100),
      remark: str(r.remark, 500) || null,
      tg_user_id: String(user.id),
      tg_username: user.username ? String(user.username).slice(0, 64) : null,
    };
    // Delivery Date is optional when the status is On Hold
    const onHold = row.delivery_card_status.trim().toLowerCase() === "on hold";
    for (const k of ["branch_code", "delivery_name", "staff_id", "delivery_unit", "delivery_date", "delivery_card_status"] as const) {
      if (k === "delivery_date" && onHold) continue;
      if (!row[k]) return json({ error: "Please fill in all required information before submitting." }, 400);
    }
    // Branch Code & Staff ID must be numeric
    if (!/^\d+$/.test(row.branch_code)) return json({ error: "Branch Code must be a number." }, 400);
    if (!/^\d+$/.test(row.staff_id)) return json({ error: "Staff ID must be a number." }, 400);
    // Remark required unless the status is Delivered
    if (row.delivery_card_status.trim().toLowerCase() !== "delivered" && !row.remark)
      return json({ error: 'Remark is required when the status is not "Delivered".' }, 400);
    // Delivery Date cannot be earlier than the card's create date
    const { data: card } = await db
      .from("merchant_card_detail")
      .select("create_date")
      .eq("id", Number(cardRef))
      .maybeSingle();
    if (card?.create_date && row.delivery_date && row.delivery_date < card.create_date)
      return json({ error: "Delivery Date cannot be earlier than the card's create date (" + card.create_date + ")." }, 400);

    const { error } = await db.from("submissions").insert(row);
    if (error) {
      if (error.code === "23505" || /\bDUP\b/.test(error.message) || /ALREADY_SUBMITTED/.test(error.message))
        return json({ error: "This card has already been submitted. Only On Hold cards can be submitted again." }, 409);
      if (/NO_MATCH/.test(error.message)) return json({ error: "Card holder does not match the existing data." }, 400);
      if (/another team/.test(error.message)) return json({ error: "This card is handled by another team — no submission needed." }, 400);
      if (/BAD_BRANCH/.test(error.message)) return json({ error: "Branch Code must be a number." }, 400);
      if (/BAD_STAFF/.test(error.message)) return json({ error: "Staff ID must be a number." }, 400);
      if (/BAD_DATE/.test(error.message)) return json({ error: "Delivery Date cannot be earlier than the card's create date." }, 400);
      if (/NEED_REMARK/.test(error.message)) return json({ error: 'Remark is required when the status is not "Delivered".' }, 400);
      return json({ error: "Could not save the submission." }, 500);
    }
    return json({ ok: true });
  }

  return json({ error: "Unknown action." }, 400);
});
