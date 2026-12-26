import { useState, useMemo, useCallback, Fragment } from 'react';
import { useNavigate } from 'react-router-dom';
import { useDispatch, useSelector } from 'react-redux';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Box,
  Button,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  FormControl,
  FormHelperText,
  Grid,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Typography,
  Chip,
  Collapse,
  Alert,
  CircularProgress,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { alpha } from '@mui/material/styles';
import AddIcon from '@mui/icons-material/Add';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import DeleteIcon from '@mui/icons-material/Delete';
import AccountBalanceIcon from '@mui/icons-material/AccountBalance';
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet';
import SavingsIcon from '@mui/icons-material/Savings';
import CreditCardIcon from '@mui/icons-material/CreditCard';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import PaymentsIcon from '@mui/icons-material/Payments';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import AddTransferDialog from '../components/common/AddTransferDialog';
import SwapHorizIcon from '@mui/icons-material/SwapHoriz';
import ReceiptLongIcon from '@mui/icons-material/ReceiptLong';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import {
  createAccount,
  updateAccount,
  deleteAccount,
  clearError,
  swapAccountOrder,
} from '../store/slices/accountsSlice';
import { accountSchema } from '../schemas/accountSchema';
import { ACCOUNT_TYPES, ACCOUNT_STATUSES } from '../lib/api/accounts';
import PageSkeleton from '../components/common/PageSkeleton';
import EmptyState from '../components/common/EmptyState';
import ErrorMessage from '../components/common/ErrorMessage';
import ConfirmDeleteDialog from '../components/common/ConfirmDeleteDialog';
import HeaderActionButton from '../components/common/HeaderActionButton';
import { formatCurrency, currencyLabel } from '../utils/currencyConversion';
import { usePageRefresh } from '../hooks/usePageRefresh';
import { getOutlinedStatusChipSx } from '../utils/chipStyles';
import { useAutoDismissError } from '../hooks/useAutoDismissError';

// A leading glyph + accent colour per account type — the main "real banking
// app" cue. `palette` is a theme palette key so both light and dark modes stay
// correct; the avatar tints its background from the same colour. Falls back to
// the generic bank icon in a neutral primary tint.
const ACCOUNT_TYPE_META = {
  Checking: { Icon: AccountBalanceWalletIcon, palette: 'primary' },
  Savings: { Icon: SavingsIcon, palette: 'success' },
  Credit: { Icon: CreditCardIcon, palette: 'secondary' },
  Investment: { Icon: TrendingUpIcon, palette: 'warning' },
  Cash: { Icon: PaymentsIcon, palette: 'info' },
  Bank: { Icon: AccountBalanceIcon, palette: 'primary' },
};

