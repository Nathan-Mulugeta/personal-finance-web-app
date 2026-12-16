function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function accountMentions(text, accounts) {
  const mentions = [];
  (accounts || [])
    .filter((account) => account.status === 'Active' && account.name?.trim())
    .forEach((account) => {
      const namePattern = escapeRegExp(account.name.trim()).replace(/\s+/g, '\\s+');
      const pattern = new RegExp(`(^|[^A-Za-z0-9])(${namePattern})(?=$|[^A-Za-z0-9])`, 'gi');
      let match;
      while ((match = pattern.exec(text)) !== null) {
        const start = match.index + match[1].length;
        mentions.push({
          account,
          start,
          end: start + match[2].length,
          length: match[2].length,
        });
      }
    });

  mentions.sort((a, b) => a.start - b.start || b.length - a.length);
  const unique = [];
  mentions.forEach((mention) => {
    const overlaps = unique.some(
      (existing) => mention.start < existing.end && mention.end > existing.start,
    );
    if (!overlaps) unique.push(mention);
  });
  return unique;
}

function directionBefore(text, position) {
  const prefix = text.slice(0, position);
  const matches = [...prefix.matchAll(/\b(from|to|into)\b/gi)];
  return matches.length ? matches[matches.length - 1][1].toLowerCase() : '';
}

function defaultAccount(accounts, defaultAccountId) {
  return (accounts || []).find(
    (account) => account.account_id === defaultAccountId && account.status === 'Active',
  ) || null;
}

function parseAmount(text) {
  const match = text.match(/(?:^|\s)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?=\s|$)/);
  if (!match) return null;
  const amount = Number(`${match[1].replace(/,/g, '')}${match[2] ? `.${match[2]}` : ''}`);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function parseTransfer(text, mentions, accounts, defaultAccountId) {
  const explicitTransfer = /\b(?:transfer|move|top\s+up|between\s+accounts)\b/i.test(text);
  const sendBetweenAccounts = /\bsend\b/i.test(text) && mentions.length > 0;
  const directionalRoute = mentions.some((mention) => directionBefore(text, mention.start) === 'from') &&
    mentions.some((mention) => ['to', 'into'].includes(directionBefore(text, mention.start)));
  const accountRoute = mentions.length > 1 && /\b(?:to|into)\b/i.test(text);
  if (!explicitTransfer && !sendBetweenAccounts && !directionalRoute && !accountRoute) return null;

  // “Transfer 300 to Abebe” is likely a person payment. Treat it as a transfer
  // only when the destination names one of the user's accounts.
  const hasAccountDestination = mentions.some((mention) => {
    const direction = directionBefore(text, mention.start);
    return direction === 'to' || direction === 'into';
  });
  const hasDestinationClause = /\b(?:to|into)\s+[^,.;]+/i.test(text);
  if (hasDestinationClause && !hasAccountDestination) return null;

  const fromMentions = [];
  const toMentions = [];
  const unassigned = [];
  mentions.forEach((mention) => {
    const direction = directionBefore(text, mention.start);
    if (direction === 'from') fromMentions.push(mention);
    else if (direction === 'to' || direction === 'into') toMentions.push(mention);
    else unassigned.push(mention);
  });

  let fromAccount = fromMentions[0]?.account || null;
  let toAccount = toMentions[0]?.account || null;
  const defaultSource = defaultAccount(accounts, defaultAccountId);

  if (!fromAccount && !toAccount && unassigned.length > 1) {
    fromAccount = unassigned[0].account;
    toAccount = unassigned[1].account;
  } else if (!fromAccount && !toAccount && unassigned.length === 1) {
    if (defaultSource && defaultSource.account_id !== unassigned[0].account.account_id) {
      fromAccount = defaultSource;
      toAccount = unassigned[0].account;
    } else {
      fromAccount = unassigned[0].account;
    }
  } else if (!fromAccount && unassigned.length) {
    fromAccount = unassigned.find((mention) => mention.account.account_id !== toAccount?.account_id)?.account || null;
  } else if (!toAccount && unassigned.length) {
    toAccount = unassigned.find((mention) => mention.account.account_id !== fromAccount?.account_id)?.account || null;
  }

  if (!fromAccount && defaultSource?.account_id !== toAccount?.account_id) {
    fromAccount = defaultSource;
  }

  if (fromAccount?.account_id && fromAccount.account_id === toAccount?.account_id) {
    return { kind: 'error', message: 'Choose two different accounts for a transfer.' };
  }

  const amount = parseAmount(text);
  const sameCurrency = !fromAccount || !toAccount || fromAccount.currency === toAccount.currency;
  return {
    kind: 'transfer',
    transfer: {
      fromAccountId: fromAccount?.account_id || '',
      toAccountId: toAccount?.account_id || '',
      amount: sameCurrency ? amount ?? '' : '',
      fromAmount: amount ?? '',
      toAmount: '',
      description: text.trim(),
    },
  };
}

