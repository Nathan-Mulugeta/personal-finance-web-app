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
import { updateSettings } from '../../store/slices/settingsSlice';
import { showNotification } from '../../store/slices/notificationsSlice';
import {
  applyTransferRuleToPendingSms,
  setNativeTransferRules,
} from '../../lib/native/financeSms';
import {
  createTransferRuleId,
  findTransferRuleConflict,
  parseSmsTransferRules,
  SMS_TRANSFER_RULES_SETTING_KEY,
} from '../../utils/smsTransferRules';

const providerAccountName = (provider) => provider === 'Telebirr' ? 'Telebirr' : 'CBE';

function SmsTransferRules({ launchRequest, onLaunchHandled }) {
  const dispatch = useDispatch();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const settings = useSelector((state) => state.settings.settings);
  const accounts = useSelector((state) => state.accounts.accounts);
  const storedRules = settings.find(
    (setting) => setting.setting_key === SMS_TRANSFER_RULES_SETTING_KEY,
  )?.setting_value || '';
  const rules = useMemo(() => parseSmsTransferRules(storedRules), [storedRules]);
  const activeAccounts = useMemo(
    () => accounts.filter((account) => account.status === 'Active'),
    [accounts],
  );

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRuleId, setEditingRuleId] = useState('');
  const [provider, setProvider] = useState('CBE');
  const [matchText, setMatchText] = useState('');
  const [aliasesText, setAliasesText] = useState('');
  const [destinationAccountId, setDestinationAccountId] = useState('');
  const [applySmsId, setApplySmsId] = useState('');
  const [sourceMessage, setSourceMessage] = useState('');
  const [dialogError, setDialogError] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const sourceAccount = useMemo(
    () => activeAccounts.find((account) =>
      account.name.trim().toLowerCase() === providerAccountName(provider).toLowerCase()),
    [activeAccounts, provider],
  );
  const destinationOptions = useMemo(
    () => activeAccounts.filter((account) => account.account_id !== sourceAccount?.account_id),
    [activeAccounts, sourceAccount],
  );
  const accountName = (id) => activeAccounts.find((account) => account.account_id === id)?.name || 'Account unavailable';

  useEffect(() => {
    if (!launchRequest) return;
    const initialProvider = ['CBE', 'Telebirr'].includes(launchRequest.provider)
      ? launchRequest.provider
      : 'CBE';
    setEditingRuleId('');
    setProvider(initialProvider);
    setMatchText(launchRequest.merchant || '');
    setAliasesText('');
    setDestinationAccountId('');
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
    setProvider('CBE');
    setMatchText('');
    setAliasesText('');
    setDestinationAccountId('');
    setApplySmsId('');
    setSourceMessage('');
    setDialogError('');
    setDialogOpen(true);
  };

  const editRule = (rule) => {
    setEditingRuleId(rule.id);
    setProvider(rule.provider);
    setMatchText(rule.matchText);
    setAliasesText(rule.aliases.join(', '));
    setDestinationAccountId(rule.destinationAccountId);
    setApplySmsId('');
    setSourceMessage('');
    setDialogError('');
    setDialogOpen(true);
  };

  const persistRules = async (nextRules) => {
    await dispatch(updateSettings({
      [SMS_TRANSFER_RULES_SETTING_KEY]: JSON.stringify(nextRules),
    })).unwrap();
  };

  const saveRule = async () => {
    const normalizedMatchText = matchText.trim();
    const aliases = [...new Set(
      aliasesText
        .split(/[\n,;]+/)
        .map((alias) => alias.trim())
        .filter(Boolean),
    )];
    if (normalizedMatchText.length < 3) {
      setDialogError('Enter at least three characters from the transfer message or counterparty.');
      return;
    }
    if (!sourceAccount) {
      setDialogError(`Create an active account named ${providerAccountName(provider)} first.`);
      return;
    }
    if (!destinationAccountId || !destinationOptions.some((account) => account.account_id === destinationAccountId)) {
      setDialogError('Choose an active destination account.');
      return;
    }

    const candidate = {
      id: editingRuleId || createTransferRuleId(),
      provider,
      matchText: normalizedMatchText,
      aliases,
      destinationAccountId,
      enabled: editingRuleId
        ? rules.find((rule) => rule.id === editingRuleId)?.enabled !== false
        : true,
    };
    if (findTransferRuleConflict(rules, candidate, editingRuleId)) {
      setDialogError('That message phrase already has a transfer rule for this SMS source.');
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
      await setNativeTransferRules(nextRules);
      if (applySmsId) {
        await applyTransferRuleToPendingSms(applySmsId, destinationAccountId, normalizedMatchText);
      }
      setDialogOpen(false);
    } catch (error) {
      if (saved) {
        dispatch(showNotification({
          message: applySmsId
            ? 'Transfer rule saved, but this SMS could not be applied. Check Notifications or Transactions before retrying.'
            : 'Transfer rule saved, but could not sync to this phone yet. It will sync when Finance is open.',
          severity: 'warning',
        }));
        setDialogOpen(false);
      } else {
        setDialogError(error?.message || 'The transfer rule could not be saved.');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const updateRule = async (nextRules, savedMessage, fallbackMessage) => {
    setIsSaving(true);
    let saved = false;
    try {
      await persistRules(nextRules);
      saved = true;
      await setNativeTransferRules(nextRules);
    } catch (error) {
      dispatch(showNotification({
        message: saved ? `${savedMessage} The phone will sync when Finance is open.` : error?.message || fallbackMessage,
        severity: saved ? 'warning' : 'error',
      }));
    } finally {
      setIsSaving(false);
    }
  };

  const toggleRule = (rule) => updateRule(
    rules.map((current) => current.id === rule.id
      ? { ...current, enabled: !current.enabled }
      : current),
    'Transfer rule updated.',
    'The transfer rule could not be updated.',
  );

  const deleteRule = (rule) => updateRule(
    rules.filter((current) => current.id !== rule.id),
    'Transfer rule removed.',
    'The transfer rule could not be removed.',
  );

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
            SMS transfer rules
          </Typography>
          <Typography variant="caption" color="text.secondary">
            Automatically transfer matching CBE and Telebirr payments to another account.
          </Typography>
        </Box>
        <Button size="small" startIcon={<AddIcon />} onClick={resetForm}>
          Add rule
        </Button>
      </Stack>

      {rules.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ py: 1.5 }}>
          No transfer rules yet. Add one from a bank notification or create it here.
        </Typography>
      ) : (
        <Stack spacing={1} sx={{ mt: 1 }}>
          {rules.map((rule) => (
            <Card key={rule.id} variant="outlined" sx={{ opacity: rule.enabled ? 1 : 0.65 }}>
              <CardContent sx={{ py: 1, px: 1.5, '&:last-child': { pb: 1 } }}>
                <Stack direction="row" spacing={1} alignItems="center">
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" fontWeight={600} noWrap>
                      {rule.matchText}
                    </Typography>
                    <Typography variant="caption" color="text.secondary" display="block">
                      {providerAccountName(rule.provider)} → {accountName(rule.destinationAccountId)}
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
                    inputProps={{ 'aria-label': `${rule.enabled ? 'Pause' : 'Enable'} ${rule.matchText} transfer rule` }}
                  />
                  <IconButton
                    size="small"
                    aria-label={`Edit ${rule.matchText} transfer rule`}
                    disabled={isSaving}
                    onClick={() => editRule(rule)}
                  >
                    <EditOutlinedIcon fontSize="small" />
                  </IconButton>
                  <IconButton
                    size="small"
                    aria-label={`Delete ${rule.matchText} transfer rule`}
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

      <Dialog open={dialogOpen} onClose={closeDialog} maxWidth="sm" fullWidth fullScreen={isMobile}>
        <DialogTitle>{editingRuleId ? 'Edit transfer rule' : 'Add transfer rule'}</DialogTitle>
        <DialogContent>
          {dialogError && <Alert severity="error" sx={{ mb: 2 }}>{dialogError}</Alert>}
          {applySmsId && (
            <Alert severity="info" sx={{ mb: 2 }}>
              Saving this rule will also log the current transaction as a transfer.
            </Alert>
          )}
          <Stack spacing={2} sx={{ pt: 1 }}>
            <FormControl fullWidth>
              <InputLabel id="sms-transfer-provider-label">SMS source account</InputLabel>
              <Select
                labelId="sms-transfer-provider-label"
                value={provider}
                label="SMS source account"
                onChange={(event) => {
                  setProvider(event.target.value);
                  setDestinationAccountId('');
                }}
              >
                <MenuItem value="CBE">CBE</MenuItem>
                <MenuItem value="Telebirr">Telebirr</MenuItem>
              </Select>
            </FormControl>
            <Typography variant="caption" color="text.secondary">
              Source account: {sourceAccount?.name || `${providerAccountName(provider)} (not found)`}
            </Typography>
            <TextField
              fullWidth
              autoFocus={!matchText}
              label="Text or counterparty to match"
              value={matchText}
              onChange={(event) => setMatchText(event.target.value)}
              helperText="Use a specific phrase that appears in the SMS or CBE payment details."
            />
            <TextField
              fullWidth
              label="Other spellings (optional)"
              value={aliasesText}
              onChange={(event) => setAliasesText(event.target.value)}
              helperText="Separate aliases with commas or new lines."
              multiline
              minRows={1}
              maxRows={3}
            />
            <FormControl fullWidth>
              <InputLabel id="sms-transfer-destination-label">Transfer to account</InputLabel>
              <Select
                labelId="sms-transfer-destination-label"
                value={destinationAccountId}
                label="Transfer to account"
                onChange={(event) => setDestinationAccountId(event.target.value)}
              >
                {destinationOptions.map((account) => (
                  <MenuItem key={account.account_id} value={account.account_id}>
                    {account.name}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            {sourceMessage && (
              <Accordion
                disableGutters
                elevation={0}
                sx={{ border: '1px solid', borderColor: 'divider', '&:before': { display: 'none' } }}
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
              Only matching messages from the selected bank will create a transfer. Service fees continue to be logged separately.
            </Typography>
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog} disabled={isSaving}>Cancel</Button>
          <Button
            variant="contained"
            onClick={saveRule}
            disabled={isSaving || destinationOptions.length === 0}
            startIcon={isSaving ? <CircularProgress size={18} color="inherit" /> : null}
          >
            {isSaving ? 'Saving…' : applySmsId ? 'Save rule and transfer' : 'Save rule'}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

export default SmsTransferRules;
