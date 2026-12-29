// ==========================================================
// Boncoeur Family — Shared navigation
//
// Sidebar on desktop, slide-in menu on phones. Each page has
// <div id="nav-placeholder"></div> and calls renderNav(session).
// Hiding a link is only tidiness; the database decides who sees what.
// ==========================================================

const PARENT = ["parent"];
const HOUSEHOLD = ["parent", "kid"];
const ALL = ["parent", "kid", "visitor"];

const NAV_LINKS = [
  { href: "dashboard.html", label: "Dashboard", icon: "layout-dashboard", roles: ALL },
  { href: "my-schedule.html", label: "My Schedule", icon: "calendar-check", roles: PARENT },
  { href: "schedule.html", label: "Family Schedule", icon: "calendar-days", roles: HOUSEHOLD },
  { href: "tasks.html", label: "Tasks", icon: "list-checks", roles: HOUSEHOLD },
  { href: "reminders.html", label: "Reminders", icon: "bell-ring", roles: HOUSEHOLD },
  { href: "members.html", label: "Family Members", icon: "users", roles: HOUSEHOLD },
  { href: "achievements.html", label: "Achievements", icon: "award", roles: HOUSEHOLD },
  { href: "petty-cash.html", label: "Petty Cash", icon: "wallet", roles: PARENT },
  { href: "savings.html", label: "Savings", icon: "piggy-bank", roles: PARENT },
  { href: "gallery.html", label: "Gallery", icon: "images", roles: ALL },
  { href: "documents.html", label: "Documents", icon: "folder-lock", roles: HOUSEHOLD },
  { href: "possessions.html", label: "Possessions", icon: "house", roles: HOUSEHOLD },
  { href: "announcements.html", label: "Announcements", icon: "megaphone", roles: ALL },
  { href: "reports.html", label: "Reports", icon: "file-text", roles: ALL },
  { href: "analytics.html", label: "Analytics", icon: "chart-column", roles: PARENT },
  { href: "logs.html", label: "Logs", icon: "scroll-text", roles: PARENT },
  { href: "settings.html", label: "Settings", icon: "settings", roles: ALL },
];

function renderNav(session) {
  const { member, family, role, memberships } = session;
  const currentPage = window.location.pathname.split("/").pop().replace(/(\.html)?$/, ".html");

  const linksHtml = NAV_LINKS.filter((link) => link.roles.includes(role)).map((link) => {
    const current = link.href === currentPage ? ' aria-current="page"' : "";
    return `<a class="nav-link" href="${link.href}"${current}><i data-lucide="${link.icon}"></i>${link.label}</a>`;
  }).join("");

  // Only people in several families (e.g. a visiting aunt) see this.
  const switcherHtml = memberships.length > 1 ? `
    <label class="sr-only" for="family-switcher">Family</label>
    <select id="family-switcher" class="nav-switcher">
      ${optionsHtml(Object.fromEntries(memberships.map((m) => [m.family_id, m.family.name])), family.id)}
    </select>` : "";

  document.getElementById("nav-placeholder").innerHTML = `
    <header class="topbar">
      <a href="dashboard.html" class="brand"><img src="assets/logo.svg" alt="" />${escapeHtml(family.name)}</a>
      <button type="button" id="nav-toggle" class="icon-btn" aria-label="Menu" aria-expanded="false" aria-controls="sidebar"><i data-lucide="menu"></i></button>
    </header>
    <div class="nav-backdrop" id="nav-backdrop"></div>
    <aside class="sidebar" id="sidebar">
      <a href="dashboard.html" class="brand"><img src="assets/logo.svg" alt="" />${escapeHtml(family.name)}</a>
      ${switcherHtml}
      <nav class="nav-links" aria-label="Main">${linksHtml}</nav>
      <div class="nav-user">
        <span class="avatar">${escapeHtml(initials(member.full_name))}</span>
        <span class="nav-user-name">${escapeHtml(member.full_name)}<small>${ROLE_LABELS[role]}</small></span>
        <button type="button" id="notifications-btn" class="icon-btn" aria-label="Notifications"><i data-lucide="bell"></i><span id="unread" class="unread" hidden></span></button>
        <button type="button" id="logout-btn" class="icon-btn" aria-label="Log out" title="Log out"><i data-lucide="log-out"></i></button>
      </div>
    </aside>`;
  refreshIcons();

  document.getElementById("logout-btn").addEventListener("click", logout);
  document.getElementById("family-switcher")?.addEventListener("change", (e) => {
    localStorage.setItem(ACTIVE_FAMILY_KEY, e.target.value);
    window.location.href = "dashboard.html";
  });

  const toggle = document.getElementById("nav-toggle");
  const setOpen = (open) => {
    document.body.classList.toggle("nav-open", open);
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle.addEventListener("click", () => setOpen(!document.body.classList.contains("nav-open")));
  document.getElementById("nav-backdrop").addEventListener("click", () => setOpen(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") setOpen(false); });
  document.querySelector(".nav-link[aria-current]")?.scrollIntoView({ block: "nearest" });
  wireNotifications(session);
}

// ---------- Notifications ----------

async function wireNotifications({ user, family }) {
  const badge = document.getElementById("unread");
  const load = async () => {
    const { data } = await supabaseClient.from("notifications").select("*")
      .eq("family_id", family.id).order("created_at", { ascending: false }).limit(20);
    const unread = (data || []).filter((n) => !n.read_at).length;
    badge.hidden = unread === 0;
    badge.textContent = unread;
    document.getElementById("notifications-btn").setAttribute("aria-label", `Notifications, ${unread} new`);
    return data || [];
  };
  document.getElementById("notifications-btn").addEventListener("click", async () => {
    const items = await load();
    openInfoDialog("Notifications", items.length
      ? `<ul>${items.map((n) => `<li class="list-row"><a href="${escapeHtml(n.link || "dashboard.html")}" class="plain-link${n.read_at ? "" : " is-new"}"><strong>${escapeHtml(n.title)}</strong><small>${escapeHtml(n.body)} · ${formatDateTime(n.created_at)}</small></a></li>`).join("")}</ul>`
      : '<p class="empty-note">Nothing new.</p>');
    await supabaseClient.from("notifications").update({ read_at: new Date().toISOString() }).eq("family_id", family.id).is("read_at", null);
    load();
  });
  load();
  supabaseClient.channel("notifications")
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${user.id}` }, load)
    .subscribe();
}

// Turns <i data-lucide="..."> into icons. Call after adding new HTML.
function refreshIcons() {
  if (window.lucide) lucide.createIcons();
}
