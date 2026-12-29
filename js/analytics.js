// ==========================================================
// Boncoeur Family — Analytics (parents only)
//
// Everything is worked out from real task records. A task counts from
// its original planned day; future and cancelled tasks don't count.
// "On time" means finished within the days first planned for it.
// Charts use Chart.js. The timeline is a plain table of days.
// ==========================================================

// Checked for colour-blind readers; labels always accompany colour.
const CHART_COLORS = { completed: "#1f8a66", pending: "#c08000", overdue: "#c0392b", ink: "#2a2f2c", muted: "#646a65", grid: "#e1dbd0", surface: "#fdfcf9" };
const MAX_TIMELINE_DAYS = 62;

document.addEventListener("DOMContentLoaded", () => startPage(PARENT, async ({ family }) => {
  const today = toDateString(familyToday(family));
  const household = await loadHousehold(family);
  const everyone = await run(supabaseClient.from("family_members").select("id, full_name, user_id, role").eq("family_id", family.id));
  const people = Object.fromEntries(everyone.map((m) => [m.id, m]));
  const charts = {};
  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Analytics</h1><p class="text-muted">How the family's activities are going.</p></div></div>
    <div class="toolbar filters"><label>From<input type="date" id="f-from" value="${toDateString(addDays(familyToday(family), -29))}" /></label><label>To<input type="date" id="f-to" value="${today}" /></label></div>
    <div id="error" class="error-message"></div>
    <div class="stats" id="cards"></div>
    <div class="chart-grid">
      <section class="card card-wide"><h2>Activity timeline</h2><p class="legend"><span class="key" style="background:${CHART_COLORS.completed}"></span>Completed <span class="key" style="background:${CHART_COLORS.pending}"></span>Pending <span class="key" style="background:${CHART_COLORS.overdue}"></span>Overdue or late days <span class="gantt-mark">✓</span>Day it was completed</p><div id="gantt"></div></section>
      <section class="card"><h2>Task status</h2><div class="chart"><canvas id="status-chart" role="img" aria-label="Tasks by status"></canvas></div><div id="status-table"></div></section>
      <section class="card"><h2>Completed activities by child</h2><div class="chart"><canvas id="member-chart" role="img" aria-label="Completed activities by child"></canvas></div><div id="member-table"></div></section>
      <section class="card"><h2 id="trend-title">Completion trend</h2><div class="chart"><canvas id="trend-chart" role="img" aria-label="Completion rate over time"></canvas></div></section>
      <section class="card"><h2>Activities by category</h2><div class="chart"><canvas id="category-chart" role="img" aria-label="Activities by category"></canvas></div></section>
      <section class="card"><h2>Who ticked activities as completed</h2><div id="attribution"></div></section>
      <section class="card"><h2>Achievement trend</h2><div class="chart"><canvas id="award-chart" role="img" aria-label="Achievements over time"></canvas></div></section>
    </div>`;
  const from = document.getElementById("f-from");
  const to = document.getElementById("f-to");

  function chart(id, config) {
    charts[id]?.destroy();
    const { options = {}, ...rest } = config;
    Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
    Chart.defaults.color = CHART_COLORS.muted;
    charts[id] = new Chart(document.getElementById(id), { ...rest, options: { responsive: true, maintainAspectRatio: false, animation: false, ...options, plugins: { legend: { display: false }, ...options.plugins } } });
  }
  const countAxis = { beginAtZero: true, ticks: { precision: 0 }, grid: { color: CHART_COLORS.grid }, border: { display: false } };
  const plainAxis = { grid: { display: false }, border: { color: CHART_COLORS.grid } };
  const percent = (part, whole) => (whole ? Math.round((100 * part) / whole) : null);
  const smallTable = (head, rows) => `<div class="table-wrap"><table class="data-table compact"><thead><tr>${head.map((h, i) => `<th${i ? ' class="num"' : ""}>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ' class="num"' : ""}>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

  async function load() {
    if (!from.value || !to.value || to.value < from.value) throw new Error("Choose a valid date range.");
    const [all, awards] = await Promise.all([
      fetchAll(() => supabaseClient.from("task_overview").select("*").eq("family_id", family.id).neq("status", "cancelled").gte("original_date", from.value).lte("original_date", to.value).order("original_date").order("seq")),
      fetchAll(() => supabaseClient.from("member_achievements").select("id, awarded_on").eq("family_id", family.id).eq("status", "awarded").gte("awarded_on", from.value).lte("awarded_on", to.value).order("awarded_on").order("id")),
    ]);
    all.forEach((t) => {
      const allowed = Math.round((new Date(t.due_date) - new Date(t.planned_date)) / 86400000);
      t.deadline = toDateString(addDays(new Date(t.original_date + "T00:00:00"), allowed));
      t.group = t.display_status === "in_progress" ? "pending" : t.display_status;
      t.completedOn = t.completed_at ? familyDate(t.completed_at, family) : null;
      t.isLate = t.completedOn > t.deadline;
    });
    const tasks = all.filter((t) => t.original_date <= today || t.status === "completed");
    const completed = tasks.filter((t) => t.status === "completed");
    const count = (g) => tasks.filter((t) => t.group === g).length;
    const late = completed.filter((t) => t.isLate).length;

    const byCategory = Object.keys(TASK_CATEGORIES).map((c) => {
      const list = tasks.filter((t) => t.category === c);
      return { name: TASK_CATEGORIES[c], total: list.length, done: list.filter((t) => t.status === "completed").length };
    }).filter((c) => c.total).sort((a, b) => b.total - a.total);
    const best = byCategory.slice().sort((a, b) => b.done / b.total - a.done / a.total || b.done - a.done)[0];
    const card = (value, label) => `<div class="stat"><strong>${escapeHtml(value)}</strong><span>${label}</span></div>`;
    document.getElementById("cards").innerHTML = card(tasks.length, "Planned activities") + card(completed.length, "Completed") + card(count("pending"), "Pending") + card(count("overdue"), "Overdue")
      + card(tasks.length ? `${percent(completed.length, tasks.length)}%` : "-", "Family completion rate") + card(best?.done ? `${best.name} (${percent(best.done, best.total)}%)` : "-", "Best category")
      + card(completed.length - late, "Completed on time") + card(late, "Completed late") + card(awards.length, "Achievements");

    drawTimeline(all);

    const statuses = ["completed", "pending", "overdue"];
    chart("status-chart", { type: "doughnut", data: { labels: statuses.map((s) => STATUS_LABELS[s]), datasets: [{ data: statuses.map(count), backgroundColor: statuses.map((s) => CHART_COLORS[s]), borderColor: CHART_COLORS.surface, borderWidth: 2 }] }, options: { cutout: "62%", plugins: { legend: { display: true, position: "bottom" } } } });
    document.getElementById("status-table").innerHTML = smallTable(["Status", "Tasks", "Share"], statuses.map((s) => [STATUS_LABELS[s], count(s), tasks.length ? `${percent(count(s), tasks.length)}%` : "-"]));

    const kids = everyone.filter((m) => tasks.some((t) => t.assigned_to === m.id) || (m.role === "kid" && household.some((h) => h.id === m.id))).map((m) => {
      const list = tasks.filter((t) => t.assigned_to === m.id);
      return { name: m.full_name, total: list.length, done: list.filter((t) => t.status === "completed").length };
    });
    chart("member-chart", { type: "bar", data: { labels: kids.map((k) => k.name), datasets: [{ label: "Completed", data: kids.map((k) => k.done), backgroundColor: CHART_COLORS.completed, borderRadius: 4, maxBarThickness: 32 }] }, options: { indexAxis: "y", scales: { x: countAxis, y: plainAxis } } });
    document.getElementById("member-table").innerHTML = smallTable(["Child", "Completed", "Planned", "Rate"], kids.map((k) => [k.name, k.done, k.total, k.total ? `${percent(k.done, k.total)}%` : "-"]));

    // Weeks for short periods, months for long ones.
    const monthly = (new Date(to.value) - new Date(from.value)) / 86400000 > 100;
    const bucketOf = (dateStr) => {
      if (monthly) return dateStr.slice(0, 7);
      const d = new Date(dateStr + "T00:00:00");
      return toDateString(addDays(d, -((d.getDay() + 6) % 7)));
    };
    const buckets = [];
    for (let d = new Date(from.value + "T00:00:00"); toDateString(d) <= to.value; d = addDays(d, 1)) { const b = bucketOf(toDateString(d)); if (buckets.at(-1) !== b) buckets.push(b); }
    const bucketLabels = buckets.map((b) => (monthly ? monthLabel(b) : new Date(b + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })));
    document.getElementById("trend-title").textContent = monthly ? "Completion rate by month" : "Completion rate by week";
    chart("trend-chart", {
      type: "line",
      data: { labels: bucketLabels, datasets: [{ label: "Completion rate", spanGaps: true, clip: false, data: buckets.map((b) => { const list = tasks.filter((t) => bucketOf(t.original_date) === b); return percent(list.filter((t) => t.status === "completed").length, list.length); }), borderColor: CHART_COLORS.completed, backgroundColor: CHART_COLORS.completed, borderWidth: 2, pointRadius: 4, pointHoverRadius: 6 }] },
      options: { interaction: { mode: "index", intersect: false }, plugins: { tooltip: { callbacks: { label: (c) => `${c.formattedValue}% completed` } } }, scales: { y: { ...countAxis, max: 100, ticks: { callback: (v) => `${v}%` } }, x: plainAxis } },
    });
    chart("category-chart", { type: "bar", data: { labels: byCategory.map((c) => c.name), datasets: [{ label: "Completed", data: byCategory.map((c) => c.done), backgroundColor: CHART_COLORS.completed }, { label: "Not completed", data: byCategory.map((c) => c.total - c.done), backgroundColor: "#cfc8ba" }].map((d) => ({ ...d, borderRadius: 4, maxBarThickness: 26, borderColor: CHART_COLORS.surface, borderWidth: 1 })) }, options: { indexAxis: "y", plugins: { legend: { display: true, position: "bottom" } }, scales: { x: { ...countAxis, stacked: true }, y: { ...plainAxis, stacked: true } } } });
    chart("award-chart", { type: "bar", data: { labels: bucketLabels, datasets: [{ label: "Achievements", data: buckets.map((b) => awards.filter((a) => bucketOf(a.awarded_on) === b).length), backgroundColor: CHART_COLORS.completed, borderRadius: 4, maxBarThickness: 32 }] }, options: { scales: { y: countAxis, x: plainAxis } } });

    // Who pressed the button, as opposed to who the task was for.
    const tickers = {};
    completed.forEach((t) => {
      const row = (tickers[t.completed_by || t.completed_by_name] ||= { name: t.completed_by_name, own: 0, everyone: 0, behalf: 0 });
      if (!t.assigned_to) row.everyone += 1;
      else if (people[t.assigned_to]?.user_id && people[t.assigned_to].user_id === t.completed_by) row.own += 1;
      else row.behalf += 1;
    });
    const rows = Object.values(tickers).sort((a, b) => b.own + b.everyone + b.behalf - (a.own + a.everyone + a.behalf));
    document.getElementById("attribution").innerHTML = rows.length ? smallTable(["Person", "Own tasks", "Everyone tasks", "On behalf of a child"], rows.map((r) => [r.name, r.own, r.everyone, r.behalf])) : '<p class="empty-note">Nothing completed in this period.</p>';
  }

  function drawTimeline(tasks) {
    const el = document.getElementById("gantt");
    // Long periods show their last two months, so days stay readable.
    let start = from.value;
    const earliest = toDateString(addDays(new Date(to.value + "T00:00:00"), -(MAX_TIMELINE_DAYS - 1)));
    const shortened = start < earliest;
    if (shortened) start = earliest;
    const days = [];
    for (let d = new Date(start + "T00:00:00"); toDateString(d) <= to.value; d = addDays(d, 1)) days.push(toDateString(d));
    const inRange = tasks.filter((t) => t.original_date >= start);
    const shown = inRange.slice(-150);
    if (!shown.length) { el.innerHTML = '<p class="empty-note">No activities in this period.</p>'; return; }

    const groups = [...everyone.filter((m) => shown.some((t) => t.assigned_to === m.id)).map((m) => [m.full_name, shown.filter((t) => t.assigned_to === m.id)]), ["Everyone", shown.filter((t) => !t.assigned_to)]].filter(([, list]) => list.length);
    const rowHtml = (t) => {
      const end = t.completedOn && t.completedOn > t.deadline ? t.completedOn : t.group === "overdue" ? today : t.deadline;
      return `<tr><th scope="row"><button type="button" class="btn-link" data-task="${t.id}">${escapeHtml(t.title)}</button></th>${days.map((day) => {
        const active = day >= t.original_date && day <= end;
        const color = day > t.deadline ? CHART_COLORS.overdue : t.group === "overdue" ? CHART_COLORS.pending : CHART_COLORS[t.group];
        const mark = t.completedOn === day ? "✓" : "";
        return `<td${day === today ? ' class="is-today"' : ""}>${active || mark ? `<span class="gantt-bar" style="${active ? `background:${color}` : "color:#2a2f2c"}" title="${escapeHtml(`${t.title}: planned ${formatDay(t.original_date)}, ${STATUS_LABELS[t.display_status].toLowerCase()}${t.completedOn ? ` ${formatDay(t.completedOn)} by ${t.completed_by_name}` : ""}`)}">${mark}</span>` : ""}</td>`;
      }).join("")}</tr>`;
    };
    el.innerHTML = `<div class="gantt-wrap" tabindex="0" role="region" aria-label="Activity timeline"><table class="gantt"><thead><tr><th>Activity</th>${days.map((d, i) => `<th${d === today ? ' class="is-today"' : ""}>${i === 0 || d.endsWith("-01") ? `<small>${new Date(d + "T00:00:00").toLocaleDateString("en-GB", { month: "short" })}</small>` : ""}${Number(d.slice(8))}</th>`).join("")}</tr></thead>
      <tbody>${groups.map(([name, list]) => `<tr class="gantt-group"><th scope="rowgroup">${escapeHtml(name)}</th><td colspan="${days.length}"></td></tr>${list.map(rowHtml).join("")}`).join("")}</tbody></table></div>
      <p class="text-muted">Select an activity to see its full history.${shortened ? ` The timeline shows the last ${MAX_TIMELINE_DAYS} days of the period.` : ""}${inRange.length > shown.length ? ` Showing the newest ${shown.length} of ${inRange.length} activities.` : ""}</p>`;
    el.querySelectorAll("[data-task]").forEach((b) => b.addEventListener("click", () => runAction(b, () => openTaskHistory(tasks.find((t) => t.id === b.dataset.task)))));
    const wrap = el.querySelector(".gantt-wrap");
    wrap.scrollLeft = wrap.scrollWidth;
  }

  const safeLoad = () => load().then(() => { document.getElementById("error").textContent = ""; }, (error) => { console.error(error); document.getElementById("error").textContent = friendlyError(error); });
  [from, to].forEach((el) => el.addEventListener("change", safeLoad));
  await safeLoad();
}));
