// ==========================================================
// Boncoeur Family — Create an account from an invitation link
//
// The secret link a parent sent is the proof that someone is invited,
// so there is no confirmation email. The email and role come from the
// invitation, never from the browser. This only creates the login;
// accept_invitation() in the database then joins the family and uses
// up the link. Runs on Supabase (Deno), hence .ts.
// ==========================================================
import { createClient } from "npm:@supabase/supabase-js@2";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Content-Type": "application/json",
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return reply(405, { error: "Method not allowed." });

  const body = await req.json().catch(() => null);
  const token = typeof body?.token === "string" ? body.token : "";
  const password = typeof body?.password === "string" ? body.password : "";
  if (password.length < 8) return reply(400, { error: "The password needs at least 8 characters." });
  if (new TextEncoder().encode(password).length > 72) return reply(400, { error: "This password is too long." });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await admin.rpc("get_invitation", { p_token: token });
  if (error) return reply(500, { error: "Something went wrong. Please try again." });
  const invitation = data?.[0];
  if (!invitation) return reply(403, { error: "This invitation is no longer valid. Ask a parent for a new one." });

  const { error: createError } = await admin.auth.admin.createUser({
    email: invitation.email, password, email_confirm: true, user_metadata: { full_name: invitation.full_name },
  });
  if (createError?.code === "email_exists") return reply(409, { error: "This email already has an account. Log in with its password instead.", code: "email_exists" });
  if (createError) return reply(400, { error: createError.code === "weak_password" ? createError.message : "The account could not be created. Please try again." });
  return reply(200, { ok: true });
});
