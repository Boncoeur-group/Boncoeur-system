// ==========================================================
// Boncoeur Family — Documents
//
// Ten per page, newest upload first; the "Show" list picks a category
// or all of them. Parents manage everything; kids see only documents a
// parent opened to them. Visitors have no access.
// ==========================================================

const DOCUMENT_VISIBILITY = { parents: "Parents only", kids: "Parents and kids" };

document.addEventListener("DOMContentLoaded", () => startPage(HOUSEHOLD, async ({ family, role }) => {
  const parent = role === "parent";
  const state = { page: 1, search: "" };
  let docs = [];
  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Documents</h1><p class="text-muted" id="count"></p></div>${parent ? '<div class="page-actions"><button type="button" class="btn btn-auto" id="upload">Upload documents</button><button type="button" class="btn btn-auto btn-secondary" id="manage">Categories</button></div>' : ""}</div>
    <div class="toolbar filters"><label>Show<select id="f-show"></select></label><label>Search<input type="search" id="f-search" placeholder="Name, caption or category" /></label></div>
    <ul id="documents" class="stack"></ul><div id="pages"></div>`;
  const listEl = document.getElementById("documents");
  const show = document.getElementById("f-show");
  const categories = await categoryList({ family, table: "document_categories", select: show, all: "All documents", onChange: () => load() });

  const startLoad = newestOnly();
  async function load() {
    const isNewest = startLoad();
    let query = supabaseClient.from("documents").select("*", { count: "exact" }).eq("family_id", family.id);
    const text = searchPattern(state.search);
    const kinds = categories.matching(state.search);
    query = categories.filter(query);
    if (text) query = query.or(`display_name.ilike.%${text}%,original_name.ilike.%${text}%,caption.ilike.%${text}%${kinds.length ? `,category_id.in.(${kinds})` : ""}`);
    const result = await fetchPage(query.order("uploaded_at", { ascending: false }).order("id"), state.page);
    if (!isNewest()) return;
    if (result.pastEnd) { state.page -= 1; await load(); return; }
    docs = result.rows;
    document.getElementById("count").textContent = `${result.total} document${result.total === 1 ? "" : "s"}, newest first`;
    listEl.innerHTML = docs.length ? docs.map((d) => `<li class="card doc-card"><i data-lucide="${d.mime_type.startsWith("image/") ? "file-image" : "file-text"}"></i><div>
      <h3>${escapeHtml(d.display_name)}</h3>${d.caption ? `<p>${escapeHtml(d.caption)}</p>` : ""}
      <p class="text-muted">${escapeHtml(categories.name(d.category_id))} · ${(DOCUMENT_TYPES[d.mime_type] || "file").toUpperCase()}, ${formatSize(d.size_bytes)} · ${formatDateTime(d.uploaded_at)} by ${escapeHtml(d.uploaded_by_name)}</p>
      ${d.display_name !== d.original_name ? `<p class="text-muted">File: ${escapeHtml(d.original_name)}</p>` : ""}
      ${parent ? `<span class="pill${d.visibility === "kids" ? " pill-ok" : ""}">${DOCUMENT_VISIBILITY[d.visibility]}</span>` : ""}
      <div class="card-actions">${/^image\/|pdf$|^text\//.test(d.mime_type) ? `<button type="button" class="btn-link" data-action="preview" data-id="${d.id}">Preview</button>` : ""}<button type="button" class="btn-link" data-action="download" data-id="${d.id}">Download</button>
      ${parent ? `<button type="button" class="btn-link" data-action="edit" data-id="${d.id}">Edit</button><button type="button" class="btn-link" data-action="delete" data-id="${d.id}">Delete</button>` : ""}</div></div></li>`).join("")
      : '<li class="card empty-state"><p>No documents here.</p></li>';
    renderPagination(document.getElementById("pages"), { page: state.page, total: result.total, onChange: (page) => { state.page = page; safeLoad(); } });
    refreshIcons();
  }
  const safeLoad = () => load().catch((error) => { listEl.innerHTML = `<li class="error-message">${escapeHtml(friendlyError(error))}</li>`; });

  const fields = (d) => [
    { name: "category_id", label: "Category", type: "select", options: categories.options(), value: d ? d.category_id || "" : categories.current() },
    { name: "visibility", label: "Who can see it", type: "select", options: DOCUMENT_VISIBILITY, value: d?.visibility || "parents" },
  ];

  function openUpload() {
    const dialog = createDialog("Upload documents", `<form>${dropzoneHtml(Object.keys(DOCUMENT_TYPES), "Add documents")}<ul class="upload-list"></ul>${fields().map(fieldHtml).join("")}
      <div class="dialog-actions"><button type="submit" class="btn">Upload</button><button type="button" class="btn btn-secondary" data-close>Close</button></div><p class="form-message" role="status"></p></form>`, true);
    const form = dialog.querySelector("form");
    const queue = [];
    wireDropzone(dialog.querySelector(".dropzone"), (files) => {
      const problems = [];
      for (const file of files) {
        if (!DOCUMENT_TYPES[file.type]) { problems.push(`${file.name}: use PDF, Word, Excel, text or image files.`); continue; }
        if (file.size === 0 || file.size > MAX_DOCUMENT_MB * 1024 * 1024) { problems.push(`${file.name}: documents can be up to ${MAX_DOCUMENT_MB} MB and not empty.`); continue; }
        const li = document.createElement("li");
        li.innerHTML = `<i data-lucide="file-text"></i><div><input type="text" class="doc-name" maxlength="200" value="${escapeHtml(file.name.replace(/\.[^.]+$/, "").slice(0, 200))}" aria-label="Name" /><input type="text" class="doc-caption" maxlength="1000" placeholder="Caption (optional)" aria-label="Caption" /><progress max="1" value="0" hidden></progress><small class="error-message"></small></div><button type="button" class="icon-btn" aria-label="Remove ${escapeHtml(file.name)}"><i data-lucide="x"></i></button>`;
        const entry = { file, li };
        li.querySelector("button").addEventListener("click", () => { queue.splice(queue.indexOf(entry), 1); li.remove(); });
        queue.push(entry);
        dialog.querySelector(".upload-list").append(li);
      }
      refreshIcons();
      showMessage(form.querySelector(".form-message"), problems.join(" "));
    });
    wireForm(form, async (data) => {
      if (!queue.length) throw new Error("Choose at least one document first.");
      let failed = 0;
      for (const entry of queue.slice()) {
        const { file, li } = entry;
        const path = newFilePath(family.id, "documents", DOCUMENT_TYPES[file.type]);
        const bar = li.querySelector("progress");
        bar.hidden = false;
        try {
          await uploadFile(DOCUMENT_BUCKET, path, file, (p) => { bar.value = p; });
          await run(supabaseClient.from("documents").insert({
            family_id: family.id, original_name: file.name.slice(0, 255), display_name: li.querySelector(".doc-name").value.trim() || file.name.slice(0, 200), caption: li.querySelector(".doc-caption").value.trim() || null,
            category_id: data.get("category_id") || null, visibility: data.get("visibility"), storage_path: path, mime_type: file.type, size_bytes: file.size,
          }));
          queue.splice(queue.indexOf(entry), 1);
          li.remove();
        } catch (error) {
          failed += 1;
          bar.hidden = true;
          li.querySelector("small").textContent = friendlyError(error);
          await removeFiles(DOCUMENT_BUCKET, [path]).catch(() => {});
        }
      }
      state.page = 1;
      await load();
      if (failed) throw new Error(`${failed} could not be uploaded. You can try again.`);
      dialog.close();
    });
  }

  document.getElementById("manage")?.addEventListener("click", categories.openManage);
  show.addEventListener("change", () => { state.page = 1; safeLoad(); });

  listEl.addEventListener("click", (e) => {
    const button = e.target.closest("[data-action]");
    if (!button) return;
    const d = docs.find((x) => x.id === button.dataset.id);
    const action = button.dataset.action;
    if (action === "download") runAction(button, async () => {
      const { signedUrl } = await run(supabaseClient.storage.from(DOCUMENT_BUCKET).createSignedUrl(d.storage_path, 60, { download: d.original_name }));
      window.location.href = signedUrl;
    });
    if (action === "preview") runAction(button, async () => {
      const { signedUrl } = await run(supabaseClient.storage.from(DOCUMENT_BUCKET).createSignedUrl(d.storage_path, 600));
      const url = escapeHtml(signedUrl);
      openInfoDialog(d.display_name, d.mime_type.startsWith("image/") ? `<img class="preview" src="${url}" alt="${escapeHtml(d.display_name)}" />`
        : `<iframe class="preview" src="${url}" title="${escapeHtml(d.display_name)}"></iframe><p><a href="${url}" target="_blank" rel="noopener noreferrer">Open in a new tab</a></p>`, true);
    });
    if (action === "edit") openFormDialog({
      title: "Edit document", fields: [{ name: "display_name", label: "Name", value: d.display_name, required: true, maxlength: 200 }, { name: "caption", label: "Caption (optional)", type: "textarea", value: d.caption, maxlength: 1000 }, ...fields(d)],
      onSubmit: async (form) => { await run(supabaseClient.from("documents").update({ display_name: form.get("display_name").trim(), caption: textOrNull(form, "caption"), category_id: form.get("category_id") || null, visibility: form.get("visibility") }).eq("id", d.id)); await load(); },
    });
    if (action === "delete" && confirm(`Delete "${d.display_name}" for good? The file is removed too.`)) runAction(button, async () => {
      await run(supabaseClient.from("documents").delete().eq("id", d.id));
      await removeFiles(DOCUMENT_BUCKET, [d.storage_path]);
      await load();
    });
  });
  wireSearch(document.getElementById("f-search"), (text) => { state.search = text; state.page = 1; safeLoad(); });
  document.getElementById("upload")?.addEventListener("click", openUpload);
  await load();
}));
