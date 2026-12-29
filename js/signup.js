// Create an account (signup.html). An account alone gives access to
// nothing: the next step is creating a family or using an invitation.
document.addEventListener("DOMContentLoaded", () => {
  const formEl = document.getElementById("signup-form");
  wireForm(formEl, async (form) => {
    const data = await run(supabaseClient.auth.signUp({
      email: form.get("email").trim(), password: form.get("password"),
      options: { data: { full_name: form.get("full_name").trim() }, emailRedirectTo: pageUrl("setup.html") },
    }));
    if (data.session) {
      window.location.href = "setup.html";
      return;
    }
    formEl.hidden = true;
    document.getElementById("signup-done").hidden = false;
  });
});
