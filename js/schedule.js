// ==========================================================
// Boncoeur Family — Family Schedule (parents and kids)
//
// Day, week and list views show the generated table; month shows a
// calendar. Days only, no hours. Entries always keep the order they
// were created in. Parents also manage events and repeating tasks.
// ==========================================================

document.addEventListener("DOMContentLoaded", () => startPage(HOUSEHOLD, async (session) => {
  const { family, role, member } = session;
  const parent = role === "parent";
  const today = toDateString(familyToday(family));
  const household = await loadHousehold(family);
  const state = { view: "week", date: today, member: "", category: "", status: "", personal: false };
  let items = [];
  await ensureRepeating(family);

  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Family schedule</h1><p class="text-muted" id="range-label"></p></div>
      <div class="page-actions">
        ${parent ? `<button type="button" class="btn btn-auto btn-secondary" id="add-task">Assign a task</button><button type="button" class="btn btn-auto" id="add-event">Add an event</button>` : ""}
      </div></div>
    <div class="toolbar">
      <div class="segmented" role="group" aria-label="View">${["day", "week", "month", "list"].map((v) => `<button type="button" data-view="${v}">${capitalize(v)}</button>`).join("")}</div>
      <button type="button" class="btn btn-auto btn-secondary" data-step="-1">Previous</button>
      <button type="button" class="btn btn-auto btn-secondary" id="today-btn">Today</button>
      <button type="button" class="btn btn-auto btn-secondary" data-step="1">Next</button>
      <label class="sr-only" for="date-input">Go to day</label><input type="date" id="date-input" />
    </div>
    <div class="toolbar filters">
      <label>Member<select id="f-member">${optionsHtml({ "": "Everyone", ...Object.fromEntries(household.map((m) => [m.id, m.full_name])) })}</select></label>
      <label>Category<select id="f-category">${optionsHtml({ "": "All", ...TASK_CATEGORIES, ...EVENT_CATEGORIES })}</select></label>
      <label>Status<select id="f-status">${optionsHtml({ "": "All", pending: "Pending", in_progress: "In progress", completed: "Completed", overdue: "Overdue" })}</select></label>
      ${parent ? `<label class="check"><input type="checkbox" id="f-personal" /><span>Show my personal schedule</span></label>` : ""}
    </div>
    <p class="legend"><span class="key key-event"></span>Family event <span class="key key-task"></span>Task <span class="key key-birthday"></span>Birthday ${parent ? '<span class="key key-personal"></span>Personal' : ""}</p>
    <div id="schedule-view"></div>
    <div class="page-actions section"><button type="button" class="btn btn-auto btn-secondary" id="pdf-btn">Download PDF</button></div>
    ${parent ? `<section class="section card" id="repeating"><div class="page-head"><div><h2>Repeating tasks</h2><p class="text-muted">Added once, created every week. Changes apply from tomorrow.</p></div><button type="button" class="btn btn-auto btn-secondary" id="add-repeating">Add a repeating task</button></div><ul id="repeating-list"></ul></section>` : ""}`;
  const viewEl = document.getElementById("schedule-view");

  const range = () => {
    const d = new Date(state.date + "T00:00:00");
    if (state.view === "day") return [state.date, state.date];
    const monday = addDays(d, -((d.getDay() + 6) % 7));
    if (state.view === "week") return [toDateString(monday), toDateString(addDays(monday, 6))];
    const first = new Date(d.getFullYear(), d.getMonth(), 1);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    if (state.view === "month") return [toDateString(addDays(first, -((first.getDay() + 6) % 7))), toDateString(addDays(last, (7 - last.getDay()) % 7))];
    return [state.date, toDateString(addDays(d, 29))];
  };

  const visible = () => items.filter((i) =>
    (!state.member || i.member_id === state.member || i.assigned_name === "Everyone" || (i.item_type === "event" && i.assigned_name.split(", ").includes(household.find((m) => m.id === state.member).full_name)))
    && (!state.category || i.category === state.category) && (!state.status || i.status === state.status));

  async function load() {
    const [from, to] = range();
    items = await loadSchedule(family, from, to);
    if (state.personal) {
      const own = await run(supabaseClient.from("personal_schedules").select("*").eq("family_id", family.id).gte("schedule_date", from).lte("schedule_date", to).order("seq"));
      items = items.concat(own.map((p) => ({ item_type: "personal", item_id: p.id, seq: p.seq, title: p.title, item_date: p.schedule_date, end_date: p.schedule_date, category: p.category, member_id: p.member_id, assigned_name: household.find((m) => m.id === p.member_id)?.full_name || member.full_name, status: p.is_done ? "completed" : "pending" })))
        .sort((a, b) => a.item_date.localeCompare(b.item_date) || (a.seq ?? Infinity) - (b.seq ?? Infinity));
    }
    draw();
  }
  const safeLoad = () => load().catch((error) => { viewEl.innerHTML = `<p class="error-message">${escapeHtml(friendlyError(error))}</p>`; });

  function draw() {
    const [from, to] = range();
    const month = new Date(state.date + "T00:00:00").toLocaleDateString("en-GB", { month: "long", year: "numeric" });
    document.getElementById("range-label").textContent = state.view === "month" ? month : from === to ? formatDay(from) : `${formatDay(from)} to ${formatDay(to)}`;
    document.getElementById("date-input").value = state.date;
    document.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === state.view)));
    viewEl.innerHTML = state.view === "month" ? monthHtml(visible(), from, to) : tableHtml(visible());
    refreshIcons();
  }

  function tableHtml(rows) {
    if (!rows.length) return `<div class="card empty-state"><p>Nothing planned here yet.</p></div>`;
    let last = "";
    return `<div class="table-wrap"><table class="data-table stack-table"><thead><tr><th>Activity</th><th>Assigned to</th><th>Status</th><th>Completed by</th><th>Completed</th>${parent ? "<th></th>" : ""}</tr></thead><tbody>
      ${rows.map((i) => {
        const heading = i.item_date !== last ? `<tr class="date-row"><th colspan="${parent ? 6 : 5}">${formatDay(i.item_date)}${i.item_date === today ? " · Today" : ""}</th></tr>` : "";
        last = i.item_date;
        const editable = parent && (i.item_type === "task" || i.item_type === "event");
        return `${heading}<tr class="row-${i.item_type}">
          <td data-label="Activity"><span class="activity">${tickBoxHtml(i)}<span><strong>${escapeHtml(i.title)}</strong><small>${capitalize(i.item_type === "personal" ? "personal" : i.category)}${i.location ? ` · ${escapeHtml(i.location)}` : ""}${i.end_date !== i.item_date ? ` · until ${formatDay(i.end_date)}` : ""}</small></span></span></td>
          <td data-label="Assigned to">${escapeHtml(i.assigned_name)}</td>
          <td data-label="Status"${i.status ? "" : ' class="blank"'}>${statusPill(i.status) || "-"}</td>
          <td data-label="Completed by"${i.completed_by_name ? "" : ' class="blank"'}>${escapeHtml(i.completed_by_name || "-")}</td>
          <td data-label="Completed"${i.completed_at ? "" : ' class="blank"'}>${i.completed_at ? `${new Date(i.completed_at).toLocaleDateString("en-GB", { timeZone: family.timezone, day: "numeric", month: "short" })}, ${formatClock(i.completed_at, family)}` : "-"}</td>
          ${parent ? `<td>${editable ? `<button type="button" class="btn-link" data-edit="${i.item_type}" data-id="${i.item_id}">Edit</button>${i.item_type === "event" ? `<button type="button" class="btn-link" data-delete-event="${i.item_id}">Delete</button>` : ""}` : ""}</td>` : ""}</tr>`;
      }).join("")}</tbody></table></div>`;
  }

  function monthHtml(rows, from, to) {
    const currentMonth = state.date.slice(0, 7);
    let html = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<div class="cal-head">${d}</div>`).join("");
    for (let d = new Date(from + "T00:00:00"); toDateString(d) <= to; d = addDays(d, 1)) {
      const key = toDateString(d);
      const list = rows.filter((i) => i.item_date <= key && i.end_date >= key);
      html += `<button type="button" class="cal-day${key.startsWith(currentMonth) ? "" : " is-other"}${key === today ? " is-today" : ""}" data-day="${key}" aria-label="${formatDay(key)}, ${list.length} entries">
        <span class="cal-num">${d.getDate()}</span>
        ${list.slice(0, 3).map((i) => `<span class="cal-item key-${i.item_type}${i.status === "completed" ? " is-done" : ""}">${escapeHtml(i.title)}${i.item_type === "task" ? ` <em>${escapeHtml(i.assigned_name)}</em>` : ""}</span>`).join("")}
        ${list.length > 3 ? `<span class="cal-more">+${list.length - 3} more</span>` : ""}</button>`;
    }
    return `<div class="calendar">${html}</div>`;
  }

  // ---------- Controls ----------
  const setState = (changes) => { Object.assign(state, changes); safeLoad(); };
  document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => setState({ view: b.dataset.view })));
  document.querySelectorAll("[data-step]").forEach((b) => b.addEventListener("click", () => {
    const d = new Date(state.date + "T00:00:00");
    const step = Number(b.dataset.step);
    const next = state.view === "month" ? new Date(d.getFullYear(), d.getMonth() + step, 1) : addDays(d, step * { day: 1, week: 7, list: 30 }[state.view]);
    setState({ date: toDateString(next) });
  }));
  document.getElementById("today-btn").addEventListener("click", () => setState({ date: today }));
  document.getElementById("date-input").addEventListener("change", (e) => { if (e.target.value) setState({ date: e.target.value }); });
  [["f-member", "member"], ["f-category", "category"], ["f-status", "status"]].forEach(([id, key]) =>
    document.getElementById(id).addEventListener("change", (e) => { state[key] = e.target.value; draw(); }));
  document.getElementById("f-personal")?.addEventListener("change", (e) => setState({ personal: e.target.checked }));

  wireTicks(viewEl, safeLoad);
  viewEl.addEventListener("click", async (e) => {
    const day = e.target.closest("[data-day]");
    if (day) return setState({ view: "day", date: day.dataset.day });
    const edit = e.target.closest("[data-edit]");
    if (edit) {
      return runAction(edit, async () => {
        if (edit.dataset.edit === "event") return openEventForm({ family, household, eventId: edit.dataset.id, onSaved: load });
        const task = await run(supabaseClient.from("tasks").select("*").eq("id", edit.dataset.id).single());
        openTaskForm({ family, household, task, onSaved: load });
      });
    }
    const remove = e.target.closest("[data-delete-event]");
    if (remove && confirm("Delete this event?")) {
      await runAction(remove, () => run(supabaseClient.from("family_events").delete().eq("id", remove.dataset.deleteEvent)));
      safeLoad();
    }
  });
  document.getElementById("add-task")?.addEventListener("click", () => openTaskForm({ family, household, date: state.date, onSaved: load }));
  document.getElementById("add-event")?.addEventListener("click", () => openEventForm({ family, household, date: state.date, onSaved: load }));

  document.getElementById("pdf-btn").addEventListener("click", () => {
    const [from, to] = range();
    // Personal entries stay out of a sheet that may go on the fridge.
    const rows = visible().filter((i) => i.item_type !== "personal");
    buildReport({
      title: "Family Schedule", family, from, to, maxPages: 3, groupByDate: true,
      head: ["Scheduled day", "Activity", "Assigned to", "Status", "Completed by", "Completion time"],
      rows: rows.map((i) => ({ date: i.item_date, cells: [`${weekdayName(i.item_date)} ${pdfDate(i.item_date)}`, i.title, i.assigned_name, STATUS_LABELS[i.status] || "-", i.completed_by_name || "-", i.completed_at ? formatClock(i.completed_at, family) : "-"] })),
    }).save(`family-schedule-${from}.pdf`);
  });

  if (parent) await wireRepeating(session, household, safeLoad);
  await load();
  if (parent && openedWithNew()) openEventForm({ family, household, date: today, onSaved: load });
}));

