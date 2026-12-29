// ==========================================================
// Boncoeur Family — Dashboards for parents, kids and visitors
//
// Each card loads by itself, so one slow or failing card never blocks
// the others.
// ==========================================================

function dashboardCard(id, title, link = "", wide = false) {
  return `<section class="card${wide ? " card-wide" : ""}"><div class="card-head"><h2>${title}</h2>${link}</div><div id="${id}"><p class="empty-note">Loading...</p></div></section>`;
}

async function fillCard(id, load) {
  const el = document.getElementById(id);
  try {
    await load(el);
  } catch (error) {
    el.innerHTML = `<p class="error-message">${escapeHtml(friendlyError(error))}</p>`;
  }
  refreshIcons();
}

function statHtml(value, label, href) {
  return `<a class="stat" href="${href}"><strong>${value}</strong><span>${label}</span></a>`;
}

document.addEventListener("DOMContentLoaded", () => startPage(ALL, async (session) => {
  const { member, family, role } = session;
  const today = toDateString(familyToday(family));
  const page = document.querySelector(".page-content");
  const head = `<div class="page-head"><div><h1>Hello, ${escapeHtml(member.full_name.split(" ")[0])}</h1><p class="text-muted">${formatDay(today)}</p></div>`;
  const more = (href, label = "See all") => `<a href="${href}">${label}</a>`;

  if (role === "visitor") {
    page.innerHTML = `${head}</div><div class="dashboard">${dashboardCard("memories", "Shared memories", more("gallery.html"), true)}${dashboardCard("announcements", "Announcements", more("announcements.html"))}${dashboardCard("reports", "Family reports", more("reports.html"))}</div>`;
    await Promise.all([
      fillCard("memories", (el) => recentMemories(el, family)), fillCard("announcements", (el) => recentAnnouncements(el, family)),
      fillCard("reports", async (el) => {
        const rows = await run(supabaseClient.from("report_publications").select("id, title, published_at").eq("family_id", family.id).order("published_at", { ascending: false }).limit(4));
        el.innerHTML = rows.length ? `<ul>${rows.map((r) => `<li class="list-row"><a class="plain-link" href="reports.html"><strong>${escapeHtml(r.title)}</strong><small>${formatDateTime(r.published_at)}</small></a></li>`).join("")}</ul>` : '<p class="empty-note">No reports published yet.</p>';
      }),
    ]);
    return;
  }

  await ensureRepeating(family);
  const parent = role === "parent";
  page.innerHTML = `${head}${parent ? `<div class="page-actions">
      <a class="btn btn-auto" href="tasks.html?new"><i data-lucide="plus"></i>Task</a><a class="btn btn-auto btn-secondary" href="schedule.html?new">Event</a>
      <a class="btn btn-auto btn-secondary" href="gallery.html?new">Photo</a><a class="btn btn-auto btn-secondary" href="petty-cash.html?new">Expense</a></div>` : ""}</div>
    <div class="stats" id="stats"></div>
    <div class="dashboard">
      ${dashboardCard("reminders", "Reminders", more("reminders.html"))}
      ${dashboardCard("day", "Generated schedule", more("schedule.html", "Full schedule"))}
      ${parent ? dashboardCard("personal", "My schedule today", more("my-schedule.html")) : dashboardCard("my-tasks", "My open tasks", more("tasks.html"))}
      ${parent ? dashboardCard("kids", "Children's progress, last 30 days", more("members.html")) : dashboardCard("achievements", "My achievements", more("achievements.html"))}
      ${dashboardCard("birthdays", "Birthdays and important events", more("schedule.html"))}
      ${dashboardCard("announcements", "Announcements", more("announcements.html"))}
      ${dashboardCard("memories", "Recent memories", more("gallery.html"), true)}
    </div>`;

  const monthAgo = toDateString(addDays(familyToday(family), -30));
  const performance = supabaseClient.rpc("get_member_performance", { p_family_id: family.id, p_from: monthAgo, p_to: toDateString(addDays(familyToday(family), 14)) });
  const performanceRows = run(performance);

  const loadStats = () => fillCard("stats", async (el) => {
    const open = await fetchAll(() => supabaseClient.from("task_overview").select("id, display_status, verification_status").eq("family_id", family.id).or("status.in.(pending,in_progress),verification_status.eq.awaiting").order("id"));
    const overdue = open.filter((t) => t.display_status === "overdue").length;
    const pending = open.filter((t) => ["pending", "in_progress"].includes(t.display_status)).length;
    const waiting = open.filter((t) => t.verification_status === "awaiting").length;
    let html = statHtml(pending, "Pending tasks", "tasks.html") + statHtml(overdue, "Overdue", "tasks.html?show=overdue");
    if (parent) {
      const [[cash], [savings]] = await Promise.all([run(supabaseClient.from("petty_cash_balances").select("*").eq("family_id", family.id)), run(supabaseClient.from("savings_balances").select("*").eq("family_id", family.id))]);
      html += statHtml(waiting, "Waiting for your check", "tasks.html?show=verify") + statHtml(formatMoney(cash.balance, cash.currency), "Petty cash", "petty-cash.html") + statHtml(formatMoney(savings.balance, savings.currency), "Savings", "savings.html");
    } else {
      const mine = (await performanceRows)[0];
      html += statHtml(mine?.completed ?? 0, "Completed in 30 days", "tasks.html?show=completed") + statHtml(mine?.completion_percent == null ? "-" : `${mine.completion_percent}%`, "Completion", "members.html");
    }
    el.innerHTML = html;
  });

  await Promise.all([
    loadStats(),
    fillCard("reminders", (el) => renderReminderCard(el, session)),
    fillCard("day", (el) => renderDayCard(el, session, today)),
    fillCard("announcements", (el) => recentAnnouncements(el, family)),
    fillCard("memories", (el) => recentMemories(el, family)),
    fillCard("birthdays", async (el) => {
      const items = (await loadSchedule(family, today, toDateString(addDays(familyToday(family), 60)))).filter((i) => i.is_important).slice(0, 5);
      el.innerHTML = items.length ? `<ul>${items.map((i) => `<li class="list-row"><span><strong>${escapeHtml(i.title)}</strong><small>${formatDay(i.item_date)}</small></span></li>`).join("")}</ul>` : '<p class="empty-note">None in the next 60 days.</p>';
    }),
    parent && fillCard("personal", async (el) => {
      const rows = await run(supabaseClient.from("personal_schedules").select("*").eq("member_id", member.id).eq("schedule_date", today).order("seq"));
      el.innerHTML = rows.length ? `<ul>${rows.map((r) => `<li class="list-row${r.is_done ? " is-done" : ""}"><strong>${escapeHtml(r.title)}</strong>${r.is_done ? statusPill("completed") : ""}</li>`).join("")}</ul>` : '<p class="empty-note">Nothing planned for you today.</p>';
    }),
    parent && fillCard("kids", async (el) => {
      const [rows, household] = await Promise.all([performanceRows, loadHousehold(family)]);
      const kids = kidsOf(household);
      el.innerHTML = kids.length ? `<ul>${kids.map((k) => {
        const p = rows.find((r) => r.member_id === k.id);
        return `<li class="progress-row"><span><strong>${escapeHtml(k.full_name)}</strong><small>${p.completed} of ${p.total} done · ${p.achievement_count} achievement${p.achievement_count === 1 ? "" : "s"}</small></span>${progressHtml(p.completion_percent)}</li>`;
      }).join("")}</ul>` : '<p class="empty-note">Add your children on the Family Members page.</p>';
    }),
    !parent && fillCard("my-tasks", async (el) => {
      const load = async () => {
        const rows = await run(supabaseClient.from("task_overview").select("*").eq("family_id", family.id).in("status", ["pending", "in_progress"]).order("planned_date").order("seq").limit(8));
        el.innerHTML = rows.length ? `<ul>${rows.map((t) => `<li class="list-row"><span class="activity"><input type="checkbox" class="tick" data-tick="${t.id}" aria-label="Completed: ${escapeHtml(t.title)}" /><span><strong>${escapeHtml(t.title)}</strong><small>${formatDay(t.planned_date)}</small></span></span>${statusPill(t.display_status)}</li>`).join("")}</ul>` : '<p class="empty-note">All done. Well done!</p>';
      };
      wireTicks(el, async () => { await load(); loadStats(); });
      await load();
    }),
    !parent && fillCard("achievements", async (el) => {
      const rows = await run(supabaseClient.from("member_achievements").select("id, awarded_on, achievements(title)").eq("family_id", family.id).order("awarded_on", { ascending: false }).limit(4));
      el.innerHTML = rows.length ? `<ul>${rows.map((a) => `<li class="list-row"><span><strong>${escapeHtml(a.achievements.title)}</strong><small>${formatDay(a.awarded_on)}</small></span></li>`).join("")}</ul>` : '<p class="empty-note">Your achievements will appear here.</p>';
    }),
  ].filter(Boolean));
}));

