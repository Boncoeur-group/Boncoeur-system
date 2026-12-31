// ==========================================================
// Boncoeur Family — Shared helpers
// Load before auth.js, nav.js and any page script.
// ==========================================================

const ROLE_LABELS = { parent: "Parent", kid: "Kid", visitor: "Visitor" };

const RELATIONSHIP_LABELS = {
  mother: "Mother", father: "Father", son: "Son", daughter: "Daughter",
  relative: "Relative", friend: "Friend", other: "Other",
};

// Everything typed by a person must go through this before being put
// into innerHTML, otherwise a name or title could run as code.
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function optionsHtml(labels, selected) {
  return Object.entries(labels)
    .map(([value, label]) => `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(label)}</option>`)
    .join("");
}

// Our database raises readable messages for its own rules. Anything
// technical is swapped for something a family member can act on.
function friendlyError(error) {
  const message = error?.message || "";
  if (/failed to fetch|networkerror|load failed/i.test(message)) return "No connection. Check your internet and try again.";
  if (/row-level security|permission denied/i.test(message)) return "You don't have permission to do this.";
  if (/violates foreign key/i.test(message)) return "This is still used by other records, so it can't be deleted.";
  if (/violates check constraint/i.test(message)) return "Some of the details aren't valid. Please check the form.";
  if (/duplicate key/i.test(message)) return "This already exists.";
  if (/invalid login credentials/i.test(message)) return "Wrong email, username or password.";
  if (/email not confirmed/i.test(message)) return "Please confirm your email first. Check your inbox for the link.";
  return message || "Something went wrong. Please try again.";
}

function showMessage(element, text, type = "error") {
  element.textContent = text;
  element.className = type === "success" ? "form-message success-message" : "form-message error-message";
}

// Runs a form's submit handler with the button disabled, so a double
// tap can't send it twice, and shows any error under the form.
function wireForm(form, handler) {
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const button = form.querySelector("button[type=submit]");
    const messageEl = form.querySelector(".form-message");
    const label = button.textContent;
    showMessage(messageEl, "");
    button.disabled = true;
    button.textContent = "Please wait...";
    try {
      const success = await handler(new FormData(form));
      if (success) showMessage(messageEl, success, "success");
    } catch (error) {
      showMessage(messageEl, friendlyError(error));
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });
}

// Unwraps a Supabase result, turning its error into a thrown one.
async function run(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

// Local calendar date as "YYYY-MM-DD". toISOString() would convert to
// UTC first and can land on the wrong day in Rwanda (UTC+2).
function toDateString(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

function addDays(date, days) {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

// Today in the FAMILY's timezone, whatever the device is set to.
function familyToday(family) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: family.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  return new Date(parts + "T00:00:00");
}

// For plain dates ("2026-12-29").
function formatDay(dateStr) {
  return new Date(dateStr + "T00:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" });
}

// For timestamps.
function formatDateTime(isoString) {
  return new Date(isoString).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function initials(name) {
  return name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
}

// For the time a task was ticked, in the family's timezone.
function formatClock(isoString, family) {
  return new Date(isoString).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: family.timezone });
}

function formatMoney(amount, currency) {
  const digits = Number(amount) % 1 === 0 ? 0 : 2;
  return `${Number(amount || 0).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: 2 })} ${currency}`.trim();
}

function capitalize(text) {
  const t = String(text || "").replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function labelsFrom(values) {
  return Object.fromEntries(values.map((v) => [v, capitalize(v)]));
}

const TASK_CATEGORIES = labelsFrom(["chore", "homework", "reading", "health", "faith", "errand", "other"]);
const EVENT_CATEGORIES = labelsFrom(["meeting", "church", "trip", "birthday", "cleaning", "celebration", "appointment", "other"]);
const STATUS_LABELS = { pending: "Pending", in_progress: "In progress", completed: "Completed", overdue: "Overdue", cancelled: "Cancelled" };

function statusPill(status) {
  return status ? `<span class="pill status-${status}">${STATUS_LABELS[status]}</span>` : "";
}

// The API returns at most 1000 rows at a time. Totals and reports need
// all of them. makeQuery must return a fresh, fully ordered query.
async function fetchAll(makeQuery) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const page = await run(makeQuery().range(from, from + 999));
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
}

// Starts a private page: checks access, draws the menu, runs the page,
// and shows a readable error with a retry if loading fails.
async function startPage(roles, render) {
  const session = await requireMember(roles);
  if (!session) return;
  renderNav(session);
  try {
    await render(session);
  } catch (error) {
    console.error(error);
    document.querySelector(".page-content").innerHTML = `<div class="card empty-state"><h2>We couldn't load this page</h2><p>${escapeHtml(friendlyError(error))}</p><button class="btn btn-auto" onclick="location.reload()">Try again</button></div>`;
  }
  refreshIcons();
}

// ---------- Dialogs ----------

function createDialog(title, bodyHtml, wide = false) {
  const dialog = document.createElement("dialog");
  if (wide) dialog.className = "dialog-wide";
  dialog.setAttribute("aria-label", title);
  dialog.innerHTML = `<div class="dialog-head"><h2>${escapeHtml(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close"><i data-lucide="x"></i></button></div>${bodyHtml}`;
  document.body.append(dialog);
  dialog.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) dialog.close(); });
  dialog.addEventListener("close", () => dialog.remove());
  dialog.showModal();
  refreshIcons();
  return dialog;
}

