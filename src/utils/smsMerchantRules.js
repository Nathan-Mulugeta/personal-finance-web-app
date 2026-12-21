export const SMS_MERCHANT_RULES_SETTING_KEY = 'SmsMerchantCategoryRules';

export function normalizeMerchantName(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function parseSmsMerchantRules(value) {
  if (!value) return [];
  try {
    const parsed = Array.isArray(value) ? value : JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((rule) => rule && typeof rule === 'object')
      .map((rule) => ({
        id: String(rule.id || ''),
        merchant: String(rule.merchant || '').trim(),
        aliases: Array.isArray(rule.aliases)
          ? [...new Set(rule.aliases.map((alias) => String(alias || '').trim()).filter(Boolean))]
          : [],
        provider: ['CBE', 'Telebirr'].includes(rule.provider) ? rule.provider : 'Any',
        categoryId: String(rule.categoryId || ''),
        enabled: rule.enabled !== false,
      }))
      .filter((rule) => rule.merchant && rule.categoryId);
  } catch {
    return [];
  }
}

function ruleMerchantKeys(rule) {
  return new Set(
    [rule.merchant, ...(rule.aliases || [])]
      .map(normalizeMerchantName)
      .filter(Boolean),
  );
}

export function findMerchantRuleConflict(rules, candidate, ignoredRuleId = '') {
  const candidateKeys = ruleMerchantKeys(candidate);
  if (candidateKeys.size === 0) return false;

  return rules.some((rule) => {
    if (rule.id === ignoredRuleId || rule.provider !== candidate.provider) return false;
    const existingKeys = ruleMerchantKeys(rule);
    return [...candidateKeys].some((key) => existingKeys.has(key));
  });
}

export function createMerchantRuleId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `merchant-rule-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
