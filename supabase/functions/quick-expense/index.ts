import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

// Generate ID matching the frontend pattern: PREFIX_timestamp_random
function generateId(prefix: string): string {
  const timestamp = Date.now();
  const random = Math.floor(Math.random() * 1000)
    .toString()
    .padStart(3, '0');
  return `${prefix}_${timestamp}_${random}`;
}

function isSmsTransactionId(value: unknown): value is string {
  return typeof value === 'string' &&
    /^TXN_SMS_[a-f0-9]{24}_(?:fee|main|ai_\d+|transfer_(?:out|in))$/i.test(value);
}

async function validateReferences(
  supabase: any,
  userId: string,
  accountIds: string[],
  categoryIds: string[],
  rows: any[],
): Promise<string | null> {
  const uniqueAccountIds = [...new Set(accountIds.filter(Boolean))];
  const uniqueCategoryIds = [...new Set(categoryIds.filter(Boolean))];
  const accountResult = uniqueAccountIds.length
    ? await supabase.from('accounts')
      .select('account_id, currency')
      .eq('user_id', userId)
      .eq('status', 'Active')
      .in('account_id', uniqueAccountIds)
    : { data: [], error: null };
  if (accountResult.error) return 'Could not validate the selected account';
  const accounts = new Map((accountResult.data || []).map((account: any) => [account.account_id, account]));
  for (const accountId of uniqueAccountIds) {
    if (!accounts.has(accountId)) return 'Account not found or is not active';
  }

  if (uniqueCategoryIds.length) {
    const categoryResult = await supabase.from('categories')
      .select('category_id, parent_category_id')
      .eq('user_id', userId)
      .eq('status', 'Active');
    if (categoryResult.error) return 'Could not validate the selected category';
    const categories = new Map((categoryResult.data || []).map((category: any) => [category.category_id, category]));
    const parentIds = new Set((categoryResult.data || [])
      .map((category: any) => category.parent_category_id)
      .filter(Boolean));
    for (const categoryId of uniqueCategoryIds) {
      if (!categories.has(categoryId)) return 'Category not found or is not active';
      if (parentIds.has(categoryId)) return 'Choose a subcategory instead of a parent category';
    }
  }

  for (const row of rows) {
    const account = accounts.get(row.account_id);
    if (account && String(row.currency || '').toUpperCase() !== String(account.currency).toUpperCase()) {
      return `Currency must match the selected account: ${account.currency}`;
    }
  }
  return null;
}

async function insertTransactionRows(supabase: any, userId: string, rows: any[]) {
  if (!rows.length || !rows.every((row) => isSmsTransactionId(row.transaction_id))) {
    return await supabase.from('transactions').insert(rows).select();
  }

  const ids = rows.map((row) => row.transaction_id);
  const findExisting = () => supabase.from('transactions')
    .select('*')
    .eq('user_id', userId)
    .in('transaction_id', ids);
  const existingResult = await findExisting();
  if (existingResult.error) return existingResult;
  const byId = new Map((existingResult.data || []).map((row: any) => [row.transaction_id, row]));
  const missing = rows.filter((row) => !byId.has(row.transaction_id));

  if (missing.length) {
    const inserted = await supabase.from('transactions').insert(missing).select();
    if (inserted.error) {
      // A WorkManager retry can race with a request whose response was lost.
      // The SMS-derived primary key turns that retry into the original result.
      if (inserted.error.code !== '23505') return inserted;
      const retryResult = await findExisting();
      if (retryResult.error) return inserted;
      for (const row of retryResult.data || []) byId.set(row.transaction_id, row);
      if (rows.some((row) => !byId.has(row.transaction_id))) return inserted;
    } else {
      for (const row of inserted.data || []) byId.set(row.transaction_id, row);
    }
  }

  return {
    data: rows.map((row) => byId.get(row.transaction_id)),
    error: null,
  };
}

