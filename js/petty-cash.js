// ==========================================================
// Boncoeur Family — Petty Cash (parents only)
//
// The balance is added up from the entries by the database. Mistakes
// are corrected with a reversal, never by erasing. New entries always
// get today's date. The PDF is limited to 3 pages.
// ==========================================================

const CASH_PAGE_SIZE = 25;

document.addEventListener("DOMContentLoaded", () => startPage(PARENT, async ({ family }) => {
  const [account] = await run(supabaseClient.from("petty_cash_accounts").select("*").eq("family_id", family.id).order("created_at"));
  const money = (value) => formatMoney(value, "");
  const signed = (r) => (r.type === "cash_in" ? 1 : -1) * Number(r.amount);
  let rows = []; // oldest first, without reversed entries
  let page = 1;

  document.querySelector(".page-content").innerHTML = `
    <div class="page-head"><div><h1>Petty cash</h1><p class="text-muted">Only parents can see this page.</p></div>
      <div class="page-actions"><button type="button" class="btn btn-auto" id="add-in">Add cash</button><button type="button" class="btn btn-auto btn-secondary" id="add-out">Record an expense</button></div></div>
    <div class="stats" id="stats"></div>
    <div class="toolbar filters"><label>Search<input type="search" id="f-search" placeholder="Description" /></label></div>
    <div id="ledger"></div><div id="pages"></div>
    <div class="page-actions section"><button type="button" class="btn btn-auto btn-secondary" id="pdf-btn">Download PDF report</button></div>`;
  const search = document.getElementById("f-search");
  const total = (type) => rows.filter((r) => r.type === type).reduce((sum, r) => sum + Math.round(Number(r.amount) * 100), 0) / 100;

  async function load() {
    const [[balance], ledger] = await Promise.all([
      run(supabaseClient.from("petty_cash_balances").select("*").eq("account_id", account.id)),
      fetchAll(() => supabaseClient.from("petty_cash_ledger").select("*").eq("account_id", account.id).eq("is_void", false).order("transaction_date").order("seq")),
    ]);
    rows = ledger;
    document.getElementById("stats").innerHTML = `
      <div class="stat stat-main"><strong>${formatMoney(balance.balance, account.currency)}</strong><span>Current balance</span></div>
      <div class="stat"><strong>${formatMoney(total("cash_in"), account.currency)}</strong><span>Total cash received</span></div>
      <div class="stat"><strong>${formatMoney(total("cash_out"), account.currency)}</strong><span>Total cash spent</span></div>`;
    draw();
  }

  function draw() {
    const text = search.value.trim().toLowerCase();
    const found = rows.filter((r) => r.description.toLowerCase().includes(text)).reverse();
    page = Math.min(page, Math.max(1, Math.ceil(found.length / CASH_PAGE_SIZE)));
    let last = "";
    document.getElementById("ledger").innerHTML = found.length ? `<div class="table-wrap"><table class="data-table stack-table"><thead><tr><th>Description</th><th class="num">Cash In</th><th class="num">Cash Out</th><th class="num">Balance</th><th>Entered by</th><th></th></tr></thead><tbody>
      ${found.slice((page - 1) * CASH_PAGE_SIZE, page * CASH_PAGE_SIZE).map((r) => {
        const heading = r.transaction_date !== last ? `<tr class="date-row"><th colspan="6">${formatDay(r.transaction_date)}</th></tr>` : "";
        last = r.transaction_date;
        return `${heading}<tr><td data-label="Description"><strong>${escapeHtml(r.description)}</strong></td>
          <td class="num${r.type === "cash_in" ? "" : " blank"}" data-label="Cash In">${r.type === "cash_in" ? money(r.amount) : "-"}</td><td class="num${r.type === "cash_out" ? "" : " blank"}" data-label="Cash Out">${r.type === "cash_out" ? money(r.amount) : "-"}</td>
          <td class="num" data-label="Balance">${money(r.balance_after)}</td><td data-label="Entered by">${escapeHtml(r.entered_by_name)}</td>
          <td><button type="button" class="btn-link" data-correct="${r.id}">Correct</button><button type="button" class="btn-link" data-reverse="${r.id}">Reverse</button></td></tr>`;
      }).join("")}</tbody></table></div>` : `<div class="card empty-state"><p>${text ? "No transactions match." : "No transactions yet."}</p></div>`;
    renderPagination(document.getElementById("pages"), { page, total: found.length, size: CASH_PAGE_SIZE, onChange: (p) => { page = p; draw(); window.scrollTo(0, 0); } });
  }

  // Amounts are sent as text: JavaScript numbers can't hold every one exactly.
  const fields = (r) => [
    { name: "amount", label: `Amount (${account.currency})`, type: "number", min: "0.01", step: "0.01", inputmode: "decimal", required: true, value: r?.amount },
    { name: "description", label: "Description", value: r?.description, required: true, maxlength: 300 },
  ];
  const openRecord = (type) => openFormDialog({
    title: type === "cash_in" ? "Add cash" : "Record an expense", fields: fields(), submit: "Record",
    onSubmit: async (form) => {
      await run(supabaseClient.rpc("record_petty_cash", {
        p_account_id: account.id, p_type: type, p_amount: form.get("amount"), p_description: form.get("description"), p_date: toDateString(familyToday(family)),
      }));
      page = 1;
      await load();
    },
  });

  document.getElementById("add-in").addEventListener("click", () => openRecord("cash_in"));
  document.getElementById("add-out").addEventListener("click", () => openRecord("cash_out"));
  search.addEventListener("input", () => { page = 1; draw(); });
  document.getElementById("ledger").addEventListener("click", (e) => {
    const { correct, reverse } = e.target.dataset;
    const r = rows.find((x) => x.id === (correct || reverse));
    const reason = { name: "reason", label: "Reason", required: true, maxlength: 250 };
    if (correct) openFormDialog({
      title: "Correct this transaction", submit: "Save correction",
      fields: [{ name: "type", label: "Type", type: "select", options: { cash_in: "Cash In", cash_out: "Cash Out" }, value: r.type }, ...fields(r), { ...reason, hint: "The entry keeps its original date." }],
      onSubmit: async (form) => {
        await run(supabaseClient.rpc("correct_petty_cash", {
          p_transaction_id: r.id, p_type: form.get("type"), p_amount: form.get("amount"), p_description: form.get("description"), p_date: r.transaction_date,
          p_category_id: form.get("type") === "cash_out" ? r.category_id : null, p_reason: form.get("reason"),
        }));
        await load();
      },
    });
    if (reverse) openFormDialog({
      title: `Reverse "${r.description}"?`, fields: [{ ...reason, hint: "The entry stays in the database and the activity log, but no longer counts." }], submit: "Reverse",
      onSubmit: async (form) => { await run(supabaseClient.rpc("reverse_petty_cash", { p_transaction_id: r.id, p_reason: form.get("reason") })); await load(); },
    });
  });

  // Always covers every entry, whatever is typed in the search box, so
  // its totals and balances add up.
  document.getElementById("pdf-btn").addEventListener("click", (e) => runAction(e.target, async () => {
    const today = toDateString(familyToday(family));
    const opening = rows.length ? Number(rows[0].balance_after) - signed(rows[0]) : 0;
    const closing = rows.length ? Number(rows.at(-1).balance_after) : 0;
    buildReport({
      title: "Family Petty Cash Report", family, from: rows[0]?.transaction_date || today, to: today, maxPages: 3, groupByDate: true,
      summary: [["Opening balance", formatMoney(opening, account.currency)], ["Total cash received", formatMoney(total("cash_in"), account.currency)], ["Total cash spent", formatMoney(total("cash_out"), account.currency)], ["Closing balance", formatMoney(closing, account.currency)]],
      head: ["Date", "Description", `Cash In (${account.currency})`, `Cash Out (${account.currency})`, "Balance"],
      columnStyles: { 0: { cellWidth: 24 }, 2: { halign: "right", cellWidth: 32 }, 3: { halign: "right", cellWidth: 32 }, 4: { halign: "right", cellWidth: 32 } },
      rows: rows.map((r) => ({ date: r.transaction_date, balanceBefore: Number(r.balance_after) - signed(r), cells: [pdfDate(r.transaction_date), r.description, r.type === "cash_in" ? money(r.amount) : "-", r.type === "cash_out" ? money(r.amount) : "-", money(r.balance_after)] })),
      broughtForward: (first) => ["", "Balance brought forward", "-", "-", money(first.balanceBefore)],
    }).save(`petty-cash-${today}.pdf`);
  }));

  await load();
  if (openedWithNew()) openRecord("cash_out");
}));