function Accounts() {
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const { accounts, loading, error } = useSelector((state) => state.accounts);
  const { settings } = useSelector((state) => state.settings);
  const { exchangeRates } = useSelector((state) => state.exchangeRates);
  const [openDialog, setOpenDialog] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState(null);
  const [transferFrom, setTransferFrom] = useState(null);
  const [editingAccount, setEditingAccount] = useState(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [showInactive, setShowInactive] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState(null);
  const [isReordering, setIsReordering] = useState(false);

  // Auto-dismiss errors after 8 seconds
  useAutoDismissError(setActionError, actionError);
  useAutoDismissError(setDeleteError, deleteError);

  // Sort accounts by sort_order
  const sortedAccounts = useMemo(() => {
    return [...accounts].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));
  }, [accounts]);

  const baseCurrency = useMemo(
    () =>
      settings.find((s) => s.setting_key === 'BaseCurrency')?.setting_value ||
      'USD',
    [settings]
  );

  // Latest known rate from `currency` → base currency, or null if none is
  // cached. Used only for the clearly-labelled base-equivalent lines; the row
  // and group amounts themselves always stay in their own original currency.
  const rateToBase = useCallback(
    (currency) => {
      if (!currency) return null;
      const from = currency.toUpperCase();
      const to = baseCurrency.toUpperCase();
      if (from === to) return 1;
      const latest = (rows) =>
        rows.sort((a, b) => new Date(b.date) - new Date(a.date))[0];
      const direct = latest(
        (exchangeRates || []).filter(
          (er) => er.from_currency === from && er.to_currency === to
        )
      );
      if (Number(direct?.rate) > 0) return Number(direct.rate);
      const reverse = latest(
        (exchangeRates || []).filter(
          (er) => er.from_currency === to && er.to_currency === from
        )
      );
      return Number(reverse?.rate) > 0 ? 1 / Number(reverse.rate) : null;
    },
    [exchangeRates, baseCurrency]
  );

  // Active accounts grouped by currency (manual sort order preserved);
  // section totals are per-currency originals. `baseTotal` is the same total
  // converted to base for a secondary "≈" line only (null if no rate known).
  const currencyGroups = useMemo(() => {
    const groups = new Map();
    sortedAccounts
      .filter((account) => account.status === 'Active')
      .forEach((account) => {
        if (!groups.has(account.currency)) {
          groups.set(account.currency, {
            currency: account.currency,
            accounts: [],
            total: 0,
          });
        }
        const group = groups.get(account.currency);
        group.accounts.push(account);
        group.total += Number(account.current_balance ?? account.opening_balance ?? 0);
      });
    return Array.from(groups.values()).map((group) => {
      const rate = rateToBase(group.currency);
      return {
        ...group,
        baseTotal: rate != null ? group.total * rate : null,
      };
    });
  }, [sortedAccounts, rateToBase]);

  const inactiveAccounts = useMemo(
    () => sortedAccounts.filter((account) => account.status !== 'Active'),
    [sortedAccounts]
  );

  const {
    register,
    handleSubmit,
    formState: { errors },
    reset,
    setValue,
    watch,
  } = useForm({
    resolver: zodResolver(accountSchema),
    defaultValues: {
      name: '',
      type: 'Checking',
      currency: 'USD',
      openingBalance: 0,
      status: 'Active',
    },
  });

  const watchedType = watch('type');
  const watchedStatus = watch('status');

  // Refresh data on navigation
  usePageRefresh({
    dataTypes: ['accounts', 'settings', 'exchangeRates'],
    filters: {
      accounts: { status: 'Active' },
    },
  });

  const selectedAccount = sortedAccounts.find((account) => account.account_id === selectedAccountId);
  const totalInBase = useMemo(() => {
    if (!currencyGroups.length || currencyGroups.some((group) => group.baseTotal == null)) return null;
    return currencyGroups.reduce((sum, group) => sum + group.baseTotal, 0);
  }, [currencyGroups]);

  const handleOpenDialog = (account = null) => {
    if (account) {
      setEditingAccount(account);
      // Use reset to properly set all form values
      reset({
        name: account.name,
        type: account.type,
        currency: account.currency,
        openingBalance: account.opening_balance,
        status: account.status,
      });
    } else {
      setEditingAccount(null);
      reset({
        name: '',
        type: 'Checking',
        currency: 'USD',
        openingBalance: 0,
        status: 'Active',
      });
    }
    setActionError(null);
    setIsSubmitting(false);
    setOpenDialog(true);
  };

  const handleCloseDialog = () => {
    setOpenDialog(false);
    setEditingAccount(null);
    setActionError(null);
    setIsSubmitting(false);
    reset();
    dispatch(clearError());
  };

  const onSubmit = async (data) => {
    setIsSubmitting(true);
    setActionError(null);
    try {
      if (editingAccount) {
        await dispatch(
          updateAccount({
            accountId: editingAccount.account_id,
            updates: data,
          })
        ).unwrap();
      } else {
        await dispatch(createAccount(data)).unwrap();
        // Account is already added to state with balance calculated
        // No need to refetch - it will be included in next initialization
      }
      handleCloseDialog();
    } catch (err) {
      // Ignore browser extension errors (harmless)
      if (err?.message?.includes('Extension context invalidated')) {
        setIsSubmitting(false);
        return;
      }
      console.error('Error saving account:', err);
      const errorMessage =
        err?.message || 'Failed to save account. Please try again.';
      setActionError(errorMessage);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async () => {
    if (!deleteConfirm) return;

    setIsDeleting(true);
    setDeleteError(null);
    try {
      await dispatch(deleteAccount(deleteConfirm.account_id)).unwrap();
      setDeleteConfirm(null);
      setDeleteError(null);
      handleCloseDialog();
    } catch (err) {
      console.error('Error deleting account:', err);
      const errorMessage =
        err?.message || 'Failed to delete account. Please try again.';
      setDeleteError(errorMessage);
    } finally {
      setIsDeleting(false);
    }
  };

  // Swap manual sort order of two adjacent accounts (within a currency group)
  const handleSwapOrder = async (accountA, accountB) => {
    if (!accountA || !accountB || isReordering) return;

    setIsReordering(true);
    try {
      await dispatch(
        swapAccountOrder({
          accountId1: accountA.account_id,
          accountId2: accountB.account_id,
        })
      ).unwrap();
    } catch (err) {
      console.error('Error reordering accounts:', err);
    } finally {
      setIsReordering(false);
    }
  };

  if (loading && accounts.length === 0) {
    return <PageSkeleton />;
  }

  return (
    <Box>
      <Box
        sx={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          mb: { xs: 1, sm: 1.5 },
          gap: { xs: 1, sm: 0 },
        }}
      >
        <Typography
          variant="h4"
          sx={{ fontSize: { xs: '1.25rem', sm: '1.5rem' }, fontWeight: 500 }}
        >
          Accounts
        </Typography>
        <HeaderActionButton
          onClick={() => handleOpenDialog()}
          label="Add account"
          icon={<AddIcon sx={{ fontSize: 20 }} />}
        />
      </Box>

      {currencyGroups.length > 0 && (
        <Box sx={{ mb: 2.5, p: { xs: 2, sm: 2.5 }, border: '1px solid',
          borderColor: 'divider', borderRadius: 3, bgcolor: 'background.paper' }}>
          <Typography variant="body2" color="text.secondary">Active account balances</Typography>
          {totalInBase != null ? (
            <Typography sx={{ fontSize: { xs: '1.7rem', sm: '2.2rem' }, fontWeight: 700, lineHeight: 1.3,
              color: totalInBase < 0 ? 'error.main' : 'text.primary' }}>
              {currencyGroups.length > 1 ? '≈ ' : ''}{formatCurrency(totalInBase, baseCurrency)}
            </Typography>
          ) : currencyGroups.map((group) => (
            <Typography key={group.currency} sx={{ fontWeight: 700, fontSize: '1.4rem' }}>
              {formatCurrency(group.total, group.currency)}
            </Typography>
          ))}
          <Typography variant="caption" color="text.secondary">
            {currencyGroups.reduce((count, group) => count + group.accounts.length, 0)} active accounts
            {currencyGroups.length > 1 && (totalInBase == null
              ? ' · Exchange rate unavailable for some currencies'
              : ` · Estimated in ${baseCurrency}`)}
          </Typography>
        </Box>
      )}

      {error && <ErrorMessage error={error} />}

      {accounts.length === 0 ? (
        <EmptyState
          icon={<AccountBalanceIcon />}
          title="No accounts yet"
          subtitle="Create your first account to start tracking your finances"
          action={
            <Button
              variant="contained"
              startIcon={<AddIcon />}
              onClick={() => handleOpenDialog()}
            >
              Create Account
            </Button>
          }
        />
      ) : (
        (() => {
          const pressableSx = {
            cursor: 'pointer',
            WebkitTapHighlightColor: 'transparent',
            userSelect: 'none',
            '&:active': { backgroundColor: 'action.hover' },
            '@media (hover: hover)': {
              '&:hover': { backgroundColor: 'action.hover' },
            },
          };

          const renderAccountRow = (
            account,
            groupAccounts = null,
            index = -1,
            showStatus = false
          ) => {
            const currentBalance =
              account.current_balance ?? account.opening_balance ?? 0;
            const meta =
              ACCOUNT_TYPE_META[account.type] || ACCOUNT_TYPE_META.Bank;
            const TypeIcon = meta.Icon;
            const isInactive = account.status !== 'Active';
            const balanceColor =
              currentBalance < 0
                ? 'google.red'
                : currentBalance === 0
                ? 'text.secondary'
                : 'text.primary';

            const canReorder = groupAccounts && groupAccounts.length > 1;

            const rowContent = (
              <Box
                key={account.account_id}
                role="button"
                tabIndex={0}
                aria-label={`View ${account.name} account details`}
                onClick={() => setSelectedAccountId(account.account_id)}
                onKeyDown={(event) => {
                  if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
                    event.preventDefault();
                    setSelectedAccountId(account.account_id);
                  }
                }}
                sx={[
                  {
                    py: 1,
                    pl: 0.5,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 1.25,
                    borderBottom: '1px solid',
                    borderColor: 'divider',
                  },
                  pressableSx,
                  {
                    // Reveal the reorder arrows on hover (pointer devices only);
                    // on touch they stay visible, since there's no hover.
                    '@media (hover: hover)': {
                      '&:hover .reorder-controls': { opacity: 1 },
                    },
                  },
                ]}
              >
                <Box
                  sx={{
                    width: 34,
                    height: 34,
                    borderRadius: '50%',
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: isInactive ? 'text.disabled' : `${meta.palette}.main`,
                    backgroundColor: (theme) =>
                      alpha(
                        isInactive
                          ? theme.palette.text.secondary
                          : theme.palette[meta.palette].main,
                        isInactive ? 0.06 : 0.14
                      ),
                  }}
                >
                  <TypeIcon sx={{ fontSize: 19 }} />
                </Box>
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.75,
                      minWidth: 0,
                    }}
                  >
                    <Typography
                      variant="body2"
                      noWrap
                      sx={{ fontSize: '0.875rem', fontWeight: 600, minWidth: 0 }}
                    >
                      {account.name}
                    </Typography>
                    {showStatus && (
                      <Chip
                        label={account.status}
                        size="small"
                        variant="outlined"
                        sx={{
                          height: 16,
                          fontSize: '0.625rem',
                          flexShrink: 0,
                          ...getOutlinedStatusChipSx(account.status),
                        }}
                      />
                    )}
                  </Box>
                  <Typography
                    variant="caption"
                    noWrap
                    sx={{
                      display: 'block',
                      fontSize: '0.6875rem',
                      color: 'text.secondary',
                    }}
                  >
                    {account.type}
                  </Typography>
                </Box>
                {/* Desktop-only hover reorder arrows */}
                {canReorder && (
                  <Box
                    className="reorder-controls"
                    sx={{
                      display: { xs: 'none', sm: 'flex' },
                      flexShrink: 0,
                      transition: 'opacity 0.15s',
                      '@media (hover: hover)': { opacity: 0 },
                    }}
                    onClick={(event) => event.stopPropagation()}
                  >
                    <IconButton
                      size="small"
                      onClick={() =>
                        handleSwapOrder(account, groupAccounts[index - 1])
                      }
                      disabled={index === 0 || isReordering}
                      sx={{ p: 0.25, color: 'text.disabled' }}
                    >
                      <KeyboardArrowUpIcon sx={{ fontSize: '0.9rem' }} />
                    </IconButton>
                    <IconButton
                      size="small"
                      onClick={() =>
                        handleSwapOrder(account, groupAccounts[index + 1])
                      }
                      disabled={
                        index === groupAccounts.length - 1 || isReordering
                      }
                      sx={{ p: 0.25, color: 'text.disabled' }}
                    >
                      <KeyboardArrowDownIcon sx={{ fontSize: '0.9rem' }} />
                    </IconButton>
                  </Box>
                )}
                <Typography
                  variant="body2"
                  sx={{
                    fontSize: '0.9375rem',
                    fontWeight: 600,
                    flexShrink: 0,
                    color: balanceColor,
                  }}
                >
                  {formatCurrency(currentBalance, account.currency)}
                </Typography>
                <ChevronRightIcon sx={{ color: 'text.disabled', fontSize: 19, flexShrink: 0 }} />
              </Box>
            );

            return rowContent;
          };

          return (
            <Box>
              {currencyGroups.map((group) => (
                <Fragment key={group.currency}>
                  <Box
                    sx={{
                      pt: 1.75,
                      pb: 1.25,
                      display: 'flex',
                      alignItems: 'baseline',
                      gap: 0.75,
                      borderBottom: '1px solid',
                      borderColor: 'divider',
                    }}
                  >
                    <Typography
                      sx={{
                        fontSize: '1.0625rem',
                        fontWeight: 700,
                        letterSpacing: 0.2,
                      }}
                    >
                      {currencyLabel(group.currency)}
                    </Typography>
                    <Typography
                      variant="caption"
                      sx={{
                        fontSize: '0.6875rem',
                        color: 'text.secondary',
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      · {group.accounts.length} account
                      {group.accounts.length !== 1 ? 's' : ''}
                    </Typography>
                    <Box
                      sx={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'flex-end',
                        flexShrink: 0,
                      }}
                    >
                      <Typography sx={{ fontSize: '1.0625rem', fontWeight: 700 }}>
                        {formatCurrency(group.total, group.currency)}
                      </Typography>
                      {group.baseTotal != null &&
                        group.currency.toUpperCase() !==
                          baseCurrency.toUpperCase() && (
                          <Typography
                            sx={{
                              fontSize: '0.6875rem',
                              color: 'text.secondary',
                              lineHeight: 1.2,
                            }}
                          >
                            ≈ {formatCurrency(group.baseTotal, baseCurrency)}
                          </Typography>
                        )}
                    </Box>
                  </Box>
                  {group.accounts.map((account, index) =>
                    renderAccountRow(account, group.accounts, index)
                  )}
                </Fragment>
              ))}
              {inactiveAccounts.length > 0 && (
                <>
                  <Box
                    onClick={() => setShowInactive((prev) => !prev)}
                    sx={{
                      py: 1,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.5,
                      borderBottom: '1px solid',
                      borderColor: 'divider',
                      ...pressableSx,
                    }}
                  >
                    <ExpandMoreIcon
                      sx={{
                        fontSize: 18,
                        color: 'text.secondary',
                        flexShrink: 0,
                        transform: showInactive ? 'none' : 'rotate(-90deg)',
                        transition: 'transform 0.15s ease-in-out',
                      }}
                    />
                    <Typography
                      variant="body2"
                      sx={{
                        fontSize: '0.8125rem',
                        fontWeight: 500,
                        color: 'text.secondary',
                        flex: 1,
                        minWidth: 0,
                      }}
                    >
                      Inactive accounts
                    </Typography>
                    <Typography
                      variant="caption"
                      sx={{
                        fontSize: '0.6875rem',
                        color: 'text.secondary',
                        flexShrink: 0,
                      }}
                    >
                      {inactiveAccounts.length}
                    </Typography>
                  </Box>
                  <Collapse in={showInactive}>
                    {inactiveAccounts.map((account) =>
                      renderAccountRow(account, null, -1, true)
                    )}
                  </Collapse>
                </>
              )}
            </Box>
          );
        })()
      )}

      <Dialog open={!!selectedAccount} onClose={() => setSelectedAccountId(null)} maxWidth="xs" fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}>
        {selectedAccount && <>
          <DialogTitle>{selectedAccount.name}</DialogTitle>
          <DialogContent>
            <Typography variant="body2" color="text.secondary">{selectedAccount.type} · {selectedAccount.status}</Typography>
            <Typography sx={{ fontSize: '1.8rem', fontWeight: 700, my: 1,
              color: Number(selectedAccount.current_balance ?? selectedAccount.opening_balance ?? 0) < 0 ? 'error.main' : 'text.primary' }}>
              {formatCurrency(Number(selectedAccount.current_balance ?? selectedAccount.opening_balance ?? 0), selectedAccount.currency)}
            </Typography>
            <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 1, mt: 2 }}>
              <Button startIcon={<ReceiptLongIcon />} variant="outlined" onClick={() => {
                navigate('/transactions', { state: { accountId: selectedAccount.account_id } });
                setSelectedAccountId(null);
              }}>View account activity</Button>
              {selectedAccount.status === 'Active' && <Button startIcon={<SwapHorizIcon />} variant="outlined" onClick={() => {
                setTransferFrom(selectedAccount.account_id);
                setSelectedAccountId(null);
              }}>Transfer from account</Button>}
              <Button startIcon={<EditOutlinedIcon />} onClick={() => {
                handleOpenDialog(selectedAccount);
                setSelectedAccountId(null);
              }}>Edit account</Button>
              {selectedAccount.status === 'Active' && (() => {
                const group = currencyGroups.find((entry) => entry.accounts.some((a) => a.account_id === selectedAccount.account_id));
                const index = group?.accounts.findIndex((a) => a.account_id === selectedAccount.account_id) ?? -1;
                return group && group.accounts.length > 1 && <Box sx={{ display: 'flex', gap: 1 }}>
                  <Button size="small" startIcon={<KeyboardArrowUpIcon />} disabled={index <= 0 || isReordering}
                    onClick={() => handleSwapOrder(selectedAccount, group.accounts[index - 1])}>Move up</Button>
                  <Button size="small" startIcon={<KeyboardArrowDownIcon />} disabled={index >= group.accounts.length - 1 || isReordering}
                    onClick={() => handleSwapOrder(selectedAccount, group.accounts[index + 1])}>Move down</Button>
                </Box>;
              })()}
            </Box>
          </DialogContent>
          <DialogActions><Button onClick={() => setSelectedAccountId(null)}>Close</Button></DialogActions>
        </>}
      </Dialog>
      <AddTransferDialog open={!!transferFrom} onClose={() => setTransferFrom(null)}
        initialValues={transferFrom ? { fromAccountId: transferFrom } : null} />

      {/* Create/Edit Dialog */}
      <Dialog
        open={openDialog}
        onClose={handleCloseDialog}
        maxWidth="sm"
        fullWidth
        fullScreen={isMobile}
      >
        <form onSubmit={handleSubmit(onSubmit)}>
          <DialogTitle>
            {editingAccount ? 'Edit Account' : 'Create New Account'}
          </DialogTitle>
          <DialogContent sx={{ overflow: 'visible' }}>
            {actionError && (
              <Alert severity="error" sx={{ mb: 2 }} onClose={() => setActionError(null)}>
                {actionError}
              </Alert>
            )}
            <Grid container spacing={{ xs: 1.5, sm: 2 }} sx={{ mt: 2 }}>
              <Grid item xs={12}>
                <TextField
                  fullWidth
                  label="Account Name"
                  {...register('name')}
                  error={!!errors.name}
                  helperText={errors.name?.message}
                  autoFocus
                />
              </Grid>
              <Grid item xs={12} sm={6}>
                <FormControl fullWidth error={!!errors.type}>
                  <InputLabel>Account Type</InputLabel>
                  <Select
                    {...register('type')}
                    label="Account Type"
                    value={watchedType || ''}
                    onChange={(e) => setValue('type', e.target.value)}
                  >
                    {ACCOUNT_TYPES.map((type) => (
                      <MenuItem key={type} value={type}>
                        {type}
                      </MenuItem>
                    ))}
                  </Select>
                  {errors.type && (
                    <FormHelperText>{errors.type.message}</FormHelperText>
                  )}
                </FormControl>
              </Grid>
              <Grid item xs={12} sm={6}>
                <TextField
                  fullWidth
                  label="Currency (ISO Code)"
                  {...register('currency')}
                  error={!!errors.currency}
                  helperText={errors.currency?.message || 'e.g., USD, EUR, ETB'}
                  inputProps={{
                    maxLength: 3,
                    style: { textTransform: 'uppercase' },
                  }}
                  onChange={(e) => {
                    setValue('currency', e.target.value.toUpperCase());
                  }}
                />
              </Grid>
              <Grid item xs={12} sm={6}>
                <TextField
                  fullWidth
                  type="number"
                  label="Opening Balance"
                  {...register('openingBalance', { valueAsNumber: true })}
                  error={!!errors.openingBalance}
                  helperText={errors.openingBalance?.message}
                  inputProps={{ step: '0.01' }}
                />
              </Grid>
              <Grid item xs={12} sm={6}>
                <FormControl fullWidth error={!!errors.status}>
                  <InputLabel>Status</InputLabel>
                  <Select
                    {...register('status')}
                    label="Status"
                    value={watchedStatus || ''}
                    onChange={(e) => setValue('status', e.target.value)}
                  >
                    {ACCOUNT_STATUSES.map((status) => (
                      <MenuItem key={status} value={status}>
                        {status}
                      </MenuItem>
                    ))}
                  </Select>
                  {errors.status && (
                    <FormHelperText>{errors.status.message}</FormHelperText>
                  )}
                </FormControl>
              </Grid>
              {editingAccount && (
                <Grid item xs={12}>
                  <Alert severity="warning">
                    Note: You cannot change the currency or opening balance for
                    accounts with existing transactions.
                  </Alert>
                </Grid>
              )}
            </Grid>
          </DialogContent>
          <DialogActions>
            <Box
              sx={{
                display: 'flex',
                justifyContent: 'space-between',
                width: '100%',
              }}
            >
              <Box>
                {editingAccount && (
                  <Button
                    color="error"
                    startIcon={<DeleteIcon />}
                    onClick={() => setDeleteConfirm(editingAccount)}
                    disabled={
                      isSubmitting || editingAccount.status === 'Closed'
                    }
                  >
                    Delete
                  </Button>
                )}
              </Box>
              <Box sx={{ display: 'flex', gap: 1 }}>
            <Button onClick={handleCloseDialog} disabled={isSubmitting}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="contained"
              disabled={isSubmitting}
              startIcon={
                isSubmitting ? (
                  <CircularProgress size={20} color="inherit" />
                ) : null
              }
            >
              {isSubmitting
                ? editingAccount
                  ? 'Updating...'
                  : 'Creating...'
                : editingAccount
                ? 'Update'
                : 'Create'}
            </Button>
              </Box>
            </Box>
          </DialogActions>
        </form>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <ConfirmDeleteDialog
        open={!!deleteConfirm}
        onClose={() => {
          setDeleteConfirm(null);
          setDeleteError(null);
        }}
        onConfirm={handleDelete}
        title={`Delete ${deleteConfirm?.name || 'this account'}?`}
        description="This can't be undone. You can't delete accounts that still have transactions."
        isDeleting={isDeleting}
        error={deleteError}
      />
    </Box>
  );
}

export default Accounts;