// AI Prompt Builder
function buildNaturalLanguagePrompt(text: string, categories: any[]) {
  const categoryList = categories
    .map((cat) => `- ${cat.name} (${cat.type}, ID: ${cat.category_id})`)
    .join('\n');

  return `Parse this text into transactions: "${text}"

Available categories:
${categoryList}

Return ONLY valid JSON:
{
  "transactions": [
    {
      "description": "Transaction description",
      "amount": 0.00,
      "suggestedCategoryId": "CAT_XXX",
      "suggestedCategoryName": "Category Name",
      "type": "Income" or "Expense",
      "entityName": "Person or organisation, or empty string"
    }
  ]
}

Rules:
- Parse multiple transactions if mentioned (e.g., "groceries $50 and coffee $5" = 2 transactions)
- entityName: the person or organisation the money was lent to or borrowed from ("lent 2000 to Abebe" = "Abebe"). Required whenever the category is about lending or borrowing; use an empty string for every other transaction
- Infer type from context: spending/bought/paid = Expense, received/earned/got paid = Income
- ALWAYS prefer the most specific subcategory over a parent category; never assign a parent category if subcategories exist beneath it
- If no specific subcategory matches an item, use the one whose name contains "General" (e.g. "General: groceries") rather than the parent
- Match each item to the most appropriate category from the list
- Use the exact CategoryID from the list
- Amount should be a positive number
- Return JSON only, no markdown or explanation`;
}

// AI JSON Extractor
function extractJSON(text: string) {
  if (!text) throw new Error('Empty response');
  const stripped = text
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const objectMatch = stripped.match(/\{[\s\S]*\}/);
  if (objectMatch) {
    try {
      return JSON.parse(objectMatch[0]);
    } catch (_) {}
  }
  try {
    return JSON.parse(stripped);
  } catch (_) {
    throw new Error('Could not parse valid JSON from AI response');
  }
}

// CORS headers for preflight requests
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

