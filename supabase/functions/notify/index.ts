// Supabase Edge Function: notify
// Posts new delivery records to the team's Telegram group.
//
// Called by the database (trigger trg_submissions_notify, via pg_net) after an
// INSERT on public.submissions. Records from FILE UPLOADS (source = 'upload') are
// never announced — only single entries (web) and the Telegram mini app.
// It trusts NOTHING in the request: it waits a moment, then atomically "claims"
// every recent record that has not been announced yet (tg_notified_at is null) and sends
// ONE message for them. A record is announced at most once, so calling this
// function by hand can never spam the group or leak old records.
//
// Secrets: BOT_TOKEN (already set for the tg function)
//          TG_NOTIFY_CHAT_ID (optional, default -5180793233 = delivery group)
// Deploy:  supabase functions deploy notify --no-verify-jwt

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const BOT_TOKEN = Deno.env.get("BOT_TOKEN") ?? "";
const CHAT_ID = Deno.env.get("TG_NOTIFY_CHAT_ID") ?? "-5180793233";
const WAIT_MS = 1500;          // let near-simultaneous submissions share one message
const MAX_AGE_MIN = 15;        // never announce anything older than this
const MAX_LINES = 25;          // list at most this many records in one message

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

const esc = (v: unknown) =>
  String(v ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const fmtD = (v: unknown) => {
  const m = String(v ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}-${MON[+m[2] - 1]}-${m[1].slice(2)}` : String(v ?? "");
};
const icon = (s: unknown) => {
  const t = String(s ?? "").trim().toLowerCase();
  return t === "delivered" ? "✅" : t === "on hold" ? "⏸️" : t === "not delivered" ? "❌" : "📦";
};

type Row = {
  id: number; created_at: string; submitted_by: string | null; card_holder_name: string;
  branch_code: string | null; delivery_name: string | null; staff_id: string | null;
  delivery_unit: string | null; delivery_date: string | null; delivery_card_status: string | null;
  remark: string | null; tg_user_id: string | null;
};

function oneRecord(r: Row): string {
  const onHold = String(r.delivery_card_status ?? "").trim().toLowerCase() === "on hold";
  const L = [
    `${icon(r.delivery_card_status)} <b>New delivery record</b>`,
    ``,
    `👤 Customer: <b>${esc(r.card_holder_name)}</b>`,
    `🏦 Branch: ${esc(r.branch_code || "—")}`,
    `🚚 Delivered by: ${esc(r.delivery_name || "—")}${r.staff_id ? ` (ID ${esc(r.staff_id)})` : ""}`,
    `👥 Unit: ${esc(r.delivery_unit || "—")}`,
    `📌 Status: <b>${esc(r.delivery_card_status || "—")}</b>`,
  ];
  if (!onHold) L.push(`📅 Delivery date: ${esc(fmtD(r.delivery_date) || "—")}`);   // no date for On Hold
  if (r.remark && String(r.remark).trim()) L.push(`📝 Remark: ${esc(r.remark)}`);
  L.push(``, `<i>via ${r.tg_user_id ? "Telegram mini app" : "Credit Card Hub (web)"}</i>`);
  return L.join("\n");
}

function manyRecords(rows: Row[]): string {
  const count: Record<string, number> = {};
  rows.forEach((r) => { const k = String(r.delivery_card_status || "—").trim(); count[k] = (count[k] || 0) + 1; });
  const L = [
    `📦 <b>${rows.length} new delivery records</b>`,
    Object.entries(count).map(([k, n]) => `${icon(k)} ${esc(k)}: <b>${n}</b>`).join("   "),
    ``,
  ];
  rows.slice(0, MAX_LINES).forEach((r, i) =>
    L.push(`${i + 1}. <b>${esc(r.card_holder_name)}</b> — ${esc(r.delivery_card_status || "—")}` +
      ` · ${esc(r.delivery_name || "—")}` +
      (String(r.delivery_card_status ?? "").trim().toLowerCase() === "on hold" ? "" : ` · ${esc(fmtD(r.delivery_date))}`)));
  if (rows.length > MAX_LINES) L.push(`…and ${rows.length - MAX_LINES} more (see History).`);
  return L.join("\n");
}

async function send(chatId: string, text: string): Promise<boolean> {
  const res = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
  });
  const j = await res.json().catch(() => ({}));
  // A basic group that Telegram upgraded to a supergroup gets a new id — follow it once.
  const moved = j?.parameters?.migrate_to_chat_id;
  if (!j.ok && moved && String(moved) !== chatId) return send(String(moved), text);
  if (!j.ok) console.error("telegram sendMessage failed:", JSON.stringify(j));
  return !!j.ok;
}

Deno.serve(async () => {
  if (!BOT_TOKEN) return new Response("BOT_TOKEN not set", { status: 500 });
  await new Promise((r) => setTimeout(r, WAIT_MS));

  const cutoff = new Date(Date.now() - MAX_AGE_MIN * 60_000).toISOString();
  // Claim: one UPDATE, so two overlapping calls can never announce the same record.
  const { data, error } = await db
    .from("submissions")
    .update({ tg_notified_at: new Date().toISOString() })
    .is("tg_notified_at", null)
    .gte("created_at", cutoff)
    .or("source.is.null,source.neq.upload")   // skip file uploads
    .select("id,created_at,submitted_by,card_holder_name,branch_code,delivery_name,staff_id,delivery_unit,delivery_date,delivery_card_status,remark,tg_user_id");
  if (error) { console.error("claim failed:", error.message); return new Response("claim failed", { status: 500 }); }

  const rows = ((data || []) as Row[]).sort((a, b) => a.id - b.id);
  if (!rows.length) return new Response("nothing new");

  const ok = await send(CHAT_ID, rows.length === 1 ? oneRecord(rows[0]) : manyRecords(rows));
  if (!ok) {
    // Release the claim so the next submission retries these records.
    await db.from("submissions").update({ tg_notified_at: null }).in("id", rows.map((r) => r.id));
    return new Response("telegram failed", { status: 502 });
  }
  return new Response(`sent ${rows.length}`);
});
