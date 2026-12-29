// ==========================================================
// Boncoeur Family — Create a child's login, or set a new password
//
// Creating accounts needs the service role key, which must never reach
// the browser, so it happens here. The caller must be an active parent
// of the child's own family. Runs on Supabase (Deno), hence .ts.
// ==========================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const CHILD_LOGIN_DOMAIN = "child.boncoeur.invalid"; // same as js/auth.js

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
  const { data: auth } = await admin.auth.getUser(token);
  if (!auth?.user) return reply(401, { error: "Please log in again." });

  const body = await req.json().catch(() => ({}));
  const memberId = String(body.member_id ?? "");
  const password = String(body.password ?? "");
  const username = String(body.username ?? "").trim().toLowerCase();
  if (password.length < 8) return reply(400, { error: "The password needs at least 8 characters." });

  const { data: child } = await admin.from("family_members").select("*").eq("id", memberId).maybeSingle();
  const { data: caller } = child
    ? await admin.from("family_members").select("role")
      .eq("family_id", child.family_id).eq("user_id", auth.user.id).eq("is_active", true).maybeSingle()
    : { data: null };
  // Same answer for "no such child" and "not your child".
  if (!child || caller?.role !== "parent") return reply(403, { error: "Only a parent of this family can do this." });
  if (child.role !== "kid" || !child.is_active) return reply(400, { error: "Usernames are for active children only." });

  if (child.user_id) {
    // Someone who joined with their own email keeps control of their password.
    if (!child.username) return reply(400, { error: "This person has their own email login." });
    const { error } = await admin.auth.admin.updateUserById(child.user_id, { password });
    return error ? reply(400, { error: error.message }) : reply(200, { ok: true });
  }

  if (!/^[a-z0-9][a-z0-9._]{2,29}$/.test(username)) {
    return reply(400, { error: "Use 3 to 30 letters, numbers, dots or underscores for the username." });
  }
  const { data: created, error: createError } = await admin.auth.admin.createUser({
    email: `${username}@${CHILD_LOGIN_DOMAIN}`, password, email_confirm: true,
    user_metadata: { full_name: child.full_name },
  });
  if (createError) {
    const taken = createError.code === "email_exists";
    return reply(400, { error: taken ? "This username is taken. Try another one." : createError.message });
  }

  const { data: linked, error: linkError } = await admin.from("family_members")
    .update({ user_id: created.user.id, username }).eq("id", child.id).is("user_id", null).select("id");
  if (linkError || !linked?.length) {
    await admin.auth.admin.deleteUser(created.user.id);
    return reply(409, { error: "The login could not be saved. Please try again." });
  }
  return reply(200, { ok: true });
});
