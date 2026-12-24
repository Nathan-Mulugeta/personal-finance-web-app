import { useEffect, useMemo, useState } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  Alert, Avatar, Autocomplete, Box, Button, Chip, CircularProgress, Collapse,
  Dialog, DialogActions, DialogContent, DialogTitle, Divider, IconButton,
  LinearProgress, MenuItem, Stack, Tab, Tabs, TextField, Typography,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import EditOutlinedIcon from '@mui/icons-material/EditOutlined';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import PaymentsOutlinedIcon from '@mui/icons-material/PaymentsOutlined';
import PeopleOutlineIcon from '@mui/icons-material/PeopleOutline';
import SearchIcon from '@mui/icons-material/Search';
import InputAdornment from '@mui/material/InputAdornment';
import PageHeader from '../components/common/PageHeader';
import PageSkeleton from '../components/common/PageSkeleton';
import EmptyState from '../components/common/EmptyState';
import AppDialog from '../components/common/AppDialog';
import ConfirmDeleteDialog from '../components/common/ConfirmDeleteDialog';
import {
  createBorrowingLendingRecord,
  updateBorrowingLendingRecord, deleteBorrowingLendingRecord, recordPayment,
} from '../store/slices/borrowingsLendingsSlice';
import { fetchTransactions } from '../store/slices/transactionsSlice';
import { fetchAccounts } from '../store/slices/accountsSlice';
import { getTransactionById } from '../lib/api/transactions';
import { formatCurrency } from '../utils/currencyConversion';
import { usePageRefresh } from '../hooks/usePageRefresh';

const tabs = [
  { label: 'Active', status: 'Active' },
  { label: 'Settled', status: 'FullyPaid' },
  { label: 'Cancelled', status: 'Cancelled' },
];
const money = (value, currency) => formatCurrency(Number(value) || 0, currency);
const remaining = (record) => Number(record.remaining_amount) || 0;
const normalizeName = (name) => (name || 'Unknown').trim().replace(/\s+/g, ' ').toLowerCase();
const dateLabel = (value) => {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : 'Date unavailable';
};
const initials = (name) => (name || '?').trim().split(/\s+/).slice(0, 2)
  .map((part) => part[0]?.toUpperCase()).join('');
const amountsByCurrency = (records) => {
  const totals = new Map();
  records.forEach((record) => {
    const currency = record.currency || 'USD';
    totals.set(currency, (totals.get(currency) || 0) + remaining(record));
  });
  return [...totals.entries()].sort(([a], [b]) => a.localeCompare(b));
};
const errorText = (error, fallback) =>
  typeof error === 'string' ? error : error?.message || fallback;

function BalanceSummary({ title, subtitle, records, color }) {
  const totals = amountsByCurrency(records);
  return (
    <Box sx={{ flex: 1, minWidth: 0, p: { xs: 1.5, sm: 2 }, border: '1px solid',
      borderColor: 'divider', borderRadius: 3, bgcolor: 'background.paper' }}>
      <Typography variant="body2" color="text.secondary">{title}</Typography>
      <Box sx={{ my: 0.5 }}>
        {totals.length ? totals.map(([currency, amount]) => (
          <Typography key={currency} sx={{ fontWeight: 700, color, fontSize: { xs: '1.05rem', sm: '1.5rem' },
            overflowWrap: 'anywhere', lineHeight: 1.3 }}>{money(amount, currency)}</Typography>
        )) : <Typography sx={{ fontWeight: 700, color, fontSize: { xs: '1.05rem', sm: '1.5rem' } }}>—</Typography>}
      </Box>
      <Typography variant="caption" color="text.secondary">{subtitle} · {records.length} {records.length === 1 ? 'loan' : 'loans'}</Typography>
    </Box>
  );
}

