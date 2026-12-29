// Savings page. Separate from petty cash. Its PDF is limited to 25 pages.
startLedger({
  name: "savings", title: "Savings account", reportTitle: "Family Savings Report", categories: false, maxPages: 25,
  inType: "deposit", outType: "withdrawal", inLabel: "Deposit", outLabel: "Withdrawal",
  addIn: "Record a deposit", addOut: "Record a withdrawal", totalIn: "Total deposits", totalOut: "Total withdrawals",
});
