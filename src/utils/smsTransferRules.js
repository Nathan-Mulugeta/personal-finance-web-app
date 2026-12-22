export const SMS_TRANSFER_RULES_SETTING_KEY = 'SmsTransferRules';

export function normalizeTransferRuleText(value) {
  return String(value || '')
    .normalize('NFKC')
    .toLocaleLowerCase('en-US')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function parseSmsTransferRules(value) {
  if (!value) return [];
  try {
    const parsed = Array.isArray(value) ? value : JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((rule) => rule && typeof rule === 'object')
      .map((rule) => ({
        id: String(rule.id || ''),
        provider: ['CBE', 'Telebirr'].includes(rule.provider) ? rule.provider : 'Any',
        matchText: String(rule.matchText || '').trim(),
        aliases: Array.isArray(rule.aliases)
          ? [...new Set(rule.aliases.map((alias) => String(alias || '').trim()).filter(Boolean))]
          : [],
        destinationAccountId: String(rule.destinationAccountId || ''),
        enabled: rule.enabled !== false,
      }))
      .filter((rule) => rule.matchText && rule.destinationAccountId);
  } catch {
    return [];
  }
}

function ruleKeys(rule) {
  return new Set(
    [rule.matchText, ...(rule.aliases || [])]
      .map(normalizeTransferRuleText)
      .filter(Boolean),
  );
}

export function findTransferRuleConflict(rules, candidate, ignoredRuleId = '') {
  const candidateKeys = ruleKeys(candidate);
  if (candidateKeys.size === 0) return false;
  return rules.some((rule) => {
    if (rule.id === ignoredRuleId || rule.provider !== candidate.provider) return false;
    const existingKeys = ruleKeys(rule);
    return [...candidateKeys].some((key) => existingKeys.has(key));
  });
}

export function createTransferRuleId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `transfer-rule-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
