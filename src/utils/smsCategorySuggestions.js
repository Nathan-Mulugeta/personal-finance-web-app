/** Build the category labels and usage counts cached for Android SMS replies. */
export const SMS_CATEGORY_SUGGESTIONS_SETTING_KEY = 'SmsNotificationCategorySuggestions';

export function parseSmsCategorySuggestionIds(value) {
  if (!value) return [];
  try {
    const parsed = Array.isArray(value) ? value : JSON.parse(value);
    return Array.isArray(parsed)
      ? [...new Set(parsed.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 3)
      : [];
  } catch {
    return [];
  }
}

export function buildSmsCategorySuggestions(categories = [], transactions = []) {
  const activeCategories = categories.filter(
    (category) => category.status === 'Active',
  );
  const parentIds = new Set(
    activeCategories.map((category) => category.parent_category_id).filter(Boolean),
  );
  const categoryById = new Map(
    activeCategories.map((category) => [category.category_id, category]),
  );
  const usage = new Map();

  transactions.forEach((transaction) => {
    if (transaction.type !== 'Expense' || transaction.deleted_at || transaction.status === 'Cancelled') return;
    const categoryId = transaction.category_id;
    if (!categoryId) return;
    const current = usage.get(categoryId) || { count: 0, lastUsed: 0 };
    const timestamp = Date.parse(transaction.date || transaction.created_at || '') || 0;
    usage.set(categoryId, {
      count: current.count + 1,
      lastUsed: Math.max(current.lastUsed, timestamp),
    });
  });

  const pathFor = (category, seen = new Set()) => {
    if (!category || seen.has(category.category_id)) return '';
    const nextSeen = new Set(seen).add(category.category_id);
    const parent = categoryById.get(category.parent_category_id);
    const parentPath = parent ? pathFor(parent, nextSeen) : '';
    return parentPath ? `${parentPath} > ${category.name}` : category.name;
  };

  return activeCategories
    .filter((category) => category.type === 'Expense' && !parentIds.has(category.category_id))
    .map((category, index) => {
      const stats = usage.get(category.category_id) || { count: 0, lastUsed: 0 };
      return {
        categoryId: category.category_id,
        name: pathFor(category),
        usageCount: stats.count,
        lastUsed: stats.lastUsed,
        index,
      };
    })
    .filter((category) => category.name)
    .sort((first, second) =>
      second.usageCount - first.usageCount ||
      second.lastUsed - first.lastUsed ||
      first.index - second.index,
    )
    .map((category) => ({
      categoryId: category.categoryId,
      name: category.name,
      usageCount: category.usageCount,
      lastUsed: category.lastUsed,
    }));
}
