// Login page (index.html)
document.addEventListener("DOMContentLoaded", async () => {
  wireForm(document.getElementById("login-form"), async (form) => {
    await run(supabaseClient.auth.signInWithPassword({
      email: loginToEmail(form.get("login")), password: form.get("password"),
    }));
    window.location.href = "dashboard.html";
  });

  const user = await getCurrentUser().catch(() => null);
  if (user) window.location.href = "dashboard.html";
});
