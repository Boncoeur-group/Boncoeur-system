// Petty cash page. Its PDF is limited to 3 pages.
startLedger({
  name: "petty_cash", title: "Petty cash", reportTitle: "Family Petty Cash Report", categories: true, maxPages: 3,
  inType: "cash_in", outType: "cash_out", inLabel: "Cash In", outLabel: "Cash Out",
  addIn: "Add cash", addOut: "Record an expense", totalIn: "Total cash received", totalOut: "Total cash spent",
});