async function recentMemories(el, family) {
  const rows = await run(supabaseClient.from("memories").select("*").eq("family_id", family.id).order("uploaded_at", { ascending: false }).limit(6));
  const urls = await signedUrls(MEDIA_BUCKET, rows.map((m) => m.thumb_path));
  el.innerHTML = rows.length ? `<div class="thumb-row">${rows.map((m) => `<a href="gallery.html" class="thumb">${urls[m.thumb_path] ? `<img src="${escapeHtml(urls[m.thumb_path])}" alt="${escapeHtml(m.caption || m.title || "Family memory")}" loading="lazy" />` : '<i data-lucide="video"></i>'}</a>`).join("")}</div>` : '<p class="empty-note">No photos yet.</p>';
}

async function recentAnnouncements(el, family) {
  const rows = await run(supabaseClient.from("announcements").select("*").eq("family_id", family.id).eq("is_published", true).order("created_at", { ascending: false }).limit(3));
  el.innerHTML = rows.length ? `<ul>${rows.map((a) => `<li class="list-row"><a class="plain-link" href="announcements.html"><strong>${escapeHtml(a.title)}</strong><small>${formatDateTime(a.created_at)}</small></a></li>`).join("")}</ul>` : '<p class="empty-note">No announcements yet.</p>';
}