// Helper to create JSON response
function jsonResponse(data: object, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

// Helper to create error response
function errorResponse(message: string, status = 400) {
  return jsonResponse({ error: message }, status);
}

Deno.serve(async (req: Request) => {
  // Handle CORS preflight
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  // Only allow GET and POST
  if (req.method !== 'GET' && req.method !== 'POST') {
    return errorResponse('Method not allowed', 405);
  }

  try {
    // Accept either the existing Tasker token or a verified Supabase user JWT.
    // The app uses a user JWT so the native background worker never needs the
    // long-lived Tasker API secret embedded in its APK.
    const authHeader = req.headers.get('Authorization');
    const expectedKey = Deno.env.get('QUICK_EXPENSE_API_KEY');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return errorResponse('Missing or invalid Authorization header', 401);
    }

    const providedKey = authHeader.replace('Bearer ', '');
    const isTaskerApiKey = Boolean(expectedKey && providedKey === expectedKey);
    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY');
    let userId: string = '';

    if (isTaskerApiKey) {
      // Backward-compatible path for the user's existing Tasker project.
      const taskerUserId = Deno.env.get('QUICK_EXPENSE_USER_ID');
      if (!taskerUserId) {
        console.error('QUICK_EXPENSE_USER_ID not configured');
        return errorResponse('Server configuration error', 500);
      }
      userId = taskerUserId;
    } else {
      if (!supabaseAnonKey) {
        console.error('SUPABASE_ANON_KEY not configured');
        return errorResponse('Server configuration error', 500);
      }
      const authClient = createClient(supabaseUrl, supabaseAnonKey);
      const { data: authData, error: authError } = await authClient.auth.getUser(providedKey);
      if (authError || !authData.user) {
        return errorResponse('Invalid or expired user session', 401);
      }
      userId = authData.user.id;
    }

    // Create Supabase client with service role (bypasses RLS)
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const supabase = createClient(supabaseUrl, supabaseServiceKey);

    // Handle GET requests (query actions)
    if (req.method === 'GET') {
      const url = new URL(req.url);
      const action = url.searchParams.get('action');

      if (!action) {
        return errorResponse('action query parameter is required');
      }

      switch (action) {
        case 'getAccountBalance': {
          const accountID = url.searchParams.get('accountID');
          if (!accountID) {
            return errorResponse('accountID query parameter is required');
          }

          // Get account with pre-computed balance in a single query
          const { data: account, error: accountError } = await supabase
            .from('accounts')
            .select('account_id, name, currency, current_balance')
            .eq('account_id', accountID)
            .eq('user_id', userId)
            .single();

          if (accountError || !account) {
            return errorResponse('Account not found', 404);
          }

          // Format for Tasker: %http_data.data.CurrentBalance
          return jsonResponse({
            data: {
              CurrentBalance: account.current_balance ?? 0,
              Currency: account.currency,
              AccountID: account.account_id,
              Name: account.name,
            },
          });
        }

        case 'getCategories': {
          const { data: categories, error: categoriesError } = await supabase
            .from('categories')
            .select('category_id, name, type, parent_category_id')
            .eq('user_id', userId)
            .eq('status', 'Active')
            .order('name', { ascending: true });

          if (categoriesError) {
            console.error('Categories fetch error:', categoriesError);
            return errorResponse('Failed to fetch categories', 500);
          }

          // Map to user's exact field names
          // Format for Tasker: json.data array
          const mappedCategories = (categories || []).map((cat) => ({
            CategoryID: cat.category_id,
            Name: cat.name,
            Type: cat.type,
            ParentCategoryID: cat.parent_category_id,
          }));

          return jsonResponse({
            data: mappedCategories,
          });
        }

        case 'getAccounts': {
          const status = url.searchParams.get('status');

          let query = supabase
            .from('accounts')
            .select('account_id, name, currency, status')
            .eq('user_id', userId);

          if (status) {
            query = query.eq('status', status);
          }

          const { data: accounts, error: accountsError } = await query.order(
            'name',
            { ascending: true },
          );

          if (accountsError) {
            console.error('Accounts fetch error:', accountsError);
            return errorResponse('Failed to fetch accounts', 500);
          }

          // Map to user's exact field names
          // Format for Tasker: json.data array
          const mappedAccounts = (accounts || []).map((acc) => ({
            AccountID: acc.account_id,
            Name: acc.name,
            Currency: acc.currency,
            Status: acc.status,
          }));

          return jsonResponse({
            data: mappedAccounts,
          });
        }

        default:
          return errorResponse(
            `Unknown action: ${action}. Valid actions: getAccountBalance, getCategories, getAccounts`,
          );
      }
    }

    // Handle POST requests
    const body = await req.json();

    // Check for action-based routing (Tasker format)
    const action = body.action;

    if (action === 'createSmsTransfer') {
      const {
        SmsEventID,
        FromAccountID,
        ToAccountID,
        Amount,
        Currency,
        Description = '',
        Date: dateField,
      } = body;

      if (typeof SmsEventID !== 'string' || !/^[a-f0-9]{24}$/i.test(SmsEventID)) {
        return errorResponse('SmsEventID is invalid');
      }
      if (!FromAccountID || !ToAccountID || FromAccountID === ToAccountID) {
        return errorResponse('Choose two different accounts for the transfer');
      }
      if (!Number.isFinite(Number(Amount)) || Number(Amount) <= 0) {
        return errorResponse('Amount must be a positive number');
      }
      if (typeof Currency !== 'string' || !/^[A-Za-z]{3}$/.test(Currency)) {
        return errorResponse('Currency must be a 3-letter ISO code');
      }

      const { data: transferAccounts, error: accountsError } = await supabase
        .from('accounts')
        .select('account_id, name, currency')
        .eq('user_id', userId)
        .eq('status', 'Active')
        .in('account_id', [FromAccountID, ToAccountID]);

      if (accountsError) return errorResponse('Could not validate transfer accounts', 500);
      if (!transferAccounts || transferAccounts.length !== 2) {
        return errorResponse('One or both transfer accounts are not active');
      }

      const fromAccount = transferAccounts.find((account: any) => account.account_id === FromAccountID);
      const toAccount = transferAccounts.find((account: any) => account.account_id === ToAccountID);
      const currency = Currency.toUpperCase();
      if (!fromAccount || !toAccount ||
          String(fromAccount.currency).toUpperCase() !== currency ||
          String(toAccount.currency).toUpperCase() !== currency) {
        return errorResponse('SMS transfer replies require both accounts to use the same currency');
      }

      const transferDate = dateField ? new Date(dateField) : new Date();
      if (Number.isNaN(transferDate.getTime())) {
        return errorResponse('Date must be a valid ISO date or timestamp');
      }

      const transferId = `TRF_SMS_${SmsEventID}`;
      const outId = `TXN_SMS_${SmsEventID}_transfer_out`;
      const inId = `TXN_SMS_${SmsEventID}_transfer_in`;
      const now = new Date().toISOString();
      const amount = Math.round(Number(Amount) * 100) / 100;
      const rows = [
        {
          transaction_id: outId,
          user_id: userId,
          account_id: FromAccountID,
          category_id: null,
          date: transferDate.toISOString(),
          amount,
          currency,
          description: Description || `Transfer to ${toAccount.name}`,
          type: 'Transfer Out',
          status: 'Cleared',
          transfer_id: transferId,
          // transfer_id is enough to pair the legs; leaving the self-FK null
          // allows both rows to be inserted atomically in one statement.
          linked_transaction_id: null,
          entity_name: null,
          created_at: now,
        },
        {
          transaction_id: inId,
          user_id: userId,
          account_id: ToAccountID,
          category_id: null,
          date: transferDate.toISOString(),
          amount,
          currency,
          description: Description || `Transfer from ${fromAccount.name}`,
          type: 'Transfer In',
          status: 'Cleared',
          transfer_id: transferId,
          linked_transaction_id: null,
          entity_name: null,
          created_at: now,
        },
      ];

      const { data, error } = await insertTransactionRows(supabase, userId, rows);
      if (error) {
        console.error('SMS transfer insert error:', error);
        return errorResponse('Failed to save the transfer', 500);
      }

      return jsonResponse({
        success: true,
        data: {
          TransferID: transferId,
          FromAccount: fromAccount.name,
          ToAccount: toAccount.name,
          Amount: amount,
          Currency: currency,
          Transactions: (data || []).map((transaction: any) => transaction.transaction_id),
          transactionRows: data || [],
        },
        message: `Transfer of ${amount} ${currency} recorded from ${fromAccount.name} to ${toAccount.name}`,
      });
    }

    if (action === 'createTransaction') {
      // Tasker format with PascalCase fields
      const {
        AccountID,
        CategoryID,
        Amount,
        Currency,
        Description = '',
        Type = 'Expense',
        Date: dateField,
        // Who a lending/borrowing transaction is with. The database turns this
        // into the borrowings_lendings record (migration 016).
        EntityName = null,
      } = body;

      // Validate required fields
      if (Amount === undefined || Amount === null) {
        return errorResponse('Amount is required');
      }
      if (!CategoryID) {
        return errorResponse('CategoryID is required');
      }
      if (!AccountID) {
        return errorResponse('AccountID is required');
      }
      if (!Currency) {
        return errorResponse('Currency is required');
      }
      if (typeof Currency !== 'string' || !/^[A-Za-z]{3}$/.test(Currency)) {
        return errorResponse('Currency must be a 3-letter ISO code');
      }
      if (!Number.isFinite(Number(Amount)) || Number(Amount) <= 0) {
        return errorResponse('Amount must be a positive number');
      }

      if (!isTaskerApiKey) {
        const referenceError = await validateReferences(
          supabase,
          userId,
          [AccountID],
          [CategoryID],
          [{ account_id: AccountID, currency: Currency }],
        );
        if (referenceError) return errorResponse(referenceError, 400);
      }

      // Validate type
      const validTypes = [
        'Income',
        'Expense',
        'Transfer',
        'Transfer Out',
        'Transfer In',
      ];
      if (!validTypes.includes(Type)) {
        return errorResponse(
          `Invalid Type. Must be one of: ${validTypes.join(', ')}`,
        );
      }

      // Prepare transaction data
      const suppliedTransactionId = body.TransactionID;
      if (suppliedTransactionId && !isSmsTransactionId(suppliedTransactionId)) {
        return errorResponse('TransactionID is invalid');
      }
      const transactionId = suppliedTransactionId || generateId('TXN');
      // If date is provided as date-only string (YYYY-MM-DD), add current time
      // Otherwise use the provided datetime or current datetime
      let transactionDate;
      if (dateField) {
        const parsedDate = new Date(dateField);
        // Check if it's a date-only string (YYYY-MM-DD format without time)
        if (
          typeof dateField === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(dateField)
        ) {
          // Date-only string: add current time
          const now = new Date();
          parsedDate.setHours(
            now.getHours(),
            now.getMinutes(),
            now.getSeconds(),
            now.getMilliseconds(),
          );
        }
        transactionDate = parsedDate;
      } else {
        transactionDate = new Date();
      }
      if (Number.isNaN(transactionDate.getTime())) {
        return errorResponse('Date must be a valid ISO date or timestamp');
      }
      const now = new Date();

      const transactionData = {
        transaction_id: transactionId,
        user_id: userId,
        account_id: AccountID,
        category_id: CategoryID,
        date: transactionDate.toISOString(),
        amount: Number(Amount),
        currency: Currency.toUpperCase(),
        description: Description,
        type: Type,
        status: 'Cleared',
        transfer_id: null,
        linked_transaction_id: null,
        entity_name: EntityName ? String(EntityName).trim() || null : null,
        created_at: now.toISOString(),
      };

      // Insert transaction
      const { data: insertedRows, error } = await insertTransactionRows(supabase, userId, [transactionData]);
      const data = insertedRows?.[0];

      if (error) {
        console.error('Database error:', error);
        return errorResponse(error.message, 500);
      }

      // Success response matching Tasker expectations
      return jsonResponse({
        success: true,
        data: {
          TransactionID: data.transaction_id,
          Amount: data.amount,
          Currency: data.currency,
          transactionRow: data,
        },
        message: `Transaction of ${data.amount} ${data.currency} added successfully`,
      });
    }

    if (action === 'createTransactionsBatch') {
      const { transactions } = body;

      // Validate transactions array
      if (!transactions || !Array.isArray(transactions)) {
        return errorResponse('transactions array is required');
      }
      if (transactions.length === 0) {
        return errorResponse('transactions array cannot be empty');
      }
      if (transactions.length > 100) {
        return errorResponse('Maximum 100 transactions per batch');
      }

      const validTypes = [
        'Income',
        'Expense',
        'Transfer',
        'Transfer Out',
        'Transfer In',
      ];

      // Validate each transaction and prepare data
      const transactionsToInsert = [];
      const validationErrors = [];
      const now = new Date();

      for (let i = 0; i < transactions.length; i++) {
        const txn = transactions[i];
        const {
          AccountID,
          CategoryID,
          Amount,
          Currency,
          Description = '',
          Type = 'Expense',
          Date: dateField,
          EntityName = null,
        } = txn;

        const errors = [];

        if (Amount === undefined || Amount === null) {
          errors.push('Amount is required');
        } else if (!Number.isFinite(Number(Amount)) || Number(Amount) <= 0) {
          errors.push('Amount must be a positive number');
        }
        if (!CategoryID) {
          errors.push('CategoryID is required');
        }
        if (!AccountID) {
          errors.push('AccountID is required');
        }
        if (!Currency) {
          errors.push('Currency is required');
        }
        if (Type && !validTypes.includes(Type)) {
          errors.push(`Invalid Type: ${Type}`);
        }

        if (errors.length > 0) {
          validationErrors.push({ index: i, errors });
          continue;
        }

        const transactionId = generateId('TXN');
        // If date is provided as date-only string (YYYY-MM-DD), add current time
        // Otherwise use the provided datetime or current datetime
        let transactionDate;
        if (dateField) {
          const parsedDate = new Date(dateField);
          // Check if it's a date-only string (YYYY-MM-DD format without time)
          if (
            typeof dateField === 'string' &&
            /^\d{4}-\d{2}-\d{2}$/.test(dateField)
          ) {
            // Date-only string: add current time
            parsedDate.setHours(
              now.getHours(),
              now.getMinutes(),
              now.getSeconds(),
              now.getMilliseconds(),
            );
          }
          transactionDate = parsedDate;
        } else {
          transactionDate = now;
        }

        transactionsToInsert.push({
          transaction_id: transactionId,
          user_id: userId,
          account_id: AccountID,
          category_id: CategoryID,
          date: transactionDate.toISOString(),
          amount: Number(Amount),
          currency: Currency.toUpperCase(),
          description: Description,
          type: Type,
          status: 'Cleared',
          transfer_id: null,
          linked_transaction_id: null,
          entity_name: EntityName ? String(EntityName).trim() || null : null,
          created_at: now.toISOString(),
        });
      }

      // If any validation errors, return them
      if (validationErrors.length > 0) {
        return jsonResponse(
          {
            success: false,
            error: `Validation failed for ${validationErrors.length} transaction(s)`,
            validationErrors,
          },
          400,
        );
      }

      if (!isTaskerApiKey) {
        const referenceError = await validateReferences(
          supabase,
          userId,
          transactionsToInsert.map((row: any) => row.account_id),
          transactionsToInsert.map((row: any) => row.category_id),
          transactionsToInsert,
        );
        if (referenceError) return errorResponse(referenceError, 400);
      }

      // Insert all transactions
      const { data, error } = await supabase
        .from('transactions')
        .insert(transactionsToInsert)
        .select();

      if (error) {
        console.error('Database error:', error);
        return errorResponse(error.message, 500);
      }

      // Success response
      return jsonResponse({
        success: true,
        data: {
          inserted: data.length,
          transactions: data.map((t) => ({
            TransactionID: t.transaction_id,
            Amount: t.amount,
            Currency: t.currency,
          })),
        },
        message: `${data.length} transaction(s) added successfully`,
      });
    }

    if (action === 'parseTextAndCreate') {
      const { Text, AccountID, Currency, Date: dateField } = body;

      if (!Text) return errorResponse('Text is required');
      if (!AccountID) return errorResponse('AccountID is required');
      if (!Currency) return errorResponse('Currency is required');
      if (typeof Currency !== 'string' || !/^[A-Za-z]{3}$/.test(Currency)) {
        return errorResponse('Currency must be a 3-letter ISO code');
      }
      if (body.SmsEventID && !/^[a-f0-9]{24}$/i.test(body.SmsEventID)) {
        return errorResponse('SmsEventID is invalid');
      }

      if (!isTaskerApiKey) {
        const accountError = await validateReferences(
          supabase,
          userId,
          [AccountID],
          [],
          [{ account_id: AccountID, currency: Currency }],
        );
        if (accountError) return errorResponse(accountError, 400);
      }

      const geminiKey = Deno.env.get('GEMINI_API_KEY');
      if (!geminiKey) {
        console.error('GEMINI_API_KEY not configured');
        return errorResponse(
          'Server configuration error: GEMINI_API_KEY missing',
          500,
        );
      }

      // Fetch categories
      const { data: categories, error: catError } = await supabase
        .from('categories')
        .select('category_id, name, type, parent_category_id')
        .eq('user_id', userId)
        .eq('status', 'Active');

      if (catError) {
        console.error('Failed to fetch categories:', catError);
        return errorResponse('Failed to fetch categories', 500);
      }

      const categoryMap = new Map(
        categories.map((c) => [c.category_id, c.name]),
      );
      const parentIds = new Set(
        categories.map((c) => c.parent_category_id).filter(Boolean),
      );
      const leafCategories = categories
        .filter((c) => !parentIds.has(c.category_id))
        .map((c) => ({
          ...c,
          name: c.parent_category_id
            ? `${categoryMap.get(c.parent_category_id)} > ${c.name}`
            : c.name,
        }));

      const prompt = buildNaturalLanguagePrompt(Text, leafCategories);
      const url = `https://generativelanguage.googleapis.com/v1/models/gemini-3.5-flash-lite:generateContent?key=${geminiKey}`;

      const aiResponse = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.1, maxOutputTokens: 1024 },
        }),
      });

      if (!aiResponse.ok) {
        const errTxt = await aiResponse.text();
        console.error('AI API Error:', errTxt);
        return errorResponse('Failed to communicate with AI', 502);
      }

      const aiData = await aiResponse.json();
      const responseText = aiData.candidates?.[0]?.content?.parts?.[0]?.text;

      let parsed;
      try {
        parsed = extractJSON(responseText || '');
      } catch (e) {
        return errorResponse('Failed to parse AI response', 500);
      }

      const txns = parsed.transactions || [];
      if (txns.length === 0) {
        return errorResponse('No transactions found in text', 400);
      }

      // Prepare transactions for insertion
      const transactionsToInsert = [];
      const now = new Date();
      const transactionDate = dateField ? new Date(dateField) : now;
      if (Number.isNaN(transactionDate.getTime())) {
        return errorResponse('Date must be a valid ISO date or timestamp');
      }

      for (const txn of txns) {
        if (!txn.suggestedCategoryId) {
          return errorResponse('AI could not match a transaction category', 502);
        }
        if (!Number.isFinite(Number(txn.amount)) || Number(txn.amount) <= 0) {
          return errorResponse('AI returned an invalid transaction amount', 502);
        }
        transactionsToInsert.push({
          transaction_id: body.SmsEventID
            ? `TXN_SMS_${body.SmsEventID}_ai_${transactionsToInsert.length}`
            : generateId('TXN'),
          user_id: userId,
          account_id: AccountID,
          category_id: txn.suggestedCategoryId,
          date: transactionDate.toISOString(),
          amount: Number(txn.amount),
          currency: Currency.toUpperCase(),
          description: txn.description || '',
          type: txn.type || 'Expense',
          status: 'Cleared',
          transfer_id: null,
          linked_transaction_id: null,
          entity_name: (txn.entityName || '').trim() || null,
          created_at: now.toISOString(),
        });
      }

      if (!isTaskerApiKey) {
        const referenceError = await validateReferences(
          supabase,
          userId,
          transactionsToInsert.map((row: any) => row.account_id),
          transactionsToInsert.map((row: any) => row.category_id),
          transactionsToInsert,
        );
        if (referenceError) return errorResponse(referenceError, 400);
      }

      const { data, error } = await insertTransactionRows(supabase, userId, transactionsToInsert);

      if (error) {
        console.error('Database error:', error);
        return errorResponse(error.message, 500);
      }

      const totalAmount = data.reduce((sum: number, t: any) => sum + Number(t.amount), 0);
      const currency = data[0]?.currency ?? Currency.toUpperCase();
      const roundedTotal = Math.round(totalAmount * 100) / 100;

      // Build a clean, scannable message for Tasker flash display
      const itemLines = txns.map((txn: any, i: number) => {
        const desc = txn.description || data[i]?.description || '';
        const amt = Math.round(Number(txn.amount) * 100) / 100;
        const fullCat = txn.suggestedCategoryName ?? 'Uncategorized';
        const leafCat = fullCat.includes('>')
          ? fullCat.split('>').pop()!.trim()
          : fullCat;
        const detail = desc ? ` (${desc})` : '';
        return `✅ ${leafCat} ${amt}${detail}`;
      });

      const message = [
        ...itemLines,
        `Total: ${roundedTotal} ${currency}`,
      ].join('\n');

      return jsonResponse({
        success: true,
        data: {
          inserted: data.length,
          totalAmount: roundedTotal,
          currency,
          transactionRows: data,
          transactions: data.map((t: any, i: number) => ({
            TransactionID: t.transaction_id,
            Amount: t.amount,
            Currency: t.currency,
            Description: t.description,
            CategoryID: t.category_id,
            CategoryName: txns[i]?.suggestedCategoryName ?? null,
          })),
        },
        message,
      });
    }

    // If no valid action specified, return error
    return errorResponse(
      'action is required in POST body. Valid actions: "createTransaction", "createTransactionsBatch", "parseTextAndCreate", "createSmsTransfer"',
    );
  } catch (err) {
    console.error('Unexpected error:', err);
    return errorResponse('An unexpected error occurred', 500);
  }
});
