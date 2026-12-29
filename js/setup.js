// Shown to anyone who is logged in but not in a family: they need an
// invitation, or they create the family with the one-time setup code.
document.addEventListener("DOMContentLoaded", async () => {
  const user = await getCurrentUser().catch(() => null);
  if (!user) {
    window.location.href = "index.html";
    return;
  }
  document.getElementById("logout-btn").addEventListener("click", logout);
  const formEl = document.getElementById("setup-form");
  formEl.full_name.value = user.user_metadata?.full_name || "";

  const zones = Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : ["Africa/Kigali"];
  if (!zones.includes("Africa/Kigali")) zones.unshift("Africa/Kigali");
  formEl.timezone.innerHTML = zones.map((z) => `<option${z === "Africa/Kigali" ? " selected" : ""}>${escapeHtml(z)}</option>`).join("");

  wireForm(formEl, async (form) => {
    const familyId = await run(supabaseClient.rpc("create_family", {
      p_setup_code: form.get("setup_code"), p_name: form.get("name"), p_full_name: form.get("full_name"), p_relationship: form.get("relationship"),
      p_currency: form.get("currency"), p_timezone: form.get("timezone"),
    }));
    localStorage.setItem(ACTIVE_FAMILY_KEY, familyId);
    window.location.href = "members.html";
  });
});
