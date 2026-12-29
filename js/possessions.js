// ==========================================================
// Boncoeur Family — Possessions
// A visual list of what the family owns. Values are estimates of what
// each item is worth now, in USD. Kids see only permitted items.
// ==========================================================

const POSSESSION_CATEGORIES = { vehicle: "Vehicles", electronics: "Electronics", furniture: "Furniture", land: "Land", house: "Houses", appliance: "Appliances", other: "Other" };
const POSSESSION_VISIBILITY = { parents: "Parents only", kids: "Parents and kids" };

document.addEventListener("DOMContentLoaded", () => startPage(HOUSEHOLD, async ({ family, role }) => {
  const parent = role === "parent";
  let items = [];
  let urls = {};
  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Possessions</h1><p class="text-muted" id="total"></p></div>${parent ? '<div class="page-actions"><button type="button" class="btn btn-auto" id="add">Add a possession</button></div>' : ""}</div>
    <div class="toolbar filters"><label>Category<select id="f-category">${optionsHtml({ "": "All", ...POSSESSION_CATEGORIES })}</select></label></div>
    <div id="possessions" class="card-grid"></div>`;
  const grid = document.getElementById("possessions");
  const category = document.getElementById("f-category");

  async function load() {
    items = await fetchAll(() => supabaseClient.from("possessions").select("*, possession_photos(id, storage_path, created_at)").eq("family_id", family.id).order("created_at", { ascending: false }).order("id"));
    items.forEach((p) => p.possession_photos.sort((a, b) => a.created_at.localeCompare(b.created_at)));
    urls = await signedUrls(MEDIA_BUCKET, items.map((p) => p.possession_photos[0]?.storage_path));
    draw();
  }

  function draw() {
    const rows = items.filter((p) => !category.value || p.category === category.value);
    const total = rows.reduce((sum, p) => sum + Number(p.estimated_value_usd), 0);
    document.getElementById("total").textContent = `${rows.length} item${rows.length === 1 ? "" : "s"}, estimated current value ${formatMoney(total, "USD")}`;
    grid.innerHTML = rows.length ? rows.map((p) => {
      const photo = urls[p.possession_photos[0]?.storage_path];
      return `<article class="card possession">${photo ? `<button type="button" class="possession-photo" data-photos="${p.id}" aria-label="See photos of ${escapeHtml(p.name)}"><img src="${escapeHtml(photo)}" alt="${escapeHtml(p.name)}" loading="lazy" />${p.possession_photos.length > 1 ? `<span class="pill">${p.possession_photos.length} photos</span>` : ""}</button>` : '<div class="possession-photo media-blank"><i data-lucide="image"></i></div>'}
        <h3>${escapeHtml(p.name)}</h3><p class="text-muted">${POSSESSION_CATEGORIES[p.category]}</p>
        <p class="value">${formatMoney(p.estimated_value_usd, "USD")}<small> estimated current value</small></p>${p.comment ? `<p>${escapeHtml(p.comment)}</p>` : ""}
        <p class="text-muted">Registered ${formatDateTime(p.created_at)}${p.acquired_on ? `<br />Acquired ${formatDay(p.acquired_on)}` : ""}</p>
        ${parent ? `<span class="pill${p.visibility === "kids" ? " pill-ok" : ""}">${POSSESSION_VISIBILITY[p.visibility]}</span><div class="card-actions"><button type="button" class="btn-link" data-edit="${p.id}">Edit</button><button type="button" class="btn-link" data-photos="${p.id}">Photos</button><button type="button" class="btn-link" data-delete="${p.id}">Delete</button></div>` : ""}</article>`;
    }).join("") : '<div class="card empty-state"><p>Nothing registered here yet.</p></div>';
    refreshIcons();
  }

  async function addPhotos(possessionId, files) {
    for (const file of files) {
      const [blob] = await prepareImage(file, [1600]);
      const path = await uploadFile(MEDIA_BUCKET, newFilePath(family.id, "possessions", "jpg"), blob);
      try {
        await run(supabaseClient.from("possession_photos").insert({ family_id: family.id, possession_id: possessionId, storage_path: path }));
      } catch (error) {
        await removeFiles(MEDIA_BUCKET, [path]).catch(() => {});
        throw error;
      }
    }
  }

  function openForm(p) {
    let saved = p?.id; // if a photo fails, trying again must not add the item twice
    openFormDialog({
      title: p ? "Edit possession" : "Add a possession",
      fields: [
        { name: "name", label: "Name", value: p?.name, required: true, maxlength: 150 },
        { name: "category", label: "Category", type: "select", options: POSSESSION_CATEGORIES, value: p?.category },
        { name: "value", label: "Estimated current value (USD)", type: "number", min: "0", step: "0.01", inputmode: "decimal", required: true, value: p?.estimated_value_usd, hint: "What it is worth now, not what you paid." },
        { name: "photos", label: p ? "Add photos (optional)" : "Photos", type: "file", accept: IMAGE_TYPES.join(","), multiple: true },
        { name: "comment", label: "Comment (optional)", type: "textarea", value: p?.comment, maxlength: 1000 },
        { name: "acquired_on", label: "Date acquired (optional)", type: "date", value: p?.acquired_on },
        { name: "visibility", label: "Who can see it", type: "select", options: POSSESSION_VISIBILITY, value: p?.visibility },
      ],
      onSubmit: async (form) => {
        const values = { name: form.get("name").trim(), category: form.get("category"), estimated_value_usd: form.get("value"), comment: textOrNull(form, "comment"), acquired_on: form.get("acquired_on") || null, visibility: form.get("visibility") };
        if (saved) await run(supabaseClient.from("possessions").update(values).eq("id", saved));
        else saved = (await run(supabaseClient.from("possessions").insert({ ...values, family_id: family.id }).select("id").single())).id;
        await addPhotos(saved, form.getAll("photos").filter((f) => f.size));
        await load();
      },
    });
  }

  async function openPhotos(p) {
    const links = await signedUrls(MEDIA_BUCKET, p.possession_photos.map((f) => f.storage_path));
    const dialog = openInfoDialog(p.name, p.possession_photos.length ? p.possession_photos.map((f) => `<figure class="big-photo"><img class="preview" src="${escapeHtml(links[f.storage_path])}" alt="${escapeHtml(p.name)}" />${parent ? `<button type="button" class="btn-link" data-remove="${f.id}">Delete this photo</button>` : ""}</figure>`).join("") : '<p class="empty-note">No photos yet. Use Edit to add some.</p>', true);
    dialog.addEventListener("click", (e) => {
      const photo = p.possession_photos.find((f) => f.id === e.target.dataset.remove);
      if (photo && confirm("Delete this photo?")) runAction(e.target, async () => {
        await run(supabaseClient.from("possession_photos").delete().eq("id", photo.id));
        await removeFiles(MEDIA_BUCKET, [photo.storage_path]);
        dialog.close();
        await load();
      });
    });
  }

  grid.addEventListener("click", (e) => {
    const button = e.target.closest("button");
    if (!button) return;
    const { edit, photos, delete: remove } = button.dataset;
    const p = items.find((x) => x.id === (edit || photos || remove));
    if (edit) openForm(p);
    if (photos) runAction(button, () => openPhotos(p));
    if (remove && confirm(`Delete "${p.name}" and its photos for good?`)) runAction(button, async () => {
      await run(supabaseClient.from("possessions").delete().eq("id", p.id));
      await removeFiles(MEDIA_BUCKET, p.possession_photos.map((f) => f.storage_path));
      await load();
    });
  });
  category.addEventListener("change", draw);
  document.getElementById("add")?.addEventListener("click", () => openForm());
  await load();
}));