// ---------- Repeating tasks ----------

const WEEKDAYS = { 1: "Monday", 2: "Tuesday", 3: "Wednesday", 4: "Thursday", 5: "Friday", 6: "Saturday", 0: "Sunday" };

async function wireRepeating({ family }, household, reloadSchedule) {
  const listEl = document.getElementById("repeating-list");
  const names = Object.fromEntries(household.map((m) => [m.id, m.full_name]));
  let list = [];

  const load = async () => {
    list = await run(supabaseClient.from("repeating_tasks").select("*").eq("family_id", family.id).order("created_at"));
    listEl.innerHTML = list.length ? list.map((r) => `<li class="list-row"><span><strong>${escapeHtml(r.title)}</strong><small>Every ${WEEKDAYS[r.weekday]} · ${escapeHtml(r.assigned_to ? names[r.assigned_to] || "Inactive member" : "Everyone")}</small></span>
      <span><button type="button" class="btn-link" data-edit-repeat="${r.id}">Edit</button><button type="button" class="btn-link" data-delete-repeat="${r.id}">Delete</button></span></li>`).join("") : '<li class="empty-note">No repeating tasks yet.</li>';
  };
  const openForm = (r) => openFormDialog({
    title: r ? "Edit repeating task" : "Add a repeating task",
    fields: [
      { name: "title", label: "Task", value: r?.title, required: true, maxlength: 150 },
      { name: "weekday", label: "Every", type: "select", options: WEEKDAYS, value: String(r?.weekday ?? familyToday(family).getDay()) },
      { name: "assigned_to", label: "Assigned to", type: "select", options: { "": "Everyone", ...Object.fromEntries(kidsOf(household).map((k) => [k.id, k.full_name])) }, value: r?.assigned_to || "" },
      { name: "category", label: "Category", type: "select", options: TASK_CATEGORIES, value: r?.category },
      { name: "instructions", label: "Instructions (optional)", type: "textarea", value: r?.instructions, maxlength: 2000 },
    ],
    onSubmit: async (form) => {
      await run(supabaseClient.rpc("save_repeating_task", {
        p_family_id: family.id, p_id: r?.id || null, p_title: form.get("title"), p_weekday: Number(form.get("weekday")),
        p_assigned_to: form.get("assigned_to") || null, p_category: form.get("category"), p_instructions: form.get("instructions"),
      }));
      await Promise.all([load(), reloadSchedule()]);
    },
  });
  document.getElementById("add-repeating").addEventListener("click", () => openForm());
  listEl.addEventListener("click", async (e) => {
    const { editRepeat, deleteRepeat } = e.target.dataset;
    if (editRepeat) openForm(list.find((r) => r.id === editRepeat));
    if (deleteRepeat && confirm("Stop this repeating task? Upcoming weeks are removed. Today and past days are kept.")) {
      await runAction(e.target, () => run(supabaseClient.rpc("delete_repeating_task", { p_id: deleteRepeat })));
      await Promise.all([load(), reloadSchedule()]);
    }
  });
  await load();
}