function LoanRow({ record, transaction, onOpen, onPay }) {
  const original = Number(record.original_amount) || 0;
  const paid = Number(record.paid_amount) || 0;
  const percent = original > 0 ? Math.min(100, Math.max(0, paid / original * 100)) : 0;
  const active = record.status === 'Active';
  return (
    <Box sx={{ px: { xs: 1.5, sm: 2.5 }, py: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 1 }}>
        <Box component="button" type="button" onClick={() => onOpen(record)}
          sx={{ flex: 1, minWidth: 0, textAlign: 'left', border: 0, bgcolor: 'transparent',
            color: 'text.primary', cursor: 'pointer', p: 0, borderRadius: 1 }}>
          <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
            <Chip size="small" label={record.type === 'Borrowing' ? 'I owe' : 'Owed to me'}
              variant="outlined" color={record.type === 'Borrowing' ? 'warning' : 'success'} sx={{ fontWeight: 600 }} />
            <Typography sx={{ fontWeight: 700, textAlign: 'right' }}>
              {money(active ? remaining(record) : original, record.currency)}
            </Typography>
          </Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75 }}>
            {dateLabel(transaction?.date || record.created_at)} · {active ? 'Outstanding' : record.status === 'FullyPaid' ? 'Settled' : 'Cancelled'}
          </Typography>
          {transaction?.description && <Typography variant="body2" color="text.secondary"
            sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>{transaction.description}</Typography>}
          {active && <>
            <LinearProgress variant="determinate" value={percent} color={record.type === 'Borrowing' ? 'warning' : 'success'}
              sx={{ mt: 1.25, height: 6, borderRadius: 4 }} />
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
              {money(paid, record.currency)} of {money(original, record.currency)} paid · {Math.round(percent)}%
            </Typography>
          </>}
        </Box>
        <IconButton size="small" aria-label={`View ${record.entity_name} loan details`} onClick={() => onOpen(record)}>
          <ChevronRightIcon />
        </IconButton>
      </Box>
      {active && remaining(record) > 0 && (
        <Button size="small" startIcon={<PaymentsOutlinedIcon />} onClick={() => onPay(record)}
          sx={{ mt: 0.75, textTransform: 'none' }}>
          {record.type === 'Borrowing' ? 'Record repayment' : 'Record payment'}
        </Button>
      )}
    </Box>
  );
}

