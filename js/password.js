// Password recovery: asking for the link (forgot-password.html) and
// choosing a new password (reset-password.html).
document.addEventListener("DOMContentLoaded", () => {
  const forgotForm = document.getElementById("forgot-form");
  if (forgotForm) {
    wireForm(forgotForm, async (form) => {
      await run(supabaseClient.auth.resetPasswordForEmail(form.get("email").trim(), { redirectTo: pageUrl("reset-password.html") }));
      // Same answer either way, so nobody can test who has an account.
      return "If this email has an account, a reset link is on its way.";
    });
  }

  const resetForm = document.getElementById("reset-form");
  if (resetForm) {
    getCurrentUser().catch(() => null).then((user) => {
      document.getElementById("reset-loading").hidden = true;
      (user ? resetForm : document.getElementById("reset-expired")).hidden = false;
    });
    wireForm(resetForm, async (form) => {
      if (form.get("password") !== form.get("confirm")) throw new Error("The two passwords don't match.");
      await run(supabaseClient.auth.updateUser({ password: form.get("password") }));
      window.location.href = "dashboard.html";
    });
  }
});
