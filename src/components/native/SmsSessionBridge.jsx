import { useEffect, useMemo } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import {
  FinanceSms,
  ADD_MERCHANT_RULE_ACTION,
  ADD_TRANSFER_RULE_ACTION,
  acknowledgeCompletedSmsTransactions,
  getCompletedSmsTransactions,
  getDeviceReconciliationState,
  getLatestBankBalances,
  isAndroidNativeApp,
  resurfacePendingSmsNotifications,
  setNativeMerchantCategoryRules,
  setNativeSmsCategorySuggestions,
  setNativeTransferRules,
} from '../../lib/native/financeSms';
import {
  NATIVE_SESSION_SYNC_KEY,
  reconcileNativeWorkerSession,
  supabase,
  supabaseAnonKey,
  supabaseUrl,
} from '../../lib/supabase';
import { setDeviceReconciliationState } from '../../store/slices/reconciliationSlice';
import { upsertNativeSmsTransactions } from '../../store/slices/transactionsSlice';
import { persistor } from '../../store';
import {
  parseSmsMerchantRules,
  SMS_MERCHANT_RULES_SETTING_KEY,
} from '../../utils/smsMerchantRules';
import {
  parseSmsTransferRules,
  SMS_TRANSFER_RULES_SETTING_KEY,
} from '../../utils/smsTransferRules';
import {
  buildSmsCategorySuggestions,
  parseSmsCategorySuggestionIds,
  SMS_CATEGORY_SUGGESTIONS_SETTING_KEY,
} from '../../utils/smsCategorySuggestions';

