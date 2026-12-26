import { useState, useMemo, Fragment, useCallback } from 'react';
import { useSelector } from 'react-redux';
import {
  selectCategoryMap,
  selectCategoryNameGetter,
} from '../store/selectors';
import {
  Box,
  Button,
  Chip,
  FormControl,
  Grid,
  IconButton,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Typography,
  Tooltip,
  Collapse,
  LinearProgress,
} from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import AccountBalanceWalletIcon from '@mui/icons-material/AccountBalanceWallet';
import AutorenewIcon from '@mui/icons-material/Autorenew';
import FilterListIcon from '@mui/icons-material/FilterList';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import { BUDGET_STATUSES } from '../lib/api/budgets';
import EmptyState from '../components/common/EmptyState';
import PageSkeleton from '../components/common/PageSkeleton';
import ErrorMessage from '../components/common/ErrorMessage';
import BudgetDialog from '../components/common/BudgetDialog';
import PageHeader from '../components/common/PageHeader';
import HeaderActionButton from '../components/common/HeaderActionButton';
import { budgetAppliesToMonth } from '../utils/budgetMatching';
import { getStatusChipSx } from '../utils/chipStyles';
import { usePageRefresh } from '../hooks/usePageRefresh';
import { formatCurrency } from '../utils/currencyConversion';
import {
  format,
  startOfMonth,
  endOfMonth,
  parseISO,
  subMonths,
  addMonths,
} from 'date-fns';

