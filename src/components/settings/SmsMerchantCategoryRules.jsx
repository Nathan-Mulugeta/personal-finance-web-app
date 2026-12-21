import { useEffect, useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  Stack,
  Switch,
  TextField,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import CategoryAutocomplete from '../common/CategoryAutocomplete';
import { updateSettings } from '../../store/slices/settingsSlice';
import { showNotification } from '../../store/slices/notificationsSlice';
import {
  categorizePendingSms,
  setNativeMerchantCategoryRules,
} from '../../lib/native/financeSms';
import {
  createMerchantRuleId,
  findMerchantRuleConflict,
  parseSmsMerchantRules,
  SMS_MERCHANT_RULES_SETTING_KEY,
} from '../../utils/smsMerchantRules';

function SmsMerchantCategoryRules({ launchRequest, onLaunchHandled }) {
  const dispatch = useDispatch();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const settings = useSelector((state) => state.settings.settings);
  const categories = useSelector((state) => state.categories.categories);
  const storedRules = settings.find(
    (setting) => setting.setting_key === SMS_MERCHANT_RULES_SETTING_KEY,
  )?.setting_value || '';
  const rules = useMemo(() => parseSmsMerchantRules(storedRules), [storedRules]);
  const expenseCategories = useMemo(
    () => categories.filter((category) => category.type === 'Expense' && category.status === 'Active'),
    [categories],
  );

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState('');
  const [merchant, setMerchant] = useState('');
  const [aliasesText, setAliasesText] = useState('');
  const [provider, setProvider] = useState('Any');
  const [categoryId, setCategoryId] = useState('');
  const [applySmsId, setApplySmsId] = useState('');
  const [sourceMessage, setSourceMessage] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!launchRequest) return;
    setEditingRuleId('');
    setMerchant(launchRequest.merchant || '');
    setAliasesText('');
    setProvider(['CBE', 'Telebirr'].includes(launchRequest.provider)
      ? launchRequest.provider
      : 'Any');
    setCategoryId('');
    setApplySmsId(launchRequest.smsId || '');
    setSourceMessage(launchRequest.smsText || '');
    setDialogError('');
    setDialogOpen(true);
    onLaunchHandled?.();
  }, [launchRequest, onLaunchHandled]);

  const closeDialog = () => {
    if (isSaving) return;
    setDialogOpen(false);
    setDialogError('');
  };

  const resetForm = () => {
    setEditingRuleId('');
    setMerchant('');
    setAliasesText('');
    setProvider('Any');
    setCategoryId('');
    setApplySmsId('');
    setSourceMessage('');
    setDialogError('');
    setDialogOpen(true);
  };

  const editRule = (rule) => {
    setEditingRuleId(rule.id);
    setMerchant(rule.merchant);
    setAliasesText(rule.aliases.join(', '));
    setProvider(rule.provider);
    setCategoryId(rule.categoryId);
    setApplySmsId('');
    setSourceMessage('');
    setDialogError('');
    setDialogOpen(true);
  };

  const persistRules = async (nextRules) => {
    await dispatch(updateSettings({
      [SMS_MERCHANT_RULES_SETTING_KEY]: JSON.stringify(nextRules),
    })).unwrap();
  };

  const saveRule = async () => {
    const normalizedMerchant = merchant.trim();
    const aliases = [...new Set(
      aliasesText
        .split(/[\n,;]+/)
        .map((alias) => alias.trim())
        .filter(Boolean),
    )];
    if (!normalizedMerchant) {
      setDialogError('Enter the merchant name to match.');
      return;
    }
    if (!categoryId || !expenseCategories.some((category) => category.category_id === categoryId)) {
      setDialogError('Choose an active expense category.');
      return;
    }

    const candidate = {
      id: editingRuleId || createMerchantRuleId(),
      merchant: normalizedMerchant,
      aliases,
      provider,
      categoryId,
      enabled: editingRuleId
        ? rules.find((rule) => rule.id === editingRuleId)?.enabled !== false
        : true,
    };
    if (findMerchantRuleConflict(rules, candidate, editingRuleId)) {
      setDialogError('That merchant or alias already has a rule for this account scope.');
      return;
    }

    const nextRules = editingRuleId
      ? rules.map((rule) => rule.id === editingRuleId ? candidate : rule)
      : [...rules, candidate];

    setIsSaving(true);
    setDialogError('');
    let saved = false;
    try {
      await persistRules(nextRules);
      saved = true;
      await setNativeMerchantCategoryRules(nextRules);
      if (applySmsId) await categorizePendingSms(applySmsId, categoryId, normalizedMerchant);
      setDialogOpen(false);
    } catch (error) {
      if (saved) {
        dispatch(showNotification({
          message: applySmsId
            ? 'Rule saved, but this SMS could not be applied. Check Notifications or Transactions before retrying.'
            : 'Rule saved, but could not sync to this phone yet. It will sync when Finance is open.',
          severity: 'warning',
        }));
        setDialogOpen(false);
      } else {
        setDialogError(error?.message || 'The merchant rule could not be saved.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const toggleRule = async (rule) => {
    const nextRules = rules.map((current) => current.id === rule.id
      ? { ...current, enabled: !current.enabled }
      : current);
    setIsSaving(true);
    let saved = false;
    try {
      await persistRules(nextRules);
      saved = true;
      await setNativeMerchantCategoryRules(nextRules);
    } catch (error) {
      dispatch(showNotification({
        message: saved
          ? 'Rule updated, but could not sync to this phone yet.'
          : error?.message || 'The merchant rule could not be updated.',
        severity: saved ? 'warning' : 'error',
      }));
    } finally {
      setIsSaving(false);
    }
  };

  const deleteRule = async (rule) => {
    const nextRules = rules.filter((current) => current.id !== rule.id);
    setIsSaving(true);
    let saved = false;
    try {
      await persistRules(nextRules);
      saved = true;
      await setNativeMerchantCategoryRules(nextRules);
    } catch (error) {
      dispatch(showNotification({
        message: saved
          ? 'Rule removed, but could not sync to this phone yet.'
          : error?.message || 'The merchant rule could not be removed.',
        severity: saved ? 'warning' : 'error',
      }));
    } finally {
      setIsSaving(false);
    }
  };

  const categoryName = (id) => {
    let category = categories.find((candidate) => candidate.category_id === id);
    if (!category) return 'Category unavailable';
    const names = [];
    const seen = new Set();
    while (category && !seen.has(category.category_id)) {
      seen.add(category.category_id);
      names.unshift(category.name);
      category = categories.find((candidate) => candidate.category_id === category.parent_category_id);
    }
    return names.join(' › ');
  };

  return (
    <Box sx={{ mb: 3 }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 0.5 }}>
        <Box>
          <Typography
            sx={{
              fontSize: '0.6875rem',
              fontWeight: 600,
              letterSpacing: 0.6,
              textTransform: 'uppercase',
              color: 'text.secondary',
            }}
          >
            SMS merchant rules
          </Typography>
          <Typography variant="caption" color="text.secondary">
            Automatically log new purchases from matched merchants.
          </Typography>
        </Box>
        <Button size="small" startIcon={<AddIcon />} onClick={resetForm}>
          Add rule
        </Button>
      </Stack>

      {rules.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ py: 1.5 }}>
          No merchant rules yet. Add a rule to categorize a merchant automatically.
        </Typography>
      ) : (
        <Stack spacing={1} sx={{ mt: 1 }}>
          {rules.map((rule) => (
            <Card key={rule.id} variant="outlined" sx={{ opacity: rule.enabled ? 1 : 0.65 }}>
              <CardContent sx={{ py: 1, px: 1.5, '&:last-child': { pb: 1 } }}>
                <Stack direction="row" spacing={1} alignItems="center">
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" fontWeight={600} noWrap>
                      {rule.merchant}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" display="block">
                      {categoryName(rule.categoryId)} · {rule.provider === 'Any' ? 'Any account' : rule.provider}
                    </Typography>
                    {rule.aliases.length > 0 && (
                      <Typography variant="caption" color="text.secondary" display="block" noWrap>
                        Also matches: {rule.aliases.join(', ')}
                      </Typography>
                    )}
                  </Box>
                  <Switch
                    size="small"
                    checked={rule.enabled}
                    disabled={isSaving}
                    onChange={() => toggleRule(rule)}
                    inputProps={{ 'aria-label': `${rule.enabled ? 'Pause' : 'Enable'} ${rule.merchant} rule` }}
                  />
                  <IconButton
                    size="small"
                    aria-label={`Edit ${rule.merchant} rule`}
                    disabled={isSaving}
                    onClick={() => editRule(rule)}
                  >
                    <EditOutlinedIcon fontSize="small" />
                  </IconButton>
                  <IconButton
                    size="small"
                    aria-label={`Delete ${rule.merchant} rule`}
                    disabled={isSaving}
                    onClick={() => deleteRule(rule)}
                  >
                    <DeleteOutlineIcon fontSize="small" />
                  </IconButton>
                </Stack>
              </CardContent>
            </Card>
          ))}
        </Stack>
      )}

      <Dialog
        open={dialogOpen}
        onClose={closeDialog}
        maxWidth="sm"
        fullWidth
        fullScreen={isMobile}
      >
        <DialogTitle>{editingRuleId ? 'Edit merchant rule' : 'Add merchant rule'}</DialogTitle>
        <DialogContent>
          {dialogError && <Alert severity="error" sx={{ mb: 2 }}>{dialogError}</Alert>}
          {applySmsId && (
            <Alert severity="info" sx={{ mb: 2 }}>
              Saving this rule will also categorize the current transaction.
            </Alert>
          )}
          <Stack spacing={2} sx={{ pt: 1 }}>
            <TextField
              fullWidth
              autoFocus={!merchant}
              label="Merchant name"
              value={merchant}
              onChange={(event) => setMerchant(event.target.value)}
              helperText="Future matches use this exact merchant name or alias from the SMS or CBE payment details."
            />
            <TextField
              fullWidth
              label="Other merchant spellings (optional)"
              value={aliasesText}
              onChange={(event) => setAliasesText(event.target.value)}
              helperText="Separate aliases with commas or new lines."
              multiline
              minRows={1}
              maxRows={3}
            />
            <FormControl fullWidth>
              <InputLabel id="sms-rule-provider-label">Account scope</InputLabel>
              <Select
                labelId="sms-rule-provider-label"
                value={provider}
                label="Account scope"
                onChange={(event) => setProvider(event.target.value)}
              >
                <MenuItem value="Any">Any account</MenuItem>
                <MenuItem value="CBE">CBE</MenuItem>
                <MenuItem value="Telebirr">Telebirr</MenuItem>
              </Select>
            </FormControl>
            <CategoryAutocomplete
              categories={expenseCategories}
              value={categoryId}
              onChange={setCategoryId}
              label="Expense category"
              required
              autoFocus={Boolean(merchant) && !categoryId}
            />
            {sourceMessage && (
              <Accordion
                disableGutters
                elevation={0}
                sx={{
                  border: '1px solid',
                  borderColor: 'divider',
                  '&:before': { display: 'none' },
                }}
              >
                <AccordionSummary expandIcon={<ExpandMoreIcon />}>
                  <Typography variant="body2">Original bank message</Typography>
                </AccordionSummary>
                <AccordionDetails>
                  <Typography variant="caption" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {sourceMessage}
                  </Typography>
                </AccordionDetails>
              </Accordion>
            )}
            <Typography variant="caption" color="text.secondary">
              Rules apply to future purchases. Transfers and messages without a merchant match still use normal categorization.
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog} disabled={isSaving}>Cancel</Button>
          <Button
            variant="contained"
            onClick={saveRule}
            disabled={isSaving || expenseCategories.length === 0}
            startIcon={isSaving ? <CircularProgress size={18} color="inherit" /> : null}
          >
            {isSaving ? 'Saving…' : applySmsId ? 'Save rule and categorize' : 'Save rule'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

export default SmsMerchantCategoryRules;
