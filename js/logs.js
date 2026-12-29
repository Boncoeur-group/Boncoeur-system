// ==========================================================
// Boncoeur Family — Activity log (parents only)
// Written by the database itself. Nobody can edit it from the app.
// ==========================================================

const LOG_PAGE_SIZE = 25;

document.addEventListener("DOMContentLoaded", () => startPage(PARENT, async ({ family }) => {
  const members = await run(supabaseClient.from("family_members").select("full_name, user_id").eq("family_id", family.id).not("user_id", "is", null).order("full_name"));
  const modules = ["Access", "Tasks", "Family schedule", "Personal schedule", "Petty cash", "Savings", "Gallery", "Documents", "Possessions", "Reminders", "Announcements", "Achievements", "Reports", "Family members", "Settings"];
  const actions = labelsFrom(["login", "logout", "registered", "invited", "joined", "created", "updated", "deleted", "uploaded", "reassigned", "started", "completed", "reopened", "approved", "rejected", "cancelled", "restored", "cash_in", "cash_out", "deposit", "withdrawal", "reversed", "awarded", "role_changed", "permission_changed"]);
  let page = 1;
  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Activity log</h1><p class="text-muted">Important actions, newest first. This record can't be edited.</p></div></div>
    <div class="toolbar filters"><label>Person<select id="f-user">${optionsHtml({ "": "Anyone", ...Object.fromEntries(members.map((m) => [m.user_id, m.full_name])) })}</select></label>
      <label>Module<select id="f-module">${optionsHtml({ "": "All", ...Object.fromEntries(modules.map((m) => [m, m])) })}</select></label><label>Action<select id="f-action">${optionsHtml({ "": "All", ...actions })}</select></label>
      <label>From<input type="date" id="f-from" /></label><label>To<input type="date" id="f-to" /></label></div>
    <div id="logs"></div><div id="pages"></div>`;
  const value = (id) => document.getElementById(id).value;
  // Midnight in the browser's timezone, close enough for browsing a log.
  const startOf = (dateStr, plus = 0) => addDays(new Date(dateStr + "T00:00:00"), plus).toISOString();

  async function load() {
    let query = supabaseClient.from("activity_logs").select("*", { count: "exact" }).eq("family_id", family.id);
    if (value("f-user")) query = query.eq("user_id", value("f-user"));
    if (value("f-module")) query = query.eq("module", value("f-module"));
    if (value("f-action")) query = query.eq("action", value("f-action"));
    if (value("f-from")) query = query.gte("created_at", startOf(value("f-from")));
    if (value("f-to")) query = query.lt("created_at", startOf(value("f-to"), 1));
    const { rows, total } = await fetchPage(query.order("id", { ascending: false }), page, LOG_PAGE_SIZE);
    document.getElementById("logs").innerHTML = rows.length ? `<div class="table-wrap"><table class="data-table stack-table"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Module</th><th>Description</th></tr></thead><tbody>
      ${rows.map((l) => `<tr><td data-label="When">${formatDateTime(l.created_at)}</td><td data-label="Who">${escapeHtml(l.user_name)}</td><td data-label="Action">${escapeHtml(capitalize(l.action))}</td><td data-label="Module">${escapeHtml(l.module)}</td><td data-label="Description"><span>${escapeHtml(l.description)}${l.record_id ? `<small title="Record ID">${escapeHtml(l.record_id)}</small>` : ""}</span></td></tr>`).join("")}</tbody></table></div>` : '<div class="card empty-state"><p>Nothing recorded for these filters.</p></div>';
    renderPagination(document.getElementById("pages"), { page, total, size: LOG_PAGE_SIZE, onChange: (p) => { page = p; load().catch((error) => alert(friendlyError(error))); } });
  }
  ["f-user", "f-module", "f-action", "f-from", "f-to"].forEach((id) => document.getElementById(id).addEventListener("change", (e) => { page = 1; runAction(e.target, load); }));
  await load();
}));
