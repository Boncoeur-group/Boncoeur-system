// ==========================================================
// Boncoeur Family — Activity log (parents only)
// Written by the database itself. Nobody can edit it from the app.
// ==========================================================

const LOG_PAGE_SIZE = 25;

// Pages renamed since the log began. Entries keep the name they were
// written with, so the new one is only shown.
const MODULE_NAMES = { "Family schedule": "General schedule", "Family members": "Users" };

document.addEventListener("DOMContentLoaded", () => startPage(PARENT, async ({ family }) => {
  let page = 1;
  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Activity log</h1><p class="text-muted">Important actions, newest first. This record can't be edited.</p></div></div>
    <div class="toolbar filters"><label>Search<input type="search" id="f-search" placeholder="Person, action or description" /></label></div>
    <div id="logs"></div><div id="pages"></div>`;
  const search = document.getElementById("f-search");

  const startLoad = newestOnly();
  async function load() {
    const isNewest = startLoad();
    let query = supabaseClient.from("activity_logs").select("*", { count: "exact" }).eq("family_id", family.id);
    const text = searchPattern(search.value); // "_" also matches the space in "cash out"
    const renamed = keysMatching(MODULE_NAMES, search.value).map((m) => `module.eq.${m}`);
    if (text) query = query.or([...["user_name", "action", "module", "description"].map((c) => `${c}.ilike.%${text.replace(/\s+/g, "_")}%`), ...renamed].join(","));
    const { rows, total } = await fetchPage(query.order("id", { ascending: false }), page, LOG_PAGE_SIZE);
    if (!isNewest()) return;
    document.getElementById("logs").innerHTML = rows.length ? `<div class="table-wrap"><table class="data-table stack-table"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Module</th><th>Description</th></tr></thead><tbody>
      ${rows.map((l) => `<tr><td data-label="When">${formatDateTime(l.created_at)}</td><td data-label="Who">${escapeHtml(l.user_name)}</td><td data-label="Action">${escapeHtml(capitalize(l.action))}</td><td data-label="Module">${escapeHtml(MODULE_NAMES[l.module] || l.module)}</td><td data-label="Description"><span>${escapeHtml(l.description)}${l.record_id ? `<small title="Record ID">${escapeHtml(l.record_id)}</small>` : ""}</span></td></tr>`).join("")}</tbody></table></div>` : '<div class="card empty-state"><p>Nothing found.</p></div>';
    renderPagination(document.getElementById("pages"), { page, total, size: LOG_PAGE_SIZE, onChange: (p) => { page = p; load().catch((error) => alert(friendlyError(error))); } });
  }
  wireSearch(search, () => { page = 1; load().catch((error) => alert(friendlyError(error))); });
  await load();
}));
