// ==========================================================
// Boncoeur Family — Achievements
// Parents award them. The app may suggest "Full week", but nothing is
// awarded until a parent approves it. Kids see their own and the
// family's milestones.
// ==========================================================

document.addEventListener("DOMContentLoaded", () => startPage(HOUSEHOLD, async ({ family, role, member }) => {
  const parent = role === "parent";
  const today = toDateString(familyToday(family));
  const household = await loadHousehold(family);
  const names = Object.fromEntries(household.map((m) => [m.id, m.full_name]));
  let awards = [];
  let kinds = [];
  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Achievements</h1><p class="text-muted">${parent ? "Celebrate what each person has done well." : "What you and the family have achieved."}</p></div>
      ${parent ? '<div class="page-actions"><button type="button" class="btn btn-auto btn-secondary" id="kinds">Achievement types</button><button type="button" class="btn btn-auto" id="award">Give an achievement</button></div>' : ""}</div>
    <section id="suggested"></section><div id="awards" class="card-grid"></div>`;
  if (parent) await run(supabaseClient.rpc("suggest_achievements", { p_family_id: family.id }));

  async function load() {
    [awards, kinds] = await Promise.all([
      fetchAll(() => supabaseClient.from("member_achievements").select("*, achievements(title, description)").eq("family_id", family.id).neq("status", "dismissed").order("awarded_on", { ascending: false }).order("id")),
      run(supabaseClient.from("achievements").select("*").eq("family_id", family.id).order("created_at").order("title")),
    ]);
    const who = (a) => (a.member_id ? (a.member_id === member.id ? "You" : names[a.member_id] || "Inactive member") : "The whole family");
    const suggested = awards.filter((a) => a.status === "suggested");
    document.getElementById("suggested").innerHTML = suggested.length ? `<div class="card suggestions"><h2>Suggested</h2><ul>${suggested.map((a) => `<li class="list-row"><span><strong>${escapeHtml(who(a))}: ${escapeHtml(a.achievements.title)}</strong><small>Week of ${formatDay(a.period_start)}</small></span>
      <span><button type="button" class="btn-link" data-set="awarded" data-id="${a.id}">Give it</button><button type="button" class="btn-link" data-set="dismissed" data-id="${a.id}">Not this time</button></span></li>`).join("")}</ul></div>` : "";
    const given = awards.filter((a) => a.status === "awarded");
    document.getElementById("awards").innerHTML = given.length ? given.map((a) => `<article class="card award"><i data-lucide="award"></i><div><h3>${escapeHtml(a.achievements.title)}</h3><p><strong>${escapeHtml(who(a))}</strong> · ${formatDay(a.awarded_on)}</p>
      ${a.achievements.description ? `<p class="text-muted">${escapeHtml(a.achievements.description)}</p>` : ""}${a.note ? `<p>${escapeHtml(a.note)}</p>` : ""}${parent ? `<button type="button" class="btn-link" data-remove="${a.id}">Remove</button>` : ""}</div></article>`).join("") : '<div class="card empty-state"><p>No achievements yet.</p></div>';
    refreshIcons();
  }

  document.querySelector(".page-content").addEventListener("click", (e) => {
    const { set, id, remove } = e.target.dataset;
    if (set) runAction(e.target, async () => { await run(supabaseClient.from("member_achievements").update({ status: set }).eq("id", id)); await load(); });
    if (remove && confirm("Remove this achievement?")) runAction(e.target, async () => { await run(supabaseClient.from("member_achievements").delete().eq("id", remove)); await load(); });
  });
  document.getElementById("award")?.addEventListener("click", () => openFormDialog({
    title: "Give an achievement", submit: "Give achievement",
    fields: [
      { name: "member", label: "For", type: "select", options: { ...names, "": "The whole family (milestone)" } },
      { name: "achievement", label: "Achievement", type: "select", options: Object.fromEntries(kinds.map((k) => [k.id, k.title])), hint: "Add your own under Achievement types." },
      { name: "awarded_on", label: "Date", type: "date", value: today, required: true },
      { name: "note", label: "Note (optional)", type: "textarea", maxlength: 1000 },
    ],
    onSubmit: async (form) => {
      await run(supabaseClient.from("member_achievements").insert({ family_id: family.id, achievement_id: form.get("achievement"), member_id: form.get("member") || null, awarded_on: form.get("awarded_on"), note: textOrNull(form, "note") }));
      await load();
    },
  }));
  document.getElementById("kinds")?.addEventListener("click", () => {
    const dialog = openInfoDialog("Achievement types", `<ul>${kinds.map((k) => `<li class="list-row"><span><strong>${escapeHtml(k.title)}</strong><small>${escapeHtml(k.description || "")}</small></span><button type="button" class="btn-link" data-kind="${k.id}">Edit</button></li>`).join("")}</ul><button type="button" class="btn btn-secondary" data-kind="">Add a type</button>`);
    dialog.addEventListener("click", (e) => {
      if (e.target.dataset.kind === undefined) return;
      const k = kinds.find((x) => x.id === e.target.dataset.kind);
      dialog.close();
      openFormDialog({
        title: k ? "Edit type" : "Add a type", fields: [{ name: "title", label: "Name", value: k?.title, required: true, maxlength: 120 }, { name: "description", label: "Description (optional)", type: "textarea", value: k?.description, maxlength: 1000 }],
        onSubmit: async (form) => {
          const values = { title: form.get("title").trim(), description: textOrNull(form, "description") };
          await run(k ? supabaseClient.from("achievements").update(values).eq("id", k.id) : supabaseClient.from("achievements").insert({ ...values, family_id: family.id }));
          await load();
        },
      });
    });
  });
  await load();
}));
