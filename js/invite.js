// Invitation page (invite.html?token=...). Shows who invited you, then
// lets you create an account or log in, and joins the family.
document.addEventListener("DOMContentLoaded", async () => {
  const token = new URLSearchParams(window.location.search).get("token") || "";
  const show = (id) => ["invite-loading", "invite-invalid", "invite-signup", "invite-login", "invite-wrong-user", "invite-join"]
    .forEach((s) => { document.getElementById(s).hidden = s !== id; });

  let invitation;
  let user;
  try {
    [invitation] = await run(supabaseClient.rpc("get_invitation", { p_token: token }));
    user = await getCurrentUser();
  } catch (error) {
    document.getElementById("invite-loading").textContent = friendlyError(error);
    return;
  }
  if (!invitation) return show("invite-invalid");

  document.getElementById("invite-title").textContent = `Join ${invitation.family_name}`;
  document.getElementById("invite-subtitle").textContent =
    `${invitation.full_name}, you're invited as ${ROLE_LABELS[invitation.role].toLowerCase()}. This invitation is for ${invitation.email}.`;

  const join = async () => {
    const familyId = await run(supabaseClient.rpc("accept_invitation", { p_token: token }));
    localStorage.setItem(ACTIVE_FAMILY_KEY, familyId);
    window.location.href = "dashboard.html";
  };

  wireForm(document.getElementById("invite-signup"), async (form) => {
    const { error } = await supabaseClient.functions.invoke("accept-invite", { body: { token, password: form.get("password") } });
    if (error) {
      const details = await error.context?.json?.().catch(() => null);
      if (details?.code === "email_exists") {
        show("invite-login");
        showMessage(document.querySelector("#invite-login .form-message"), details.error);
        return;
      }
      throw new Error(details?.error || "The account could not be created. Please try again.");
    }
    await run(supabaseClient.auth.signInWithPassword({ email: invitation.email, password: form.get("password") }));
    await join();
  });
  wireForm(document.getElementById("invite-login"), async (form) => {
    await run(supabaseClient.auth.signInWithPassword({ email: invitation.email, password: form.get("password") }));
    await join();
  });
  wireForm(document.getElementById("invite-join"), join);
  document.getElementById("have-account").addEventListener("click", () => show("invite-login"));
  document.getElementById("need-account").addEventListener("click", () => show("invite-signup"));
  document.getElementById("switch-user").addEventListener("click", async () => {
    await supabaseClient.auth.signOut({ scope: "local" });
    show("invite-login");
  });

  if (!user) show("invite-signup");
  else if (user.email.toLowerCase() === invitation.email) show("invite-join");
  else show("invite-wrong-user");
});
