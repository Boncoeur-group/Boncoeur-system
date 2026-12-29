// ==========================================================
// Boncoeur Family — Gallery (photos and videos)
//
// Ten per page, newest upload first. Parents upload, edit and delete.
// Kids see everything, visitors only what is shared with them; the
// database and the file storage both enforce that.
// ==========================================================

const VISIBILITY = { private: "Private family", visitors: "Shared with visitors" };

document.addEventListener("DOMContentLoaded", () => startPage(ALL, async (session) => {
  const { family, role } = session;
  const parent = role === "parent";
  const state = { page: 1, category: "", album: "", search: "" };
  let items = [];
  let urls = {};
  let categories = [];
  let albums = [];
  let total = 0;

  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Gallery</h1><p class="text-muted" id="count"></p></div>
      ${parent ? '<div class="page-actions"><button type="button" class="btn btn-auto btn-secondary" id="organise">Albums and categories</button><button type="button" class="btn btn-auto" id="upload">Upload</button></div>' : ""}</div>
    <div class="toolbar filters">
      <label>Category<select id="f-category"></select></label><label>Album<select id="f-album"></select></label>
      <label>Search<input type="search" id="f-search" placeholder="Title, caption or place" /></label>
    </div>
    <div class="masonry" id="media"></div><div id="pages"></div>`;
  const grid = document.getElementById("media");

  async function loadLists() {
    [categories, albums] = await Promise.all([
      run(supabaseClient.from("photo_categories").select("*").eq("family_id", family.id).order("created_at").order("name")),
      run(supabaseClient.from("albums").select("*").eq("family_id", family.id).order("title")),
    ]);
    document.getElementById("f-category").innerHTML = optionsHtml({ "": "All", ...Object.fromEntries(categories.map((c) => [c.id, c.name])) }, state.category);
    document.getElementById("f-album").innerHTML = optionsHtml({ "": "All", ...Object.fromEntries(albums.map((a) => [a.id, a.title])) }, state.album);
  }

  async function fetchItems(page) {
    let query = supabaseClient.from("memories").select(state.album ? "*, album_memories!inner(album_id)" : "*", { count: "exact" }).eq("family_id", family.id);
    if (state.album) query = query.eq("album_memories.album_id", state.album);
    if (state.category) query = query.eq("category_id", state.category);
    // Characters with a meaning in the filter language become wildcards.
    const text = state.search.trim().replace(/[%_,()."\\*:]/g, "_");
    if (text) query = query.or(`title.ilike.%${text}%,caption.ilike.%${text}%,location.ilike.%${text}%`);
    return fetchPage(query.order("uploaded_at", { ascending: false }).order("id"), page);
  }

  async function load() {
    const result = await fetchItems(state.page);
    if (result.pastEnd) { state.page -= 1; return load(); }
    items = result.rows;
    total = result.total;
    urls = await signedUrls(MEDIA_BUCKET, items.map((m) => m.thumb_path));
    document.getElementById("count").textContent = `${total} item${total === 1 ? "" : "s"}, newest first`;
    grid.innerHTML = items.length ? items.map((m, i) => `<figure class="media-card"><button type="button" data-open="${i}" aria-label="Open ${escapeHtml(m.title || m.caption || m.media_type)}">
        ${urls[m.thumb_path] ? `<img src="${escapeHtml(urls[m.thumb_path])}" alt="${escapeHtml(m.caption || m.title || "Family photo")}" loading="lazy" />` : '<span class="media-blank"><i data-lucide="video"></i></span>'}
        ${m.media_type === "video" ? '<span class="play"><i data-lucide="play"></i></span>' : ""}</button>
        ${m.title || m.caption || (parent && m.visibility === "visitors") ? `<figcaption>${m.title ? `<strong>${escapeHtml(m.title)}</strong>` : ""}${m.caption ? `<span>${escapeHtml(m.caption)}</span>` : ""}${parent && m.visibility === "visitors" ? '<span class="pill pill-ok">Visitors can see this</span>' : ""}</figcaption>` : ""}</figure>`).join("")
      : '<div class="card empty-state"><p>No photos or videos here yet.</p></div>';
    renderPagination(document.getElementById("pages"), { page: state.page, total, onChange: (page) => { state.page = page; safeLoad().then(() => window.scrollTo(0, 0)); } });
    refreshIcons();
    return undefined;
  }
  const safeLoad = () => load().catch((error) => { grid.innerHTML = `<p class="error-message">${escapeHtml(friendlyError(error))}</p>`; });

  // ---------- Viewer ----------
  async function openViewer(index) {
    const dialog = document.createElement("dialog");
    dialog.className = "viewer";
    dialog.setAttribute("aria-label", "Viewer");
    dialog.tabIndex = -1;
    document.body.append(dialog);
    dialog.addEventListener("close", () => dialog.remove());

    let ticket = 0;
    const show = async () => {
      const mine = ++ticket;
      const m = items[index];
      const position = (state.page - 1) * PAGE_SIZE + index + 1;
      dialog.innerHTML = `<div class="viewer-bar"><span>${position} of ${total}</span><button type="button" class="icon-btn" data-v="close" aria-label="Close"><i data-lucide="x"></i></button></div>
        <div class="viewer-stage"><p>Loading...</p></div>
        <button type="button" class="icon-btn viewer-prev" data-v="prev" aria-label="Previous"${position === 1 ? " disabled" : ""}><i data-lucide="chevron-left"></i></button>
        <button type="button" class="icon-btn viewer-next" data-v="next" aria-label="Next"${position === total ? " disabled" : ""}><i data-lucide="chevron-right"></i></button>
        <div class="viewer-info">${m.title ? `<h2>${escapeHtml(m.title)}</h2>` : ""}${m.caption ? `<p>${escapeHtml(m.caption)}</p>` : ""}
          <p class="viewer-meta">${escapeHtml(categories.find((c) => c.id === m.category_id)?.name || "")} · Uploaded ${formatDateTime(m.uploaded_at)}${m.original_date ? ` · Taken ${formatDay(m.original_date)}` : ""}${m.location ? ` · ${escapeHtml(m.location)}` : ""}</p>
          ${parent ? `<p class="viewer-meta">${VISIBILITY[m.visibility]} <button type="button" class="btn-link" data-v="edit">Edit</button><button type="button" class="btn-link" data-v="delete">Delete</button></p>` : ""}</div>`;
      refreshIcons();
      dialog.focus(); // the button just used was redrawn; keep the arrow keys working
      const stage = dialog.querySelector(".viewer-stage");
      try {
        const url = (await signedUrls(MEDIA_BUCKET, [m.storage_path]))[m.storage_path];
        if (mine !== ticket) return; // already moved on
        if (!url) throw new Error("This file is no longer available.");
        stage.innerHTML = m.media_type === "video" ? `<video src="${escapeHtml(url)}" controls autoplay playsinline></video>` : `<img src="${escapeHtml(url)}" alt="${escapeHtml(m.caption || m.title || "Family photo")}" />`;
      } catch (error) {
        stage.innerHTML = `<p>${escapeHtml(friendlyError(error))}</p>`;
      }
    };
    // Moving past the edge of a page loads the next or previous page.
    let turning = false;
    const move = async (step) => {
      if (turning) return;
      const position = (state.page - 1) * PAGE_SIZE + index + step;
      if (position < 0 || position >= total) return;
      const page = Math.floor(position / PAGE_SIZE) + 1;
      if (page !== state.page) { turning = true; state.page = page; await safeLoad(); turning = false; }
      index = Math.min(position % PAGE_SIZE, items.length - 1);
      if (items.length) show(); else dialog.close();
    };
    dialog.addEventListener("click", (e) => {
      const action = e.target.closest("[data-v]")?.dataset.v;
      if (action === "close") dialog.close();
      if (action === "prev") move(-1);
      if (action === "next") move(1);
      if (action === "edit") { dialog.close(); openEdit(items[index]); }
      if (action === "delete" && confirm("Delete this for good? The file is removed too.")) deleteItem(items[index]).then(() => dialog.close(), (error) => alert(friendlyError(error)));
    });
    dialog.addEventListener("keydown", (e) => { if (e.key === "ArrowLeft") move(-1); if (e.key === "ArrowRight") move(1); });
    dialog.showModal();
    show();
  }

  async function deleteItem(m) {
    await run(supabaseClient.from("memories").delete().eq("id", m.id));
    await removeFiles(MEDIA_BUCKET, [m.storage_path, m.thumb_path]);
    await load();
  }

  const sharedFields = (m) => [
    { name: "category_id", label: "Category", type: "select", options: Object.fromEntries(categories.map((c) => [c.id, c.name])), value: m?.category_id || categories.find((c) => c.name === "General Gallery")?.id },
    { name: "visibility", label: "Who can see it", type: "select", options: VISIBILITY, value: m?.visibility || "private" },
    albums.length && { name: "albums", label: "Albums", type: "checks", options: Object.fromEntries(albums.map((a) => [a.id, a.title])), value: m?.albumIds },
    { name: "original_date", label: "When it happened (optional)", type: "date", value: m?.original_date },
    { name: "location", label: "Place (optional)", value: m?.location, maxlength: 200 },
  ].filter(Boolean);
  const sharedValues = (form) => ({ category_id: form.get("category_id"), visibility: form.get("visibility"), original_date: form.get("original_date") || null, location: textOrNull(form, "location") });

  async function openEdit(m) {
    const inAlbums = (await run(supabaseClient.from("album_memories").select("album_id").eq("memory_id", m.id))).map((a) => a.album_id);
    openFormDialog({
      title: "Edit details",
      fields: [{ name: "title", label: "Title (optional)", value: m.title, maxlength: 150 }, { name: "caption", label: "Caption (optional)", type: "textarea", value: m.caption, maxlength: 1000 }, ...sharedFields({ ...m, albumIds: inAlbums })],
      onSubmit: async (form) => {
        await run(supabaseClient.from("memories").update({ title: textOrNull(form, "title"), caption: textOrNull(form, "caption"), ...sharedValues(form) }).eq("id", m.id));
        const chosen = form.getAll("albums");
        const removed = inAlbums.filter((a) => !chosen.includes(a));
        const added = chosen.filter((a) => !inAlbums.includes(a));
        if (removed.length) await run(supabaseClient.from("album_memories").delete().eq("memory_id", m.id).in("album_id", removed));
        if (added.length) await run(supabaseClient.from("album_memories").insert(added.map((a) => ({ album_id: a, memory_id: m.id, family_id: family.id }))));
        await load();
      },
    });
  }

  // ---------- Upload ----------
  function openUpload() {
    const dialog = createDialog("Upload photos and videos", `<form>${dropzoneHtml([...IMAGE_TYPES, ...VIDEO_TYPES], "Add photos or videos")}
      <ul class="upload-list"></ul>${sharedFields().map(fieldHtml).join("")}
      <div class="dialog-actions"><button type="submit" class="btn">Upload</button><button type="button" class="btn btn-secondary" data-close>Close</button></div><p class="form-message" role="status"></p></form>`, true);
    const form = dialog.querySelector("form");
    const list = dialog.querySelector(".upload-list");
    const queue = [];
    let busy = false;
    dialog.addEventListener("cancel", (e) => { if (busy) e.preventDefault(); });
    dialog.addEventListener("close", () => queue.forEach((q) => URL.revokeObjectURL(q.url)));

    wireDropzone(dialog.querySelector(".dropzone"), (files) => {
      if (busy) return;
      const problems = [];
      for (const file of files) {
        const video = VIDEO_TYPES.includes(file.type);
        if (!video && !IMAGE_TYPES.includes(file.type)) { problems.push(`${file.name}: use JPG, PNG, WebP, MP4, MOV or WebM.`); continue; }
        if (video && file.size > MAX_MEDIA_MB * 1024 * 1024) { problems.push(`${file.name}: videos can be up to ${MAX_MEDIA_MB} MB.`); continue; }
        const url = URL.createObjectURL(file);
        const li = document.createElement("li");
        li.innerHTML = `${video ? `<video src="${url}" muted playsinline preload="metadata"></video>` : `<img src="${url}" alt="" />`}
          <div><span class="file-name">${escapeHtml(file.name)} (${formatSize(file.size)})</span><input type="text" maxlength="1000" placeholder="Caption (optional)" aria-label="Caption for ${escapeHtml(file.name)}" /><progress max="1" value="0" hidden></progress><small class="error-message"></small></div>
          <button type="button" class="icon-btn" aria-label="Remove ${escapeHtml(file.name)}"><i data-lucide="x"></i></button>`;
        const entry = { file, video, url, li };
        li.querySelector("button").addEventListener("click", () => { queue.splice(queue.indexOf(entry), 1); URL.revokeObjectURL(url); li.remove(); });
        queue.push(entry);
        list.append(li);
      }
      refreshIcons();
      showMessage(form.querySelector(".form-message"), problems.join(" "));
    });

    wireForm(form, async (data) => {
      if (!queue.length) throw new Error("Choose at least one photo or video first.");
      busy = true;
      list.querySelectorAll("button").forEach((b) => { b.disabled = true; });
      let failed = 0;
      try {
        for (const entry of queue.slice()) {
          const bar = entry.li.querySelector("progress");
          const paths = [];
          bar.hidden = false;
          entry.li.querySelector("small").textContent = "";
          try {
            const [full, thumb] = entry.video ? [entry.file, await videoPoster(entry.file)] : await prepareImage(entry.file);
            const extension = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov" }[full.type] || "jpg";
            const mainPath = newFilePath(family.id, "memories", extension);
            const thumbPath = thumb ? newFilePath(family.id, "memories", "jpg") : null;
            paths.push(mainPath, thumbPath);
            await uploadFile(MEDIA_BUCKET, mainPath, full, (p) => { bar.value = p * 0.9; });
            if (thumb) await uploadFile(MEDIA_BUCKET, thumbPath, thumb);
            const saved = await run(supabaseClient.from("memories").insert({
              family_id: family.id, media_type: entry.video ? "video" : "image", caption: entry.li.querySelector("input").value.trim() || null,
              storage_path: mainPath, thumb_path: thumbPath, ...sharedValues(data),
            }).select("id").single());
            const chosen = data.getAll("albums");
            if (chosen.length) await run(supabaseClient.from("album_memories").insert(chosen.map((a) => ({ album_id: a, memory_id: saved.id, family_id: family.id }))));
            paths.length = 0;
            queue.splice(queue.indexOf(entry), 1);
            entry.li.remove();
          } catch (error) {
            failed += 1;
            bar.hidden = true;
            entry.li.querySelector("small").textContent = friendlyError(error);
            await removeFiles(MEDIA_BUCKET, paths).catch(() => {}); // no half-finished files left behind
          }
        }
      } finally {
        busy = false;
        list.querySelectorAll("button").forEach((b) => { b.disabled = false; });
      }
      state.page = 1;
      await load();
      if (failed) throw new Error(`${failed} could not be uploaded. They are still listed, so you can try again.`);
      dialog.close();
    });
  }

  // ---------- Albums and categories ----------
  function openOrganise() {
    const row = (kind, r, label) => `<li class="list-row"><span><strong>${escapeHtml(label)}</strong>${kind === "album" ? `<small>${VISIBILITY[r.visibility]}</small>` : ""}</span><span><button type="button" class="btn-link" data-edit-${kind}="${r.id}">Edit</button><button type="button" class="btn-link" data-delete-${kind}="${r.id}">Delete</button></span></li>`;
    const dialog = createDialog("Albums and categories", `<h3>Albums</h3><ul>${albums.map((a) => row("album", a, a.title)).join("") || '<li class="empty-note">No albums yet.</li>'}</ul><button type="button" class="btn btn-secondary" data-edit-album="">Add an album</button>
      <h3 class="section">Categories</h3><ul>${categories.map((c) => row("category", c, c.name)).join("")}</ul><button type="button" class="btn btn-secondary" data-edit-category="">Add a category</button>`);
    const refresh = async () => { await loadLists(); await load(); };
    dialog.addEventListener("click", async (e) => {
      const d = e.target.dataset;
      if (d.editAlbum !== undefined) {
        const album = albums.find((a) => a.id === d.editAlbum);
        dialog.close();
        openFormDialog({
          title: album ? "Edit album" : "Add an album",
          fields: [{ name: "title", label: "Album name", value: album?.title, required: true, maxlength: 150 }, { name: "description", label: "Description (optional)", type: "textarea", value: album?.description, maxlength: 1000 }, { name: "visibility", label: "Who can see the album", type: "select", options: VISIBILITY, value: album?.visibility, hint: "Private photos stay private, even inside a shared album." }],
          onSubmit: async (form) => {
            const values = { title: form.get("title").trim(), description: textOrNull(form, "description"), visibility: form.get("visibility") };
            await run(album ? supabaseClient.from("albums").update(values).eq("id", album.id) : supabaseClient.from("albums").insert({ ...values, family_id: family.id }));
            await refresh();
          },
        });
      }
      if (d.editCategory !== undefined) {
        const category = categories.find((c) => c.id === d.editCategory);
        dialog.close();
        openFormDialog({
          title: category ? "Rename category" : "Add a category", fields: [{ name: "name", label: "Category name", value: category?.name, required: true, maxlength: 60 }],
          onSubmit: async (form) => {
            const values = { name: form.get("name").trim() };
            await run(category ? supabaseClient.from("photo_categories").update(values).eq("id", category.id) : supabaseClient.from("photo_categories").insert({ ...values, family_id: family.id }));
            await refresh();
          },
        });
      }
      const table = d.deleteAlbum ? "albums" : d.deleteCategory ? "photo_categories" : null;
      if (table && confirm(d.deleteAlbum ? "Delete this album? Its photos stay in the gallery." : "Delete this category? It must be empty.")) {
        await runAction(e.target, async () => {
          await run(supabaseClient.from(table).delete().eq("id", d.deleteAlbum || d.deleteCategory));
          if ([state.album, state.category].includes(d.deleteAlbum || d.deleteCategory)) Object.assign(state, { album: "", category: "", page: 1 });
          dialog.close();
          await refresh();
        });
      }
    });
  }

  grid.addEventListener("click", (e) => { const b = e.target.closest("[data-open]"); if (b) openViewer(Number(b.dataset.open)); });
  [["f-category", "category"], ["f-album", "album"]].forEach(([id, key]) => document.getElementById(id).addEventListener("change", (e) => { state[key] = e.target.value; state.page = 1; safeLoad(); }));
  let timer;
  document.getElementById("f-search").addEventListener("input", (e) => { clearTimeout(timer); timer = setTimeout(() => { state.search = e.target.value; state.page = 1; safeLoad(); }, 300); });
  document.getElementById("upload")?.addEventListener("click", openUpload);
  document.getElementById("organise")?.addEventListener("click", openOrganise);
  await loadLists();
  await load();
  if (parent && openedWithNew()) openUpload();
}));
