// The reminder card shown on the Parent and Kids dashboards, and at the
// top of the Reminders page. The database picks what is relevant to the
// logged-in person; nearest items come first.

const REMINDER_KINDS = {
  overdue: "Overdue", due_soon: "Due soon", to_verify: "To check", reminder: "Reminder",
  important: "Important event", event: "Family event", upcoming: "Coming up", personal: "My schedule",
};

async function renderReminderCard(container, { family }, limit = 6) {
  const today = toDateString(familyToday(family));
  const items = await run(supabaseClient.rpc("get_my_reminders", { p_family_id: family.id }));
  const shown = items.slice(0, limit);
  container.innerHTML = shown.length ? `<ul>${shown.map((r) => `<li class="list-row"><a class="plain-link" href="${r.link}">
      <span class="pill kind-${r.kind}">${REMINDER_KINDS[r.kind]}</span><strong>${escapeHtml(r.title)}</strong>
      <small>${r.item_date === today ? "Today" : formatDay(r.item_date)}${r.detail ? ` · ${escapeHtml(r.detail)}` : ""}</small></a></li>`).join("")}</ul>
      ${items.length > limit ? `<p class="text-muted">And ${items.length - limit} more.</p>` : ""}` : '<p class="empty-note">Nothing needs your attention.</p>';
}
