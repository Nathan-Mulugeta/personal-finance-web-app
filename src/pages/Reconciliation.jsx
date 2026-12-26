import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Collapse,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  TextField,
  Typography,
  LinearProgress,
} from '@mui/material';
import AccountBalanceIcon from '@mui/icons-material/AccountBalance';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import RefreshIcon from '@mui/icons-material/Refresh';
import ReportProblemOutlinedIcon from '@mui/icons-material/ReportProblemOutlined';
import PageHeader from '../components/common/PageHeader';
import {
  getLatestBankBalances,
  isAndroidNativeApp,
  saveDeviceReconciliationCheck,
} from '../lib/native/financeSms';
import { getTransactions } from '../lib/api/transactions';
import { fetchAccounts } from '../store/slices/accountsSlice';
import { fetchCategories } from '../store/slices/categoriesSlice';
import { fetchSettings } from '../store/slices/settingsSlice';
import { createTransaction } from '../store/slices/transactionsSlice';
import {
  selectAdjustmentExpenseCategoryId,
  selectAdjustmentIncomeCategoryId,
} from '../store/selectors';
import { showNotification } from '../store/slices/notificationsSlice';
import {
  setLastReconciliationCheck,
  setLatestBankBalances,
} from '../store/slices/reconciliationSlice';
import { formatCurrency } from '../utils/currencyConversion';

const ACCOUNT_ROWS = [
  { name: 'CBE', provider: 'CBE', source: 'latest CBE SMS balance' },
  { name: 'Telebirr', provider: 'Telebirr', source: 'latest Telebirr SMS balance' },
  { name: 'Cash', provider: null, source: 'manual cash count' },
];

const roundMoney = (value) => Math.round((value + Number.EPSILON) * 100) / 100;

const timestampMillis = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const numeric = Number(value);
  if (value !== '' && Number.isFinite(numeric)) return numeric;
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : 0;
};

function parseMoney(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const parsed = Number(value.replace(/,/g, '').trim());
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function receivedLabel(timestamp) {
  if (!timestamp) return '';
  const date = new Date(Number(timestamp));
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date);
}

