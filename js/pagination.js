// ==========================================================
// Boncoeur Family — Page-by-page lists (gallery, documents, logs)
//
// Only the rows of the current page are ever requested, so files on
// other pages are never loaded.
// ==========================================================

const PAGE_SIZE = 10;

function renderPagination(container, { page, total, size = PAGE_SIZE, onChange }) {
  const pages = Math.max(1, Math.ceil(total / size));
  container.innerHTML = pages === 1 ? "" : `<nav class="pagination" aria-label="Pages">
    <button type="button" class="btn btn-auto btn-secondary" data-page="${page - 1}"${page <= 1 ? " disabled" : ""}>Previous</button>
    <span>Page ${page} of ${pages}</span>
    <button type="button" class="btn btn-auto btn-secondary" data-page="${page + 1}"${page >= pages ? " disabled" : ""}>Next</button>
  </nav>`;
  container.querySelectorAll("[data-page]").forEach((b) => b.addEventListener("click", () => onChange(Number(b.dataset.page))));
}

// Runs a query for one page and also returns the total row count.
async function fetchPage(query, page, size = PAGE_SIZE) {
  const { data, count, error } = await query.range((page - 1) * size, page * size - 1);
  if (error) {
    // The last item of the last page was deleted: the page is just empty.
    if (error.code === "PGRST103") return { rows: [], total: 0, pastEnd: page > 1 };
    throw error;
  }
  return { rows: data, total: count, pastEnd: page > 1 && data.length === 0 };
}