/** Keep the Android background worker's encrypted session current. */
export default function SmsSessionBridge({ onLaunchResolved }) {
  const navigate = useNavigate();
  const dispatch = useDispatch();
  const { settings, isInitialized: settingsInitialized } = useSelector((state) => state.settings);
  const sessionUserId = useSelector((state) => state.auth.user?.id || '');
  const { categories, isInitialized: categoriesInitialized } = useSelector((state) => state.categories);
  const { allTransactions, isInitialized: transactionsInitialized } = useSelector((state) => state.transactions);
  const merchantRulesSetting = settings.find(
    (setting) => setting.setting_key === SMS_MERCHANT_RULES_SETTING_KEY,
  );
  const merchantRulesValue = merchantRulesSetting &&
    (!merchantRulesSetting.user_id || merchantRulesSetting.user_id === sessionUserId)
    ? merchantRulesSetting.setting_value || ''
    : '';
  const transferRulesSetting = settings.find(
    (setting) => setting.setting_key === SMS_TRANSFER_RULES_SETTING_KEY,
  );
  const transferRulesValue = transferRulesSetting &&
    (!transferRulesSetting.user_id || transferRulesSetting.user_id === sessionUserId)
    ? transferRulesSetting.setting_value || ''
    : '';
  const categorySuggestionSetting = settings.find(
    (setting) => setting.setting_key === SMS_CATEGORY_SUGGESTIONS_SETTING_KEY,
  );
  const categorySuggestionSelectionValue = categorySuggestionSetting &&
    (!categorySuggestionSetting.user_id || categorySuggestionSetting.user_id === sessionUserId)
    ? categorySuggestionSetting.setting_value || ''
    : '';
  const categorySuggestions = useMemo(
    () => buildSmsCategorySuggestions(categories, allTransactions),
    [categories, allTransactions],
  );
  const selectedCategorySuggestions = useMemo(() => {
    const byId = new Map(categorySuggestions.map((category) => [category.categoryId, category]));
    return parseSmsCategorySuggestionIds(categorySuggestionSelectionValue)
      .map((categoryId) => byId.get(categoryId))
      .filter(Boolean);
  }, [categorySuggestionSelectionValue, categorySuggestions]);

  useEffect(() => {
    if (!isAndroidNativeApp()) return undefined;

    let disposed = false;
    let shortcutListener;
    let reconciliationListener;
    let merchantRuleListener;
    let transferRuleListener;
    let savedTransactionsListener;
    let authSessionListener;
    let signedOutInProcess = false;
    const openQuickEntry = () => navigate(`/quick-entry?open=${Date.now()}`);
    const openReconciliation = () => navigate(`/reconciliation?open=${Date.now()}`);
    const openMerchantRule = (request) => navigate('/settings', {
      state: {
        smsMerchantRule: {
          smsId: request?.smsId || '',
          merchant: request?.merchant || '',
          provider: request?.provider || 'Any',
          smsText: request?.smsText || '',
          requestId: Date.now(),
        },
      },
    });
    const openTransferRule = (request) => navigate('/settings', {
      state: {
        smsTransferRule: {
          smsId: request?.smsId || '',
          provider: request?.provider || 'CBE',
          merchant: request?.merchant || '',
          smsText: request?.smsText || '',
          requestId: Date.now(),
        },
      },
    });
    const loadDeviceState = async () => {
      try {
        const [latestBalances, state] = await Promise.all([
          getLatestBankBalances(),
          getDeviceReconciliationState(),
        ]);
        if (!disposed) {
          dispatch(setDeviceReconciliationState({
            latestBalances,
            lastCheck: state?.lastCheck || null,
          }));
        }
      } catch {
        // Local Android balance state is optional until SMS setup is complete.
      }
    };
    const cacheCompletedTransactions = async (transactions) => {
      const rows = Array.isArray(transactions)
        ? transactions.filter((row) => row?.transaction_id)
        : [];
      if (rows.length === 0 || disposed) return;
      dispatch(upsertNativeSmsTransactions(rows));
      try {
        await persistor.flush();
        await acknowledgeCompletedSmsTransactions(rows.map((row) => row.transaction_id));
      } catch {
        // Keep the encrypted native receipt so the next launch can retry it.
      }
    };
    const loadCompletedTransactions = async () => {
      try {
        await cacheCompletedTransactions(await getCompletedSmsTransactions());
      } catch {
        // Any cached rows will be reconciled by the normal foreground sync.
      }
    };
    const installListenersAndReadLaunchAction = async () => {
      try {
        shortcutListener = await FinanceSms.addListener('quickEntryRequested', openQuickEntry);
        if (disposed) {
          shortcutListener.remove();
          return;
        }
        reconciliationListener = await FinanceSms.addListener('openReconciliationRequested', openReconciliation);
        if (disposed) {
          reconciliationListener.remove();
          return;
        }
        merchantRuleListener = await FinanceSms.addListener('addMerchantRuleRequested', openMerchantRule);
        if (disposed) {
          merchantRuleListener.remove();
          return;
        }
        transferRuleListener = await FinanceSms.addListener('addTransferRuleRequested', openTransferRule);
        if (disposed) {
          transferRuleListener.remove();
          return;
        }
        savedTransactionsListener = await FinanceSms.addListener(
          'smsTransactionsSaved',
          (event) => cacheCompletedTransactions(event?.transactions),
        );
        if (disposed) {
          savedTransactionsListener.remove();
          return;
        }
        authSessionListener = await FinanceSms.addListener(
          'smsAuthSessionRefreshed',
          (event) => resumeAuthSession(event?.session),
        );
        if (disposed) {
          authSessionListener.remove();
          return;
        }
        const launch = await FinanceSms.getLaunchAction();
        if (disposed) return;
        if (launch?.action === 'com.nathan.personalfinance.action.QUICK_ENTRY') openQuickEntry();
        if (launch?.action === 'com.nathan.personalfinance.action.OPEN_RECONCILIATION') openReconciliation();
        if (launch?.action === ADD_MERCHANT_RULE_ACTION) openMerchantRule(launch);
        if (launch?.action === ADD_TRANSFER_RULE_ACTION) openTransferRule(launch);
        onLaunchResolved?.();
        await loadCompletedTransactions();
      } catch {
        // Native app shortcuts are unavailable in the browser build.
        if (!disposed) onLaunchResolved?.();
      }
    };
    const syncSession = async (session, event = '') => {
      if (disposed) return;
      if (!session?.access_token) {
        if (event === 'SIGNED_OUT') {
          try {
            await FinanceSms.clearSessionContext();
            await setNativeMerchantCategoryRules([]);
            await setNativeTransferRules([]);
            window.localStorage.removeItem(NATIVE_SESSION_SYNC_KEY);
          } catch {
            // Session teardown should continue if the optional local cleanup fails.
          }
        }
        return;
      }
      try {
        const result = await FinanceSms.setSessionContext({
          supabaseUrl,
          anonKey: supabaseAnonKey,
          accessToken: session.access_token,
          refreshToken: session.refresh_token || '',
          expiresAt: session.expires_at || 0,
        });
        if (result?.updatedAt) {
          window.localStorage.setItem(NATIVE_SESSION_SYNC_KEY, String(result.updatedAt));
        }
      } catch {
        console.warn('Could not sync native SMS session');
      }
    };
    const resumeAuthSession = async (nativeSession = null) => {
      if (signedOutInProcess) return;
      try {
        const session = await reconcileNativeWorkerSession(nativeSession);
        await syncSession(session);
      } catch {
        // Keep the persisted session available when the native refresh check fails.
      }
    };
    const handleAuthVisibility = () => {
      if (!signedOutInProcess && document.visibilityState === 'visible') resumeAuthSession();
    };

    installListenersAndReadLaunchAction();
    resumeAuthSession();
    resurfacePendingSmsNotifications().catch(() => {});
    loadDeviceState();
    const pollDeviceState = () => {
      if (document.visibilityState === 'visible') loadDeviceState();
    };
    const devicePoll = window.setInterval(pollDeviceState, 60000);
    const authRefreshPoll = window.setInterval(() => {
      if (document.visibilityState === 'visible') resumeAuthSession();
    }, 30000);
    window.addEventListener('focus', pollDeviceState);
    document.addEventListener('visibilitychange', pollDeviceState);
    document.addEventListener('visibilitychange', handleAuthVisibility);
    window.addEventListener('pageshow', resumeAuthSession);
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') signedOutInProcess = true;
      else if (session) signedOutInProcess = false;
      setTimeout(() => syncSession(session, event), 0);
    });

    return () => {
      disposed = true;
      shortcutListener?.remove();
      reconciliationListener?.remove();
      merchantRuleListener?.remove();
      transferRuleListener?.remove();
      savedTransactionsListener?.remove();
      authSessionListener?.remove();
      window.clearInterval(devicePoll);
      window.clearInterval(authRefreshPoll);
      window.removeEventListener('focus', pollDeviceState);
      document.removeEventListener('visibilitychange', pollDeviceState);
      document.removeEventListener('visibilitychange', handleAuthVisibility);
      window.removeEventListener('pageshow', resumeAuthSession);
      data.subscription.unsubscribe();
    };
  }, [dispatch, navigate, onLaunchResolved]);

  useEffect(() => {
    if (!isAndroidNativeApp() || !settingsInitialized || !sessionUserId) return;
    setNativeMerchantCategoryRules(parseSmsMerchantRules(merchantRulesValue)).catch(() => {
      console.warn('Could not sync SMS merchant rules to this phone');
    });
  }, [merchantRulesValue, sessionUserId, settingsInitialized]);

  useEffect(() => {
    if (!isAndroidNativeApp() || !settingsInitialized || !sessionUserId) return;
    setNativeTransferRules(parseSmsTransferRules(transferRulesValue)).catch(() => {
      console.warn('Could not sync SMS transfer rules to this phone');
    });
  }, [sessionUserId, settingsInitialized, transferRulesValue]);

  useEffect(() => {
    if (!isAndroidNativeApp() || !categoriesInitialized || !transactionsInitialized || !sessionUserId) return;
    const customSelection = selectedCategorySuggestions.length > 0;
    setNativeSmsCategorySuggestions(
      customSelection ? selectedCategorySuggestions : categorySuggestions,
      customSelection,
    ).catch(() => {
      console.warn('Could not sync SMS category suggestions to this phone');
    });
  }, [categoriesInitialized, categorySuggestions, selectedCategorySuggestions, sessionUserId, transactionsInitialized]);

  return null;
}