function openInfoDialog(title, bodyHtml, wide) {
  return createDialog(title, bodyHtml, wide);
}

// One dialog for every simple form. Each field: { name, label, type,
// value, options, required, hint, ...other input attributes }.
// Types: any input type, plus "select", "textarea", "checkbox" and
// "checks" (several ticks, read with form.getAll(name)).
function fieldHtml(f) {
  const { name, label, type = "text", value, options, hint, ...attributes } = f;
  const attrs = Object.entries(attributes).filter(([, v]) => v !== undefined && v !== false && v !== null)
    .map(([k, v]) => (v === true ? k : `${k}="${escapeHtml(v)}"`)).join(" ");
  const hintHtml = hint ? `<small>${escapeHtml(hint)}</small>` : "";
  if (type === "checkbox") return `<label class="check"><input type="checkbox" name="${name}"${value ? " checked" : ""} /><span>${escapeHtml(label)}${hintHtml}</span></label>`;
  if (type === "checks") {
    const chosen = value || [];
    return `<fieldset class="field checks"><legend>${escapeHtml(label)}</legend>${Object.entries(options).map(([v, l]) => `<label><input type="checkbox" name="${name}" value="${escapeHtml(v)}"${chosen.includes(v) ? " checked" : ""} />${escapeHtml(l)}</label>`).join("")}${hintHtml}</fieldset>`;
  }
  let control;
  if (type === "select") control = `<select name="${name}" ${attrs}>${optionsHtml(options, value ?? undefined)}</select>`;
  else if (type === "textarea") control = `<textarea name="${name}" rows="3" ${attrs}>${escapeHtml(value)}</textarea>`;
  else control = `<input type="${type}" name="${name}" value="${escapeHtml(value)}" ${attrs} />`;
  return `<div class="field"><label>${escapeHtml(label)}${control}</label>${hintHtml}</div>`;
}

// onSubmit(form) does the work; the dialog closes when it succeeds.
function openFormDialog({ title, fields, submit = "Save", onSubmit }) {
  const dialog = createDialog(title, `<form>${fields.filter(Boolean).map(fieldHtml).join("")}
    <div class="dialog-actions"><button type="submit" class="btn">${escapeHtml(submit)}</button><button type="button" class="btn btn-secondary" data-close>Cancel</button></div>
    <p class="form-message" role="status"></p></form>`);
  wireForm(dialog.querySelector("form"), async (form) => {
    await onSubmit(form);
    dialog.close();
  });
  return dialog;
}

// Trimmed text, or null when left empty.
function textOrNull(form, name) {
  return (form.get(name) || "").trim() || null;
}

// For buttons in lists: runs the action once, reports problems.
async function runAction(button, action) {
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    alert(friendlyError(error));
  } finally {
    button.disabled = false;
  }
}

// One simple choice instead of two date boxes (reports, analytics).
const PERIODS = { month: "This month", last_month: "Last month", days30: "Last 30 days", months3: "Last 3 months", year: "This year", last_year: "Last year" };

function periodRange(period, family) {
  const today = familyToday(family);
  const y = today.getFullYear();
  const m = today.getMonth();
  const [from, to] = {
    month: [new Date(y, m, 1), today], last_month: [new Date(y, m - 1, 1), new Date(y, m, 0)],
    days30: [addDays(today, -29), today], months3: [new Date(y, m - 2, 1), today],
    year: [new Date(y, 0, 1), today], last_year: [new Date(y - 1, 0, 1), new Date(y - 1, 11, 31)],
  }[period];
  return { from: toDateString(from), to: toDateString(to) };
}

// Characters with a meaning in the filter language become wildcards.
function searchPattern(text) {
  return text.trim().replace(/[%_,()."\\*:]/g, "_");
}

// Keys whose label contains the searched text, e.g. "birth" finds "Birthdays".
function keysMatching(labels, text) {
  const wanted = text.trim().toLowerCase();
  return wanted ? Object.keys(labels).filter((k) => labels[k].toLowerCase().includes(wanted)) : [];
}

function wireSearch(input, onSearch) {
  let timer;
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => onSearch(input.value), 300); });
}

// Quick changes can start several loads at once, and an older one may
// finish last. Call the result when a load starts; the check it returns
// says whether that load is still the newest, so its answer may be shown.
function newestOnly() {
  let newest = 0;
  return () => { const mine = ++newest; return () => mine === newest; };
}

function openedWithNew() {
  return new URLSearchParams(window.location.search).has("new");
}

function progressHtml(percent) {
  return percent == null ? '<small class="progress-none">No tasks yet</small>'
    : `<span class="progress"><span class="progress-track"><span style="width:${Number(percent)}%"></span></span><b>${Number(percent)}%</b></span>`;
}

// The calendar day of a timestamp in the family's timezone.
function familyDate(isoString, family) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: family.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(isoString));
}

function monthLabel(key) {
  return new Date(key + "-01T00:00:00").toLocaleDateString("en-GB", { month: "short", year: "numeric" });
}
