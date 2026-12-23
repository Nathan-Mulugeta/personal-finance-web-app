import { useEffect, useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  Alert,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  CircularProgress,
  FormControl,
  InputLabel,
  ListItemText,
  MenuItem,
  Select,
  Stack,
  Typography,
} from '@mui/material';
import { updateSettings } from '../../store/slices/settingsSlice';
import {
  buildSmsCategorySuggestions,
  parseSmsCategorySuggestionIds,
  SMS_CATEGORY_SUGGESTIONS_SETTING_KEY,
} from '../../utils/smsCategorySuggestions';

const MAX_SELECTED_CATEGORIES = 3;

function SmsCategorySuggestions() {
  const dispatch = useDispatch();
  const settings = useSelector((state) => state.settings.settings);
  const sessionUserId = useSelector((state) => state.auth.user?.id || '');
  const { categories } = useSelector((state) => state.categories);
  const { allTransactions } = useSelector((state) => state.transactions);
  const setting = settings.find((row) =>
    row.setting_key === SMS_CATEGORY_SUGGESTIONS_SETTING_KEY &&
    (!row.user_id || row.user_id === sessionUserId));
  const storedValue = setting?.setting_value || '';
  const savedIds = useMemo(() => parseSmsCategorySuggestionIds(storedValue), [storedValue]);
  const [draftIds, setDraftIds] = useState(savedIds);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  const categoryOptions = useMemo(
    () => buildSmsCategorySuggestions(categories, allTransactions),
    [allTransactions, categories],
  );
  const categoryNames = useMemo(
    () => new Map(categoryOptions.map((category) => [category.categoryId, category.name])),
    [categoryOptions],
  );
  const isDirty = JSON.stringify(draftIds) !== JSON.stringify(savedIds);

  useEffect(() => {
    setDraftIds(savedIds);
  }, [savedIds]);

  const handleSelectionChange = (event) => {
    const nextIds = typeof event.target.value === 'string'
      ? event.target.value.split(',')
      : event.target.value;
    setDraftIds([...new Set(nextIds)].slice(0, MAX_SELECTED_CATEGORIES));
    setError('');
    setSaved(false);
  };

  const saveSelection = async () => {
    setIsSaving(true);
    setError('');
    setSaved(false);
    try {
      await dispatch(updateSettings({
        [SMS_CATEGORY_SUGGESTIONS_SETTING_KEY]: JSON.stringify(draftIds),
      })).unwrap();
      setSaved(true);
    } catch (saveError) {
      setError(saveError?.message || 'Could not save the suggested categories.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card sx={{ mb: 3, border: '1px solid', borderColor: 'divider' }}>
      <CardContent>
        <Typography variant="h6" sx={{ mb: 0.5 }}>
          Notification category suggestions
        </Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Choose up to three categories for the Categorize notification. Leave the selection empty to use smart suggestions based on your history.
        </Typography>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {saved && <Alert severity="success" sx={{ mb: 2 }}>Suggested categories saved.</Alert>}
        <Stack spacing={1.5}>
          <FormControl fullWidth size="small">
            <InputLabel id="sms-category-suggestions-label">Suggested categories</InputLabel>
            <Select
              labelId="sms-category-suggestions-label"
              multiple
              value={draftIds}
              label="Suggested categories"
              onChange={handleSelectionChange}
              renderValue={(selected) => selected
                .map((categoryId) => categoryNames.get(categoryId) || 'Unavailable category')
                .join(', ')}
            >
              {categoryOptions.map((category) => {
                const checked = draftIds.includes(category.categoryId);
                return (
                  <MenuItem
                    key={category.categoryId}
                    value={category.categoryId}
                    disabled={!checked && draftIds.length >= MAX_SELECTED_CATEGORIES}
                  >
                    <Checkbox checked={checked} size="small" />
                    <ListItemText primary={category.name} />
                  </MenuItem>
                );
              })}
            </Select>
          </FormControl>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <Button
              size="small"
              onClick={() => {
                setDraftIds([]);
                setError('');
                setSaved(false);
              }}
              disabled={draftIds.length === 0 || isSaving}
            >
              Use smart suggestions
            </Button>
            <Button
              size="small"
              variant="contained"
              onClick={saveSelection}
              disabled={!isDirty || isSaving}
              startIcon={isSaving ? <CircularProgress size={16} color="inherit" /> : null}
            >
              {isSaving ? 'Saving…' : 'Save suggestions'}
            </Button>
          </Box>
        </Stack>
      </CardContent>
    </Card>
  );
}

export default SmsCategorySuggestions;
