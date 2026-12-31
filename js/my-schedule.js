// ==========================================================
// Boncoeur Family — A parent's personal schedule
//
// Private to its owner. The other parent sees an entry only when it is
// marked as shared, and can never change it.
// ==========================================================

const PERSONAL_CATEGORIES = labelsFrom(["work", "business", "meeting", "appointment", "medical", "shopping", "personal", "other"]);

document.addEventListener("DOMContentLoaded", () => startPage(PARENT, async ({ family, member }) => {
  const today = toDateString(familyToday(family));
  const household = await loadHousehold(family);
  let entries = [];
  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>My schedule</h1><p class="text-muted">Only you see this, except entries you share with the other parent.</p></div>
      <div class="page-actions"><button type="button" class="btn btn-auto" id="add-entry">Add an entry</button></div></div>
    <div class="toolbar filters"><label>Search<input type="search" id="f-search" placeholder="Also finds past entries" /></label></div>
    <div id="entries"></div>`;
  const listEl = document.getElementById("entries");
  const search = document.getElementById("f-search");

  const startLoad = newestOnly();
  async function load() {
    const isNewest = startLoad();
    // Today onwards; a search also looks through past days.
    const text = searchPattern(search.value);
    let query = supabaseClient.from("personal_schedules").select("*").eq("family_id", family.id);
    query = text ? query.or(`title.ilike.%${text}%,description.ilike.%${text}%`).order("schedule_date", { ascending: false }) : query.gte("schedule_date", today).order("schedule_date");
    const found = await run(query.order("seq").limit(200));
    if (!isNewest()) return;
    entries = found;
    let last = "";
    listEl.innerHTML = entries.length ? entries.map((e) => {
      const heading = e.schedule_date !== last ? `<h2 class="day-heading">${formatDay(e.schedule_date)}${e.schedule_date === today ? " · Today" : ""}</h2>` : "";
      last = e.schedule_date;
      const mine = e.member_id === member.id;
      const owner = household.find((m) => m.id === e.member_id)?.full_name;
      return `${heading}<div class="card task-card${e.is_done ? " is-done" : ""}">
        <input type="checkbox" class="tick" data-done="${e.id}" aria-label="Done: ${escapeHtml(e.title)}"${e.is_done ? " checked" : ""}${mine ? "" : " disabled"} />
        <div><h3>${escapeHtml(e.title)}</h3><p class="text-muted">${PERSONAL_CATEGORIES[e.category]}${mine ? (e.is_shared ? " · Shared" : "") : ` · Shared by ${escapeHtml(owner)}`}</p>
        ${e.description ? `<p>${escapeHtml(e.description)}</p>` : ""}
        ${mine ? `<div class="card-actions"><button type="button" class="btn-link" data-edit="${e.id}">Edit</button><button type="button" class="btn-link" data-delete="${e.id}">Delete</button></div>` : ""}</div></div>`;
    }).join("") : `<div class="card empty-state"><p>${text ? "Nothing found." : "Nothing planned."}</p></div>`;
  }

  const openForm = (entry) => openFormDialog({
    title: entry ? "Edit entry" : "Add an entry",
    fields: [
      { name: "title", label: "What", value: entry?.title, required: true, maxlength: 150 },
      { name: "schedule_date", label: "Day", type: "date", value: entry?.schedule_date || today, required: true },
      { name: "category", label: "Category", type: "select", options: PERSONAL_CATEGORIES, value: entry?.category || "personal" },
      { name: "description", label: "Notes (optional)", type: "textarea", value: entry?.description, maxlength: 2000 },
      { name: "is_shared", label: "Share with the other parent", type: "checkbox", value: entry?.is_shared },
    ],
    onSubmit: async (form) => {
      const values = { title: form.get("title").trim(), schedule_date: form.get("schedule_date"), category: form.get("category"), description: textOrNull(form, "description"), is_shared: form.has("is_shared") };
      await run(entry ? supabaseClient.from("personal_schedules").update(values).eq("id", entry.id)
        : supabaseClient.from("personal_schedules").insert({ ...values, family_id: family.id, member_id: member.id }));
      await load();
    },
  });

  document.getElementById("add-entry").addEventListener("click", () => openForm());
  wireSearch(search, () => load().catch((error) => alert(friendlyError(error))));
  listEl.addEventListener("change", (e) => {
    if (e.target.dataset.done) runAction(e.target, async () => { await run(supabaseClient.from("personal_schedules").update({ is_done: e.target.checked }).eq("id", e.target.dataset.done)); await load(); });
  });
  listEl.addEventListener("click", (e) => {
    if (e.target.dataset.edit) openForm(entries.find((x) => x.id === e.target.dataset.edit));
    if (e.target.dataset.delete && confirm("Delete this entry?")) runAction(e.target, async () => { await run(supabaseClient.from("personal_schedules").delete().eq("id", e.target.dataset.delete)); await load(); });
  });
  await load();
  if (openedWithNew()) openForm();
}));
