package com.nathan.personalfinance.sms;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebView;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;
import org.json.JSONArray;

@CapacitorPlugin(
    name = "FinanceSms",
    permissions = {
        @Permission(alias = "sms", strings = { Manifest.permission.RECEIVE_SMS }),
        @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS })
    }
)
public class FinanceSmsPlugin extends Plugin {
    public static final String ACTION_QUICK_ENTRY = "com.nathan.personalfinance.action.QUICK_ENTRY";
    public static final String ACTION_OPEN_RECONCILIATION = FinanceSmsNotifications.ACTION_OPEN_RECONCILIATION;
    private BroadcastReceiver completedTransactionsReceiver;

    @Override
    public void load() {
        super.load();
        completedTransactionsReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null || !CompletedSmsTransactionsStore.ACTION_SAVED.equals(intent.getAction())) return;
                try {
                    String rowJson = intent.getStringExtra(CompletedSmsTransactionsStore.EXTRA_ROWS);
                    JSONArray transactions = new JSONArray(rowJson == null ? "[]" : rowJson);
                    JSObject event = new JSObject();
                    event.put("transactions", transactions);
                    notifyListeners("smsTransactionsSaved", event, true);
                } catch (Exception ignored) {
                    // The durable store remains available for the next app launch.
                }
            }
        };
        ContextCompat.registerReceiver(
            getContext(),
            completedTransactionsReceiver,
            new IntentFilter(CompletedSmsTransactionsStore.ACTION_SAVED),
            ContextCompat.RECEIVER_NOT_EXPORTED
        );
    }

    @Override
    protected void handleOnDestroy() {
        if (completedTransactionsReceiver != null) {
            try {
                getContext().unregisterReceiver(completedTransactionsReceiver);
            } catch (Exception ignored) {}
            completedTransactionsReceiver = null;
        }
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent != null && ACTION_QUICK_ENTRY.equals(intent.getAction())) {
            notifyListeners("quickEntryRequested", new JSObject(), true);
        } else if (intent != null && ACTION_OPEN_RECONCILIATION.equals(intent.getAction())) {
            notifyListeners("openReconciliationRequested", new JSObject(), true);
        }
    }

    @PluginMethod
    public void getLaunchAction(PluginCall call) {
        String action = getActivity() == null || getActivity().getIntent() == null
            ? "" : getActivity().getIntent().getAction();
        if (getActivity() != null && getActivity().getIntent() != null) {
            getActivity().getIntent().setAction(null);
        }
        JSObject result = new JSObject();
        result.put("action", action == null ? "" : action);
        call.resolve(result);
    }

    @PluginMethod
    public void showKeyboard(PluginCall call) {
        if (getActivity() == null) {
            call.resolve();
            return;
        }
        getActivity().runOnUiThread(() -> {
            WebView webView = getBridge() == null ? null : getBridge().getWebView();
            if (webView != null) {
                webView.requestFocus();
                getActivity().getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
                InputMethodManager inputMethodManager = (InputMethodManager)
                    getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
                if (inputMethodManager != null) {
                    inputMethodManager.showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT);
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void getPermissionStatus(PluginCall call) {
        call.resolve(permissionResult());
    }

    @PluginMethod
    public void getLatestBalances(PluginCall call) {
        JSObject result = new JSObject();
        JSONArray snapshots = BalanceSnapshotStore.all(getContext());
        result.put("snapshots", snapshots);
        call.resolve(result);
    }

    @PluginMethod
    public void getReconciliationState(PluginCall call) {
        JSObject result = new JSObject();
        result.put("state", BalanceSnapshotStore.reconciliationState(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void getCompletedSmsTransactions(PluginCall call) {
        JSObject result = new JSObject();
        result.put("transactions", CompletedSmsTransactionsStore.all(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void acknowledgeCompletedSmsTransactions(PluginCall call) {
        CompletedSmsTransactionsStore.acknowledge(
            getContext(),
            call.getArray("transactionIds")
        );
        call.resolve();
    }

    @PluginMethod
    public void saveReconciliationCheck(PluginCall call) {
        JSONObject lastCheck = call.getObject("lastCheck");
        if (lastCheck == null) {
            call.reject("A reconciliation check is required");
            return;
        }
        JSObject result = new JSObject();
        JSONObject savedState = BalanceSnapshotStore.saveReconciliationCheck(getContext(), lastCheck);
        if (!lastCheck.optBoolean("hasDiscrepancy", false)) {
            FinanceSmsNotifications.cancelReconciliationReminder(getContext());
        }
        result.put("state", savedState);
        call.resolve(result);
    }

    @PluginMethod
    public void resurfacePending(PluginCall call) {
        postPendingNotifications();
        call.resolve();
    }

    private void postPendingNotifications() {
        ReconciliationReminderScheduler.scheduleNext(getContext());
        for (JSONObject item : SmsQueueStore.all(getContext())) {
            if (item.optDouble("amount", 0) > 0 &&
                (item.optString("reply").trim().isEmpty() || "failed".equals(item.optString("status")))) {
                FinanceSmsNotifications.showPending(
                    getContext(), item, item.optString("notificationError", null)
                );
            }
        }
    }

    @PluginMethod
    public void requestPermissions(PluginCall call) {
        String[] aliases = Build.VERSION.SDK_INT >= 33
            ? new String[] { "sms", "notifications" }
            : new String[] { "sms" };
        requestPermissionForAliases(aliases, call, "permissionResultCallback");
    }

    @PermissionCallback
    private void permissionResultCallback(PluginCall call) {
        JSObject result = permissionResult();
        if (result.optBoolean("sms") && result.optBoolean("notifications")) {
            postPendingNotifications();
            SmsWorkScheduler.enqueueAll(getContext());
        }
        if (call != null) call.resolve(result);
    }

    @PluginMethod
    public void setSessionContext(PluginCall call) {
        String supabaseUrl = call.getString("supabaseUrl", "");
        String anonKey = call.getString("anonKey", "");
        String accessToken = call.getString("accessToken", "");
        String refreshToken = call.getString("refreshToken", "");
        if (supabaseUrl.isEmpty() || anonKey.isEmpty() || accessToken.isEmpty()) {
            call.reject("A signed-in Supabase session is required");
            return;
        }
        try {
            JSONObject context = new JSONObject();
            context.put("supabaseUrl", supabaseUrl.replaceAll("/+$", ""));
            context.put("anonKey", anonKey);
            context.put("accessToken", accessToken);
            context.put("refreshToken", refreshToken);
            String nextSession = context.toString();
            String previousSession = SecureStore.get(getContext(), SmsQueueStore.SESSION_KEY, "");
            SecureStore.put(getContext(), SmsQueueStore.SESSION_KEY, nextSession);
            if (!nextSession.equals(previousSession)) SmsWorkScheduler.enqueueAll(getContext());
            call.resolve();
        } catch (Exception error) {
            call.reject("Could not store the SMS sync session");
        }
    }

    @PluginMethod
    public void clearSessionContext(PluginCall call) {
        SecureStore.remove(getContext(), SmsQueueStore.SESSION_KEY);
        call.resolve();
    }

    private JSObject permissionResult() {
        JSObject result = new JSObject();
        result.put("sms", getPermissionState("sms") == PermissionState.GRANTED);
        result.put("notifications", Build.VERSION.SDK_INT < 33 ||
            getPermissionState("notifications") == PermissionState.GRANTED);
        return result;
    }
}
