// ==========================================================
// Boncoeur Family — Authentication and "who am I"
//
// The redirects here are a convenience, not the security boundary.
// Row Level Security in the database is what stops a kid or visitor
// from doing parent-only things, even if this file is bypassed.
// ==========================================================

// Children without an email log in with a username. Behind the scenes
// it is an address on a domain that can never receive mail.
// Must match supabase/functions/child-login/index.ts.
const CHILD_LOGIN_DOMAIN = "child.boncoeur.invalid";
const ACTIVE_FAMILY_KEY = "boncoeur-active-family";

function loginToEmail(login) {
  const value = login.trim().toLowerCase();
  return value.includes("@") ? value : `${value}@${CHILD_LOGIN_DOMAIN}`;
}

function pageUrl(page) {
  return new URL(page, window.location.href).href;
}

async function logout() {
  // Must happen before signing out, while the server still knows who this is.
  await supabaseClient.rpc("log_logout").then(() => {}, () => {});
  await supabaseClient.auth.signOut({ scope: "local" });
  window.location.href = "index.html";
}

// getUser() asks the server, unlike getSession(), which only reads what
// is cached in the browser and can be stale.
async function getCurrentUser() {
  const { data, error } = await supabaseClient.auth.getUser();
  if (error && !["AuthSessionMissingError", "AuthApiError"].includes(error.name)) throw error;
  return data?.user || null;
}

async function getMemberships(userId) {
  return run(
    supabaseClient.from("family_members").select("*, family:families(*)")
      .eq("user_id", userId).eq("is_active", true).order("created_at")
  );
}

// Call at the top of every private page. Returns { user, member, family,
// role, memberships }, or null after redirecting. Pass allowed roles to
// keep others off a page.
async function requireMember(allowedRoles) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      // Clears a broken session so pages can't redirect in circles.
      await supabaseClient.auth.signOut({ scope: "local" });
      window.location.href = "index.html";
      return null;
    }
    const memberships = await getMemberships(user.id);
    if (memberships.length === 0) {
      // Registered, but no parent has let them in yet.
      window.location.href = "setup.html";
      return null;
    }
    const savedFamily = localStorage.getItem(ACTIVE_FAMILY_KEY);
    const member = memberships.find((m) => m.family_id === savedFamily) || memberships[0];
    if (allowedRoles && !allowedRoles.includes(member.role)) {
      window.location.href = "dashboard.html";
      return null;
    }
    return { user, member, family: member.family, role: member.role, memberships };
  } catch (error) {
    const box = document.querySelector(".page-content") || document.body;
    box.innerHTML = `<div class="card empty-state"><h2>We couldn't load this page</h2><p>${escapeHtml(friendlyError(error))}</p><button class="btn btn-auto" onclick="location.reload()">Try again</button></div>`;
    return null;
  }
}
