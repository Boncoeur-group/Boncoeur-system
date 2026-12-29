// ==========================================================
// Boncoeur Family — Settings
// Everyone can change their password. Parents also manage the family.
// ==========================================================

document.addEventListener("DOMContentLoaded", async () => {
  const session = await requireMember();
  if (!session) return;
  renderNav(session);
  const { family, member, role, user } = session;

  document.getElementById("account-name").textContent = member.full_name;
  document.getElementById("account-login").textContent = member.username || user.email;
  document.getElementById("account-role").textContent = `${ROLE_LABELS[role]} in ${family.name}`;

  wireForm(document.getElementById("password-form"), async (form) => {
    if (form.get("password") !== form.get("confirm")) throw new Error("The two passwords don't match.");
    await run(supabaseClient.auth.updateUser({ password: form.get("password") }));
    document.getElementById("password-form").reset();
    return "Password changed.";
  });

  if (role !== "parent") return;
  document.getElementById("family-section").hidden = false;
  const formEl = document.getElementById("family-form");
  const zones = Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : [];
  if (!zones.includes(family.timezone)) zones.unshift(family.timezone);
  formEl.elements.timezone.innerHTML = zones.map((z) => `<option>${escapeHtml(z)}</option>`).join("");
  formEl.elements.name.value = family.name;
  formEl.elements.timezone.value = family.timezone;
  document.getElementById("family-currency").textContent = family.currency;

  wireForm(formEl, async (form) => {
    await run(supabaseClient.from("families").update({
      name: form.get("name").trim(), timezone: form.get("timezone"),
    }).eq("id", family.id));
    document.querySelectorAll(".brand").forEach((b) => { b.lastChild.textContent = form.get("name").trim(); });
    return "Family settings saved.";
  });
});
