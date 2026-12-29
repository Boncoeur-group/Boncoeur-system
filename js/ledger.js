// ==========================================================
// Boncoeur Family — Petty Cash and Savings (parents only)
//
// Two separate accounts with the same way of working. Each page calls
// startLedger() with its own settings (see petty-cash.js, savings.js).
//
// The balance is added up from the entries by the database. Mistakes
// are corrected with a reversal, never by erasing.
// ==========================================================

function startLedger(config) {
  document.addEventListener("DOMContentLoaded", () => startPage(PARENT, async (session) => {
    const { family } = session;
    const { name, inType, outType, inLabel, outLabel } = config;
    const today = toDateString(familyToday(family));
    const [account] = await run(supabaseClient.from(`${name}_accounts`).select("*").eq("family_id", family.id).order("created_at"));
    const categories = config.categories ? await run(supabaseClient.from("expense_categories").select("*").eq("family_id", family.id).order("name")) : [];
    const categoryOptions = { "": "None", ...Object.fromEntries(categories.map((c) => [c.id, c.name])) };
    let rows = [];

    document.querySelector(".page-content").innerHTML = `
      <div class="page-head"><div><h1>${config.title}</h1><p class="text-muted">Only parents can see this page.</p></div>
        <div class="page-actions"><button type="button" class="btn btn-auto" id="add-in">${config.addIn}</button><button type="button" class="btn btn-auto btn-secondary" id="add-out">${config.addOut}</button></div></div>
      <div class="stats" id="stats"></div>
      <div class="toolbar filters">
        <label>From<input type="date" id="f-from" value="${today.slice(0, 8)}01" /></label><label>To<input type="date" id="f-to" value="${today}" /></label>
        <label>Search<input type="search" id="f-search" placeholder="Description" /></label>
        ${config.categories ? `<label>Category<select id="f-category">${optionsHtml({ ...categoryOptions, "": "All" })}</select></label>` : ""}
        <label class="check"><input type="checkbox" id="f-void" /><span>Show corrections</span></label>
      </div>
      <div id="ledger"></div>
      <div class="page-actions section"><button type="button" class="btn btn-auto btn-secondary" id="pdf-btn">Download PDF report</button>${config.categories ? '<button type="button" class="btn btn-auto btn-secondary" id="categories-btn">Expense categories</button>' : ""}</div>
      ${config.categories ? '<section class="section card"><h2>Spending by category</h2><div id="by-category"></div></section>' : ""}`;
    const from = document.getElementById("f-from");
    const to = document.getElementById("f-to");
    const search = document.getElementById("f-search");
    const category = document.getElementById("f-category");
    const showVoid = document.getElementById("f-void");
    const money = (value) => formatMoney(value, "");
    const sum = (list, type) => list.filter((r) => r.type === type && !r.is_void).reduce((total, r) => total + Math.round(Number(r.amount) * 100), 0) / 100;

    async function load() {
      const [[balance], ledger] = await Promise.all([
        run(supabaseClient.from(`${name}_balances`).select("*").eq("account_id", account.id)),
        fetchAll(() => supabaseClient.from(`${name}_ledger`).select("*").eq("account_id", account.id)
          .gte("transaction_date", from.value || "1900-01-01").lte("transaction_date", to.value || today).order("transaction_date").order("seq")),
      ]);
      rows = ledger;
      document.getElementById("stats").innerHTML = `
        <div class="stat stat-main"><strong>${formatMoney(balance.balance, account.currency)}</strong><span>Current balance</span></div>
        <div class="stat"><strong>${formatMoney(sum(rows, inType), account.currency)}</strong><span>${config.totalIn}, this period</span></div>
        <div class="stat"><strong>${formatMoney(sum(rows, outType), account.currency)}</strong><span>${config.totalOut}, this period</span></div>`;
      draw();
    }

    function filtered() {
      const text = search.value.trim().toLowerCase();
      return rows.filter((r) => (showVoid.checked || !r.is_void) && (!text || r.description.toLowerCase().includes(text)) && (!category?.value || r.category_id === category.value));
    }

    function draw() {
      const list = filtered().slice().reverse();
      let last = "";
      document.getElementById("ledger").innerHTML = list.length ? `<div class="table-wrap"><table class="data-table stack-table"><thead><tr><th>Description</th><th class="num">${inLabel}</th><th class="num">${outLabel}</th><th class="num">Balance</th><th>Entered by</th><th></th></tr></thead><tbody>
        ${list.map((r) => {
          const heading = r.transaction_date !== last ? `<tr class="date-row"><th colspan="6">${formatDay(r.transaction_date)}</th></tr>` : "";
          last = r.transaction_date;
          return `${heading}<tr class="${r.is_void ? "is-void" : ""}">
            <td data-label="Description"><span><strong>${escapeHtml(r.description)}</strong>${r.category_name ? `<small>${escapeHtml(r.category_name)}</small>` : ""}${r.is_void ? `<small>${r.reverses_id ? "Reversal" : "Reversed"}, not counted</small>` : ""}</span></td>
            <td class="num" data-label="${inLabel}">${r.type === inType ? money(r.amount) : "-"}</td><td class="num" data-label="${outLabel}">${r.type === outType ? money(r.amount) : "-"}</td>
            <td class="num" data-label="Balance">${r.is_void ? "-" : money(r.balance_after)}</td><td data-label="Entered by">${escapeHtml(r.entered_by_name)}</td>
            <td>${r.is_void ? "" : `<button type="button" class="btn-link" data-correct="${r.id}">Correct</button><button type="button" class="btn-link" data-reverse="${r.id}">Reverse</button>`}</td></tr>`;
        }).join("")}</tbody></table></div>` : '<div class="card empty-state"><p>No transactions match.</p></div>';

      if (config.categories) {
        const totals = {};
        rows.filter((r) => r.type === outType && !r.is_void).forEach((r) => { totals[r.category_name || "No category"] = (totals[r.category_name || "No category"] || 0) + Math.round(Number(r.amount) * 100); });
        const sorted = Object.entries(totals).sort((a, b) => b[1] - a[1]);
        document.getElementById("by-category").innerHTML = sorted.length ? `<ul>${sorted.map(([label, cents]) => `<li class="bar-row"><span>${escapeHtml(label)}</span><span class="bar-track"><span style="width:${(cents / sorted[0][1]) * 100}%"></span></span><b>${money(cents / 100)}</b></li>`).join("")}</ul>` : '<p class="empty-note">No spending in this period.</p>';
      }
    }

    const entryFields = (type, r) => [
      r && { name: "type", label: "Type", type: "select", options: { [inType]: inLabel, [outType]: outLabel }, value: type },
      { name: "amount", label: `Amount (${account.currency})`, type: "number", min: "0.01", step: "0.01", inputmode: "decimal", required: true, value: r?.amount },
      { name: "description", label: "Description", value: r?.description, required: true, maxlength: 300 },
      { name: "date", label: "Date", type: "date", value: r?.transaction_date || today, max: today, required: true },
      config.categories && (type === outType || r) && { name: "category", label: "Category", type: "select", options: categoryOptions, value: r?.category_id || "" },
    ];
    // Sent as text: JavaScript numbers can't hold every amount exactly.
    const entryArgs = (form, type) => ({
      p_type: form.get("type") || type, p_amount: form.get("amount"), p_description: form.get("description"), p_date: form.get("date"),
      ...(config.categories ? { p_category_id: form.get("category") || null } : {}),
    });
    const openRecord = (type) => openFormDialog({
      title: type === inType ? config.addIn : config.addOut, fields: entryFields(type), submit: "Record",
      onSubmit: async (form) => { await run(supabaseClient.rpc(`record_${name}`, { p_account_id: account.id, ...entryArgs(form, type) })); await load(); },
    });

    document.getElementById("add-in").addEventListener("click", () => openRecord(inType));
    document.getElementById("add-out").addEventListener("click", () => openRecord(outType));
    [from, to].forEach((el) => el.addEventListener("change", () => runAction(el, load)));
    search.addEventListener("input", draw);
    showVoid.addEventListener("change", draw);
    category?.addEventListener("change", draw);
    document.getElementById("ledger").addEventListener("click", (e) => {
      const { correct, reverse } = e.target.dataset;
      const r = rows.find((x) => x.id === (correct || reverse));
      const reason = { name: "reason", label: "Reason", required: true, maxlength: 250 };
      if (correct) openFormDialog({
        title: "Correct this transaction", fields: [...entryFields(r.type, r), { ...reason, hint: "The old entry is kept and marked as reversed." }], submit: "Save correction",
        onSubmit: async (form) => { await run(supabaseClient.rpc(`correct_${name}`, { p_transaction_id: r.id, ...entryArgs(form), p_reason: form.get("reason") })); await load(); },
      });
      if (reverse) openFormDialog({
        title: `Reverse "${r.description}"?`, fields: [{ ...reason, hint: "The entry stays in the history but no longer counts." }], submit: "Reverse",
        onSubmit: async (form) => { await run(supabaseClient.rpc(`reverse_${name}`, { p_transaction_id: r.id, p_reason: form.get("reason") })); await load(); },
      });
    });
    document.getElementById("categories-btn")?.addEventListener("click", () => openFormDialog({
      title: "Expense categories", submit: "Add category",
      fields: [{ name: "name", label: "New category", required: true, maxlength: 60, hint: `You have: ${categories.map((c) => c.name).join(", ")}` }],
      onSubmit: async (form) => { await run(supabaseClient.from("expense_categories").insert({ family_id: family.id, name: form.get("name").trim() })); window.location.reload(); },
    }));

    // The PDF always covers every valid entry of the period, whatever is
    // typed in the search box, so its totals and balances add up.
    document.getElementById("pdf-btn").addEventListener("click", (e) => runAction(e.target, async () => {
      const valid = rows.filter((r) => !r.is_void);
      const signed = (r) => (r.type === inType ? 1 : -1) * Number(r.amount);
      let opening;
      if (valid.length) opening = Number(valid[0].balance_after) - signed(valid[0]);
      else {
        const [before] = await run(supabaseClient.from(`${name}_ledger`).select("balance_after").eq("account_id", account.id).lt("transaction_date", from.value || "1900-01-01").order("transaction_date", { ascending: false }).order("seq", { ascending: false }).limit(1));
        opening = Number(before?.balance_after || 0);
      }
      const closing = valid.length ? Number(valid[valid.length - 1].balance_after) : opening;
      const report = {
        title: config.reportTitle, family, from: from.value || valid[0]?.transaction_date || today, to: to.value || today, maxPages: config.maxPages, groupByDate: true,
        summary: [["Opening balance", formatMoney(opening, account.currency)], [config.totalIn, formatMoney(sum(rows, inType), account.currency)], [config.totalOut, formatMoney(sum(rows, outType), account.currency)], ["Closing balance", formatMoney(closing, account.currency)]],
        head: ["Date", "Description", `${inLabel} (${account.currency})`, `${outLabel} (${account.currency})`, "Balance"],
        columnStyles: { 0: { cellWidth: 24 }, 2: { halign: "right", cellWidth: 32 }, 3: { halign: "right", cellWidth: 32 }, 4: { halign: "right", cellWidth: 32 } },
        rows: valid.map((r) => ({ date: r.transaction_date, balanceBefore: Number(r.balance_after) - signed(r), cells: [pdfDate(r.transaction_date), r.description, r.type === inType ? money(r.amount) : "-", r.type === outType ? money(r.amount) : "-", money(r.balance_after)] })),
        broughtForward: (first) => ["", "Balance brought forward", "-", "-", money(first.balanceBefore)],
      };
      buildReport(report).save(`${name.replace("_", "-")}-${report.from}-to-${report.to}.pdf`);
    }));

    await load();
    if (openedWithNew()) openRecord(outType);
  }));
}
