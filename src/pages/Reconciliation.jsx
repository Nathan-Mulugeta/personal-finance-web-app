import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import {
  Alert,
  Accordion,
  AccordionDetails,
  AccordionSummary,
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
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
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
      <PageHeader title="Reconcile balances" />
      <Box sx={{ mb: 2.5, p: { xs: 2, sm: 2.5 }, border: '1px solid', borderColor: 'divider',
        borderRadius: 3, bgcolor: 'background.paper' }}>
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 1 }}>
          {differences.length || comparedCount < ACCOUNT_ROWS.length
            ? <ReportProblemOutlinedIcon color="warning" /> : <CheckCircleOutlineIcon color="success" />}
          <Typography variant="h6" sx={{ fontWeight: 600 }}>
            {differences.length ? `${differences.length} account${differences.length === 1 ? '' : 's'} with differences`
              : comparedCount === ACCOUNT_ROWS.length ? 'All balances match' : 'Check incomplete'}
          </Typography>
        </Stack>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          {matchedCount} of {ACCOUNT_ROWS.length} accounts match · {comparedCount} compared
        </Typography>
        <LinearProgress variant="determinate" value={matchedCount / ACCOUNT_ROWS.length * 100}
          color={differences.length ? 'warning' : 'success'} sx={{ height: 6, borderRadius: 3, mb: 2 }} />
        {lastCheck?.checkedAt && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1.5 }}>
          Last saved check · {receivedLabel(timestampMillis(lastCheck.checkedAt))}
        </Typography>}
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap>
            <Button
              onClick={saveCurrentCheck}
              disabled={!canSaveCheck || isSaving}
              variant="contained"
            >
              Save check
            </Button>
            <Button
              onClick={() => refresh(true)}
              disabled={isRefreshing}
              startIcon={isRefreshing ? <CircularProgress size={16} /> : <RefreshIcon />}
            >
              Refresh
            </Button>
        </Stack>
      </Box>

      <Typography color="text.secondary" sx={{ mb: 2.5 }}>
        Compare the balance in Finance with your bank SMS or cash count. Review recent activity before recording an adjustment. Saved differences appear on Home and trigger a daily reminder around 10 PM.
      </Typography>

      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}

      {!isAndroidNativeApp() && (
        <Alert severity="info" sx={{ mb: 2 }}>
          CBE and Telebirr SMS balances are available in the Android app. You can still enter their balances manually here.
        </Alert>
      )}

      {(!incomeAdjustmentCategoryId || !expenseAdjustmentCategoryId) && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          Configure both adjustment categories in Settings before recording balance adjustments.
        </Alert>
      )}

      {!['CBE', 'Telebirr', 'Cash'].every((name) => accountsByName.has(name.toLowerCase())) && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          Reconciliation needs active accounts named CBE, Telebirr, and Cash. Check the account names on the Accounts page.
        </Alert>
      )}

      <Stack spacing={1.5}>
        {ACCOUNT_ROWS.map((row) => {
          const { account, rawObserved, observed, ledger, difference } = getRowState(row);
          const snapshot = row.provider ? snapshots[row.provider] : null;
          const observationDiffersFromSms = row.provider && snapshot && observed != null &&
            observed !== Number(snapshot.balance);
          const snapshotTime = snapshot?.receivedAt ? Number(snapshot.receivedAt) : null;
          const snapshotIsOld = snapshotTime && Date.now() - snapshotTime > 24 * 60 * 60 * 1000;
          const balanced = difference != null && Math.abs(difference) < 0.01;
          const adjustmentCategoryId = difference > 0
            ? incomeAdjustmentCategoryId
            : expenseAdjustmentCategoryId;

          return (
            <Card key={row.name} variant="outlined">
              <CardContent sx={{ '&:last-child': { pb: 2 } }}>
                <Stack
                  direction={{ xs: 'column', sm: 'row' }}
                  spacing={2}
                  alignItems={{ sm: 'center' }}
                >
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                      <AccountBalanceIcon color="primary" fontSize="small" />
                      <Typography variant="h6">{row.name}</Typography>
                      {difference != null && (
                        <Chip
                          size="small"
                          color={balanced ? 'success' : 'warning'}
                          icon={balanced ? <CheckCircleOutlineIcon /> : <ReportProblemOutlinedIcon />}
                          label={balanced ? 'Balanced' : 'Difference'}
                        />
                      )}
                    </Stack>
                    <Typography variant="caption" color="text.secondary">Finance balance</Typography>
                    <Typography sx={{ fontWeight: 700, fontSize: '1.2rem' }}>
                      {account ? formatCurrency(ledger, account.currency) : 'Account not found'}
                    </Typography>
                    {row.provider && snapshot?.receivedAt && (
                      <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 0.5 }}>
                        <Typography variant="caption" color="text.secondary">
                          SMS received {receivedLabel(snapshot.receivedAt)}
                        </Typography>
                        {snapshotIsOld && <Chip size="small" color="warning" label="Over 24 hours old" />}
                      </Stack>
                    )}
                  </Box>

                  <TextField
                    label={row.provider ? 'Reported balance' : 'Cash counted'}
                    value={rawObserved}
                    onChange={(event) => {
                      editedRows.current.add(row.name);
                      setObservedBalances((current) => ({
                        ...current,
                        [row.name]: event.target.value,
                      }));
                    }}
                    type="number"
                    size="small"
                    inputProps={{ min: 0, step: '0.01', inputMode: 'decimal' }}
                    helperText={row.provider
                      ? !snapshot
                        ? 'Enter manually or wait for a balance SMS'
                        : observationDiffersFromSms
                          ? 'Using your edited value'
                          : 'Prefilled from the latest balance SMS'
                      : 'Enter a cash count before saving the check'}
                    sx={{ width: { xs: '100%', sm: 210 } }}
                  />

                  <Box sx={{ minWidth: { sm: 150 }, textAlign: { sm: 'right' } }}>
                    <Typography variant="caption" color="text.secondary">Difference</Typography>
                    <Typography
                      variant="h6"
                      color={balanced ? 'success.main' : difference == null ? 'text.secondary' : 'warning.main'}
                    >
                      {difference == null ? '—' : formatCurrency(difference, account?.currency || 'ETB')}
                    </Typography>
                  </Box>

                  {!balanced && difference != null && <Button
                    variant="outlined"
                    disabled={!account || difference == null || balanced || !adjustmentCategoryId || isSaving}
                    onClick={() => openAdjustment(row)}
                    sx={{ flexShrink: 0 }}
                  >
                    Review adjustment
                  </Button>}
                </Stack>
                {row.provider && snapshot && editedRows.current.has(row.name) && (
                  <Button size="small" onClick={() => {
                    editedRows.current.delete(row.name);
                    setObservedBalances((current) => ({ ...current, [row.name]: String(snapshot.balance) }));
                  }} sx={{ textTransform: 'none', mt: 0.5 }}>
                    Use latest SMS balance
                  </Button>
                )}
                <Accordion
                  disableGutters
                  elevation={0}
                  sx={{ mt: 1, '&:before': { display: 'none' } }}
                >
                  <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ px: 0, minHeight: 40 }}>
                    <Typography variant="body2" color="text.secondary">
                      Review recent transactions ({(recentTransactions[row.name] || []).length})
                    </Typography>
                  </AccordionSummary>
                  <AccordionDetails sx={{ px: 0, pt: 0 }}>
                    {(recentTransactions[row.name] || []).length === 0 ? (
                      <Typography variant="body2" color="text.secondary">
                        No recent transactions were found for this account.
                      </Typography>
                    ) : (
                      <Stack spacing={1}>
                        {recentTransactions[row.name].map((transaction) => {
                          const categoryName = categoriesById.get(transaction.category_id)?.name;
                          const date = new Date(transaction.date);
                          return (
                            <Stack
                              key={transaction.transaction_id}
                              direction="row"
                              spacing={1}
                              justifyContent="space-between"
                              alignItems="center"
                            >
                              <Box sx={{ minWidth: 0 }}>
                                <Typography variant="body2" noWrap>
                                  {transaction.description || categoryName || transaction.type}
                                </Typography>
                                <Typography variant="caption" color="text.secondary">
                                  {Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString()} · {transaction.type}
                                </Typography>
                              </Box>
                              <Typography variant="body2" sx={{ flexShrink: 0 }}>
                                {formatCurrency(Number(transaction.amount || 0), transaction.currency || account?.currency || 'ETB')}
                              </Typography>
                            </Stack>
                          );
                        })}
                      </Stack>
                    )}
                    {account && <Button size="small" onClick={() => navigate('/transactions', {
                      state: { accountId: account.account_id },
                    })} sx={{ mt: 1, textTransform: 'none' }}>View all account activity</Button>}
                  </AccordionDetails>
                </Accordion>
              </CardContent>
            </Card>
          );
        })}
      </Stack>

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
