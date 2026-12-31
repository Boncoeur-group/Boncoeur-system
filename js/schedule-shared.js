// ==========================================================
// Boncoeur Family — Schedule pieces shared by several pages
//
// The generated schedule: one day at a time, in the order entries were
// created, with who completed each task and when. Used on the dashboard
// (day card, shareable as a picture) and the General Schedule page.
// ==========================================================

async function loadSchedule(family, from, to) {
  return run(supabaseClient.rpc("get_family_schedule", { p_family_id: family.id, p_from: from, p_to: to }));
}

// Creates the coming weeks' copies of repeating tasks if needed.
async function ensureRepeating(family) {
  await run(supabaseClient.rpc("ensure_repeating_tasks", { p_family_id: family.id }));
}

function weekdayName(dateStr) {
  return new Date(dateStr + "T00:00:00").toLocaleDateString("en-GB", { weekday: "long" });
}

function tickBoxHtml(item) {
  if (item.item_type !== "task") return "";
  const done = item.status === "completed";
  return `<input type="checkbox" class="tick" data-tick="${item.item_id}" aria-label="Completed: ${escapeHtml(item.title)}"${done ? " checked" : ""}${item.can_tick ? "" : " disabled"} />`;
}

// Call once per container; works for ticks drawn later too.
function wireTicks(container, reload) {
  container.addEventListener("change", async (e) => {
    const box = e.target.closest("[data-tick]");
    if (!box) return;
    await runAction(box, () => run(supabaseClient.rpc("set_task_status", { p_task_id: box.dataset.tick, p_status: box.checked ? "completed" : "pending" })));
    await reload();
  });
}

async function renderDayCard(container, session, startDate) {
  const { family } = session;
  let date = startDate;
  container.innerHTML = `
    <div class="toolbar">
      <button type="button" class="btn btn-auto btn-secondary" data-move="-1">Previous</button>
      <label class="sr-only" for="day-input">Day</label><input type="date" id="day-input" />
      <button type="button" class="btn btn-auto btn-secondary" data-move="1">Next</button>
    </div>
    <div class="day-card" id="day-card"></div>
    <button type="button" class="btn btn-secondary" id="share-day">Share schedule</button>`;
  const input = container.querySelector("#day-input");
  const card = container.querySelector("#day-card");

  const load = async () => {
    input.value = date;
    const items = await loadSchedule(family, date, date);
    card.innerHTML = `<h3>${weekdayName(date).toUpperCase()} SCHEDULE</h3><p class="day-date">${formatDay(date)}</p>
      ${items.length ? `<ul>${items.map((i) => `<li class="day-entry${i.status === "completed" ? " is-done" : ""}">
        ${tickBoxHtml(i)}<span><strong>${escapeHtml(i.title)}</strong>
        <small>${escapeHtml(i.assigned_name)}${i.completed_by_name ? ` · done by ${escapeHtml(i.completed_by_name)}, ${formatClock(i.completed_at, family)}` : ""}</small></span></li>`).join("")}</ul>`
        : "<p>No entries for this day.</p>"}
      <p class="day-mark">${escapeHtml(family.name)}</p>`;
  };
  const safeLoad = () => load().catch((error) => { card.innerHTML = `<p>${escapeHtml(friendlyError(error))}</p>`; });

  container.querySelectorAll("[data-move]").forEach((b) => b.addEventListener("click", () => {
    date = toDateString(addDays(new Date(date + "T00:00:00"), Number(b.dataset.move)));
    safeLoad();
  }));
  input.addEventListener("change", () => { if (input.value) { date = input.value; safeLoad(); } });
  wireTicks(card, safeLoad);
  container.querySelector("#share-day").addEventListener("click", (e) => runAction(e.target, () => sharePicture(card, `schedule-${date}.png`, `${weekdayName(date)} schedule (${formatDay(date)})`)));
  await safeLoad();
}

