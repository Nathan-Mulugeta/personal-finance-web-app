import { useState, useRef, useMemo, useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  Typography,
  Alert,
  Chip,
  Stack,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import SendIcon from '@mui/icons-material/Send';
import { parseNaturalLanguage, isAIConfigured } from '../../lib/api/aiParsing';
import { useAutoDismissError } from '../../hooks/useAutoDismissError';
import { batchCreateTransactions } from '../../store/slices/transactionsSlice';
import { showNotification } from '../../store/slices/notificationsSlice';
import { parseQuickTextEntry } from '../../utils/quickTextEntry';
import { showNativeKeyboard } from '../../lib/native/financeSms';

/**
 * Natural Language Transaction Dialog
 * Allows users to enter transaction descriptions in plain text
 * and have them parsed into structured transactions by AI.
 */
function NaturalLanguageDialog({ open, quickEntryLaunch = false, onClose, onParsed, onTransferParsed }) {
  const dispatch = useDispatch();
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  const inputRef = useRef(null);

  // Get categories and settings from Redux
  const { categories } = useSelector((state) => state.categories);
  const { accounts } = useSelector((state) => state.accounts);
  const { settings } = useSelector((state) => state.settings);

  // Get AI API key from settings
  const aiApiKey = useMemo(() => {
    const groqSetting = settings.find((s) => s.setting_key === 'GroqAPIKey');
    const legacySetting = settings.find(
      (s) => s.setting_key === 'GeminiAPIKey'
    );
    return groqSetting?.setting_value || legacySetting?.setting_value || '';
  }, [settings]);

  const defaultAccountId = useMemo(
    () => settings.find((setting) => setting.setting_key === 'DefaultAccountID')?.setting_value || '',
    [settings],
  );
  const defaultAccountName = useMemo(
    () => accounts.find((account) => account.account_id === defaultAccountId)?.name || '',
    [accounts, defaultAccountId],
  );

  // State
  const [text, setText] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState(null);

  // Auto-dismiss error after 8 seconds
  useAutoDismissError(setError, error);

  const focusInput = useCallback(() => {
    if (!open) return;
    const input = inputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    window.requestAnimationFrame(() => {
      input.focus({ preventScroll: true });
      showNativeKeyboard().catch(() => {});
    });
  }, [open]);

  const insertExample = (example) => {
    setText(example);
    window.requestAnimationFrame(focusInput);
  };

  // Reset state on close
  const handleClose = () => {
    if (!isProcessing) {
      setText('');
      setError(null);
      onClose();
    }
  };

  // Handle submit
  const handleSubmit = async () => {
    if (!text.trim()) {
      setError('Please enter a description');
      return;
    }

    try {
      setError(null);
      setIsProcessing(true);

      const parsedEntry = parseQuickTextEntry(
        text.trim(),
        accounts,
        categories,
        defaultAccountId,
      );

      if (parsedEntry.kind === 'ambiguous-account') {
        setError('Use one account per entry, or write a transfer as “from one account to another.”');
        return;
      }

      if (parsedEntry.kind === 'error') {
        setError(parsedEntry.message);
        return;
      }

      if (parsedEntry.kind === 'transfer') {
        if (!onTransferParsed) {
          setError('The transfer form is unavailable. Please open Add Transfer from Home.');
          return;
        }
        onTransferParsed(parsedEntry.transfer);
        setText('');
        onClose();
        return;
      }

      if (parsedEntry.kind === 'exact') {
        if (!parsedEntry.accountId) {
          setError('Set a default account in Settings or include an account name in the entry.');
          return;
        }
        const selectedAccount = accounts.find(
          (account) => account.account_id === parsedEntry.accountId,
        );
        if (!selectedAccount) {
          setError('That account is no longer active. Set a default account or specify another.');
          return;
        }
        await dispatch(batchCreateTransactions(parsedEntry.transactions.map((item) => ({
          accountId: selectedAccount.account_id,
          categoryId: item.category.category_id,
          amount: item.amount,
          currency: selectedAccount.currency,
          description: '',
          type: item.category.type,
          status: 'Cleared',
          date: new Date().toISOString(),
        })))).unwrap();
        dispatch(showNotification({
          message: `${parsedEntry.transactions.length} transaction${parsedEntry.transactions.length === 1 ? '' : 's'} logged to ${selectedAccount.name}`,
          severity: 'success',
        }));
        setText('');
        onClose();
        return;
      }

      if (!parsedEntry.text.trim()) {
        setError('Include an amount and what it was for.');
        return;
      }

      // Unknown or descriptive entries go through AI and stay reviewable
      // before save; exact categories above use the no-AI fast path.
      if (!isAIConfigured(aiApiKey)) {
        setError('AI API key not configured. Add one in Settings, or use an exact category and amount.');
        return;
      }

      // Prepare categories for AI
      const activeCategories = categories
        .filter((cat) => cat.status === 'Active')
        .map((cat) => ({
          category_id: cat.category_id,
          name: cat.name,
          type: cat.type,
          parent_category_id: cat.parent_category_id,
        }));

      // Call AI parsing API
      const result = await parseNaturalLanguage(parsedEntry.text, activeCategories, aiApiKey);

      if (result.success) {
        // Pass parsed data to parent
        onParsed({
          ...result,
          type: 'text',
          accountId: parsedEntry.accountId,
        });
        setText('');
        onClose();
      } else {
        setError(result.error || 'Failed to parse text');
      }
    } catch (err) {
      console.error('Error parsing text:', err);
      setError(err?.message || 'Failed to parse text. Please try again.');
    } finally {
      setIsProcessing(false);
    }
  };

  // Handle enter key
  const handleKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      handleSubmit();
    }
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      maxWidth="sm"
      fullWidth
      fullScreen={isMobile}
      TransitionProps={{ timeout: quickEntryLaunch ? 0 : undefined, onEntered: focusInput }}
      PaperProps={{
        sx: isMobile
          ? {
              display: 'flex',
              flexDirection: 'column',
              height: '100%',
            }
          : {},
      }}
    >
      <DialogTitle sx={{ pb: 1 }}>Quick entry</DialogTitle>

      <DialogContent>
        {error && (
          <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>
            {error}
          </Alert>
        )}

        <Box sx={{ pt: 0.5, pb: 1 }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
            Log an expense, income, or transfer in plain language. Exact category names save directly; other descriptions open a review first.
          </Typography>

          <Chip
            size="small"
            color={defaultAccountName ? 'primary' : 'default'}
            variant={defaultAccountName ? 'filled' : 'outlined'}
            label={defaultAccountName ? `Default account · ${defaultAccountName}` : 'Add an account name or set a default'}
            sx={{ mb: 2 }}
          />

          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>
            Try an example
          </Typography>
          <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap" sx={{ mb: 2 }}>
            {[
              ['250 food', '250 food'],
              ['Lunch 250 · CBE', 'Lunch 250 from CBE'],
              ['CBE → Telebirr', 'Transfer 500 from CBE to Telebirr'],
            ].map(([label, example]) => (
              <Chip
                key={label}
                size="small"
                variant="outlined"
                label={label}
                onClick={() => insertExample(example)}
              />
            ))}
          </Stack>

          <TextField
            inputRef={inputRef}
            fullWidth
            multiline
            autoFocus
            minRows={3}
            maxRows={5}
            label="What do you want to log?"
            placeholder="e.g. 250 food, lunch 300 from CBE, or transfer 500 from CBE to Telebirr"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={isProcessing}
            sx={{
              '& .MuiInputBase-root': { alignItems: 'flex-start' },
              '& .MuiInputBase-input': {
                fontSize: '1rem',
              },
            }}
          />
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75 }}>
            Press Enter to continue; use Shift + Enter for a new line.
          </Typography>

          {isProcessing && (
            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                gap: 1,
                mt: 2,
                color: 'text.secondary',
              }}
            >
              <CircularProgress size={16} />
              <Typography variant="body2">Parsing transactions...</Typography>
            </Box>
          )}
        </Box>
      </DialogContent>

      <DialogActions sx={{ p: 2, borderTop: '1px solid', borderColor: 'divider' }}>
        <Button onClick={handleClose} disabled={isProcessing}>
          Cancel
        </Button>
        <Button
          variant="contained"
          onClick={handleSubmit}
          disabled={isProcessing || !text.trim()}
          startIcon={isProcessing ? <CircularProgress size={16} color="inherit" /> : <SendIcon />}
        >
          {isProcessing ? 'Processing...' : 'Save or review'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default NaturalLanguageDialog;

