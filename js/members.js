// ==========================================================
// Boncoeur Family — Family members
//
// Parents add people, invite them, create logins for children without
// an email, change roles and deactivate. Kids see the household only.
// The database enforces all of it (see the families_and_members
// migration), including "a family always keeps one parent".
// ==========================================================

let session;
let members = [];
let invitations = [];
let performance = [];
let photos = {};

document.addEventListener("DOMContentLoaded", async () => {
  session = await requireMember(["parent", "kid"]);
  if (!session) return;
  renderNav(session);

  if (session.role === "parent") {
    document.getElementById("parent-tools").hidden = false;
    document.getElementById("invitations-section").hidden = false;
    wireForms();
  }
  document.getElementById("period").addEventListener("change", loadMembers);
  document.getElementById("members").addEventListener("click", onMemberAction);
  document.getElementById("waiting").addEventListener("click", onWaitingAction);
  document.getElementById("invitations").addEventListener("click", onInvitationAction);
  document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => b.closest("dialog").close()));
  await loadMembers();
});

async function loadMembers() {
  const box = document.getElementById("members");
  try {
    members = await run(supabaseClient.from("family_members").select("*").eq("family_id", session.family.id).order("created_at"));
    const today = familyToday(session.family);
    const days = Number(document.getElementById("period").value);
    [performance, photos] = await Promise.all([
      run(supabaseClient.rpc("get_member_performance", { p_family_id: session.family.id, p_from: toDateString(addDays(today, -days)), p_to: toDateString(addDays(today, 60)) })),
      signedUrls(MEDIA_BUCKET, members.map((m) => m.photo_path)),
    ]);
    if (session.role === "parent") {
      invitations = await run(supabaseClient.from("invitations")
        .select("id, email, role, full_name, member_id, expires_at")
        .eq("family_id", session.family.id).is("accepted_at", null).is("revoked_at", null)
        .gt("expires_at", new Date().toISOString()).order("created_at", { ascending: false }));
      renderInvitations();
    }
  } catch (error) {
    box.innerHTML = `<p class="error-message">${escapeHtml(friendlyError(error))}</p>`;
    return;
  }
  renderWaiting(members.filter((m) => m.is_pending));
  box.innerHTML = members.filter((m) => !m.is_pending).map(memberCardHtml).join("");
  refreshIcons();
}

function memberCardHtml(m) {
  const parent = session.role === "parent";
  const isMe = m.id === session.member.id;
  let access = "";
  if (parent) {
    if (!m.is_active) access = `<span class="pill">Deactivated</span>`;
    else if (m.username) access = `<span class="pill pill-ok">Username: ${escapeHtml(m.username)}</span>`;
    else if (m.user_id) access = `<span class="pill pill-ok">Has a login</span>`;
    else access = `<span class="pill pill-warn">No login yet</span>`;
  }

  const actions = [];
  const p = m.is_active ? performance.find((x) => x.member_id === m.id) : null;
  if (p) actions.push(["details", "Achievements and open tasks"]);
  if (parent) {
    actions.push(["edit", "Edit"]);
    if (m.is_active && !m.user_id) {
      actions.push(["invite", "Invite by email"]);
      if (m.role === "kid") actions.push(["login", "Create username"]);
    }
    if (m.is_active && m.username) actions.push(["login", "New password"]);
    if (!isMe) actions.push(["toggle", m.is_active ? "Deactivate" : "Reactivate"]);
  }

  return `<article class="card member-card${m.is_active ? "" : " is-inactive"}">
    ${photos[m.photo_path] ? `<img class="avatar avatar-lg" src="${escapeHtml(photos[m.photo_path])}" alt="" />` : `<span class="avatar avatar-lg">${escapeHtml(initials(m.full_name))}</span>`}
    <div>
      <h3>${escapeHtml(m.full_name)}${isMe ? ' <small>(you)</small>' : ""}</h3>
      <p class="text-muted">${ROLE_LABELS[m.role]} · ${RELATIONSHIP_LABELS[m.relationship]}</p>
      ${m.date_of_birth ? `<p class="text-muted">Born ${formatDay(m.date_of_birth)}</p>` : ""}
      ${access}
    </div>
    ${p && m.role === "kid" ? `<div class="member-stats"><dl><div><dt>Planned</dt><dd>${p.total}</dd></div><div><dt>Completed</dt><dd>${p.completed}</dd></div><div><dt>Pending</dt><dd>${p.pending}</dd></div><div><dt>Overdue</dt><dd>${p.overdue}</dd></div><div><dt>Awards</dt><dd>${p.achievement_count}</dd></div></dl>${progressHtml(p.completion_percent)}</div>` : ""}
    ${actions.length ? `<div class="card-actions">${actions.map(([a, label]) => `<button type="button" class="btn-link" data-action="${a}" data-id="${m.id}">${label}</button>`).join("")}</div>` : ""}
  </article>`;
}

