// ==========================================================
// Boncoeur Family — Categories (gallery, documents)
//
// Fills the "Show" list, which picks what a page displays, and lets
// parents add, rename and delete categories. Deleting one keeps what
// was in it, under "No category".
// ==========================================================

const NO_CATEGORY = "none";

// table: the categories; select: the "Show" list; all: its first choice;
// extra(): more groups for it, such as albums; onChange: redraws the page.
async function categoryList({ family, table, select, all, extra = () => ({}), onChange }) {
  let list = [];
  const labels = () => Object.fromEntries(list.map((c) => [c.id, c.name]));

  function draw() {
    const chosen = select.value;
    const groups = { Categories: { ...labels(), [NO_CATEGORY]: "No category" }, ...extra() };
    select.innerHTML = `<option value="">${all}</option>${Object.entries(groups).filter(([, options]) => Object.keys(options).length).map(([label, options]) => `<optgroup label="${label}">${optionsHtml(options, chosen)}</optgroup>`).join("")}`;
  }
  async function load() {
    list = await run(supabaseClient.from(table).select("id, name").eq("family_id", family.id).order("name"));
    draw();
  }
  // If the category on show was deleted, the page goes back to "All".
  const refresh = async () => { await load(); await onChange(); };

  const openForm = (category) => openFormDialog({
    title: category ? "Rename category" : "Add a category", submit: category ? "Save" : "Add", fields: [{ name: "name", label: "Category name", value: category?.name, required: true, maxlength: 60 }],
    onSubmit: async (form) => {
      const values = { name: form.get("name").trim() };
      await run(category ? supabaseClient.from(table).update(values).eq("id", category.id) : supabaseClient.from(table).insert({ ...values, family_id: family.id }));
      await refresh();
    },
  });

  function openManage() {
    const dialog = createDialog("Categories", `<ul>${list.map((c) => `<li class="list-row"><strong>${escapeHtml(c.name)}</strong><span><button type="button" class="btn-link" data-rename="${c.id}">Rename</button><button type="button" class="btn-link" data-remove="${c.id}">Delete</button></span></li>`).join("") || '<li class="empty-note">No categories yet.</li>'}</ul><button type="button" class="btn btn-secondary" data-add>Add a category</button>`);
    dialog.addEventListener("click", (e) => {
      const { rename, remove, add } = e.target.dataset;
      if (add !== undefined || rename) { dialog.close(); openForm(list.find((c) => c.id === rename)); }
      if (remove && confirm(`Delete the category "${labels()[remove]}"? What is in it is kept, under "No category".`)) runAction(e.target, async () => {
        await run(supabaseClient.from(table).delete().eq("id", remove));
        e.target.closest("li").remove();
        await refresh();
      });
    });
  }

  await load();
  return {
    draw, openManage,
    name: (id) => labels()[id] || "No category",
    // For the category field of a form. New items start in the category on show.
    options: () => ({ "": "No category", ...labels() }),
    current: () => (labels()[select.value] ? select.value : ""),
    filter: (query) => (select.value === NO_CATEGORY ? query.is("category_id", null) : labels()[select.value] ? query.eq("category_id", select.value) : query),
    // Searching everything also finds items by their category's name.
    matching: (text) => (select.value ? [] : keysMatching(labels(), text)),
  };
}
