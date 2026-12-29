// ==========================================================
// Boncoeur Family — Reminders
// Parents create them for themselves, a child or everyone. Each person
// completes or dismisses their own.
// ==========================================================

document.addEventListener("DOMContentLoaded", () => startPage(HOUSEHOLD, async (session) => {
  const { family, role, member } = session;
  const parent = role === "parent";
  const today = toDateString(familyToday(family));
  const household = await loadHousehold(family);
  const names = Object.fromEntries(household.map((m) => [m.id, m.full_name]));
  let reminders = [];
  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Reminders</h1><p class="text-muted">What needs attention, nearest first.</p></div>
      ${parent ? '<div class="page-actions"><button type="button" class="btn btn-auto" id="add-reminder">Create a reminder</button></div>' : ""}</div>
    <section class="card"><h2>Needs attention</h2><div id="reminder-card"></div></section>
    <section class="section"><h2>${parent ? "Created reminders" : "My reminders"}</h2>
      <div class="toolbar filters"><label>Status<select id="f-status">${optionsHtml({ active: "Active", completed: "Completed", dismissed: "Dismissed" })}</select></label></div>
      <ul id="reminders" class="stack"></ul></section>`;
  const listEl = document.getElementById("reminders");
  const status = document.getElementById("f-status");

  async function load() {
    renderReminderCard(document.getElementById("reminder-card"), session, 20);
    reminders = await run(supabaseClient.from("reminders").select("*, tasks(title), family_events(title)").eq("family_id", family.id).eq("status", status.value)
      .order("remind_on", { ascending: status.value === "active" }).limit(200));
    listEl.innerHTML = reminders.length ? reminders.map((r) => {
      const about = r.tasks?.title || r.family_events?.title;
      return `<li class="card"><h3>${escapeHtml(r.title)}</h3>
      <p class="text-muted">${formatDay(r.remind_on)}${r.remind_on === today ? " · Today" : ""} · For ${r.target_member_id === member.id ? "you" : escapeHtml(names[r.target_member_id] || "an inactive member")}${about ? ` · About "${escapeHtml(about)}"` : ""}</p>
      ${r.description ? `<p>${escapeHtml(r.description)}</p>` : ""}
      <div class="card-actions">${r.status === "active" ? `<button type="button" class="btn-link" data-status="completed" data-id="${r.id}">Mark completed</button><button type="button" class="btn-link" data-status="dismissed" data-id="${r.id}">Dismiss</button>` : `<button type="button" class="btn-link" data-status="active" data-id="${r.id}">Make active again</button>`}
      ${parent ? `<button type="button" class="btn-link" data-edit="${r.id}">Edit</button><button type="button" class="btn-link" data-delete="${r.id}">Delete</button>` : ""}</div></li>`;
    }).join("") : '<li class="card empty-state"><p>No reminders here.</p></li>';
  }

  async function openForm(reminder) {
    const [tasks, events] = reminder ? [[], []] : await Promise.all([
      run(supabaseClient.from("tasks").select("id, title, planned_date").eq("family_id", family.id).in("status", ["pending", "in_progress"]).gte("due_date", today).order("planned_date").limit(100)),
      run(supabaseClient.from("family_events").select("id, title, event_date").eq("family_id", family.id).gte("event_date", today).order("event_date").limit(100)),
    ]);
    openFormDialog({
      title: reminder ? "Edit reminder" : "Create a reminder",
      fields: [
        { name: "title", label: "Reminder", value: reminder?.title, required: true, maxlength: 150 },
        { name: "remind_on", label: "Day", type: "date", value: reminder?.remind_on || today, required: true },
        !reminder && { name: "target", label: "For", type: "select", options: { [member.id]: "Me", everyone: "Everyone in the family", ...Object.fromEntries(household.filter((m) => m.id !== member.id).map((m) => [m.id, m.full_name])) } },
        !reminder && { name: "about", label: "About (optional)", type: "select", options: { "": "Nothing in particular", ...Object.fromEntries(tasks.map((t) => [`task:${t.id}`, `Task: ${t.title} (${formatDay(t.planned_date)})`])), ...Object.fromEntries(events.map((e) => [`event:${e.id}`, `Event: ${e.title} (${formatDay(e.event_date)})`])) } },
        { name: "description", label: "Details (optional)", type: "textarea", value: reminder?.description, maxlength: 1000 },
      ],
      onSubmit: async (form) => {
        const values = { title: form.get("title").trim(), remind_on: form.get("remind_on"), description: textOrNull(form, "description") };
        if (reminder) await run(supabaseClient.from("reminders").update(values).eq("id", reminder.id));
        else {
          const [kind, id] = form.get("about").split(":");
          const targets = form.get("target") === "everyone" ? household.map((m) => m.id) : [form.get("target")];
          await run(supabaseClient.from("reminders").insert(targets.map((t) => ({ ...values, family_id: family.id, target_member_id: t, task_id: kind === "task" ? id : null, event_id: kind === "event" ? id : null }))));
        }
        await load();
      },
    });
  }

  document.getElementById("add-reminder")?.addEventListener("click", (e) => runAction(e.target, () => openForm()));
  status.addEventListener("change", () => runAction(status, load));
  listEl.addEventListener("click", (e) => {
    const d = e.target.dataset;
    if (d.status) runAction(e.target, async () => { await run(supabaseClient.rpc("set_reminder_status", { p_id: d.id, p_status: d.status })); await load(); });
    if (d.edit) openForm(reminders.find((r) => r.id === d.edit));
    if (d.delete && confirm("Delete this reminder?")) runAction(e.target, async () => { await run(supabaseClient.from("reminders").delete().eq("id", d.delete)); await load(); });
  });
  await load();
}));
