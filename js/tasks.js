// ==========================================================
// Boncoeur Family — Tasks
//
// Parents see and manage every task and verify finished ones. Kids see
// their own (and "Everyone") tasks. Status changes go through database
// functions, which record who really did it and when.
// ==========================================================

document.addEventListener("DOMContentLoaded", () => startPage(HOUSEHOLD, async (session) => {
  const { family, role, member, user } = session;
  const parent = role === "parent";
  const today = toDateString(familyToday(family));
  const household = await loadHousehold(family);
  const names = Object.fromEntries(household.map((m) => [m.id, m.full_name]));
  let tasks = [];
  await ensureRepeating(family);

  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>${parent ? "Tasks" : "My tasks"}</h1><p class="text-muted">${parent ? "Assign activities and check finished ones." : "Tick a task when you finish it. A parent then checks it."}</p></div>
      ${parent ? '<div class="page-actions"><button type="button" class="btn btn-auto" id="add-task">Assign a task</button></div>' : ""}</div>
    <div class="toolbar filters">
      <label>Show<select id="f-show">${optionsHtml({ open: "To do", verify: parent ? "Waiting for your check" : "Waiting for a check", overdue: "Overdue", completed: "Completed", cancelled: "Cancelled", all: "All" })}</select></label>
      ${parent ? `<label>Assigned to<select id="f-member">${optionsHtml({ "": "Anyone", everyone: "Everyone tasks", ...Object.fromEntries(kidsOf(household).map((k) => [k.id, k.full_name])) })}</select></label>` : ""}
      <label>Category<select id="f-category">${optionsHtml({ "": "All", ...TASK_CATEGORIES })}</select></label>
    </div>
    <ul id="task-list" class="stack"></ul>`;
  const listEl = document.getElementById("task-list");
  const show = document.getElementById("f-show");
  const category = document.getElementById("f-category");
  const who = document.getElementById("f-member");
  const asked = new URLSearchParams(window.location.search).get("show");
  if (asked && [...show.options].some((o) => o.value === asked)) show.value = asked;

  async function load() {
    const since = toDateString(addDays(new Date(today + "T00:00:00"), -365));
    tasks = await fetchAll(() => supabaseClient.from("task_overview").select("*").eq("family_id", family.id).gte("planned_date", since).order("planned_date").order("seq"));
    draw();
  }
  const safeLoad = () => load().catch((error) => { listEl.innerHTML = `<li class="error-message">${escapeHtml(friendlyError(error))}</li>`; });

  function draw() {
    const tests = {
      open: (t) => ["pending", "in_progress"].includes(t.status), verify: (t) => t.verification_status === "awaiting",
      overdue: (t) => t.display_status === "overdue", completed: (t) => t.status === "completed", cancelled: (t) => t.status === "cancelled", all: () => true,
    };
    let rows = tasks.filter(tests[show.value]).filter((t) => !category.value || t.category === category.value);
    if (who?.value) rows = rows.filter((t) => (who.value === "everyone" ? !t.assigned_to : t.assigned_to === who.value));
    if (["completed", "all"].includes(show.value)) rows = rows.slice().reverse();
    listEl.innerHTML = rows.length ? rows.slice(0, 200).map(taskHtml).join("") + (rows.length > 200 ? '<li class="empty-note">Showing the first 200. Use the filters to narrow the list.</li>' : "")
      : `<li class="card empty-state"><p>${show.value === "open" ? "Nothing to do. Well done!" : "No tasks here."}</p></li>`;
    refreshIcons();
  }

  function taskHtml(t) {
    const done = t.status === "completed";
    const canTick = t.status !== "cancelled" && (parent || !done || (t.verification_status === "awaiting" && t.completed_by === user.id));
    const actions = [];
    if (parent) {
      if (t.verification_status === "awaiting") actions.push(["approve", "Approve"], ["reject", "Return with a reason"]);
      actions.push(["edit", "Edit"]);
      if (!done) actions.push(t.status === "cancelled" ? ["restore", "Restore"] : ["cancel", "Cancel"], ["delete", "Delete"]);
    } else if (t.status === "pending") actions.push(["start", "Start"]);
    actions.push(["history", "History"]);
    return `<li class="card task-card${done ? " is-done" : ""}">
      <input type="checkbox" class="tick" data-tick="${t.id}" aria-label="Completed: ${escapeHtml(t.title)}"${done ? " checked" : ""}${canTick ? "" : " disabled"} />
      <div><h3>${escapeHtml(t.title)}</h3>
        <p class="text-muted">${formatDay(t.planned_date)} · ${escapeHtml(t.assigned_to ? names[t.assigned_to] || "Inactive member" : "Everyone")} · ${TASK_CATEGORIES[t.category]}${t.priority === "high" ? " · High priority" : ""}${t.due_date !== t.planned_date ? ` · due ${formatDay(t.due_date)}` : ""}</p>
        ${t.description ? `<p>${escapeHtml(t.description)}</p>` : ""}${t.instructions ? `<p><strong>Instructions:</strong> ${escapeHtml(t.instructions)}</p>` : ""}
        <p>${statusPill(t.display_status)}
          ${t.verification_status === "awaiting" ? '<span class="pill pill-warn">Awaiting check</span>' : ""}${t.verification_status === "approved" ? '<span class="pill pill-ok">Approved</span>' : ""}${t.verification_status === "rejected" ? '<span class="pill pill-warn">Try again</span>' : ""}
          ${t.days_overdue ? `<small>${t.days_overdue} day${t.days_overdue === 1 ? "" : "s"} overdue</small>` : ""}
          ${done ? `<small>Completed by ${escapeHtml(t.completed_by_name)}, ${formatDateTime(t.completed_at)}</small>` : ""}</p>
        ${t.parent_comment ? `<p class="comment"><strong>Parent's comment:</strong> ${escapeHtml(t.parent_comment)}</p>` : ""}
        <div class="card-actions">${actions.map(([a, label]) => `<button type="button" class="btn-link" data-action="${a}" data-id="${t.id}">${label}</button>`).join("")}</div></div></li>`;
  }

  wireTicks(listEl, safeLoad);
  listEl.addEventListener("click", async (e) => {
    const button = e.target.closest("[data-action]");
    if (!button) return;
    const task = tasks.find((t) => t.id === button.dataset.id);
    const rpc = (name, args) => runAction(button, async () => { await run(supabaseClient.rpc(name, { p_task_id: task.id, ...args })); await load(); });
    switch (button.dataset.action) {
      case "start": return rpc("set_task_status", { p_status: "in_progress" });
      case "approve": return rpc("verify_task", { p_approve: true });
      case "cancel": return rpc("set_task_cancelled", { p_cancelled: true });
      case "restore": return rpc("set_task_cancelled", { p_cancelled: false });
      case "edit": return openTaskForm({ family, household, task, onSaved: load });
      case "history": return runAction(button, () => openTaskHistory(task));
      case "reject": return openFormDialog({
        title: "Return this task", submit: "Return to pending",
        fields: [{ name: "comment", label: "What still needs doing?", type: "textarea", required: true, maxlength: 1000 }],
        onSubmit: async (form) => { await run(supabaseClient.rpc("verify_task", { p_task_id: task.id, p_approve: false, p_comment: form.get("comment") })); await load(); },
      });
      case "delete":
        if (!confirm(`Delete "${task.title}"?`)) return undefined;
        return runAction(button, async () => {
          const deleted = await run(supabaseClient.from("tasks").delete().eq("id", task.id).select("id"));
          if (!deleted.length) throw new Error("This task was completed before, so its history is kept. You can cancel it instead.");
          await load();
        });
      default: return undefined;
    }
  });
  [show, category, who].filter(Boolean).forEach((el) => el.addEventListener("change", draw));
  document.getElementById("add-task")?.addEventListener("click", () => openTaskForm({ family, household, date: today, onSaved: load }));

  await load();
  supabaseClient.channel("tasks").on("postgres_changes", { event: "*", schema: "public", table: "tasks", filter: `family_id=eq.${family.id}` }, safeLoad).subscribe();
  if (parent && openedWithNew()) openTaskForm({ family, household, date: today, onSaved: load });
}));