function stripAccountMentions(text, mentions) {
  const spans = mentions.map((mention) => {
    let start = mention.start;
    const preceding = text.slice(0, start).match(/\b(?:from|using|via|through|on|in)\s*$/i);
    if (preceding) start -= preceding[0].length;
    let end = mention.end;
    const following = text.slice(end).match(/^\s+account\b/i);
    if (following) end += following[0].length;
    return { start, end };
  }).sort((a, b) => b.start - a.start);

  let cleaned = text;
  spans.forEach(({ start, end }) => {
    cleaned = `${cleaned.slice(0, start)} ${cleaned.slice(end)}`;
  });
  return cleaned
    .replace(/\s+([,.;])/g, '$1')
    .replace(/\b(?:from|using|via|through|on|in)\s*([,.;]|$)/gi, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function categoryPath(category, byId) {
  const parts = [category.name.trim()];
  let current = category;
  let depth = 0;
  while (current.parent_category_id && depth++ < 8) {
    current = byId.get(current.parent_category_id);
    if (!current) break;
    parts.unshift(current.name.trim());
  }
  return parts.join(' > ');
}

function normalizeCategory(value) {
  return value.trim().replace(/\s*[/>]\s*/g, '>').replace(/\s+/g, ' ').toLowerCase();
}

function resolveCategory(name, categories, byId) {
  const needle = normalizeCategory(name);
  const exact = categories.find((category) => normalizeCategory(categoryPath(category, byId)) === needle);
  if (exact) return { category: exact, ambiguous: false };
  const leafMatches = categories.filter(
    (category) => normalizeCategory(category.name) === needle,
  );
  return {
    category: leafMatches.length === 1 ? leafMatches[0] : null,
    ambiguous: leafMatches.length > 1,
  };
}

function parseExactBreakdown(text, categories) {
  const allActiveCategories = (categories || []).filter(
    (category) => category.status === 'Active' &&
      (category.type === 'Expense' || category.type === 'Income'),
  );
  const parentIds = new Set(
    allActiveCategories.map((category) => category.parent_category_id).filter(Boolean),
  );
  const activeCategories = allActiveCategories.filter(
    (category) => !parentIds.has(category.category_id),
  );
  const byId = new Map(allActiveCategories.map((category) => [category.category_id, category]));
  const cleaned = text
    .replace(/\b(?:ETB|birr|Br)\b/gi, ' ')
    .replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1')
    .replace(/[,.!?;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const tokens = cleaned.match(/(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|[^0-9]+/g) || [];
  const pairs = [];
  let amount = null;
  let categoryName = null;
  let ambiguous = false;
  let unresolved = false;

  const push = (nextAmount, name) => {
    const resolved = resolveCategory(name, activeCategories, byId);
    if (resolved.ambiguous) ambiguous = true;
    if (!resolved.category || !(nextAmount > 0)) {
      unresolved = true;
      return false;
    }
    pairs.push({ amount: nextAmount, category: resolved.category });
    return true;
  };

  tokens.forEach((token) => {
    const part = token.trim();
    if (!part) return;
    if (/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$/.test(part)) {
      const parsedAmount = Number(part.replace(/,/g, ''));
      if (amount == null && categoryName != null) {
        push(parsedAmount, categoryName);
        categoryName = null;
      } else {
        amount = parsedAmount;
      }
      return;
    }
    if (amount != null) {
      push(amount, part);
      amount = null;
    } else {
      categoryName = part;
    }
  });

  const allSegmentsResolved = pairs.length > 0 && !ambiguous && !unresolved &&
    amount == null && categoryName == null;

  return allSegmentsResolved ? pairs : null;
}

export function parseQuickTextEntry(text, accounts, categories, defaultAccountId) {
  const raw = String(text || '').trim();
  if (!raw) return { kind: 'empty' };
  const mentions = accountMentions(raw, accounts);
  const transfer = parseTransfer(raw, mentions, accounts, defaultAccountId);
  if (transfer) return transfer;

  const distinctAccounts = [...new Map(
    mentions.map((mention) => [mention.account.account_id, mention.account]),
  ).values()];
  if (distinctAccounts.length > 1) {
    return { kind: 'ambiguous-account' };
  }

  const selectedAccount = distinctAccounts[0] || defaultAccount(accounts, defaultAccountId);
  const transactionText = stripAccountMentions(raw, mentions);
  const exactTransactions = parseExactBreakdown(transactionText, categories);
  if (exactTransactions) {
    return {
      kind: 'exact',
      accountId: selectedAccount?.account_id || '',
      transactions: exactTransactions,
    };
  }
  return {
    kind: 'ai',
    accountId: selectedAccount?.account_id || '',
    text: transactionText,
  };
}
