import {
  useState,
  useEffect,
  useMemo,
  useRef,
  useCallback,
  useLayoutEffect,
} from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useLocation, useNavigate } from 'react-router-dom';
import { selectCategoryMap } from '../store/selectors';
import {
  Button,
  Box,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  InputAdornment,
  Checkbox,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  Stack,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import ClearIcon from '@mui/icons-material/Clear';
import ChecklistIcon from '@mui/icons-material/Checklist';
import ReceiptIcon from '@mui/icons-material/Receipt';
import AddIcon from '@mui/icons-material/Add';
import PlaylistAddIcon from '@mui/icons-material/PlaylistAdd';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import CameraAltIcon from '@mui/icons-material/CameraAlt';
import ChatIcon from '@mui/icons-material/Chat';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import ArrowForwardIcon from '@mui/icons-material/ArrowForward';
import AccountBalanceIcon from '@mui/icons-material/AccountBalance';
import AccountBalanceWalletOutlinedIcon from '@mui/icons-material/AccountBalanceWalletOutlined';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import ReportProblemOutlinedIcon from '@mui/icons-material/ReportProblemOutlined';
import AddTransactionDialog from '../components/common/AddTransactionDialog';
import CategoryTransactionsList from '../components/common/CategoryTransactionsList';
import BudgetAttentionCue from '../components/common/BudgetAttentionCue';
import BudgetSearchHint from '../components/common/BudgetSearchHint';
import { formatCurrency, getTransactionsTotalLabel } from '../utils/currencyConversion';
import BatchTransactionDialog from '../components/common/BatchTransactionDialog';
import AddTransferDialog from '../components/common/AddTransferDialog';
import ReceiptCaptureDialog from '../components/common/ReceiptCaptureDialog';
import NaturalLanguageDialog from '../components/common/NaturalLanguageDialog';
import AITransactionsReviewModal from '../components/common/AITransactionsReviewModal';
import ErrorMessage from '../components/common/ErrorMessage';
import EmptyState from '../components/common/EmptyState';
import { usePageRefresh } from '../hooks/usePageRefresh';
import {
  clearError,
  sortTransactionsByDateDesc,
} from '../store/slices/transactionsSlice';
import { updateSetting } from '../store/slices/settingsSlice';
import { showNativeKeyboard } from '../lib/native/financeSms';

const HOME_SHORTCUTS_SETTING_KEY = 'HomeCategoryShortcuts';

const timestampMillis = (value) => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const numeric = Number(value);
  if (value !== '' && Number.isFinite(numeric)) return numeric;
  const parsed = Date.parse(value || '');
  return Number.isFinite(parsed) ? parsed : 0;
};