function Budgets() {
  const { budgets, loading, error } = useSelector((state) => state.budgets);
  const { categories } = useSelector((state) => state.categories);
  const { allTransactions } = useSelector((state) => state.transactions);

  // Memoized O(1) lookup functions from selectors
  const categoryMap = useSelector(selectCategoryMap);
  const getCategoryName = useSelector(selectCategoryNameGetter);
  const [openDialog, setOpenDialog] = useState(false);
  const [editingBudget, setEditingBudget] = useState(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selectedMonth, setSelectedMonth] = useState(
    format(new Date(), 'yyyy-MM')
  );
  const [filters, setFilters] = useState({
    categoryId: '',
    currency: '',
    status: 'Active',
  });
  const [collapsedParents, setCollapsedParents] = useState(new Set());

  // Refresh data on navigation
  usePageRefresh({
    dataTypes: ['budgets', 'categories'],
    filters: {
      categories: { status: 'Active' },
    },
  });

  // Calculate actual amount for a budget (works for both income and expense)
  // Optional forMonth parameter to calculate for a specific month (used for stats)
  const calculateActualAmount = useCallback((budget, forMonth = null) => {
    if (!allTransactions || allTransactions.length === 0) return 0;

    // Get category to determine if it's income or expense
    const category = categoryMap.get(budget.category_id);
    const isIncome = category?.type === 'Income';

    // For recurring budgets with forMonth, use that month for filtering
    // For non-recurring or when forMonth is not specified, use budget's own month
    let targetMonth;
    if (forMonth && budget.recurring) {
      // Use the selected month for recurring budgets
      targetMonth = parseISO(`${forMonth}-01`);
    } else if (budget.month) {
      targetMonth = parseISO(
        `${budget.month.split('-')[0]}-${budget.month.split('-')[1]}-01`
      );
    } else {
      targetMonth = null;
    }

    const startMonthDate = budget.start_month
      ? parseISO(
          `${budget.start_month.split('-')[0]}-${
            budget.start_month.split('-')[1]
          }-01`
        )
      : null;

    let relevantTransactions = allTransactions.filter((txn) => {
      // Must match category and currency
      if (
        txn.category_id !== budget.category_id ||
        txn.currency !== budget.currency
      ) {
        return false;
      }

      // Filter by transaction type based on category type
      if (isIncome) {
        // For income budgets, only count Income transactions
        if (txn.type !== 'Income') {
          return false;
        }
      } else {
        // For expense budgets, count Expense and Transfer Out
        if (txn.type !== 'Expense' && txn.type !== 'Transfer Out') {
          return false;
        }
      }

      // Must not be cancelled
      if (txn.status === 'Cancelled' || txn.deleted_at) {
        return false;
      }

      const txnDate = parseISO(txn.date);

      // Check date range based on budget type
      if (budget.recurring) {
        // For recurring budgets, check if transaction is within the target month
        // AND within the budget's start/end range
        if (startMonthDate && txnDate < startOfMonth(startMonthDate)) {
          return false;
        }
        if (budget.end_month) {
          const endMonthDate = parseISO(
            `${budget.end_month.split('-')[0]}-${
              budget.end_month.split('-')[1]
            }-01`
          );
          if (txnDate > endOfMonth(endMonthDate)) {
            return false;
          }
        }
        // Also check if within the target month (for monthly view)
        if (targetMonth) {
          if (
            txnDate < startOfMonth(targetMonth) ||
            txnDate > endOfMonth(targetMonth)
          ) {
            return false;
          }
        }
      } else {
        // Non-recurring budget: check if transaction date is in the budget month
        if (targetMonth) {
          if (
            txnDate < startOfMonth(targetMonth) ||
            txnDate > endOfMonth(targetMonth)
          ) {
            return false;
          }
        }
      }

      return true;
    });

    // Sum up the absolute amounts
    return relevantTransactions.reduce(
      (sum, txn) => sum + Math.abs(txn.amount || 0),
      0
    );
  }, [allTransactions, categoryMap]);

  // Filter budgets client-side
  const filteredBudgets = useMemo(() => {
    let filtered = [...budgets];

    // Filter by selected month (shared matching rules with the Reports page)
    if (selectedMonth) {
      filtered = filtered.filter((budget) =>
        budgetAppliesToMonth(budget, selectedMonth)
      );
    }

    if (filters.categoryId) {
      filtered = filtered.filter((b) => b.category_id === filters.categoryId);
    }
    if (filters.currency) {
      filtered = filtered.filter((b) => b.currency === filters.currency);
    }
    if (filters.status) {
      filtered = filtered.filter((b) => b.status === filters.status);
    }

    // Sort by created_at descending
    filtered.sort((a, b) => {
      const dateA = a.created_at ? parseISO(a.created_at) : new Date(0);
      const dateB = b.created_at ? parseISO(b.created_at) : new Date(0);
      return dateB - dateA;
    });

    return filtered;
  }, [budgets, selectedMonth, filters]);

  const budgetSummary = useMemo(() => {
    const byCurrency = new Map();
    const plans = new Map();
    filteredBudgets.filter((budget) => budget.status === 'Active').forEach((budget) => {
      const currency = budget.currency || 'USD';
      const income = categoryMap.get(budget.category_id)?.type === 'Income';
      const actual = calculateActualAmount(budget, selectedMonth);
      const planned = Number(budget.amount) || 0;
      const totals = byCurrency.get(currency) || { income: 0, expense: 0, remaining: 0 };
      const key = `${budget.category_id}:${currency}`;
      const plan = plans.get(key) || { planned: 0, actual, income, currency };
      plan.planned += planned;
      plans.set(key, plan);
      byCurrency.set(currency, totals);
    });
    plans.forEach((plan) => {
      const totals = byCurrency.get(plan.currency);
      if (plan.income) totals.income += plan.actual;
      else {
        totals.expense += plan.actual;
        totals.remaining += plan.planned - plan.actual;
      }
    });
    const expensePlans = [...plans.values()].filter((plan) => !plan.income);
    const over = expensePlans.filter((plan) => plan.actual > plan.planned).length;
    const near = expensePlans.filter((plan) =>
      plan.planned > 0 && plan.actual >= plan.planned * 0.8 && plan.actual <= plan.planned).length;
    return { currencies: [...byCurrency.entries()], over, near };
  }, [filteredBudgets, calculateActualAmount, categoryMap, selectedMonth]);

  const handleOpenDialog = (budget = null) => {
    setEditingBudget(budget);
    setOpenDialog(true);
  };

  // Month navigation handlers
  const handlePreviousMonth = useCallback(() => {
    setSelectedMonth((prev) => {
      const currentDate = parseISO(`${prev}-01`);
      const previousMonth = subMonths(currentDate, 1);
      return format(previousMonth, 'yyyy-MM');
    });
  }, []);

  const handleNextMonth = useCallback(() => {
    setSelectedMonth((prev) => {
      const currentDate = parseISO(`${prev}-01`);
      const nextMonth = addMonths(currentDate, 1);
      return format(nextMonth, 'yyyy-MM');
    });
  }, []);

  const handleCloseDialog = () => {
    setOpenDialog(false);
    setEditingBudget(null);
  };

  const handleFilterChange = (key, value) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
  };

  const clearFilters = () => {
    setFilters({
      categoryId: '',
      currency: '',
      status: 'Active',
    });
  };

  // Organize budgets by category hierarchy
  const organizeBudgetsByCategory = useMemo(() => {
    return (budgetsToOrganize) => {
      const grouped = {};

      budgetsToOrganize.forEach((budget) => {
        const category = categoryMap.get(budget.category_id);
        if (!category) return;

        // Determine parent ID: use parent_category_id if exists, otherwise use category_id for root categories
        const parentId = category.parent_category_id || category.category_id;

        if (!grouped[parentId]) {
          if (category.parent_category_id) {
            // Has parent - group under parent
            const parentCategory = categoryMap.get(category.parent_category_id);
            grouped[parentId] = {
              parent: parentCategory,
              subcategories: {},
            };
          } else {
            // Root category - group by itself (parent is the category itself)
            grouped[parentId] = {
              parent: category,
              subcategories: {},
            };
          }
        }

        // Group by subcategory (the actual category with the budget)
        const subcategoryId = category.category_id;
        if (!grouped[parentId].subcategories[subcategoryId]) {
          grouped[parentId].subcategories[subcategoryId] = {
            category: category,
            budgets: [],
          };
        }

        grouped[parentId].subcategories[subcategoryId].budgets.push(budget);
      });

      return grouped;
    };
  }, [categoryMap]);

  // Separate budgets by category type (Income/Expense), then by recurring type

  // Flattened grouping (recurring + one-time merged per parent) for the
  // 2-level list: Income/Expense section -> parent group -> budget rows
  const budgetsByType = useMemo(() => {
    const income = filteredBudgets.filter(
      (b) => categoryMap.get(b.category_id)?.type === 'Income'
    );
    const expense = filteredBudgets.filter(
      (b) => categoryMap.get(b.category_id)?.type === 'Expense'
    );
    return {
      income: organizeBudgetsByCategory(income),
      expense: organizeBudgetsByCategory(expense),
    };
  }, [filteredBudgets, organizeBudgetsByCategory, categoryMap]);



  // Toggle parent category expansion
  const toggleParentExpansion = (parentId) => {
    setCollapsedParents((prev) => {
      const newSet = new Set(prev);
      if (newSet.has(parentId)) {
        newSet.delete(parentId);
      } else {
        newSet.add(parentId);
      }
      return newSet;
    });
  };


  // Handle row click to edit
  const handleRowClick = (budget) => {
    handleOpenDialog(budget);
  };

  if (loading && budgets.length === 0) {
    return <PageSkeleton />;
  }

  const activeFilterCount = Object.values(filters).filter(
    (v) => v !== '' && v !== 'Active'
  ).length;

  return (
    <Box>
      <PageHeader
        title="Budgets"
        sx={{ mb: { xs: 2, sm: 3 } }}
        actions={
          <Box
            sx={{
              display: 'flex',
              alignItems: 'center',
              gap: { xs: 0.25, sm: 0.5 },
              minWidth: 0,
            }}
          >
            <HeaderActionButton
              variant="secondary"
              label="Filters"
              badgeContent={activeFilterCount}
              icon={<FilterListIcon sx={{ fontSize: 20 }} />}
              onClick={() => setFiltersOpen(!filtersOpen)}
              sx={{ ml: { xs: 0.25, sm: 0.5 } }}
            />
            <HeaderActionButton
              label="Add budget"
              icon={<AddIcon sx={{ fontSize: 20 }} />}
              onClick={() => handleOpenDialog()}
            />
          </Box>
        }
      />

      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1, mb: 1.5 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <IconButton onClick={handlePreviousMonth} aria-label="Previous month" size="small"><ChevronLeftIcon /></IconButton>
          <TextField size="small" type="month" value={selectedMonth}
            inputProps={{ 'aria-label': 'Budget month' }}
            onChange={(e) => { if (e.target.value) setSelectedMonth(e.target.value); }}
            sx={{ width: 145, '& .MuiInputBase-input': { py: 0.75, fontSize: '0.875rem' } }} />
          <IconButton onClick={handleNextMonth} aria-label="Next month" size="small"><ChevronRightIcon /></IconButton>
        </Box>
        {selectedMonth !== format(new Date(), 'yyyy-MM') && <Button size="small"
          onClick={() => setSelectedMonth(format(new Date(), 'yyyy-MM'))} sx={{ textTransform: 'none' }}>This month</Button>}
      </Box>
      {error && <ErrorMessage error={error} />}

      {budgetSummary.currencies.length > 0 && (
        <Box sx={{ mb: 2, p: { xs: 1.5, sm: 2 }, border: '1px solid', borderColor: 'divider',
          borderRadius: 3, bgcolor: 'background.paper' }}>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>Monthly overview</Typography>
          {budgetSummary.currencies.map(([currency, totals]) => (
            <Box key={currency} sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1, mb: 1 }}>
              {[['Income', totals.income, 'success.main'], ['Spent', totals.expense, 'text.primary'],
                ['Left to spend', totals.remaining, totals.remaining < 0 ? 'error.main' : 'success.main']]
                .map(([label, amount, color]) => <Box key={label} sx={{ minWidth: 0 }}>
                  <Typography variant="caption" color="text.secondary">{label}</Typography>
                  <Typography sx={{ fontWeight: 700, fontSize: { xs: '0.9rem', sm: '1.2rem' },
                    color, overflowWrap: 'anywhere' }}>{formatCurrency(amount, currency)}</Typography>
                </Box>)}
            </Box>
          ))}
          {(budgetSummary.over > 0 || budgetSummary.near > 0) && (
            <Box sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
              {budgetSummary.over > 0 && <Chip size="small" color="error" variant="outlined" label={`${budgetSummary.over} over budget`} />}
              {budgetSummary.near > 0 && <Chip size="small" color="warning" variant="outlined" label={`${budgetSummary.near} near limit`} />}
            </Box>
          )}
        </Box>
      )}

      {/* Filters Section */}
      <Collapse in={filtersOpen}>
        <Box
          sx={{
            mb: { xs: 2, sm: 3 },
            p: { xs: 1.5, sm: 2 },
            border: '1px solid',
            borderColor: 'divider',
            borderRadius: 1,
            backgroundColor: 'background.paper',
          }}
        >
          <Grid container spacing={{ xs: 1.5, sm: 2 }} alignItems="center">
            <Grid item xs={12} sm={6} md={4}>
              <FormControl fullWidth size="small">
                <InputLabel>Category</InputLabel>
                <Select
                  value={filters.categoryId}
                  label="Category"
                  onChange={(e) =>
                    handleFilterChange('categoryId', e.target.value)
                  }
                >
                  <MenuItem value="">All Categories</MenuItem>
                  {categories
                    .filter((cat) => cat.status === 'Active')
                    .map((category) => (
                      <MenuItem
                        key={category.category_id}
                        value={category.category_id}
                      >
                        {category.name}
                      </MenuItem>
                    ))}
                </Select>
              </FormControl>
            </Grid>
            <Grid item xs={12} sm={6} md={4}>
              <TextField
                fullWidth
                size="small"
                label="Currency"
                value={filters.currency}
                onChange={(e) =>
                  handleFilterChange('currency', e.target.value.toUpperCase())
                }
                inputProps={{
                  maxLength: 3,
                  style: { textTransform: 'uppercase' },
                }}
              />
            </Grid>
            <Grid item xs={12} sm={6} md={4}>
              <FormControl fullWidth size="small">
                <InputLabel>Status</InputLabel>
                <Select
                  value={filters.status}
                  label="Status"
                  onChange={(e) => handleFilterChange('status', e.target.value)}
                >
                  {BUDGET_STATUSES.map((status) => (
                    <MenuItem key={status} value={status}>
                      {status}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            </Grid>
            <Grid item xs={12}>
              <Button
                variant="outlined"
                size="small"
                onClick={clearFilters}
                disabled={activeFilterCount === 0}
                sx={{ textTransform: 'none', minHeight: 36 }}
              >
                Clear Filters
              </Button>
            </Grid>
          </Grid>
        </Box>
      </Collapse>

      {filteredBudgets.length === 0 ? (
        <EmptyState
          icon={<AccountBalanceWalletIcon />}
          title="No budgets yet"
          subtitle="Create your first budget to track your spending"
          action={
            <Button
              variant="contained"
              startIcon={<AddIcon sx={{ fontSize: 18 }} />}
              onClick={() => handleOpenDialog()}
              sx={{ textTransform: 'none', minHeight: 36 }}
            >
              Create Budget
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

          const renderBudgetRow = (budget, indentLevel = 0) => {
            const category = categoryMap.get(budget.category_id);
            const isIncome = category?.type === 'Income';
            const actualAmount = calculateActualAmount(budget, selectedMonth);
            const budgetAmount = parseFloat(budget.amount || 0);
            const percentage =
              budgetAmount > 0 ? (actualAmount / budgetAmount) * 100 : 0;
            const remaining = budgetAmount - actualAmount;

            const remainingColor = isIncome
              ? remaining <= 0
                ? 'google.green'
                : 'text.secondary'
              : remaining >= 0
              ? 'google.green'
              : 'google.red';
            const remainingLabel = isIncome
              ? remaining <= 0
                ? 'Exceeded'
                : 'To Goal'
              : remaining >= 0
              ? 'Remaining'
              : 'Over';

            return (
              <Box
                key={budget.budget_id}
                role="button"
                tabIndex={0}
                aria-label={`Edit ${getCategoryName(budget.category_id)} budget`}
                onClick={() => handleRowClick(budget)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    handleRowClick(budget);
                  }
                }}
                sx={{
                  py: 1.25,
                  // Reserve the parent's chevron column (~2.75) so a row's whole
                  // content lines up under the parent name; subcategory rows add
                  // one indent level past it — a consistent flow like Reports.
                  pl: 2.75 + indentLevel * 2,
                  borderBottom: '1px solid',
                  borderColor: 'divider',
                  ...pressableSx,
                }}
              >
                <Box
                  sx={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 1,
                  }}
                >
                  <Box
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.5,
                      minWidth: 0,
                      flex: 1,
                    }}
                  >
                    <Typography
                      variant="body2"
                      noWrap
                      sx={{ fontSize: '0.9375rem', fontWeight: 500, minWidth: 0 }}
                    >
                      {getCategoryName(budget.category_id)}
                    </Typography>
                    {budget.recurring && (
                      <Tooltip title="Recurring monthly">
                        <AutorenewIcon
                          sx={{ fontSize: 13, color: 'text.disabled', flexShrink: 0 }}
                        />
                      </Tooltip>
                    )}
                    {budget.status !== 'Active' && (
                      <Chip
                        label={budget.status}
                        size="small"
                        sx={{
                          height: 16,
                          fontSize: '0.625rem',
                          flexShrink: 0,
                          ...getStatusChipSx(budget.status),
                        }}
                      />
                    )}
                  </Box>
                  <Typography
                    variant="body2"
                    sx={{ fontSize: '0.9375rem', fontWeight: 600, flexShrink: 0 }}
                  >
                    {formatCurrency(actualAmount, budget.currency)}
                  </Typography>
                </Box>
                <Box
                  sx={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    gap: 1,
                    mt: 0.25,
                  }}
                >
                  <Typography
                    variant="caption"
                    sx={{
                      fontSize: '0.6875rem',
                      fontWeight: 500,
                      color: remainingColor,
                    }}
                  >
                    {remainingLabel}:{' '}
                    {formatCurrency(Math.abs(remaining), budget.currency)}
                  </Typography>
                  <Typography
                    variant="caption"
                    noWrap
                    sx={{ fontSize: '0.6875rem', color: 'text.secondary', minWidth: 0 }}
                  >
                    of {formatCurrency(budgetAmount, budget.currency)} ·{' '}
                    {percentage.toFixed(0)}%
                  </Typography>
                </Box>
                <LinearProgress variant="determinate" value={Math.min(100, Math.max(0, percentage))}
                  color={isIncome ? 'success' : percentage > 100 ? 'error' : percentage >= 80 ? 'warning' : 'primary'}
                  sx={{ height: 6, borderRadius: 3, mt: 1 }} />
                {budget.notes && (
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    noWrap
                    sx={{ fontSize: '0.6875rem', display: 'block', mt: 0.5 }}
                  >
                    {budget.notes}
                  </Typography>
                )}
              </Box>
            );
          };

          const renderParentGroup = (parentId, group, typeKey) => {
            const subEntries = Object.values(group.subcategories);
            // Budget set directly on the category (no real subcategories) —
            // render as plain rows, no extra expand level
            const isSimple =
              subEntries.length === 1 &&
              subEntries[0].category.category_id === parentId;
            if (isSimple) {
              return (
                <Fragment key={`${typeKey}-${parentId}`}>
                  {subEntries[0].budgets.map((b) => renderBudgetRow(b, 0))}
                </Fragment>
              );
            }

            const expandKey = `${typeKey}-${parentId}`;
            const isExpanded = !collapsedParents.has(expandKey);
            return (
              <Fragment key={expandKey}>
                <Box
                  role="button"
                  tabIndex={0}
                  aria-expanded={isExpanded}
                  onClick={() => toggleParentExpansion(expandKey)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      toggleParentExpansion(expandKey);
                    }
                  }}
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
                      transform: isExpanded ? 'none' : 'rotate(-90deg)',
                      transition: 'transform 0.15s ease-in-out',
                    }}
                  />
                  <Typography
                    noWrap
                    sx={{ fontSize: '0.9375rem', fontWeight: 600, flex: 1, minWidth: 0 }}
                  >
                    {group.parent ? group.parent.name : 'Other'}
                  </Typography>
                  <Typography
                    variant="caption"
                    sx={{ fontSize: '0.6875rem', color: 'text.secondary', flexShrink: 0 }}
                  >
                    {`${Object.keys(group.subcategories).length} categories`}
                  </Typography>
                </Box>
                <Collapse in={isExpanded}>
                  {subEntries.map((sub) =>
                    sub.budgets.map((b) => renderBudgetRow(b, 1))
                  )}
                </Collapse>
              </Fragment>
            );
          };

          const renderTypeSection = (typeKey, label) => {
            const entries = Object.entries(budgetsByType[typeKey]);
            if (entries.length === 0) return null;
            return (
              <Box sx={{ mb: 3 }}>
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
                  {label}
                </Typography>
                {entries.map(([parentId, group]) =>
                  renderParentGroup(parentId, group, typeKey)
                )}
              </Box>
            );
          };

          return (
            <Box>
              {renderTypeSection('expense', 'Expenses')}
              {renderTypeSection('income', 'Income')}
            </Box>
          );
        })()
      )}

      {/* Create/Edit Dialog */}
      {/* Create/Edit Budget Dialog (shared with Reports) */}
      <BudgetDialog
        open={openDialog}
        onClose={handleCloseDialog}
        editingBudget={editingBudget}
        referenceMonth={selectedMonth}
      />
    </Box>
  );
}

export default Budgets;