function Reconciliation() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const { accounts } = useSelector((state) => state.accounts);
  const { categories } = useSelector((state) => state.categories);
  const { latestBalances, lastCheck } = useSelector((state) => state.reconciliation);
  const incomeAdjustmentCategoryId = useSelector(selectAdjustmentIncomeCategoryId);
  const expenseAdjustmentCategoryId = useSelector(selectAdjustmentExpenseCategoryId);
  const [observedBalances, setObservedBalances] = useState({ Cash: '' });
  const [recentTransactions, setRecentTransactions] = useState({});
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [pendingAdjustment, setPendingAdjustment] = useState(null);
  const [expandedActivity, setExpandedActivity] = useState(null);
  const editedRows = useRef(new Set());

  const snapshots = useMemo(() => {
    const result = {};
    (latestBalances || []).forEach((snapshot) => {
      if (snapshot?.provider && Number.isFinite(Number(snapshot.balance))) {
        result[snapshot.provider] = snapshot;
      }
    });
    return result;
  }, [latestBalances]);

  const accountsByName = useMemo(() => {
    const active = new Map();
    accounts
      .filter((account) => account.status === 'Active')
      .forEach((account) => active.set(account.name.trim().toLowerCase(), account));
    return active;
  }, [accounts]);

  const categoriesById = useMemo(
    () => new Map(categories.map((category) => [category.category_id, category])),
    [categories],
  );

  const refresh = useCallback(async (forceFull = true, quiet = false) => {
    if (!quiet) setIsRefreshing(true);
    setError('');
    const tasks = [
      dispatch(fetchAccounts({ status: 'Active', ...(forceFull ? { forceFull: true } : {}) })).unwrap(),
      dispatch(fetchCategories({ status: 'Active', ...(forceFull ? { forceFull: true } : {}) })).unwrap(),
      dispatch(fetchSettings(forceFull ? { forceFull: true } : {})).unwrap(),
    ];
    if (isAndroidNativeApp()) tasks.push(getLatestBankBalances());
    const results = await Promise.allSettled(tasks);
    const rejected = results.find((result) => result.status === 'rejected');
    if (rejected) setError(rejected.reason?.message || 'Some reconciliation data could not be refreshed.');
    if (isAndroidNativeApp()) {
      const balanceResult = results[3];
      if (balanceResult?.status === 'fulfilled') dispatch(setLatestBankBalances(balanceResult.value || []));
    }
    if (!quiet) setIsRefreshing(false);
  }, [dispatch]);

  // The screen uses persisted Redux and device data immediately; this refresh
  // only updates them in the background and never gates the balance cards.
  useEffect(() => {
    refresh(false, true);
  }, [refresh]);

  useEffect(() => {
    const savedRows = new Map((lastCheck?.balances || []).map((row) => [row.accountName, row]));
    setObservedBalances((current) => {
      const next = { ...current };
      ['CBE', 'Telebirr', 'Cash'].forEach((name) => {
        if (editedRows.current.has(name)) return;
        const saved = savedRows.get(name);
        const snapshot = snapshots[name];
        if (snapshot && (!saved || Number(snapshot.receivedAt || 0) > timestampMillis(lastCheck?.checkedAt))) {
          next[name] = String(snapshot.balance);
        } else if (saved && saved.observedBalance != null) {
          next[name] = String(saved.observedBalance);
        }
      });
      return next;
    });
  }, [lastCheck, snapshots]);

  useEffect(() => {
    let active = true;
    const loadActivity = async () => {
      const activityResults = await Promise.allSettled(ACCOUNT_ROWS.map(async (row) => {
        const account = accountsByName.get(row.name.toLowerCase());
        return [row.name, account
          ? await getTransactions({ accountId: account.account_id, limit: 5 })
          : []];
      }));
      if (!active) return;
      const activity = {};
      activityResults.forEach((result) => {
        if (result.status === 'fulfilled') activity[result.value[0]] = result.value[1];
      });
      setRecentTransactions(activity);
      if (activityResults.some((result) => result.status === 'rejected')) {
        setError((current) => current || 'Recent transaction activity could not be loaded.');
      }
    };
    loadActivity();
    return () => { active = false; };
  }, [accountsByName]);

  const getRowState = (row) => {
    const account = accountsByName.get(row.name.toLowerCase());
    const rawObserved = observedBalances[row.name] ?? '';
    const observed = parseMoney(rawObserved);
    const ledger = account
      ? Number(account.current_balance ?? account.opening_balance ?? 0)
      : null;
    const difference = observed != null && ledger != null
      ? roundMoney(observed - ledger)
      : null;
    return { account, rawObserved, observed, ledger, difference };
  };

  const buildLastCheck = (accountList = accounts, allowSavedValues = false) => {
    const byName = new Map(
      accountList
        .filter((account) => account.status === 'Active')
        .map((account) => [account.name.trim().toLowerCase(), account]),
    );
    const savedByName = new Map((lastCheck?.balances || []).map((row) => [row.accountName, row]));
    const balances = ACCOUNT_ROWS.flatMap((row) => {
      const account = byName.get(row.name.toLowerCase());
      const saved = savedByName.get(row.name);
      const observed = parseMoney(observedBalances[row.name]) ??
        (allowSavedValues ? parseMoney(String(saved?.observedBalance ?? '')) : null);
      if (!account || observed == null) return [];
      const ledger = Number(account.current_balance ?? account.opening_balance ?? 0);
      const difference = roundMoney(observed - ledger);
      const snapshot = row.provider ? snapshots[row.provider] : null;
      return [{
        accountId: account.account_id,
        accountName: row.name,
        currency: account.currency || 'ETB',
        observedBalance: observed,
        ledgerBalance: ledger,
        difference,
        source: row.provider && snapshot && observed === Number(snapshot.balance)
          ? row.source
          : row.provider ? `manual ${row.name} balance` : row.source,
        snapshotAt: row.provider && snapshot && observed === Number(snapshot.balance)
          ? Number(snapshot.receivedAt) || null
          : null,
      }];
    });
    return {
      checkedAt: new Date().toISOString(),
      hasDiscrepancy: balances.some((row) => Math.abs(row.difference) >= 0.01),
      balances,
    };
  };

  const persistCheck = async (check) => {
    const deviceState = await saveDeviceReconciliationCheck(check);
    const savedCheck = deviceState?.lastCheck || check;
    dispatch(setLastReconciliationCheck(savedCheck));
    return savedCheck;
  };

  const canSaveCheck = ACCOUNT_ROWS.every((row) => {
    const state = getRowState(row);
    return Boolean(state.account) && state.observed != null;
  });
  const checkStates = ACCOUNT_ROWS.map((row) => ({ ...row, ...getRowState(row) }));
  const comparedCount = checkStates.filter((row) => row.difference != null).length;
  const differences = checkStates.filter((row) => row.difference != null && Math.abs(row.difference) >= 0.01);
  const matchedCount = comparedCount - differences.length;

  const saveCurrentCheck = async () => {
    if (!canSaveCheck) return;
    setIsSaving(true);
    setError('');
    try {
      const check = await persistCheck(buildLastCheck());
      dispatch(showNotification({
        message: check.hasDiscrepancy
          ? 'Reconciliation saved. A discrepancy needs review.'
          : 'Reconciliation saved. All balances match.',
        severity: check.hasDiscrepancy ? 'warning' : 'success',
      }));
    } catch (saveError) {
      setError(saveError?.message || 'The reconciliation check could not be saved.');
    } finally {
      setIsSaving(false);
    }
  };

  const openAdjustment = (row) => {
    const state = getRowState(row);
    if (!state.account || state.difference == null || Math.abs(state.difference) < 0.01) return;
    const type = state.difference > 0 ? 'Income' : 'Expense';
    const categoryId = type === 'Income'
      ? incomeAdjustmentCategoryId
      : expenseAdjustmentCategoryId;
    setPendingAdjustment({
      account: state.account,
      type,
      categoryId,
      categoryName: categoriesById.get(categoryId)?.name || `${type} Adjustment`,
      amount: Math.abs(state.difference),
      difference: state.difference,
      source: row.provider && snapshots[row.provider] &&
        state.observed !== Number(snapshots[row.provider].balance)
        ? `manual ${row.name} balance`
        : row.source,
      snapshotAt: row.provider && state.observed === Number(snapshots[row.provider]?.balance)
        ? snapshots[row.provider]?.receivedAt || null
        : null,
    });
  };

  const saveAdjustment = async () => {
    if (!pendingAdjustment?.categoryId) return;
    setIsSaving(true);
    setError('');
    try {
      await dispatch(createTransaction({
        accountId: pendingAdjustment.account.account_id,
        categoryId: pendingAdjustment.categoryId,
        amount: pendingAdjustment.amount,
        currency: pendingAdjustment.account.currency,
        description: `Balance reconciliation — ${pendingAdjustment.source}`,
        type: pendingAdjustment.type,
        status: 'Cleared',
        date: new Date().toISOString(),
      })).unwrap();
      setPendingAdjustment(null);
      dispatch(showNotification({
        message: `${pendingAdjustment.categoryName} recorded for ${pendingAdjustment.account.name}`,
        severity: 'success',
      }));
      try {
        const refreshed = await dispatch(fetchAccounts({ status: 'Active', forceFull: true })).unwrap();
        const refreshedAccounts = refreshed?.data || accounts;
        const check = buildLastCheck(refreshedAccounts, true);
        await persistCheck(check);
      } catch {
        setError('The adjustment was saved, but the reconciliation status could not be refreshed.');
      }
    } catch (saveError) {
      setError(saveError?.message || 'The adjustment could not be saved.');
    } finally {
      setIsSaving(false);
    }
  };

  const selectedCategoryExists = pendingAdjustment?.categoryId
    ? categoriesById.has(pendingAdjustment.categoryId)
    : false;

  return (
    <Box>
      <PageHeader title="Reconcile balances" sx={{ mb: 1 }} />
      <Box sx={{ mb: 1.25, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
          {differences.length || comparedCount < ACCOUNT_ROWS.length
            ? <ReportProblemOutlinedIcon color="warning" fontSize="small" />
            : <CheckCircleOutlineIcon color="success" fontSize="small" />}
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {differences.length ? `${differences.length} with differences`
              : comparedCount === ACCOUNT_ROWS.length ? 'All balances match' : `${matchedCount}/${ACCOUNT_ROWS.length} matched`}
          </Typography>
        </Stack>
        <Button size="small" onClick={() => refresh(true)} disabled={isRefreshing}
          startIcon={isRefreshing ? <CircularProgress size={14} /> : <RefreshIcon fontSize="small" />}
          sx={{ textTransform: 'none', minWidth: 'auto' }}>Refresh</Button>
      </Box>
      <LinearProgress variant="determinate" value={matchedCount / ACCOUNT_ROWS.length * 100}
        color={differences.length ? 'warning' : 'success'} sx={{ height: 4, borderRadius: 2, mb: 1.5 }} />

      {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}
      {(!incomeAdjustmentCategoryId || !expenseAdjustmentCategoryId) && differences.length > 0 &&
        <Alert severity="warning" sx={{ mb: 1 }}>Set adjustment categories in Settings to record corrections.</Alert>}
      {!ACCOUNT_ROWS.every((row) => accountsByName.has(row.name.toLowerCase())) &&
        <Alert severity="warning" sx={{ mb: 1 }}>Check that CBE, Telebirr and Cash are active in Accounts.</Alert>}

      <Stack spacing={1}>
        {ACCOUNT_ROWS.map((row) => {
          const { account, rawObserved, ledger, difference } = getRowState(row);
          const snapshot = row.provider ? snapshots[row.provider] : null;
          const edited = editedRows.current.has(row.name);
          const balanced = difference != null && Math.abs(difference) < 0.01;
          const adjustmentCategoryId = difference > 0 ? incomeAdjustmentCategoryId : expenseAdjustmentCategoryId;
          const sourceLabel = edited ? 'Manual entry' : snapshot?.receivedAt
            ? `SMS · ${receivedLabel(snapshot.receivedAt)}` : row.provider ? 'Enter balance manually' : 'Count your cash';

          return (
            <Card key={row.name} variant="outlined" sx={{ borderRadius: 2,
              borderColor: difference != null && !balanced ? 'warning.main' : 'divider' }}>
              <CardContent sx={{ p: 1.25, '&:last-child': { pb: 1.25 } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 0.75 }}>
                  <AccountBalanceIcon color="primary" sx={{ fontSize: 19 }} />
                  <Typography sx={{ fontWeight: 600, flex: 1 }}>{row.name}</Typography>
                  <Chip size="small" variant="outlined"
                    color={difference == null ? 'default' : balanced ? 'success' : 'warning'}
                    label={difference == null ? 'Pending' : balanced ? 'Matched' : formatCurrency(difference, account?.currency || 'ETB')}
                    sx={{ height: 24, fontWeight: 600 }} />
                </Box>
                <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 1.5, alignItems: 'center' }}>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="caption" color="text.secondary">Finance balance</Typography>
                    <Typography sx={{ fontWeight: 700, fontSize: { xs: '1rem', sm: '1.15rem' }, overflowWrap: 'anywhere' }}>
                      {account ? formatCurrency(ledger, account.currency) : 'Not found'}
                    </Typography>
                  </Box>
                  <TextField label={row.provider ? 'Bank balance' : 'Cash counted'} value={rawObserved}
                    onChange={(event) => {
                      editedRows.current.add(row.name);
                      setObservedBalances((current) => ({ ...current, [row.name]: event.target.value }));
                    }}
                    type="number" size="small" fullWidth
                    inputProps={{ min: 0, step: '0.01', inputMode: 'decimal' }} />
                </Box>
                <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 0.5, mt: 0.5 }}>
                  <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>{sourceLabel}</Typography>
                  {snapshot && edited && <Button size="small" onClick={() => {
                    editedRows.current.delete(row.name);
                    setObservedBalances((current) => ({ ...current, [row.name]: String(snapshot.balance) }));
                  }} sx={{ minWidth: 0, textTransform: 'none', py: 0 }}>Use SMS</Button>}
                  {!balanced && difference != null && <Button size="small" disabled={!account || !adjustmentCategoryId || isSaving}
                    onClick={() => openAdjustment(row)} sx={{ textTransform: 'none', py: 0 }}>Adjust</Button>}
                  <Button size="small" onClick={() => setExpandedActivity((current) => current === row.name ? null : row.name)}
                    aria-expanded={expandedActivity === row.name} sx={{ textTransform: 'none', py: 0 }}>
                    Activity
                  </Button>
                </Box>
                <Collapse in={expandedActivity === row.name}>
                  <Box sx={{ pt: 1 }}>
                  {(recentTransactions[row.name] || []).length === 0
                        ? <Typography variant="body2" color="text.secondary">No recent transactions found.</Typography>
                        : <Stack spacing={0.75}>{recentTransactions[row.name].map((transaction) => {
                          const date = new Date(transaction.date);
                          return <Stack key={transaction.transaction_id} direction="row" justifyContent="space-between" spacing={1}>
                            <Box sx={{ minWidth: 0 }}>
                              <Typography variant="body2" noWrap>{transaction.description || categoriesById.get(transaction.category_id)?.name || transaction.type}</Typography>
                              <Typography variant="caption" color="text.secondary">{Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString()} · {transaction.type}</Typography>
                            </Box>
                            <Typography variant="body2" sx={{ flexShrink: 0 }}>{formatCurrency(Number(transaction.amount || 0), transaction.currency || account?.currency || 'ETB')}</Typography>
                          </Stack>;
                        })}</Stack>}
                      {account && <Button size="small" onClick={() => navigate('/transactions', {
                        state: { accountId: account.account_id },
                      })} sx={{ mt: 0.5, textTransform: 'none' }}>View all activity</Button>}
                  </Box>
                </Collapse>
              </CardContent>
            </Card>
          );
        })}
      </Stack>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, mt: 1.5 }}>
        <Typography variant="caption" color="text.secondary">
          {lastCheck?.checkedAt ? `Saved ${receivedLabel(timestampMillis(lastCheck.checkedAt))}` : 'Enter all balances to save'}
        </Typography>
        <Button onClick={saveCurrentCheck} disabled={!canSaveCheck || isSaving} variant="contained"
          size="small" sx={{ textTransform: 'none' }}>Save check</Button>
      </Box>

      <Dialog open={Boolean(pendingAdjustment)} onClose={() => !isSaving && setPendingAdjustment(null)} maxWidth="xs" fullWidth>
        <DialogTitle>Record balance adjustment?</DialogTitle>
        <DialogContent>
          {pendingAdjustment && (
            <Stack spacing={1} sx={{ pt: 0.5 }}>
              <Typography>
                This will add {formatCurrency(pendingAdjustment.amount, pendingAdjustment.account.currency)} as {pendingAdjustment.type.toLowerCase()} to {pendingAdjustment.account.name}.
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Category: {pendingAdjustment.categoryName}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                Difference: {formatCurrency(pendingAdjustment.difference, pendingAdjustment.account.currency)}
              </Typography>
              {pendingAdjustment.snapshotAt && (
                <Typography variant="body2" color="text.secondary">
                  Bank SMS received {receivedLabel(pendingAdjustment.snapshotAt)}.
                </Typography>
              )}
              {!selectedCategoryExists && (
                <Alert severity="warning">The selected adjustment category is unavailable. Configure it in Settings.</Alert>
              )}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPendingAdjustment(null)} disabled={isSaving}>Cancel</Button>
          <Button
            onClick={saveAdjustment}
            variant="contained"
            disabled={isSaving || !selectedCategoryExists}
            startIcon={isSaving ? <CircularProgress size={16} color="inherit" /> : null}
          >
            {isSaving ? 'Saving…' : 'Confirm adjustment'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

export default Reconciliation;