// Hands a picture to the phone's share menu (WhatsApp and others).
// Computers without a share menu download it instead.
async function sharePicture(element, filename, caption) {
  const canvas = await html2canvas(element, { scale: 2, backgroundColor: null });
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  const file = new File([blob], filename, { type: "image/png" });
  if (navigator.canShare?.({ files: [file] })) {
    let shared = true;
    try {
      await navigator.share({ files: [file], text: caption });
    } catch (error) {
      if (error.name === "AbortError") return; // the person closed the menu
      shared = false; // the phone refused: download below
    }
    if (shared) return;
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

// ---------- Task and event forms (parents) ----------

async function loadHousehold(family) {
  return run(supabaseClient.from("family_members").select("id, full_name, role, user_id, photo_path")
    .eq("family_id", family.id).eq("is_active", true).neq("role", "visitor").order("created_at"));
}

function kidsOf(household) {
  return household.filter((m) => m.role === "kid");
}

function openTaskForm({ family, household, task, date, onSaved }) {
  const kids = Object.fromEntries(kidsOf(household).map((k) => [k.id, k.full_name]));
  const locked = task?.status === "completed";
  openFormDialog({
    title: task ? "Edit task" : "Assign a task",
    submit: task ? "Save task" : "Assign task",
    fields: [
      { name: "title", label: "Task", value: task?.title, required: true, maxlength: 150 },
      !locked && (task
        ? { name: "assigned_to", label: "Assigned to", type: "select", options: { "": "Everyone", ...kids }, value: task.assigned_to || "" }
        : { name: "assigned_to", label: "Assigned to", type: "checks", options: kids, hint: "Choose one or more children. Each gets their own copy. Leave empty for everyone." }),
      !locked && { name: "planned_date", label: "Day", type: "date", required: true, value: task?.planned_date || date },
      !locked && { name: "due_date", label: "Due date (optional)", type: "date", value: task?.due_date, hint: "Left empty, it is due the same day." },
      { name: "category", label: "Category", type: "select", options: TASK_CATEGORIES, value: task?.category },
      { name: "priority", label: "Priority", type: "select", options: labelsFrom(["low", "medium", "high"]), value: task?.priority || "medium" },
      { name: "description", label: "Description (optional)", type: "textarea", value: task?.description, maxlength: 2000 },
      { name: "instructions", label: "Additional instructions (optional)", type: "textarea", value: task?.instructions, maxlength: 2000 },
    ],
    onSubmit: async (form) => {
      const values = {
        title: form.get("title").trim(), category: form.get("category"), priority: form.get("priority"),
        description: textOrNull(form, "description"), instructions: textOrNull(form, "instructions"),
      };
      if (!locked) {
        values.planned_date = form.get("planned_date");
        values.due_date = form.get("due_date") || values.planned_date;
        if (values.due_date < values.planned_date) throw new Error("The due date can't be before the day of the task.");
      }
      if (task) {
        if (!locked) values.assigned_to = form.get("assigned_to") || null;
        await run(supabaseClient.from("tasks").update(values).eq("id", task.id));
      } else {
        const chosen = form.getAll("assigned_to");
        await run(supabaseClient.from("tasks").insert((chosen.length ? chosen : [null]).map((id) => ({ ...values, family_id: family.id, assigned_to: id }))));
      }
      await onSaved();
    },
  });
}

async function openEventForm({ family, household, eventId, date, onSaved }) {
  const event = eventId ? await run(supabaseClient.from("family_events").select("*, event_participants(member_id)").eq("id", eventId).single()) : null;
  openFormDialog({
    title: event ? "Edit event" : "Add a family event",
    submit: "Save event",
    fields: [
      { name: "title", label: "Event", value: event?.title, required: true, maxlength: 150 },
      { name: "event_date", label: "Day", type: "date", required: true, value: event?.event_date || date },
      { name: "end_date", label: "Last day (optional)", type: "date", value: event?.end_date, hint: "Only for events lasting several days." },
      { name: "category", label: "Category", type: "select", options: EVENT_CATEGORIES, value: event?.category },
      { name: "location", label: "Place (optional)", value: event?.location, maxlength: 200 },
      { name: "participants", label: "Who is taking part", type: "checks", options: Object.fromEntries(household.map((m) => [m.id, m.full_name])), value: event?.event_participants.map((p) => p.member_id), hint: "Leave empty for everyone." },
      { name: "description", label: "Description (optional)", type: "textarea", value: event?.description, maxlength: 2000 },
      { name: "is_important", label: "Important event", type: "checkbox", value: event?.is_important, hint: " Shown in reminders a month ahead." },
    ],
    onSubmit: async (form) => {
      const values = {
        title: form.get("title").trim(), event_date: form.get("event_date"), end_date: form.get("end_date") || null,
        category: form.get("category"), location: textOrNull(form, "location"), description: textOrNull(form, "description"),
        is_important: form.has("is_important"),
      };
      if (values.end_date && values.end_date < values.event_date) throw new Error("The last day can't be before the first.");
      let id = event?.id;
      if (id) await run(supabaseClient.from("family_events").update(values).eq("id", id));
      else ({ id } = await run(supabaseClient.from("family_events").insert({ ...values, family_id: family.id }).select("id").single()));

      const before = event?.event_participants.map((p) => p.member_id) || [];
      const after = form.getAll("participants");
      const removed = before.filter((m) => !after.includes(m));
      const added = after.filter((m) => !before.includes(m));
      if (removed.length) await run(supabaseClient.from("event_participants").delete().eq("event_id", id).in("member_id", removed));
      if (added.length) await run(supabaseClient.from("event_participants").insert(added.map((m) => ({ event_id: id, member_id: m, family_id: family.id }))));
      await onSaved();
    },
  });
}

// ---------- History of one task ----------

async function openTaskHistory(task) {
  const rows = await run(supabaseClient.from("task_history").select("*").eq("task_id", task.id).order("id"));
  openInfoDialog(`History: ${task.title}`, `<p class="text-muted">First planned for ${formatDay(task.original_date)}.</p>
    ${rows.length ? `<ul>${rows.map((h) => `<li class="list-row"><span><strong>${capitalize(h.action)}</strong><small>${escapeHtml(h.user_name)} · ${formatDateTime(h.created_at)}${h.comment ? ` · ${escapeHtml(h.comment)}` : ""}</small></span></li>`).join("")}</ul>` : '<p class="empty-note">No changes yet.</p>'}`);
}