function Home({ quickAddExpense = false, quickTextEntry = false }) {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchQuery, setSearchQuery] = useState('');
  const [addTransactionOpen, setAddTransactionOpen] = useState(false);
  const [addTransactionPrefill, setAddTransactionPrefill] = useState(null);
  const [batchTransactionOpen, setBatchTransactionOpen] = useState(false);
  const [transferDialogOpen, setTransferDialogOpen] = useState(false);
  const [transferPrefill, setTransferPrefill] = useState(null);
  const [receiptCaptureOpen, setReceiptCaptureOpen] = useState(false);
  const [naturalLanguageOpen, setNaturalLanguageOpen] = useState(quickTextEntry);
  // Overflow menu for the less-used add flows (text entry, batch)
  const [moreAnchor, setMoreAnchor] = useState(null);
  const [aiReviewOpen, setAiReviewOpen] = useState(false);
  const [aiParsedData, setAiParsedData] = useState(null);
  const [isReceiptParsing, setIsReceiptParsing] = useState(false);
  const [manageShortcutsOpen, setManageShortcutsOpen] = useState(false);
  const [shortcutDraftIds, setShortcutDraftIds] = useState([]);
  const [shortcutSearchQuery, setShortcutSearchQuery] = useState('');
  const [isSavingShortcuts, setIsSavingShortcuts] = useState(false);
  const [balancesExpanded, setBalancesExpanded] = useState(false);
  const searchInputRef = useRef(null);
  const hasOpenedQuickAddRef = useRef(false);
  // Let the section headers host the transaction-list multi-select toggle so
  // the list itself doesn't render an empty toggle-only row above the rows
  const recentSelectRef = useRef(null);
  const searchSelectRef = useRef(null);
  // When a list enters multi-select, its own toolbar (with the toggle acting as
  // the on/off switch) replaces this section's header in place — so we hide the
  // header while selecting; heights match so nothing jumps.
  const [searchSelecting, setSearchSelecting] = useState(false);
  const [recentSelecting, setRecentSelecting] = useState(false);

  // Get data from Redux
  const { allTransactions, error } = useSelector((state) => state.transactions);
  const { categories } = useSelector((state) => state.categories);
  const { settings } = useSelector((state) => state.settings);
  const accounts = useSelector((state) => state.accounts.accounts);
  const { latestBalances, lastCheck: reconciliationCheck } = useSelector(
    (state) => state.reconciliation,
  );
  const balanceAccounts = useMemo(
    () => (accounts || []).filter((account) => account.status === 'Active'),
    [accounts],
  );
  const balanceTotals = useMemo(() => {
    const totals = new Map();
    balanceAccounts.forEach((account) => {
      const currency = account.currency || 'USD';
      totals.set(currency, (totals.get(currency) || 0) + Number(account.current_balance ?? account.opening_balance ?? 0));
    });
    return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [balanceAccounts]);
  const reconciliationRows = useMemo(() => {
    const requiredAccounts = [
      { name: 'CBE', provider: 'CBE' },
      { name: 'Telebirr', provider: 'Telebirr' },
      { name: 'Cash', provider: null },
    ];
    const activeAccounts = new Map(
      (accounts || [])
        .filter((account) => account.status === 'Active')
        .map((account) => [account.name.trim().toLowerCase(), account]),
    );
    const snapshots = new Map(
      (latestBalances || []).map((snapshot) => [snapshot.provider, snapshot]),
    );
    const savedRows = new Map(
      (reconciliationCheck?.balances || []).map((row) => [
        row.accountName?.trim().toLowerCase(),
        row,
      ]),
    );
    const checkedAt = timestampMillis(reconciliationCheck?.checkedAt);

    return requiredAccounts.map(({ name, provider }) => {
      const account = activeAccounts.get(name.toLowerCase());
      const saved = savedRows.get(name.toLowerCase());
      const snapshot = provider ? snapshots.get(provider) : null;
      const snapshotAt = Number(snapshot?.receivedAt || 0);
      const useLatestSnapshot = Boolean(
        snapshot && (!saved || snapshotAt > checkedAt),
      );
      const rawObserved = useLatestSnapshot
        ? snapshot.balance
        : saved?.observedBalance;
      const observed = rawObserved == null || rawObserved === ''
        ? null
        : Number(String(rawObserved).replace(/,/g, ''));
      const ledger = account
        ? Number(account.current_balance ?? account.opening_balance ?? 0)
        : null;
      const hasLiveDifference = Number.isFinite(observed) && observed >= 0 && Number.isFinite(ledger);
      const savedDifference = saved?.difference == null || saved?.difference === ''
        ? null
        : Number(saved.difference);
      const hasSavedDifference = Number.isFinite(savedDifference);
      const difference = hasLiveDifference
        ? Math.round((observed - ledger + Number.EPSILON) * 100) / 100
        : hasSavedDifference
          ? savedDifference
          : null;

      return {
        name,
        currency: account?.currency || saved?.currency || 'ETB',
        difference,
        isAvailable: hasLiveDifference || hasSavedDifference,
      };
    });
  }, [accounts, latestBalances, reconciliationCheck]);
  const discrepancies = useMemo(
    () => reconciliationRows.filter(
      (row) => row.difference != null && Math.abs(row.difference) >= 0.01,
    ),
    [reconciliationRows],
  );
  const reconciliationStatus = discrepancies.length > 0
    ? 'warning'
    : reconciliationRows.every((row) => row.isAvailable)
      ? 'matched'
      : 'unchecked';
  const reconciliationStatusLabel = reconciliationStatus === 'warning'
    ? `Balance discrepancy: ${discrepancies.map((row) =>
      `${row.name} ${formatCurrency(row.difference, row.currency)}`
    ).join(' · ')}`
    : reconciliationStatus === 'matched'
      ? 'CBE, Telebirr, and Cash balances match. Open reconciliation details.'
      : 'Balance status is incomplete. Open reconciliation to check your accounts.';

  // Memoized O(1) lookup functions from selectors
  const categoryMap = useSelector(selectCategoryMap);

  const activeShortcutCategories = useMemo(
    () =>
      categories.filter(
        (category) =>
          category.status === 'Active' &&
          (category.type === 'Income' || category.type === 'Expense')
      ),
    [categories]
  );

  const savedShortcutIds = useMemo(() => {
    const savedValue = settings.find(
      (setting) => setting.setting_key === HOME_SHORTCUTS_SETTING_KEY
    )?.setting_value;

    if (!savedValue) return [];

    try {
      const parsed = JSON.parse(savedValue);
      return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
    } catch {
      return [];
    }
  }, [settings]);

  const shortcutCategories = useMemo(() => {
    const activeById = new Map(
      activeShortcutCategories.map((category) => [category.category_id, category])
    );

    return savedShortcutIds
      .map((id) => activeById.get(id))
      .filter(Boolean);
  }, [savedShortcutIds, activeShortcutCategories]);

  const filteredShortcutOptions = useMemo(() => {
    const query = shortcutSearchQuery.trim().toLowerCase();
    if (!query) return activeShortcutCategories;
    return activeShortcutCategories.filter((category) =>
      category.name.toLowerCase().includes(query)
    );
  }, [activeShortcutCategories, shortcutSearchQuery]);

  // Refresh data on navigation
  usePageRefresh({
    dataTypes: ['transactions', 'accounts', 'categories', 'settings'],
    filters: {
      accounts: { status: 'Active' },
      categories: { status: 'Active' },
    },
  });

  // When opened via the quick-add route, open the Add Transaction dialog once
  useEffect(() => {
    if (quickAddExpense && !hasOpenedQuickAddRef.current) {
      hasOpenedQuickAddRef.current = true;
      setAddTransactionOpen(true);
    }
  }, [quickAddExpense]);

  useLayoutEffect(() => {
    setNaturalLanguageOpen(quickTextEntry);
  }, [quickTextEntry, location.key]);

  const handleTransferParsed = useCallback((initialValues) => {
    setTransferPrefill(initialValues);
    setNaturalLanguageOpen(false);
    setTransferDialogOpen(true);
  }, []);

  // Keep the search field focused reliably: on mount (covers navigating to
  // Home, including the app being reopened to Home) and whenever the app is
  // resumed. A freshly-resumed PWA often ignores the first focus() (no user
  // gesture yet) and won't restore focus itself if the field was blurred
  // before backgrounding — so we retry a few times and listen on every resume
  // signal (visibilitychange / pageshow / window focus). Skipped while a
  // dialog is open so it doesn't steal focus from a form.
  useEffect(() => {
    const focusSearch = (requestKeyboard = false) => {
      if (quickAddExpense || quickTextEntry) return;
      const input = searchInputRef.current;
      if (!input) return;
      if (document.querySelector('.MuiDialog-root')) return;
      input.focus({ preventScroll: true });
      if (requestKeyboard) showNativeKeyboard().catch(() => {});
    };

    let timers = [];
    const focusWithRetries = () => {
      timers.forEach(clearTimeout);
      timers = [0, 80, 200, 450].map((delay, index) =>
        setTimeout(() => focusSearch(index === 3), delay)
      );
    };

    focusWithRetries();

    const onVisible = () => {
      if (document.visibilityState === 'visible') focusWithRetries();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', focusWithRetries);
    window.addEventListener('focus', focusWithRetries);
    return () => {
      timers.forEach(clearTimeout);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', focusWithRetries);
      window.removeEventListener('focus', focusWithRetries);
    };
  }, [quickAddExpense, quickTextEntry]);

  // Live client-side search — no debounce. Filtering the user's own
  // transactions in memory is cheap and the list is capped at pageSize, so
  // results can update as you type. Uses normalizedQuery directly (not
  // useDeferredValue) so that background-synced transactions are immediately
  // searchable — a deferred value can suppress recomputation when
  // allTransactions updates during a React transition, causing newly synced
  // rows to be invisible to the filter until the next render cycle.
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;

  // Search transactions by category name and description
  const searchResults = useMemo(() => {
    if (!normalizedQuery || !allTransactions || allTransactions.length === 0) {
      return [];
    }

    const query = normalizedQuery;

    return allTransactions.filter((txn) => {
      // Skip deleted or cancelled transactions
      if (txn.deleted_at || txn.status === 'Cancelled') {
        return false;
      }

      // Search by description
      const description = (txn.description || '').toLowerCase();
      if (description.includes(query)) {
        return true;
      }

      // Search by category name, including ancestors — so searching a parent
      // category also surfaces its children's transactions (matching how a
      // parent's budget rolls up from its children in Reports).
      let category = categoryMap.get(txn.category_id);
      while (category) {
        if ((category.name || '').toLowerCase().includes(query)) {
          return true;
        }
        category = category.parent_category_id
          ? categoryMap.get(category.parent_category_id)
          : null;
      }

      return false;
    });
  }, [normalizedQuery, allTransactions, categoryMap]);

  // Per-currency total of the current search results (shown under the search
  // box; the list header's own summary is suppressed to avoid duplication)
  const searchTotalLabel = useMemo(
    () => getTransactionsTotalLabel(searchResults),
    [searchResults]
  );

  // Keep a useful recent window in the home list; its viewport scrolls through
  // these rows so it can use the space left below the home controls.
  const recentTransactions = useMemo(() => {
    if (!allTransactions || allTransactions.length === 0) {
      return [];
    }

    // Same ordering as the Transactions page — by when the money moved, not by
    // when the row was typed. Sorting on created_at put a back-dated entry
    // (added today, dated last week) above everything that happened since.
    //
    // "Recent" is past tense, so a scheduled entry dated next week doesn't get
    // to lead the list either. The cut-off is the end of today rather than this
    // instant: anything dated today is today's activity, and a row just added
    // on another device can't be hidden by a clock a few seconds ahead.
    // Comparing with !(x > cutoff) keeps unparseable dates, whose comparisons
    // are all false — the same way they survive the sort.
    const endOfToday = new Date();
    endOfToday.setHours(23, 59, 59, 999);
    const cutoff = endOfToday.getTime();

    return sortTransactionsByDateDesc(
      allTransactions.filter(
        (txn) =>
          !txn.deleted_at &&
          txn.status !== 'Cancelled' &&
          !(new Date(txn.date).getTime() > cutoff)
      )
    ).slice(0, 10);
  }, [allTransactions]);

  // Get date display with time (Today shows time only, Yesterday shows "Yesterday, time", older dates show "Dec 25, time")
  // Now uses the date field which contains full datetime (TIMESTAMPTZ)


  const handleClearSearch = useCallback(() => {
    setSearchQuery('');
    // Focus the search input after clearing
    setTimeout(() => {
      if (searchInputRef.current) {
        searchInputRef.current.focus();
      }
    }, 0);
  }, []);

  // Handle AI parsed data from receipt or natural language
  const handleAiParsed = useCallback((data) => {
    setAiParsedData(data);
    setIsReceiptParsing(data.type === 'receipt');
    setAiReviewOpen(true);
  }, []);

  // Close AI review modal
  const handleAiReviewClose = useCallback(() => {
    setAiReviewOpen(false);
    setAiParsedData(null);
    setIsReceiptParsing(false);
  }, []);

  const handleOpenManageShortcuts = useCallback(() => {
    const availableIds = new Set(activeShortcutCategories.map((cat) => cat.category_id));
    setShortcutDraftIds(
      savedShortcutIds.filter((id) => availableIds.has(id))
    );
    setShortcutSearchQuery('');
    setManageShortcutsOpen(true);
  }, [activeShortcutCategories, savedShortcutIds]);

  const handleToggleShortcutCategory = useCallback((categoryId) => {
    setShortcutDraftIds((prev) => {
      if (prev.includes(categoryId)) {
        return prev.filter((id) => id !== categoryId);
      }
      return [...prev, categoryId];
    });
  }, []);

  const handleSaveShortcuts = useCallback(async () => {
    setIsSavingShortcuts(true);
    try {
      await dispatch(
        updateSetting({
          key: HOME_SHORTCUTS_SETTING_KEY,
          value: JSON.stringify(shortcutDraftIds),
        })
      ).unwrap();
      setManageShortcutsOpen(false);
    } catch (saveError) {
      console.error('Failed to save home category shortcuts:', saveError);
    } finally {
      setIsSavingShortcuts(false);
    }
  }, [dispatch, shortcutDraftIds]);

  const handleShortcutClick = useCallback((category) => {
    setAddTransactionPrefill({
      categoryId: category.category_id,
      type: category.type === 'Income' ? 'Income' : 'Expense',
    });
    setAddTransactionOpen(true);
  }, []);

  const handleCloseAddTransaction = useCallback(() => {
    setAddTransactionOpen(false);
    setAddTransactionPrefill(null);
  }, []);


  return (
    <Box
      sx={{
        display: 'flex',
        flexDirection: 'column',
        height: {
          xs: 'calc(100dvh - 136px)',
          sm: 'calc(100dvh - 152px)',
          md: 'calc(100dvh - 112px)',
        },
        minHeight: 0,
      }}
    >
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          mb: { xs: 1.5, sm: 2, md: 3 },
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25 }}>
          <Typography
            variant="h4"
            sx={{
              fontSize: { xs: '1.25rem', sm: '1.5rem' },
              fontWeight: 500,
            }}
          >
            Home
          </Typography>
          <Tooltip title={reconciliationStatusLabel}>
            <IconButton
              size="small"
              aria-label={reconciliationStatusLabel}
              onClick={() => navigate('/reconciliation')}
              sx={{
                width: 32,
                height: 32,
                color: reconciliationStatus === 'warning'
                  ? 'warning.main'
                  : reconciliationStatus === 'matched'
                    ? 'success.main'
                    : 'text.secondary',
              }}
            >
              {reconciliationStatus === 'warning' ? (
                <ReportProblemOutlinedIcon fontSize="small" />
              ) : reconciliationStatus === 'matched' ? (
                <CheckCircleOutlineIcon fontSize="small" />
              ) : (
                <AccountBalanceIcon fontSize="small" />
              )}
            </IconButton>
          </Tooltip>
        </Box>
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
          {/* Less-used flows in an overflow menu — kept to the LEFT of the
              frequent actions so those stay at the edge */}
          <IconButton
            onClick={(e) => setMoreAnchor(e.currentTarget)}
            aria-label="More add options"
            sx={{ color: 'text.secondary', width: 36, height: 36 }}
          >
            <MoreVertIcon sx={{ fontSize: 20 }} />
          </IconButton>
          {/* Primary quick actions — the ones used most */}
          <IconButton
            onClick={() => setReceiptCaptureOpen(true)}
            aria-label="Scan receipt"
            sx={{
              backgroundColor: 'primary.main',
              color: 'primary.contrastText',
              width: 36,
              height: 36,
              '&:hover': {
                backgroundColor: 'primary.dark',
                cursor: 'pointer',
              },
            }}
          >
            <CameraAltIcon sx={{ fontSize: 20 }} />
          </IconButton>
          <IconButton
            onClick={() => {
              setTransferPrefill(null);
              setTransferDialogOpen(true);
            }}
            aria-label="New transfer"
            sx={{
              backgroundColor: 'primary.main',
              color: 'primary.contrastText',
              width: 36,
              height: 36,
              '&:hover': {
                backgroundColor: 'primary.dark',
                cursor: 'pointer',
              },
            }}
          >
            <SwapHorizIcon sx={{ fontSize: 20 }} />
          </IconButton>
          <IconButton
            onClick={() => setAddTransactionOpen(true)}
            aria-label="Add transaction"
            sx={{
              backgroundColor: 'primary.main',
              color: 'primary.contrastText',
              width: 36,
              height: 36,
              '&:hover': {
                backgroundColor: 'primary.main',
                cursor: 'pointer',
                '& .add-icon': {
                  transform: 'rotate(90deg)',
                },
              },
            }}
          >
            <AddIcon
              className="add-icon"
              sx={{
                fontSize: 20,
                transition: 'transform 0.2s ease-in-out',
              }}
            />
          </IconButton>
          <Menu
            anchorEl={moreAnchor}
            open={!!moreAnchor}
            onClose={() => setMoreAnchor(null)}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
            transformOrigin={{ vertical: 'top', horizontal: 'right' }}
          >
            <MenuItem
              onClick={() => {
                setMoreAnchor(null);
                setNaturalLanguageOpen(true);
              }}
            >
              <ListItemIcon>
                <ChatIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>Quick text entry</ListItemText>
            </MenuItem>
            <MenuItem
              onClick={() => {
                setMoreAnchor(null);
                setBatchTransactionOpen(true);
              }}
            >
              <ListItemIcon>
                <PlaylistAddIcon fontSize="small" />
              </ListItemIcon>
              <ListItemText>Batch add</ListItemText>
            </MenuItem>
          </Menu>
        </Box>
      </Box>

      {error && <ErrorMessage error={error} onClose={() => dispatch(clearError())} />}

      {/* Add Transaction Dialog */}
      <AddTransactionDialog
        open={addTransactionOpen}
        onClose={handleCloseAddTransaction}
        initialValues={addTransactionPrefill}
      />


      {/* Batch Transaction Dialog */}
      <BatchTransactionDialog
        open={batchTransactionOpen}
        onClose={() => setBatchTransactionOpen(false)}
      />

      {/* Add Transfer Dialog */}
      <AddTransferDialog
        open={transferDialogOpen}
        onClose={() => {
          setTransferDialogOpen(false);
          setTransferPrefill(null);
        }}
        initialValues={transferPrefill}
      />

      {/* Receipt Capture Dialog */}
      <ReceiptCaptureDialog
        open={receiptCaptureOpen}
        onClose={() => setReceiptCaptureOpen(false)}
        onParsed={handleAiParsed}
      />

      {/* Natural Language Dialog */}
      <NaturalLanguageDialog
        open={naturalLanguageOpen}
        quickEntryLaunch={quickTextEntry}
        onClose={() => setNaturalLanguageOpen(false)}
        onParsed={handleAiParsed}
        onTransferParsed={handleTransferParsed}
      />

      {/* AI Transactions Review Modal */}
      <AITransactionsReviewModal
        open={aiReviewOpen}
        onClose={handleAiReviewClose}
        parsedData={aiParsedData}
        isReceipt={isReceiptParsing}
      />

      {!isSearching && balanceAccounts.length > 0 && (
        <Box sx={{ mb: { xs: 1.5, sm: 2 }, border: '1px solid', borderColor: 'divider',
          borderRadius: 3, bgcolor: 'background.paper', flexShrink: 0 }}>
          <Box component="button" type="button" onClick={() => setBalancesExpanded((open) => !open)}
            aria-expanded={balancesExpanded}
            sx={{ display: 'flex', alignItems: 'center', gap: 1.5, width: '100%', textAlign: 'left',
              border: 0, bgcolor: 'transparent', color: 'text.primary', cursor: 'pointer',
              px: { xs: 1.5, sm: 2 }, py: { xs: 1, sm: 1.5 }, borderRadius: 3 }}>
            <AccountBalanceWalletOutlinedIcon sx={{ color: 'primary.main', flexShrink: 0 }} />
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography variant="caption" color="text.secondary">Account balances · {balanceAccounts.length} accounts</Typography>
              <Typography sx={{ fontWeight: 700, fontSize: { xs: '1.05rem', sm: '1.35rem' }, overflowWrap: 'anywhere' }}>
                {balanceTotals.map(([currency, amount]) => formatCurrency(amount, currency)).join(' · ')}
              </Typography>
            </Box>
            <ArrowForwardIcon sx={{ fontSize: 20, color: 'text.secondary', transform: balancesExpanded ? 'rotate(-90deg)' : 'rotate(90deg)' }} />
          </Box>
          {balancesExpanded && <Box sx={{ px: { xs: 1.5, sm: 2 }, pb: 1, maxHeight: 180, overflowY: 'auto' }}>
            {balanceAccounts.map((account) => <Box key={account.account_id} sx={{ display: 'flex', justifyContent: 'space-between',
              gap: 1, py: 0.75, borderTop: '1px solid', borderColor: 'divider' }}>
              <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{account.name}</Typography>
              <Typography variant="body2" sx={{ fontWeight: 600, textAlign: 'right' }}>
                {formatCurrency(Number(account.current_balance ?? account.opening_balance ?? 0), account.currency)}
              </Typography>
            </Box>)}
            <Button size="small" onClick={() => navigate('/accounts')} sx={{ textTransform: 'none' }}>Manage accounts</Button>
          </Box>}
        </Box>
      )}

      {/* Search Bar */}
      <Box sx={{ mb: { xs: 1, sm: 3 } }}>
        <TextField
          inputRef={searchInputRef}
          fullWidth
          size="small"
          placeholder="Search transactions..."
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon color="action" sx={{ fontSize: 20 }} />
              </InputAdornment>
            ),
            endAdornment: searchQuery && (
              <InputAdornment position="end">
                <IconButton
                  onClick={handleClearSearch}
                  edge="end"
                  size="small"
                >
                  <ClearIcon fontSize="small" />
                </IconButton>
              </InputAdornment>
            ),
          }}
          sx={{
            '& .MuiOutlinedInput-root': {
              borderRadius: 2,
              fontSize: { xs: '0.875rem', sm: '0.9375rem' },
            },
          }}
          autoFocus
        />
        {isSearching && !searchSelecting && (
          <Box
            sx={{
              mt: 1,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 1,
            }}
          >
            <Typography
              variant="body2"
              color="text.secondary"
              noWrap
              sx={{ fontSize: { xs: '0.8125rem', sm: '0.875rem' }, minWidth: 0 }}
            >
              {searchResults.length} transaction
              {searchResults.length !== 1 ? 's' : ''} found
              {searchTotalLabel && (
                <>
                  {' · '}
                  <Box
                    component="span"
                    sx={{ fontWeight: 600, color: 'text.primary' }}
                  >
                    {searchTotalLabel}
                  </Box>
                </>
              )}
            </Typography>
            {searchResults.length > 0 && (
              <IconButton
                size="small"
                aria-label="Select multiple"
                onClick={() => searchSelectRef.current?.enterSelection()}
                sx={{ color: 'text.secondary', flexShrink: 0 }}
              >
                <ChecklistIcon sx={{ fontSize: 18 }} />
              </IconButton>
            )}
          </Box>
        )}
      </Box>

      {/* Budget attention cue — shows only when a category is near/over budget,
          and steps aside while searching so results get the room */}
      {!isSearching && <BudgetAttentionCue />}

      {/* Hidden entirely when no shortcuts are configured; shortcuts can
          still be managed via the "Manage shortcuts" button below the
          Recent Transactions list */}
      {!isSearching && shortcutCategories.length > 0 && (
        <Box
          sx={{
            mb: { xs: 2, sm: 2.5 },
            p: { xs: 1.5, sm: 2 },
            border: '1px solid',
            borderColor: 'divider',
            borderRadius: 1,
            backgroundColor: 'background.paper',
          }}
        >
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              mb: 1.5,
            }}
          >
            <Typography variant="subtitle1" sx={{ fontWeight: 500 }}>
              Category Shortcuts
            </Typography>
            <Button size="small" onClick={handleOpenManageShortcuts}>
              Manage
            </Button>
          </Box>
          <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }}>
            {shortcutCategories.map((category) => (
              <Chip
                key={category.category_id}
                label={category.name}
                onClick={() => handleShortcutClick(category)}
                clickable
                color="primary"
                variant="outlined"
              />
            ))}
          </Stack>
        </Box>
      )}

      {/* Search Results — same look and functionality as the Transactions page.
          Shown the moment you start typing so recent transactions don't linger
          and read like results. */}
      {isSearching && (
        <Box
          sx={{
            display: 'flex',
            flexDirection: 'column',
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            overscrollBehavior: 'contain',
            WebkitOverflowScrolling: 'touch',
          }}
        >
          {/* If the query matches budgeted categories, show their budget status
              here so you can check a budget without opening Reports */}
          <BudgetSearchHint query={normalizedQuery} />
          {searchResults.length > 0 ? (
            <CategoryTransactionsList
              ref={searchSelectRef}
              transactions={searchResults}
              pageSize={50}
              showSummary={false}
              showRestingHeader={false}
              enableSwipeActions={false}
              onSelectionModeChange={setSearchSelecting}
            />
          ) : (
            <EmptyState
              icon={<SearchIcon />}
              title="No matching transactions"
              subtitle="Try a different search term"
            />
          )}
        </Box>
      )}

      {/* Recent Transactions (shown when not searching) */}
      {!isSearching && (
        <Box sx={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
          {/* Hidden while the list is in selection mode — the list's own toolbar
              (same height) takes this row's place, so the toggle reads as an
              in-place on/off switch with no jump. */}
          {!recentSelecting && (
          <Box
            sx={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              minHeight: 36,
              mb: 0.5,
            }}
          >
            <Typography
              variant="h6"
              sx={{
                fontSize: { xs: '1rem', sm: '1.125rem' },
                fontWeight: 500,
              }}
            >
              Recent Transactions
            </Typography>
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              {/* Fallback entry point for shortcut management while the Category
                  Shortcuts section is hidden (no shortcuts configured yet) */}
              {shortcutCategories.length === 0 && (
                <Button
                  size="small"
                  color="inherit"
                  onClick={handleOpenManageShortcuts}
                  sx={{ color: 'text.secondary', textTransform: 'none' }}
                >
                  Manage shortcuts
                </Button>
              )}
              {recentTransactions.length > 0 && (
                <IconButton
                  size="small"
                  aria-label="Select multiple"
                  onClick={() => recentSelectRef.current?.enterSelection()}
                  sx={{ color: 'text.secondary' }}
                >
                  <ChecklistIcon sx={{ fontSize: 18 }} />
                </IconButton>
              )}
            </Box>
          </Box>
          )}
          {recentTransactions.length === 0 ? (
            <EmptyState
              icon={<ReceiptIcon />}
              title="No transactions yet"
              subtitle="Add your first transaction to get started"
            />
          ) : (
            <Box
              sx={{
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                overscrollBehavior: 'contain',
                WebkitOverflowScrolling: 'touch',
              }}
            >
              <CategoryTransactionsList
                ref={recentSelectRef}
                transactions={recentTransactions}
                showSummary={false}
                showRestingHeader={false}
                enableSwipeActions={false}
                onSelectionModeChange={setRecentSelecting}
              />
              <Button
                fullWidth
                size="small"
                onClick={() => navigate('/transactions')}
                endIcon={<ArrowForwardIcon sx={{ fontSize: 16 }} />}
                sx={{ mt: 0.5, textTransform: 'none', color: 'text.secondary' }}
              >
                View all transactions
              </Button>
            </Box>
          )}
        </Box>
      )}

      <Dialog
        open={manageShortcutsOpen}
        onClose={() => !isSavingShortcuts && setManageShortcutsOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>Manage Category Shortcuts</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Select categories to show as shortcuts.
          </Typography>
          <TextField
            fullWidth
            size="small"
            placeholder="Search categories..."
            value={shortcutSearchQuery}
            onChange={(event) => setShortcutSearchQuery(event.target.value)}
            sx={{ mb: 1.5 }}
          />
          <Box sx={{ maxHeight: 360, overflowY: 'auto' }}>
            {filteredShortcutOptions.map((category) => {
              const checked = shortcutDraftIds.includes(category.category_id);
              return (
                <FormControlLabel
                  key={category.category_id}
                  sx={{
                    m: 0,
                    px: 1,
                    py: 0.5,
                    width: '100%',
                    borderBottom: '1px solid',
                    borderColor: 'divider',
                    display: 'flex',
                    justifyContent: 'space-between',
                  }}
                  labelPlacement="start"
                  control={
                    <Checkbox
                      checked={checked}
                      disabled={isSavingShortcuts}
                      onChange={() => handleToggleShortcutCategory(category.category_id)}
                    />
                  }
                  label={
                    <Box sx={{ display: 'flex', flexDirection: 'column' }}>
                      <Typography variant="body2">{category.name}</Typography>
                      <Typography variant="caption" color="text.secondary">
                        {category.type}
                      </Typography>
                    </Box>
                  }
                />
              );
            })}
            {filteredShortcutOptions.length === 0 && (
              <Typography variant="body2" color="text.secondary" sx={{ px: 1, py: 2 }}>
                No categories found.
              </Typography>
            )}
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setManageShortcutsOpen(false)} disabled={isSavingShortcuts}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={handleSaveShortcuts}
            disabled={isSavingShortcuts}
          >
            {isSavingShortcuts ? 'Saving...' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>

    </Box>
  );
}

export default Home;