function renderInvitations() {
  document.getElementById("invitations").innerHTML = invitations.length
    ? invitations.map((i) => `<li class="list-row">
        <span><strong>${escapeHtml(i.full_name)}</strong><small>${escapeHtml(i.email)} · ${ROLE_LABELS[i.role]} · expires ${formatDateTime(i.expires_at)}</small></span>
        <button type="button" class="btn-link" data-revoke="${i.id}">Cancel invitation</button></li>`).join("")
    : `<li class="empty-note">No invitations waiting.</li>`;
}

// People who registered by themselves. They are visitors and see nothing
// until a parent lets them in.
function renderWaiting(list) {
  document.getElementById("waiting-section").hidden = list.length === 0;
  document.getElementById("waiting").innerHTML = list.map((m) => `<li class="list-row"><span><strong>${escapeHtml(m.full_name)}</strong><small>Registered ${formatDateTime(m.created_at)}</small></span>
    <span class="waiting-actions"><select aria-label="Role for ${escapeHtml(m.full_name)}">${optionsHtml({ visitor: "Visitor", kid: "Kid", parent: "Parent" })}</select><button type="button" class="btn btn-auto" data-allow="${m.id}">Let in</button><button type="button" class="btn-link" data-decline="${m.id}">Decline</button></span></li>`).join("");
}

async function onWaitingAction(e) {
  const { allow, decline } = e.target.dataset;
  if (!allow && !decline) return;
  const m = members.find((x) => x.id === (allow || decline));
  const role = e.target.closest("li").querySelector("select").value;
  if (allow && role === "parent" && !confirm(`Give ${m.full_name} full parent access, including money and documents?`)) return;
  await runAction(e.target, () => run(supabaseClient.from("family_members").update(allow ? { role, is_active: true } : { is_pending: false }).eq("id", m.id)));
  await loadMembers();
}

async function openMemberDetails(m) {
  const [awards, open] = await Promise.all([
    run(supabaseClient.from("member_achievements").select("id, awarded_on, note, achievements(title)").eq("member_id", m.id).eq("status", "awarded").order("awarded_on", { ascending: false }).limit(20)),
    run(supabaseClient.from("task_overview").select("*").eq("assigned_to", m.id).in("status", ["pending", "in_progress"]).lte("planned_date", toDateString(familyToday(session.family))).order("due_date").limit(100)),
  ]);
  openInfoDialog(m.full_name, `<h3>Recent achievements</h3><ul>${awards.map((a) => `<li class="list-row"><span><strong>${escapeHtml(a.achievements.title)}</strong><small>${formatDay(a.awarded_on)}${a.note ? ` · ${escapeHtml(a.note)}` : ""}</small></span></li>`).join("") || '<li class="empty-note">None yet.</li>'}</ul>
    <h3 class="section">Still to finish</h3><ul>${open.map((t) => `<li class="list-row"><span><strong>${escapeHtml(t.title)}</strong><small>Planned ${formatDay(t.original_date)} · due ${formatDay(t.due_date)}${t.days_overdue ? ` · ${t.days_overdue} day${t.days_overdue === 1 ? "" : "s"} overdue` : ""}${t.parent_comment ? ` · ${escapeHtml(t.parent_comment)}` : ""}</small></span>${statusPill(t.display_status)}</li>`).join("") || '<li class="empty-note">Everything is finished.</li>'}</ul>`, true);
}

// ---------- Actions ----------

function openDialog(id, values = {}) {
  const dialog = document.getElementById(id);
  const form = dialog.querySelector("form");
  form.reset();
  showMessage(form.querySelector(".form-message"), "");
  Object.entries(values).forEach(([name, value]) => { form.elements[name].value = value ?? ""; });
  dialog.showModal();
  return form;
}

