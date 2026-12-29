// ==========================================================
// Boncoeur Family — Announcements
// Parents write them; kids read published ones; visitors read only
// those shared with them.
// ==========================================================

document.addEventListener("DOMContentLoaded", () => startPage(ALL, async ({ family, role }) => {
  const parent = role === "parent";
  let posts = [];
  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Announcements</h1><p class="text-muted">News for the family.</p></div>${parent ? '<div class="page-actions"><button type="button" class="btn btn-auto" id="add">Write an announcement</button></div>' : ""}</div>
    <ul id="posts" class="stack"></ul>`;
  const listEl = document.getElementById("posts");

  async function load() {
    posts = await run(supabaseClient.from("announcements").select("*").eq("family_id", family.id).order("created_at", { ascending: false }).limit(200));
    listEl.innerHTML = posts.length ? posts.map((a) => `<li class="card post"><h2>${escapeHtml(a.title)}</h2>
      <p class="text-muted">${formatDateTime(a.created_at)} ${a.is_important ? '<span class="pill pill-warn">Important</span>' : ""}${parent && !a.is_published ? '<span class="pill">Draft</span>' : ""}${parent && a.visibility === "visitors" ? '<span class="pill pill-ok">Visitors can see this</span>' : ""}</p>
      <p class="post-body">${escapeHtml(a.body)}</p>${parent ? `<div class="card-actions"><button type="button" class="btn-link" data-edit="${a.id}">Edit</button><button type="button" class="btn-link" data-delete="${a.id}">Delete</button></div>` : ""}</li>`).join("") : '<li class="card empty-state"><p>No announcements yet.</p></li>';
  }
  const openForm = (a) => openFormDialog({
    title: a ? "Edit announcement" : "Write an announcement",
    fields: [
      { name: "title", label: "Title", value: a?.title, required: true, maxlength: 150 },
      { name: "body", label: "Message", type: "textarea", value: a?.body, required: true, maxlength: 5000, rows: 6 },
      { name: "visibility", label: "Who can see it", type: "select", options: { family: "Family only", visitors: "Family and visitors" }, value: a?.visibility },
      { name: "is_important", label: "Important", type: "checkbox", value: a?.is_important },
      { name: "is_published", label: "Publish now", type: "checkbox", value: a?.is_published ?? true, hint: " Untick to keep it as a draft." },
    ],
    onSubmit: async (form) => {
      const values = { title: form.get("title").trim(), body: form.get("body").trim(), visibility: form.get("visibility"), is_important: form.has("is_important"), is_published: form.has("is_published") };
      await run(a ? supabaseClient.from("announcements").update(values).eq("id", a.id) : supabaseClient.from("announcements").insert({ ...values, family_id: family.id }));
      await load();
    },
  });
  document.getElementById("add")?.addEventListener("click", () => openForm());
  listEl.addEventListener("click", (e) => {
    if (e.target.dataset.edit) openForm(posts.find((a) => a.id === e.target.dataset.edit));
    if (e.target.dataset.delete && confirm("Delete this announcement?")) runAction(e.target, async () => { await run(supabaseClient.from("announcements").delete().eq("id", e.target.dataset.delete)); await load(); });
  });
  await load();
}));
