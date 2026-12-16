import { useEffect } from 'react';
import { useDispatch } from 'react-redux';
import { useNavigate } from 'react-router-dom';
import {
  FinanceSms,
  acknowledgeCompletedSmsTransactions,
  getCompletedSmsTransactions,
  getDeviceReconciliationState,
  getLatestBankBalances,
  isAndroidNativeApp,
  resurfacePendingSmsNotifications,
} from '../../lib/native/financeSms';
import { getCurrentSession, supabase, supabaseAnonKey, supabaseUrl } from '../../lib/supabase';
import { setDeviceReconciliationState } from '../../store/slices/reconciliationSlice';
import { upsertNativeSmsTransactions } from '../../store/slices/transactionsSlice';
import { persistor } from '../../store';

/** Keep the Android background worker's encrypted session current. */
export default function SmsSessionBridge() {
  const navigate = useNavigate();
  const dispatch = useDispatch();

  useEffect(() => {
    if (!isAndroidNativeApp()) return undefined;

    let disposed = false;
    let shortcutListener;
    let reconciliationListener;
    let savedTransactionsListener;
    const openQuickEntry = () => navigate(`/quick-entry?open=${Date.now()}`);
    const openReconciliation = () => navigate(`/reconciliation?open=${Date.now()}`);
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
        savedTransactionsListener = await FinanceSms.addListener(
          'smsTransactionsSaved',
          (event) => cacheCompletedTransactions(event?.transactions),
        );
        if (disposed) {
          savedTransactionsListener.remove();
          return;
        }
        await loadCompletedTransactions();
        const launch = await FinanceSms.getLaunchAction();
        if (disposed) return;
        if (launch?.action === 'com.nathan.personalfinance.action.QUICK_ENTRY') openQuickEntry();
        if (launch?.action === 'com.nathan.personalfinance.action.OPEN_RECONCILIATION') openReconciliation();
      } catch {
        // Native app shortcuts are unavailable in the browser build.
      }
    };
    installListenersAndReadLaunchAction();
    resurfacePendingSmsNotifications().catch(() => {});
    loadDeviceState();
    const pollDeviceState = () => {
      if (document.visibilityState === 'visible') loadDeviceState();
    };
    const devicePoll = window.setInterval(pollDeviceState, 60000);
    window.addEventListener('focus', pollDeviceState);
    document.addEventListener('visibilitychange', pollDeviceState);
    const syncSession = async (session) => {
      if (disposed) return;
      try {
        if (!session?.access_token) {
          await FinanceSms.clearSessionContext();
          return;
        }
        await FinanceSms.setSessionContext({
          supabaseUrl,
          anonKey: supabaseAnonKey,
          accessToken: session.access_token,
          refreshToken: session.refresh_token || '',
        });
      } catch {
        console.warn('Could not sync native SMS session');
      }
    };

    getCurrentSession().then(syncSession).catch(() => {});
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setTimeout(() => syncSession(session), 0);
    });

    return () => {
      disposed = true;
      shortcutListener?.remove();
      reconciliationListener?.remove();
      savedTransactionsListener?.remove();
      window.clearInterval(devicePoll);
      window.removeEventListener('focus', pollDeviceState);
      document.removeEventListener('visibilitychange', pollDeviceState);
      data.subscription.unsubscribe();
    };
  }, [dispatch, navigate]);

  return null;
}