async function onMemberAction(e) {
  const button = e.target.closest("[data-action]");
  if (!button) return;
  const m = members.find((x) => x.id === button.dataset.id);

  if (button.dataset.action === "details") {
    await runAction(button, () => openMemberDetails(m));
  } else if (button.dataset.action === "edit") {
    openDialog("member-dialog", { id: m.id, full_name: m.full_name, role: m.role, relationship: m.relationship, date_of_birth: m.date_of_birth });
    document.getElementById("member-dialog-title").textContent = "Edit member";
  } else if (button.dataset.action === "invite") {
    openInvite({ member_id: m.id, full_name: m.full_name, role: m.role, relationship: m.relationship });
  } else if (button.dataset.action === "login") {
    const form = openDialog("login-dialog", { member_id: m.id, username: m.username || "" });
    form.elements.username.readOnly = Boolean(m.username);
    document.getElementById("login-dialog-title").textContent = m.username ? `New password for ${m.full_name}` : `Create a login for ${m.full_name}`;
  } else if (button.dataset.action === "toggle") {
    if (m.is_active && !confirm(`Deactivate ${m.full_name}? They lose access straight away. Their history is kept.`)) return;
    button.disabled = true;
    const { error } = await supabaseClient.from("family_members").update({ is_active: !m.is_active }).eq("id", m.id);
    if (error) alert(friendlyError(error));
    await loadMembers();
  }
}

async function onInvitationAction(e) {
  const button = e.target.closest("[data-revoke]");
  if (!button) return;
  button.disabled = true;
  const { error } = await supabaseClient.rpc("revoke_invitation", { p_invitation_id: button.dataset.revoke });
  if (error) alert(friendlyError(error));
  await loadMembers();
}

function openInvite(values = { role: "kid" }) {
  openDialog("invite-dialog", values);
  document.getElementById("invite-form").hidden = false;
  document.getElementById("invite-result").hidden = true;
  // An existing member keeps the role and name already set for them.
  document.getElementById("invite-details").hidden = Boolean(values.member_id);
}

function wireForms() {
  document.getElementById("add-member-btn").addEventListener("click", () => {
    openDialog("member-dialog", { id: "", role: "kid", relationship: "son" });
    document.getElementById("member-dialog-title").textContent = "Add a member";
  });
  document.getElementById("invite-btn").addEventListener("click", () => openInvite());

  wireForm(document.getElementById("member-form"), async (form) => {
    const values = {
      full_name: form.get("full_name").trim(), role: form.get("role"),
      relationship: form.get("relationship"), date_of_birth: form.get("date_of_birth") || null,
    };
    const photo = form.get("photo");
    const old = members.find((m) => m.id === form.get("id"))?.photo_path;
    if (photo.size) {
      const [blob] = await prepareImage(photo, [400]);
      values.photo_path = await uploadFile(MEDIA_BUCKET, newFilePath(session.family.id, "members", "jpg"), blob);
    }
    await run(form.get("id")
      ? supabaseClient.from("family_members").update(values).eq("id", form.get("id"))
      : supabaseClient.from("family_members").insert({ ...values, family_id: session.family.id }));
    if (photo.size && old) await removeFiles(MEDIA_BUCKET, [old]).catch(() => {});
    document.getElementById("member-dialog").close();
    // Changing your own role changes what you may see.
    if (form.get("id") === session.member.id) window.location.reload();
    else await loadMembers();
  });

  wireForm(document.getElementById("invite-form"), async (form) => {
    const token = await run(supabaseClient.rpc("create_invitation", {
      p_family_id: session.family.id, p_email: form.get("email"), p_role: form.get("role"),
      p_full_name: form.get("full_name"), p_relationship: form.get("relationship"), p_member_id: form.get("member_id") || null,
    }));
    const link = pageUrl(`invite.html?token=${token}`);
    const text = `You're invited to join ${session.family.name}. Open this link within 7 days: ${link}`;
    document.getElementById("invite-link").value = link;
    document.getElementById("invite-email").href = `mailto:${encodeURIComponent(form.get("email").trim())}?subject=${encodeURIComponent("Join " + session.family.name)}&body=${encodeURIComponent(text)}`;
    document.getElementById("invite-whatsapp").href = `https://wa.me/?text=${encodeURIComponent(text)}`;
    document.getElementById("invite-form").hidden = true;
    document.getElementById("invite-result").hidden = false;
    await loadMembers();
  });

  document.getElementById("copy-link").addEventListener("click", async (e) => {
    const input = document.getElementById("invite-link");
    input.select();
    try {
      await navigator.clipboard.writeText(input.value);
      e.target.textContent = "Copied";
    } catch {
      e.target.textContent = "Press Ctrl+C";
    }
    setTimeout(() => { e.target.textContent = "Copy link"; }, 2000);
  });

  wireForm(document.getElementById("login-form"), async (form) => {
    const { error } = await supabaseClient.functions.invoke("child-login", {
      body: { member_id: form.get("member_id"), username: form.get("username"), password: form.get("password") },
    });
    if (error) {
      const details = await error.context?.json?.().catch(() => null);
      throw new Error(details?.error || "The login could not be saved. Please try again.");
    }
    await loadMembers();
    return "Saved. They can log in with this username and password.";
  });
}
