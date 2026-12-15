// Naive substring search. Issue #42 asks for typo-tolerant (fuzzy) search.
export function search(items, query) {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => item.toLowerCase().includes(q));
}
