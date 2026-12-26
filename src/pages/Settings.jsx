import { useCallback, useEffect, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Switch,
  TextField,
  Typography,
  Alert,
  Accordion,
  AccordionSummary,
  AccordionDetails,
  Stack,
  Chip,
  Tooltip,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { AI_PROVIDER_LINKS } from '../lib/api/aiParsing';
import { fetchSettings, updateSettings } from '../store/slices/settingsSlice';
import { fetchAccounts } from '../store/slices/accountsSlice';
import { fetchCategories } from '../store/slices/categoriesSlice';
import PageSkeleton from '../components/common/PageSkeleton';
import ErrorMessage from '../components/common/ErrorMessage';
import CategoryAutocomplete from '../components/common/CategoryAutocomplete';
import PageHeader from '../components/common/PageHeader';
import { usePageRefresh } from '../hooks/usePageRefresh';
import RefreshIcon from '@mui/icons-material/Refresh';
import SmsIntegrationPanel from '../components/native/SmsIntegrationPanel';
import SmsCategorySuggestions from '../components/settings/SmsCategorySuggestions';
import SmsMerchantCategoryRules from '../components/settings/SmsMerchantCategoryRules';
import SmsTransferRules from '../components/settings/SmsTransferRules';

function Settings() {
  const dispatch = useDispatch();
  const location = useLocation();
  const navigate = useNavigate();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const { settings, loading, error } = useSelector((state) => state.settings);
  const { categories } = useSelector((state) => state.categories);
  const { accounts } = useSelector((state) => state.accounts);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [smsExpanded, setSmsExpanded] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState(null);
  const [toggleError, setToggleError] = useState('');
  // Per-setting focused editing
  const [editing, setEditing] = useState(null); // active setting config
  const [editValue, setEditValue] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [merchantRuleLaunch, setMerchantRuleLaunch] = useState(null);
  const [transferRuleLaunch, setTransferRuleLaunch] = useState(null);

  useEffect(() => {
    const merchantRequest = location.state?.smsMerchantRule;
    const transferRequest = location.state?.smsTransferRule;
    if (!merchantRequest && !transferRequest) return;
    setSmsExpanded(true);
    if (merchantRequest) setMerchantRuleLaunch(merchantRequest);
    if (transferRequest) setTransferRuleLaunch(transferRequest);
    navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.key, location.pathname, location.search, location.state, navigate]);

  const clearMerchantRuleLaunch = useCallback(() => setMerchantRuleLaunch(null), []);
  const clearTransferRuleLaunch = useCallback(() => setTransferRuleLaunch(null), []);

  // Refresh data on navigation
  usePageRefresh({
    dataTypes: ['settings', 'categories', 'accounts'],
    filters: {
      categories: { status: 'Active' },
      accounts: { status: 'Active' },
    },
  });


  const openEditor = (setting) => {
    let initial;
    if (setting.type === 'apikey') {
      initial =
        getSettingValue('GroqAPIKey') || getSettingValue('GeminiAPIKey');
    } else if (setting.type === 'currency') {
      initial = getSettingValue('BaseCurrency');
    } else {
      initial = getSettingValue(setting.key);
    }
    setEditValue(initial || '');
    setSaveError(null);
    setEditing(setting);
  };

  const saveSetting = async () => {
    if (!editing) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      let updates;
      if (editing.type === 'apikey') {
        updates = { GroqAPIKey: editValue || '', GeminiAPIKey: '' };
      } else if (editing.type === 'currency') {
        updates = { BaseCurrency: (editValue || '').toUpperCase() };
      } else {
        updates = { [editing.key]: editValue || '' };
      }
      await dispatch(updateSettings(updates)).unwrap();
      setEditing(null);
    } catch (err) {
      setSaveError(err?.message || 'Failed to save. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  // Boolean toggle settings persist as 'true'/'false' strings; the store is the
  // single source, so the Switch reflects whatever the save resolves to.
  const toggleSetting = async (row) => {
    setToggleError('');
    try {
      await dispatch(updateSettings({ [row.key]: row.checked ? 'false' : 'true' })).unwrap();
    } catch (err) {
      setToggleError(typeof err === 'string' ? err : 'Could not save the setting.');
    }
  };

  // Get setting value helper
  const getSettingValue = (key) => {
    const setting = settings.find((s) => s.setting_key === key);
    return setting?.setting_value || '';
  };

  // Get category name helper
  const getCategoryName = (categoryId) => {
    if (!categoryId) return 'Not set';
    const category = categories.find((cat) => cat.category_id === categoryId);
    return category?.name || 'Unknown';
  };

  // Get account name helper
  const getAccountName = (accountId) => {
    if (!accountId) return 'Not set';
    const account = accounts.find((acc) => acc.account_id === accountId);
    return account ? `${account.name} (${account.currency})` : 'Unknown';
  };

  // Get income categories for borrowing (money coming in)
  const getIncomeCategories = () => {
    return categories.filter(
      (cat) => cat.type === 'Income' && cat.status === 'Active'
    );
  };

  // Get expense categories for lending (money going out)
  const getExpenseCategories = () => {
    return categories.filter(
      (cat) => cat.type === 'Expense' && cat.status === 'Active'
    );
  };

  const handleManualRefresh = async () => {
    setIsRefreshing(true);
    setRefreshMessage(null);
    try {
      await Promise.all([
        dispatch(fetchSettings({ forceFull: true })).unwrap(),
        dispatch(fetchAccounts({ forceFull: true })).unwrap(),
        dispatch(fetchCategories({ forceFull: true })).unwrap(),
      ]);
      setRefreshMessage({ severity: 'success', text: 'Settings, accounts and categories refreshed.' });
    } catch {
      setRefreshMessage({ severity: 'error', text: 'Could not refresh all settings data.' });
    } finally {
      setIsRefreshing(false);
    }
  };

  if (loading && settings.length === 0) {
    return <PageSkeleton />;
  }

  return (
    <Box>
      <PageHeader
        title="Settings"
        sx={{ mb: { xs: 2, sm: 3 } }}
        actions={
          <Tooltip title={isRefreshing ? 'Refreshing…' : 'Refresh data'}>
            <span>
              <IconButton
                onClick={handleManualRefresh}
                disabled={isRefreshing}
                aria-label="Refresh data"
                sx={{ width: 36, height: 36, color: 'text.secondary' }}
              >
                {isRefreshing ? (
                  <CircularProgress size={18} color="inherit" />
                ) : (
                  <RefreshIcon sx={{ fontSize: 20 }} />
                )}
              </IconButton>
            </span>
          </Tooltip>
        }
      />
      {refreshMessage && <Alert severity={refreshMessage.severity} onClose={() => setRefreshMessage(null)} sx={{ mb: 2 }}>{refreshMessage.text}</Alert>}
      {toggleError && <Alert severity="error" onClose={() => setToggleError('')} sx={{ mb: 2 }}>{toggleError}</Alert>}
      {error && <ErrorMessage error={error} />}

      {(() => {
        const apiKey =
          getSettingValue('GroqAPIKey') || getSettingValue('GeminiAPIKey');
        const sections = [
          {
            label: 'General',
            rows: [
              {
                key: 'BaseCurrency',
                type: 'currency',
                label: 'Base Currency',
                desc: 'Default currency for totals and conversions',
                value: getSettingValue('BaseCurrency') || 'Not set',
              },
              {
                key: 'DefaultAccountID',
                type: 'account',
                label: 'Default Account',
                desc: 'Auto-selected when creating transactions',
                value: getAccountName(getSettingValue('DefaultAccountID')),
              },
            ],
          },
          {
            label: 'AI & receipts',
            rows: [
              {
                key: 'AIAPIKey',
                type: 'apikey',
                label: 'AI API key',
                desc: 'Used for receipt scanning and natural-language entry',
                value: apiKey ? `••••${apiKey.slice(-4)}` : 'Not set',
              },
              {
                key: 'PrefixReceiptMerchant',
                type: 'toggle',
                label: 'Merchant in receipt items',
                desc: 'Prefix scanned items with the store name (“Walmart · Milk”)',
                checked: getSettingValue('PrefixReceiptMerchant') !== 'false',
              },
            ],
          },
          {
            label: 'Display',
            rows: [
              {
                key: 'ShowBudgetOnRows',
                type: 'toggle',
                label: 'Budget status on rows',
                desc: 'Show a category’s month-to-date budget beside its transactions',
                checked: getSettingValue('ShowBudgetOnRows') !== 'false',
              },
            ],
          },
          {
            label: 'Borrowing & Lending',
            rows: [
              {
                key: 'BorrowingCategoryID',
                type: 'category',
                categoryType: 'Income',
                label: 'Borrowing Category',
                desc: 'Default category for borrowing transactions',
                value: getCategoryName(getSettingValue('BorrowingCategoryID')),
              },
              {
                key: 'LendingCategoryID',
                type: 'category',
                categoryType: 'Expense',
                label: 'Lending Category',
                desc: 'Default category for lending transactions',
                value: getCategoryName(getSettingValue('LendingCategoryID')),
              },
              {
                key: 'BorrowingPaymentCategoryID',
                type: 'category',
                categoryType: 'Expense',
                label: 'Borrowing Payment Category',
                desc: 'Used when recording borrowing payments',
                value: getCategoryName(
                  getSettingValue('BorrowingPaymentCategoryID')
                ),
              },
              {
                key: 'LendingPaymentCategoryID',
                type: 'category',
                categoryType: 'Income',
                label: 'Lending Payment Category',
                desc: 'Used when recording lending payments',
                value: getCategoryName(
                  getSettingValue('LendingPaymentCategoryID')
                ),
              },
            ],
          },
          {
            label: 'Adjustments',
            rows: [
              {
                key: 'AdjustmentIncomeCategoryID',
                type: 'category',
                categoryType: 'Income',
                label: 'Income Adjustment Category',
                desc: 'Balance corrections upwards',
                value: getCategoryName(
                  getSettingValue('AdjustmentIncomeCategoryID')
                ),
              },
              {
                key: 'AdjustmentExpenseCategoryID',
                type: 'category',
                categoryType: 'Expense',
                label: 'Expense Adjustment Category',
                desc: 'Balance corrections downwards',
                value: getCategoryName(
                  getSettingValue('AdjustmentExpenseCategoryID')
                ),
              },
            ],
          },
        ];

        const isUnset = (v) =>
          !v || v === 'Not set' || v === 'None' || v === 'Not selected';

        return sections.map((section) => (
          <Box key={section.label} sx={{ mb: 2.5, p: { xs: 1.5, sm: 2 }, border: '1px solid',
            borderColor: 'divider', borderRadius: 3, bgcolor: 'background.paper' }}>
            <Typography
              sx={{
                fontSize: '0.6875rem',
                fontWeight: 600,
                letterSpacing: 0.6,
                textTransform: 'uppercase',
                color: 'text.secondary',
                mb: 0.5,
              }}
            >
              {section.label}
            </Typography>
            {section.rows.map((row) => (
              <Box
                key={row.key}
                onClick={() =>
                  row.type === 'toggle' ? toggleSetting(row) : openEditor(row)
                }
                sx={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 2,
                  py: 1.25,
                  borderBottom: '1px solid',
                  borderColor: 'divider',
                  cursor: 'pointer',
                  WebkitTapHighlightColor: 'transparent',
                  '&:active': { backgroundColor: 'action.hover' },
                  '@media (hover: hover)': {
                    '&:hover': { backgroundColor: 'action.hover' },
                  },
                }}
              >
                <Box sx={{ minWidth: 0 }}>
                  <Typography sx={{ fontSize: '0.875rem', fontWeight: 500 }}>
                    {row.label}
                  </Typography>
                  <Typography
                    variant="caption"
                    sx={{
                      fontSize: '0.6875rem',
                      color: 'text.secondary',
                      display: 'block',
                    }}
                  >
                    {row.desc}
                  </Typography>
                </Box>
                {row.type === 'toggle' ? (
                  <Switch
                    checked={row.checked}
                    onChange={() => toggleSetting(row)}
                    onClick={(e) => e.stopPropagation()}
                    edge="end"
                    sx={{ flexShrink: 0 }}
                  />
                ) : (
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.25,
                      minWidth: 0,
                      maxWidth: '55%',
                      flexShrink: 0,
                    }}
                  >
                    <Typography
                      noWrap
                      sx={{
                        fontSize: '0.875rem',
                        fontWeight: 500,
                        textAlign: 'right',
                        minWidth: 0,
                        color: isUnset(row.value)
                          ? 'text.disabled'
                          : 'text.primary',
                      }}
                    >
                      {row.value}
                    </Typography>
                    <ChevronRightIcon
                      sx={{ fontSize: 18, color: 'text.disabled', flexShrink: 0 }}
                    />
                  </Box>
                )}
              </Box>
            ))}
          </Box>
        ));
      })()}

      <Accordion expanded={smsExpanded} onChange={(_, expanded) => setSmsExpanded(expanded)}
        sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '12px !important', boxShadow: 'none',
          '&:before': { display: 'none' }, mb: 2 }}>
        <AccordionSummary expandIcon={<ExpandMoreIcon />}>
          <Box>
            <Stack direction="row" spacing={1} alignItems="center">
              <Typography sx={{ fontWeight: 600 }}>Bank SMS & rules</Typography>
              {(merchantRuleLaunch || transferRuleLaunch) && <Chip size="small" label="New rule" color="primary" />}
            </Stack>
            <Typography variant="caption" color="text.secondary">Permissions, suggestions, merchant and transfer rules</Typography>
          </Box>
        </AccordionSummary>
        <AccordionDetails>
          <SmsIntegrationPanel />
          <SmsCategorySuggestions />
          <SmsMerchantCategoryRules launchRequest={merchantRuleLaunch} onLaunchHandled={clearMerchantRuleLaunch} />
          <SmsTransferRules launchRequest={transferRuleLaunch} onLaunchHandled={clearTransferRuleLaunch} />
        </AccordionDetails>
      </Accordion>

      {/* Focused single-setting editor */}
      <Dialog
        open={!!editing}
        onClose={() => !isSaving && setEditing(null)}
        maxWidth="xs"
        fullWidth
        fullScreen={isMobile}
      >
        <DialogTitle>{editing?.label}</DialogTitle>
        <DialogContent>
          {saveError && (
            <Alert severity="error" sx={{ mb: 2 }}>
              {saveError}
            </Alert>
          )}
          {editing?.desc && (
            <Typography
              variant="body2"
              color="text.secondary"
              sx={{ mb: 2, fontSize: '0.8125rem' }}
            >
              {editing.desc}
            </Typography>
          )}
          {editing?.type === 'currency' && (
            <TextField
              fullWidth
              autoFocus
              label="Currency (ISO code)"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value.toUpperCase())}
              inputProps={{ maxLength: 3, style: { textTransform: 'uppercase' } }}
              helperText="e.g. USD, EUR, ETB"
            />
          )}
          {editing?.type === 'account' && (
            <FormControl fullWidth>
              <InputLabel>Account</InputLabel>
              <Select
                value={editValue}
                label="Account"
                onChange={(e) => setEditValue(e.target.value)}
              >
                <MenuItem value="">
                  <em>None</em>
                </MenuItem>
                {accounts
                  .filter((acc) => acc.status === 'Active')
                  .map((account) => (
                    <MenuItem
                      key={account.account_id}
                      value={account.account_id}
                    >
                      {account.name} ({account.currency})
                    </MenuItem>
                  ))}
              </Select>
            </FormControl>
          )}
          {editing?.type === 'apikey' && (
            <TextField
              fullWidth
              autoFocus
              type="password"
              label="API key"
              value={editValue}
              onChange={(e) => setEditValue(e.target.value)}
              helperText={
                <span>
                  Get a key from:{' '}
                  {AI_PROVIDER_LINKS.map((link, index) => (
                    <span key={link.url}>
                      {index > 0 && ' · '}
                      <a
                        href={link.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ color: 'inherit' }}
                      >
                        {link.label}
                      </a>
                    </span>
                  ))}
                </span>
              }
            />
          )}
          {editing?.type === 'category' && (
            <CategoryAutocomplete
              categories={
                editing.categoryType === 'Income'
                  ? getIncomeCategories()
                  : getExpenseCategories()
              }
              value={editValue}
              onChange={(id) => setEditValue(id || '')}
              label="Category"
            />
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setEditing(null)} disabled={isSaving}>
            Cancel
          </Button>
          <Button
            variant="contained"
            onClick={saveSetting}
            disabled={isSaving}
            startIcon={
              isSaving ? <CircularProgress size={20} color="inherit" /> : null
            }
          >
            {isSaving ? 'Saving…' : 'Save'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

export default Settings;
