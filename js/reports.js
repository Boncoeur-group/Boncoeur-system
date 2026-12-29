// ==========================================================
// Boncoeur Family — Reports
//
// Parents build reports from live records, print them or save a PDF
// (3 pages at most), and may publish totals to kids or visitors. What
// others see is a snapshot made by the database, without names of
// children, personal schedules or money.
// ==========================================================

const AUDIENCES = { kids: "Kids", visitors: "Kids and visitors" };

document.addEventListener("DOMContentLoaded", () => startPage(ALL, async ({ family, role }) => {
  const parent = role === "parent";
  const today = toDateString(familyToday(family));
  let report = null;
  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Reports</h1><p class="text-muted">${parent ? "Create, print, save or publish a report." : "Reports the parents have published."}</p></div></div>
    ${parent ? `<div class="toolbar filters no-print"><label>Report<select id="f-kind">${optionsHtml({ activity: "Activities", family: "Family life", financial: "Money (parents only)" })}</select></label>
      <label>From<input type="date" id="f-from" value="${today.slice(0, 8)}01" /></label><label>To<input type="date" id="f-to" value="${today}" /></label></div>
    <section class="card report" id="report"></section>
    <div class="page-actions section no-print"><button type="button" class="btn btn-auto" id="pdf">Download PDF</button><button type="button" class="btn btn-auto btn-secondary" id="print">Print</button><button type="button" class="btn btn-auto btn-secondary" id="publish">Publish</button></div>` : ""}
    <section class="section no-print"><h2>Published reports</h2><ul id="published" class="stack"></ul></section>`;

  // ---------- Published snapshots ----------
  const facts = (pairs) => `<dl class="facts">${pairs.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join("")}</dl>`;
  function snapshotPairs(r) {
    const s = r.snapshot;
    if (r.kind === "activity") return [["Planned activities", s.planned], ["Completed", s.completed], ["Pending", s.pending], ["Overdue", s.overdue], ["Completion rate", s.planned ? `${Math.round((100 * s.completed) / s.planned)}%` : "-"]];
    return [...s.events_by_month.map((m) => [`Events in ${monthLabel(m.month)}`, m.count]), ["Achievements earned", s.achievements], ...(s.important_events || []).map((e) => [formatDay(e.date), e.title])];
  }
  let published = [];
  async function loadPublished() {
    published = await run(supabaseClient.from("report_publications").select("*").eq("family_id", family.id).order("published_at", { ascending: false }).limit(100));
    document.getElementById("published").innerHTML = published.length ? published.map((r) => `<li class="card"><h3>${escapeHtml(r.title)}</h3><p class="text-muted">${formatDay(r.period_start)} to ${formatDay(r.period_end)} · Published ${formatDateTime(r.published_at)}${parent ? ` · For ${AUDIENCES[r.audience].toLowerCase()}` : ""}</p>${facts(snapshotPairs(r))}
      <div class="card-actions"><button type="button" class="btn-link" data-save="${r.id}">Download PDF</button>${parent ? `<button type="button" class="btn-link" data-unpublish="${r.id}">Unpublish</button>` : ""}</div></li>`).join("") : '<li class="card empty-state"><p>No reports published yet.</p></li>';
  }
  document.getElementById("published").addEventListener("click", (e) => {
    const r = published.find((x) => x.id === (e.target.dataset.save || e.target.dataset.unpublish));
    if (!r) return;
    if (e.target.dataset.save) buildReport({ title: r.title, family, from: r.period_start, to: r.period_end, maxPages: 3, head: ["Item", "Result"], rows: snapshotPairs(r).map((cells) => ({ cells })) }).save("family-report.pdf");
    else if (confirm("Unpublish this report?")) runAction(e.target, async () => { await run(supabaseClient.from("report_publications").delete().eq("id", r.id)); await loadPublished(); });
  });
  await loadPublished();
  if (!parent) return;

  // ---------- Live reports ----------
  const kind = document.getElementById("f-kind");
  const from = document.getElementById("f-from");
  const to = document.getElementById("f-to");

  const builders = {
    async activity() {
      const [tasks, performance, household] = await Promise.all([
        fetchAll(() => supabaseClient.from("task_overview").select("*").eq("family_id", family.id).neq("status", "cancelled").gte("original_date", from.value).lte("original_date", to.value).order("original_date").order("seq")),
        run(supabaseClient.rpc("get_member_performance", { p_family_id: family.id, p_from: from.value, p_to: to.value })), loadHousehold(family)]);
      const names = Object.fromEntries(household.map((m) => [m.id, m.full_name]));
      const counted = tasks.filter((t) => t.original_date <= today || t.status === "completed");
      const count = (status) => counted.filter((t) => t.display_status === status).length;
      const completed = count("completed");
      return {
        title: "Family Activity Report",
        summary: [["Planned activities", counted.length], ["Completed", completed], ["Pending", count("pending") + count("in_progress")], ["Overdue", count("overdue")], ["Completion rate", counted.length ? `${Math.round((100 * completed) / counted.length)}%` : "-"]],
        sections: [{ title: "Members", head: ["Member", "Planned", "Completed", "Pending", "Overdue", "Completion"], rows: performance.filter((p) => names[p.member_id] && p.total > 0).map((p) => [names[p.member_id], p.total, p.completed, p.pending, p.overdue, `${p.completion_percent}%`]) }],
        head: ["Planned day", "Activity", "Assigned to", "Status", "Completed by"],
        rows: tasks.map((t) => ({ date: t.original_date, cells: [pdfDate(t.original_date), t.title, t.assigned_to ? names[t.assigned_to] || "Inactive member" : "Everyone", STATUS_LABELS[t.display_status], t.completed_by_name ? `${t.completed_by_name}, ${pdfDate(familyDate(t.completed_at, family))}` : "-"] })),
      };
    },
    async family() {
      const [events, awards, household] = await Promise.all([
        fetchAll(() => supabaseClient.from("family_events").select("*, event_participants(member_id)").eq("family_id", family.id).gte("event_date", from.value).lte("event_date", to.value).order("event_date").order("seq")),
        fetchAll(() => supabaseClient.from("member_achievements").select("*, achievements(title)").eq("family_id", family.id).eq("status", "awarded").gte("awarded_on", from.value).lte("awarded_on", to.value).order("awarded_on").order("id")), loadHousehold(family)]);
      const months = {};
      events.forEach((e) => { months[e.event_date.slice(0, 7)] = (months[e.event_date.slice(0, 7)] || 0) + 1; });
      const names = Object.fromEntries(household.map((m) => [m.id, m.full_name]));
      const who = (e) => e.event_participants.map((p) => names[p.member_id]).filter(Boolean).join(", ") || "Everyone";
      return {
        title: "Family Life Report",
        summary: [["Family events", events.length], ["Important events", events.filter((e) => e.is_important).length], ["Achievements", awards.length]],
        sections: [{ title: "Events by month", head: ["Month", "Events"], rows: Object.entries(months).map(([m, n]) => [monthLabel(m), n]) },
          { title: "Participation", head: ["Member", "Events taking part"], rows: household.map((m) => [m.full_name, events.filter((e) => !e.event_participants.length || e.event_participants.some((p) => p.member_id === m.id)).length]) }],
        head: ["Date", "Type", "What", "Who"],
        rows: [...events.map((e) => ({ date: e.event_date, cells: [pdfDate(e.event_date), e.is_important ? "Important event" : "Event", e.title, who(e)] })),
          ...awards.map((a) => ({ date: a.awarded_on, cells: [pdfDate(a.awarded_on), "Achievement", a.achievements.title, a.member_id ? names[a.member_id] || "Inactive member" : "The whole family"] }))].sort((a, b) => a.date.localeCompare(b.date)),
      };
    },
    async financial() {
      const load = (name) => fetchAll(() => supabaseClient.from(`${name}_ledger`).select("*").eq("family_id", family.id).eq("is_void", false).gte("transaction_date", from.value).lte("transaction_date", to.value).order("transaction_date").order("seq"));
      const [cash, savings, [cashNow], [savingsNow]] = await Promise.all([load("petty_cash"), load("savings"),
        run(supabaseClient.from("petty_cash_balances").select("*").eq("family_id", family.id)), run(supabaseClient.from("savings_balances").select("*").eq("family_id", family.id))]);
      const cents = (r) => Math.round(Number(r.amount) * 100);
      const total = (rows, type) => rows.filter((r) => r.type === type).reduce((s, r) => s + cents(r), 0) / 100;
      const money = (v) => formatMoney(v, family.currency);
      const months = {};
      const byCategory = {};
      cash.forEach((r) => {
        const m = (months[r.transaction_date.slice(0, 7)] ||= [0, 0]);
        m[r.type === "cash_in" ? 0 : 1] += cents(r);
        if (r.type === "cash_out") byCategory[r.category_name || "No category"] = (byCategory[r.category_name || "No category"] || 0) + cents(r);
      });
      return {
        title: "Family Money Report",
        summary: [["Petty cash received", money(total(cash, "cash_in"))], ["Petty cash spent", money(total(cash, "cash_out"))], ["Petty cash balance today", money(cashNow.balance)], ["Savings deposits", money(total(savings, "deposit"))], ["Savings withdrawals", money(total(savings, "withdrawal"))], ["Savings balance today", money(savingsNow.balance)]],
        sections: [{ title: "Petty cash by month", head: ["Month", "Cash in", "Cash out", "Difference"], rows: Object.entries(months).map(([m, [i, o]]) => [monthLabel(m), money(i / 100), money(o / 100), money((i - o) / 100)]) },
          { title: "Spending by category", head: ["Category", "Spent"], rows: Object.entries(byCategory).sort((a, b) => b[1] - a[1]).map(([c, v]) => [c, money(v / 100)]) }],
        head: ["Date", "Account", "Description", "Type", "Amount"], columnStyles: { 4: { halign: "right" } },
        rows: [...cash.map((r) => ["Petty cash", r]), ...savings.map((r) => ["Savings", r])].sort((a, b) => a[1].transaction_date.localeCompare(b[1].transaction_date)).map(([account, r]) => ({ date: r.transaction_date, cells: [pdfDate(r.transaction_date), account, r.description, capitalize(r.type), money(r.amount)] })),
      };
    },
  };

  const tableHtml = (head, rows) => `<div class="table-wrap"><table class="data-table"><thead><tr>${head.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  async function load() {
    if (!from.value || !to.value || to.value < from.value) throw new Error("Choose a valid date range.");
    report = { family, from: from.value, to: to.value, maxPages: 3, groupByDate: true, ...(await builders[kind.value]()) };
    const newest = report.rows.slice(-100).reverse();
    document.getElementById("publish").hidden = kind.value === "financial";
    document.getElementById("report").innerHTML = `<h2>${report.title}</h2><p class="text-muted">${escapeHtml(family.name)} · ${formatDay(report.from)} to ${formatDay(report.to)} · Generated ${formatDateTime(new Date())}</p>
      ${facts(report.summary)}${report.sections.filter((s) => s.rows.length).map((s) => `<h3>${s.title}</h3>${tableHtml(s.head, s.rows)}`).join("")}
      <h3>Records, newest first</h3>${newest.length ? tableHtml(report.head, newest.map((r) => r.cells)) : '<p class="empty-note">No records in this period.</p>'}${report.rows.length > 100 ? `<p class="text-muted">Showing the newest 100 of ${report.rows.length}.</p>` : ""}`;
  }
  const safeLoad = () => load().catch((error) => { report = null; document.getElementById("report").innerHTML = `<p class="error-message">${escapeHtml(friendlyError(error))}</p>`; });
  [kind, from, to].forEach((el) => el.addEventListener("change", safeLoad));
  document.getElementById("pdf").addEventListener("click", () => { if (report) buildReport(report).save(`${report.title.toLowerCase().replace(/ /g, "-")}-${report.from}.pdf`); });
  document.getElementById("print").addEventListener("click", () => window.print());
  document.getElementById("publish").addEventListener("click", () => openFormDialog({
    title: "Publish this report", submit: "Publish",
    fields: [{ name: "title", label: "Title", value: report?.title, required: true, maxlength: 150 }, { name: "audience", label: "Who can see it", type: "select", options: AUDIENCES, hint: "Only totals are published, never children's names or money." }],
    onSubmit: async (form) => {
      await run(supabaseClient.rpc("publish_report", { p_family_id: family.id, p_kind: kind.value, p_title: form.get("title"), p_from: from.value, p_to: to.value, p_audience: form.get("audience") }));
      await loadPublished();
    },
  }));
  await safeLoad();
}));