function BorrowingsLendings() {
  const dispatch = useDispatch();
  const { records, loading, error } = useSelector((state) => state.borrowingsLendings);
  const { allTransactions } = useSelector((state) => state.transactions);
  const accounts = useSelector((state) => state.accounts.accounts);
  const [tab, setTab] = useState(0);
  const [typeFilter, setTypeFilter] = useState('All');
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState({});
  const [details, setDetails] = useState(null);
  const [detailTransactions, setDetailTransactions] = useState({});
  const [detailError, setDetailError] = useState('');
  const [form, setForm] = useState(null);
  const [values, setValues] = useState({});
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleteRecord, setDeleteRecord] = useState(null);

  usePageRefresh({ dataTypes: ['borrowingsLendings', 'transactions', 'accounts'] });

  const transactions = useMemo(() => new Map(
    [...allTransactions.map((t) => [t.transaction_id, t]), ...Object.entries(detailTransactions)]
  ), [allTransactions, detailTransactions]);
  const selected = records.find((r) => r.record_id === details);
  const active = records.filter((r) => r.status === 'Active');
  const groups = useMemo(() => {
    const grouped = new Map();
    records.filter((r) => r.status === tabs[tab].status)
      .filter((r) => typeFilter === 'All' || r.type === typeFilter)
      .filter((r) => normalizeName(r.entity_name).includes(query.trim().toLowerCase()))
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      .forEach((r) => {
        const name = normalizeName(r.entity_name);
        const key = name === 'unknown' ? `${name}:${r.record_id}` : name;
        if (!grouped.has(key)) grouped.set(key, { key, name: r.entity_name || 'Unknown', loans: [] });
        grouped.get(key).loans.push(r);
      });
    return [...grouped.values()];
  }, [records, tab, typeFilter, query]);

  useEffect(() => {
    if (!selected) return undefined;
    let cancelled = false;
    setDetailError('');
    const ids = [selected.original_transaction_id, ...(selected.payment_transaction_ids || '').split(',')]
      .filter(Boolean);
    const missing = ids.filter((id) => !transactions.has(id));
    if (missing.length) {
      Promise.all(missing.map(async (id) => [id, await getTransactionById(id)]))
        .then((entries) => {
          if (cancelled) return;
          const found = entries.filter(([, t]) => t);
          if (found.length) setDetailTransactions((prev) => ({ ...prev, ...Object.fromEntries(found) }));
          if (entries.some(([, t]) => !t)) setDetailError('Some linked transactions are unavailable.');
        })
        .catch(() => { if (!cancelled) setDetailError('Could not load all linked transactions.'); });
    }
    return () => { cancelled = true; };
  }, [selected, transactions]);

  const openCreate = () => {
    dispatch(fetchTransactions({}));
    setValues({ type: 'Borrowing', entityName: '', notes: '', transactionId: '' });
    setFormError('');
    setForm('create');
  };
  const openEdit = (record) => {
    setValues({ record, entityName: record.entity_name, notes: record.notes || '', status: record.status });
    setFormError('');
    setForm('edit');
  };
  const openPay = (record) => {
    const originalAccount = transactions.get(record.original_transaction_id)?.account_id;
    const eligible = accounts.filter((a) => a.status === 'Active' && a.currency === record.currency);
    setValues({ record, amount: String(remaining(record)), notes: '',
      accountId: eligible.find((a) => a.account_id === originalAccount)?.account_id || '' });
    setFormError('');
    setForm('pay');
  };
  const closeForm = () => { if (!busy) { setForm(null); setFormError(''); } };
  const change = (key, value) => setValues((prev) => ({ ...prev, [key]: value }));
  const refreshLedger = () => {
    dispatch(fetchTransactions({}));
    dispatch(fetchAccounts({}));
  };
  const submit = async (event) => {
    event.preventDefault();
    if (busy) return;
    setFormError('');
    setBusy(true);
    try {
      if (form === 'create') {
        const transaction = transactions.get(values.transactionId);
        if (!transaction || !values.entityName.trim()) throw new Error('Choose a transaction and enter a name.');
        await dispatch(createBorrowingLendingRecord({
          type: values.type, originalTransactionId: transaction.transaction_id,
          entityName: values.entityName.trim(), originalAmount: Math.abs(Number(transaction.amount)),
          currency: transaction.currency, notes: values.notes,
        })).unwrap();
        setTab(0);
      } else if (form === 'edit') {
        if (!values.entityName.trim()) throw new Error('Enter a name.');
        await dispatch(updateBorrowingLendingRecord({ recordId: values.record.record_id,
          updates: { entityName: values.entityName.trim(), notes: values.notes, status: values.status } })).unwrap();
      } else if (form === 'pay') {
        const amount = Number(values.amount);
        if (!Number.isFinite(amount) || amount <= 0 || amount > remaining(values.record) || !values.accountId) {
          throw new Error('Enter an amount within the outstanding balance and choose an account.');
        }
        await dispatch(recordPayment({ recordId: values.record.record_id,
          paymentData: { amount, accountId: values.accountId, notes: values.notes } })).unwrap();
        refreshLedger();
      }
      setForm(null);
    } catch (err) {
      setFormError(errorText(err, 'Could not save your changes.'));
    } finally {
      setBusy(false);
    }
  };
  const confirmDelete = async () => {
    if (!deleteRecord || busy) return;
    setBusy(true);
    setFormError('');
    try {
      await dispatch(deleteBorrowingLendingRecord(deleteRecord.record_id)).unwrap();
      if (details === deleteRecord.record_id) setDetails(null);
      setDeleteRecord(null);
    } catch (err) {
      setFormError(errorText(err, 'Could not delete the record.'));
    } finally { setBusy(false); }
  };

  const available = useMemo(() => {
    if (form !== 'create') return [];
    const used = new Set(records.map((r) => r.original_transaction_id));
    return allTransactions.filter((t) =>
      (values.type === 'Borrowing' ? t.type === 'Income' : ['Expense', 'Transfer Out'].includes(t.type)) &&
      !t.deleted_at && t.status !== 'Cancelled' && !used.has(t.transaction_id)
    );
  }, [form, records, allTransactions, values.type]);
  const accountOptions = accounts.filter((a) =>
    a.status === 'Active' && a.currency === values.record?.currency
  );

  if (loading && !records.length) return <PageSkeleton />;

  return (
    <Box sx={{ maxWidth: 1000, mx: 'auto' }}>
      <PageHeader title="Borrowings & Lendings" actions={
        <Button variant="contained" startIcon={<AddIcon />} onClick={openCreate}
          sx={{ textTransform: 'none', whiteSpace: 'nowrap' }}>Add</Button>
      } />
      {error && <Alert severity="error" sx={{ mb: 2 }}>{errorText(error, 'Could not load records.')}</Alert>}
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: { xs: 1, sm: 2 }, mb: 2.5 }}>
        <BalanceSummary title="I owe" subtitle="To repay" color="warning.main" records={active.filter((r) => r.type === 'Borrowing')} />
        <BalanceSummary title="Owed to me" subtitle="To receive" color="success.main" records={active.filter((r) => r.type === 'Lending')} />
      </Box>
      <Tabs value={tab} onChange={(_, next) => { setTab(next); setCollapsed({}); }}
        variant="fullWidth" aria-label="Loan status" sx={{ borderBottom: 1, borderColor: 'divider', mb: 2 }}>
        {tabs.map((item) => <Tab key={item.status} label={item.label} sx={{ textTransform: 'none' }} />)}
      </Tabs>
      <TextField fullWidth size="small" placeholder="Search people" value={query}
        onChange={(e) => setQuery(e.target.value)} sx={{ mb: 1.5 }}
        inputProps={{ 'aria-label': 'Search people' }}
        InputProps={{ startAdornment: <InputAdornment position="start"><SearchIcon /></InputAdornment> }} />
      <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
        {[['All', 'All'], ['Borrowing', 'I owe'], ['Lending', 'Owed to me']].map(([value, label]) =>
          <Chip key={value} label={label} onClick={() => setTypeFilter(value)}
            color={typeFilter === value ? 'primary' : 'default'}
            variant={typeFilter === value ? 'filled' : 'outlined'} />
        )}
      </Stack>
      {!groups.length ? (
        <EmptyState icon={<PeopleOutlineIcon />} title={query || typeFilter !== 'All' ? 'No matching people' : `No ${tabs[tab].label.toLowerCase()} loans`}
          subtitle={query || typeFilter !== 'All' ? 'Try a different search or filter.' : 'Loans will appear here when you add a borrowing or lending.'}
          action={tab === 0 && !query && typeFilter === 'All' ? <Button variant="contained" onClick={openCreate}>Add record</Button> : null} />
      ) : (
        <Stack spacing={1.5}>
          {groups.map(({ key, name, loans }) => (
            <Box key={key} sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 3,
              bgcolor: 'background.paper', overflow: 'hidden' }}>
              <Box component="button" type="button" onClick={() => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))}
                aria-expanded={!collapsed[key]}
                sx={{ width: '100%', display: 'flex', alignItems: 'center', gap: 1.5, p: { xs: 1.5, sm: 2 },
                  border: 0, bgcolor: 'transparent', color: 'text.primary', textAlign: 'left', cursor: 'pointer' }}>
                <Avatar sx={{ bgcolor: 'primary.light', color: 'primary.contrastText', width: 40, height: 40, fontSize: 15 }}>
                  {initials(name)}
                </Avatar>
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{name}</Typography>
                  <Typography variant="caption" color="text.secondary">{loans.length} {loans.length === 1 ? 'loan' : 'loans'}</Typography>
                  {tab === 0 && ['Borrowing', 'Lending'].map((type) => {
                    const matching = loans.filter((r) => r.type === type);
                    return matching.length ? <Typography key={type} variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                      {type === 'Borrowing' ? 'You owe' : 'Owes you'} · {amountsByCurrency(matching).map(([currency, amount]) => money(amount, currency)).join(' · ')}
                    </Typography> : null;
                  })}
                </Box>
                <ExpandMoreIcon sx={{ transform: collapsed[key] ? 'rotate(-90deg)' : 'none', color: 'text.secondary' }} />
              </Box>
              <Collapse in={!collapsed[key]}>
                {loans.map((record) => <LoanRow key={record.record_id} record={record}
                  transaction={transactions.get(record.original_transaction_id)} onOpen={(r) => setDetails(r.record_id)} onPay={openPay} />)}
              </Collapse>
            </Box>
          ))}
        </Stack>
      )}

      <Dialog open={!!selected} onClose={() => setDetails(null)} maxWidth="xs" fullWidth
        PaperProps={{ sx: { borderRadius: 3 } }}>
        {selected && <>
          <DialogTitle>{selected.entity_name}</DialogTitle>
          <DialogContent>
            <Stack spacing={1.5}>
              <Chip size="small" sx={{ alignSelf: 'flex-start' }} label={`${selected.type} · ${selected.status === 'FullyPaid' ? 'Settled' : selected.status}`} />
              <Box>
                <Typography variant="caption" color="text.secondary">Outstanding</Typography>
                <Typography variant="h5" sx={{ fontWeight: 700 }}>{money(remaining(selected), selected.currency)}</Typography>
              </Box>
              <Typography variant="body2">Original · {money(selected.original_amount, selected.currency)}</Typography>
              <Typography variant="body2">Paid · {money(selected.paid_amount, selected.currency)}</Typography>
              <Typography variant="body2" color="text.secondary">Started {dateLabel(transactions.get(selected.original_transaction_id)?.date || selected.created_at)}</Typography>
              {transactions.get(selected.original_transaction_id)?.description && <Typography variant="body2">
                {transactions.get(selected.original_transaction_id).description}
              </Typography>}
              {selected.notes && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{selected.notes}</Typography>}
              <Divider />
              <Typography sx={{ fontWeight: 600 }}>Payment history</Typography>
              {!(selected.payment_transaction_ids || '').split(',').filter(Boolean).length && (
                <Typography variant="body2" color="text.secondary">No payments recorded yet.</Typography>
              )}
              {(selected.payment_transaction_ids || '').split(',').filter(Boolean).map((id) => {
                const txn = transactions.get(id);
                return <Box key={id} sx={{ display: 'flex', justifyContent: 'space-between', gap: 1 }}>
                  <Typography variant="body2" color="text.secondary">{txn ? dateLabel(txn.date) : 'Linked payment'}</Typography>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{txn ? money(Math.abs(Number(txn.amount)), txn.currency) : 'Unavailable'}</Typography>
                </Box>;
              })}
              {detailError && <Alert severity="warning">{detailError}</Alert>}
            </Stack>
          </DialogContent>
          <DialogActions sx={{ flexWrap: 'wrap', px: 2, pb: 2 }}>
            <IconButton aria-label="Delete record" onClick={() => { setFormError(''); setDeleteRecord(selected); }}><DeleteOutlineIcon /></IconButton>
            <Button startIcon={<EditOutlinedIcon />} onClick={() => openEdit(selected)}>Edit</Button>
            {selected.status === 'Active' && remaining(selected) > 0 &&
              <Button variant="contained" onClick={() => openPay(selected)}>Record payment</Button>}
          </DialogActions>
        </>}
      </Dialog>

      <AppDialog open={!!form} onClose={closeForm} onSubmit={submit}
        title={form === 'create' ? 'Add a loan record' : form === 'edit' ? 'Edit loan record' : 'Record payment'}
        footer={<DialogActions sx={{ px: 2, py: 1.5 }}>
          <Button onClick={closeForm} disabled={busy}>Cancel</Button>
          <Button variant="contained" type="submit" disabled={busy || (form === 'pay' && !values.accountId)}
            startIcon={busy ? <CircularProgress size={16} /> : null}>
            {form === 'pay' ? 'Record payment' : 'Save'}
          </Button>
        </DialogActions>}>
        <Stack spacing={2} sx={{ pt: 1 }}>
          {formError && <Alert severity="error">{formError}</Alert>}
          {form === 'create' && <>
            <TextField select label="Type" value={values.type || 'Borrowing'} onChange={(e) => {
              setValues((prev) => ({ ...prev, type: e.target.value, transactionId: '' }));
            }}>
              <MenuItem value="Borrowing">I borrowed money</MenuItem>
              <MenuItem value="Lending">I lent money</MenuItem>
            </TextField>
            <Autocomplete options={available} value={transactions.get(values.transactionId) || null}
              isOptionEqualToValue={(a, b) => a.transaction_id === b.transaction_id}
              getOptionLabel={(t) => `${t.description || 'Transaction'} · ${money(Math.abs(Number(t.amount)), t.currency)} · ${dateLabel(t.date)}`}
              onChange={(_, t) => setValues((prev) => ({ ...prev, transactionId: t?.transaction_id || '',
                entityName: prev.entityName || t?.entity_name || '' }))}
              renderInput={(params) => <TextField {...params} label="Original transaction" required
                helperText={!available.length ? 'Create a matching transaction first.' : 'Search by description, amount or date.'} />} />
          </>}
          {(form === 'create' || form === 'edit') && <TextField label="Person or organisation" required
            value={values.entityName || ''} onChange={(e) => change('entityName', e.target.value)} />}
          {form === 'edit' && values.record?.status !== 'FullyPaid' && <TextField select label="Status"
            value={values.status || ''} onChange={(e) => change('status', e.target.value)}
            helperText="Use Record payment to settle a loan and create its transaction.">
            <MenuItem value="Active">Active</MenuItem>
            <MenuItem value="Cancelled">Cancelled</MenuItem>
          </TextField>}
          {form === 'pay' && values.record && <>
            <Alert severity="info">{values.record.entity_name} · {money(remaining(values.record), values.record.currency)} outstanding</Alert>
            <TextField label="Amount" type="number" required value={values.amount || ''}
              onChange={(e) => change('amount', e.target.value)}
              inputProps={{ min: 0.01, max: remaining(values.record), step: '0.01' }} />
            <Typography variant="body2" color="text.secondary">
              {Number(values.amount) === remaining(values.record)
                ? 'This payment will settle the loan.' : 'The remaining balance will be updated after this payment.'}
            </Typography>
            <TextField select required label={values.record.type === 'Borrowing' ? 'Pay from' : 'Receive into'}
              value={values.accountId || ''} onChange={(e) => change('accountId', e.target.value)}
              helperText={!accountOptions.length ? 'No active account uses this currency.' : 'A transaction will be created in this account.'}>
              <MenuItem value="" disabled>Choose an account</MenuItem>
              {accountOptions.map((a) => <MenuItem key={a.account_id} value={a.account_id}>{a.name} · {a.currency}</MenuItem>)}
            </TextField>
          </>}
          <TextField label="Notes" multiline minRows={2} value={values.notes || ''} onChange={(e) => change('notes', e.target.value)} />
        </Stack>
      </AppDialog>
      <ConfirmDeleteDialog open={!!deleteRecord} onClose={() => { setDeleteRecord(null); setFormError(''); }}
        onConfirm={confirmDelete} title={`Delete ${deleteRecord?.entity_name || 'this'} record?`}
        description="Linked transactions will remain. This cannot be undone." isDeleting={busy} error={formError} />
    </Box>
  );
}

export default BorrowingsLendings;
