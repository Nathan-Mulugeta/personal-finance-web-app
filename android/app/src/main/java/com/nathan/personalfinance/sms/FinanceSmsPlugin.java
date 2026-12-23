package com.nathan.personalfinance.sms;

import android.Manifest;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;
import android.util.Base64;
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

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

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
    public static final String ACTION_ADD_MERCHANT_RULE = "com.nathan.personalfinance.action.ADD_MERCHANT_RULE";
    public static final String ACTION_ADD_TRANSFER_RULE = "com.nathan.personalfinance.action.ADD_TRANSFER_RULE";
    public static final String ACTION_AUTH_SESSION_REFRESHED = "com.nathan.personalfinance.sms.AUTH_SESSION_REFRESHED";
    public static final String EXTRA_AUTH_SESSION = "auth_session";
    public static final Object SESSION_LOCK = new Object();
    private BroadcastReceiver completedTransactionsReceiver;
    private BroadcastReceiver authSessionReceiver;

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
        authSessionReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null || !ACTION_AUTH_SESSION_REFRESHED.equals(intent.getAction())) return;
                try {
                    String sessionJson = intent.getStringExtra(EXTRA_AUTH_SESSION);
                    if (sessionJson == null || sessionJson.isEmpty()) return;
                    JSObject event = new JSObject();
                    event.put("session", new JSObject(sessionJson));
                    notifyListeners("smsAuthSessionRefreshed", event, true);
                } catch (Exception ignored) {
                    // The encrypted session remains available when the app resumes.
                }
            }
        };
        ContextCompat.registerReceiver(
            getContext(),
            authSessionReceiver,
            new IntentFilter(ACTION_AUTH_SESSION_REFRESHED),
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
        if (authSessionReceiver != null) {
            try {
                getContext().unregisterReceiver(authSessionReceiver);
            } catch (Exception ignored) {}
            authSessionReceiver = null;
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
        } else if (intent != null && ACTION_ADD_MERCHANT_RULE.equals(intent.getAction())) {
            notifyListeners("addMerchantRuleRequested", merchantRuleLaunchPayload(intent), true);
            intent.setAction(null);
        } else if (intent != null && ACTION_ADD_TRANSFER_RULE.equals(intent.getAction())) {
            notifyListeners("addTransferRuleRequested", merchantRuleLaunchPayload(intent), true);
            intent.setAction(null);
        }
    }

    @PluginMethod
    public void getLaunchAction(PluginCall call) {
        Intent intent = getActivity() == null ? null : getActivity().getIntent();
        String action = intent == null ? "" : intent.getAction();
        JSObject result = new JSObject();
        result.put("action", action == null ? "" : action);
        if ((ACTION_ADD_MERCHANT_RULE.equals(action) || ACTION_ADD_TRANSFER_RULE.equals(action)) && intent != null) {
            result.put("smsId", intent.getStringExtra(FinanceSmsNotifications.EXTRA_SMS_ID));
            result.put("merchant", intent.getStringExtra(FinanceSmsNotifications.EXTRA_MERCHANT));
            result.put("provider", intent.getStringExtra(FinanceSmsNotifications.EXTRA_PROVIDER));
            result.put("smsText", intent.getStringExtra(FinanceSmsNotifications.EXTRA_SMS_TEXT));
        }
        if (intent != null) intent.setAction(null);
        call.resolve(result);
    }

    private JSObject merchantRuleLaunchPayload(Intent intent) {
        JSObject payload = new JSObject();
        payload.put("smsId", intent.getStringExtra(FinanceSmsNotifications.EXTRA_SMS_ID));
        payload.put("merchant", intent.getStringExtra(FinanceSmsNotifications.EXTRA_MERCHANT));
        payload.put("provider", intent.getStringExtra(FinanceSmsNotifications.EXTRA_PROVIDER));
        payload.put("smsText", intent.getStringExtra(FinanceSmsNotifications.EXTRA_SMS_TEXT));
        return payload;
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
    public void getSessionContext(PluginCall call) {
        try {
            JSONObject session;
            synchronized (SESSION_LOCK) {
                session = new JSONObject(SecureStore.get(getContext(), SmsQueueStore.SESSION_KEY, "{}"));
            }
            JSObject result = new JSObject();
            result.put("session", new JSObject(session.toString()));
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not read the saved Finance session");
        }
    }

    @PluginMethod
    public void refreshSessionIfNeeded(PluginCall call) {
        Context appContext = getContext().getApplicationContext();
        new Thread(() -> {
            JSONObject session;
            boolean refreshedSession = false;
            try {
                synchronized (SESSION_LOCK) {
                    session = new JSONObject(SecureStore.get(appContext, SmsQueueStore.SESSION_KEY, "{}"));
                    String refreshToken = session.optString("refreshToken", "");
                    long expiresAt = session.optLong("expiresAt", tokenExpiration(session.optString("accessToken", "")));
                    long now = System.currentTimeMillis() / 1000L;
                    if (!refreshToken.isEmpty() && expiresAt <= now + 120) {
                        JSONObject refreshed = requestSessionRefresh(session, refreshToken);
                        session.put("accessToken", refreshed.getString("access_token"));
                        if (refreshed.has("refresh_token")) {
                            session.put("refreshToken", refreshed.getString("refresh_token"));
                        }
                        long nextExpiry = refreshed.optLong("expires_at", 0);
                        if (nextExpiry <= 0) nextExpiry = now + refreshed.optLong("expires_in", 3600);
                        session.put("expiresAt", nextExpiry);
                        session.put("updatedAt", System.currentTimeMillis());
                        SecureStore.put(appContext, SmsQueueStore.SESSION_KEY, session.toString());
                        refreshedSession = true;
                    }
                }
                if (refreshedSession) notifyAuthSessionRefreshed(appContext, session);
                JSObject result = new JSObject();
                result.put("session", new JSObject(session.toString()));
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Could not refresh the saved Finance session");
            }
        }, "finance-session-refresh").start();
    }

    public static void notifyAuthSessionRefreshed(Context context, JSONObject session) {
        Intent update = new Intent(ACTION_AUTH_SESSION_REFRESHED)
            .setPackage(context.getPackageName())
            .putExtra(EXTRA_AUTH_SESSION, session.toString());
        context.sendBroadcast(update);
    }

    private static JSONObject requestSessionRefresh(JSONObject session, String refreshToken) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(
            session.optString("supabaseUrl") + "/auth/v1/token?grant_type=refresh_token"
        ).openConnection();
        connection.setRequestMethod("POST");
        connection.setConnectTimeout(20000);
        connection.setReadTimeout(20000);
        connection.setRequestProperty("apikey", session.optString("anonKey"));
        connection.setRequestProperty("Authorization", "Bearer " + session.optString("anonKey"));
        connection.setRequestProperty("Content-Type", "application/json");
        connection.setRequestProperty("Accept", "application/json");
        connection.setDoOutput(true);
        try {
            byte[] request = new JSONObject().put("refresh_token", refreshToken).toString()
                .getBytes(StandardCharsets.UTF_8);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(request);
            }
            int status = connection.getResponseCode();
            InputStream stream = status >= 200 && status < 300
                ? connection.getInputStream() : connection.getErrorStream();
            StringBuilder response = new StringBuilder();
            if (stream != null) {
                try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = reader.readLine()) != null) response.append(line);
                }
            }
            if (status < 200 || status >= 300) {
                throw new IOException("Supabase session refresh failed with HTTP " + status);
            }
            return new JSONObject(response.toString());
        } finally {
            connection.disconnect();
        }
    }

    private static long tokenExpiration(String token) {
        try {
            String[] parts = token.split("\\.");
            if (parts.length < 2) return 0;
            byte[] payload = Base64.decode(parts[1], Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
            return new JSONObject(new String(payload, StandardCharsets.UTF_8)).optLong("exp", 0);
        } catch (Exception ignored) {
            return 0;
        }
    }

    private static long tokenIssuedAt(String token) {
        try {
            String[] parts = token.split("\\.");
            if (parts.length < 2) return 0;
            byte[] payload = Base64.decode(parts[1], Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
            return new JSONObject(new String(payload, StandardCharsets.UTF_8)).optLong("iat", 0);
        } catch (Exception ignored) {
            return 0;
        }
    }

    private static String tokenSubject(String token) {
        try {
            String[] parts = token.split("\\.");
            if (parts.length < 2) return "";
            byte[] payload = Base64.decode(parts[1], Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
            return new JSONObject(new String(payload, StandardCharsets.UTF_8)).optString("sub", "");
        } catch (Exception ignored) {
            return "";
        }
    }

    private static boolean isOlderSession(JSONObject incoming, JSONObject existing) {
        String incomingToken = incoming.optString("accessToken", "");
        String existingToken = existing.optString("accessToken", "");
        String incomingSubject = tokenSubject(incomingToken);
        String existingSubject = tokenSubject(existingToken);
        if (!incomingSubject.isEmpty() && !existingSubject.isEmpty() && !incomingSubject.equals(existingSubject)) return false;
        long incomingIssuedAt = tokenIssuedAt(incomingToken);
        long existingIssuedAt = tokenIssuedAt(existingToken);
        if (incomingIssuedAt != existingIssuedAt) return incomingIssuedAt < existingIssuedAt;
        long incomingExpiration = tokenExpiration(incomingToken);
        long existingExpiration = tokenExpiration(existingToken);
        return incomingExpiration > 0 && existingExpiration > incomingExpiration;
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
        if (ReconciliationReminderScheduler.hasDiscrepancy(lastCheck)) {
            ReconciliationReminderScheduler.scheduleNext(getContext());
        } else {
            ReconciliationReminderScheduler.cancel(getContext());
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

    @PluginMethod
    public void setMerchantCategoryRules(PluginCall call) {
        MerchantCategoryRuleStore.save(getContext(), call.getArray("rules"));
        call.resolve();
    }

    @PluginMethod
    public void setTransferRules(PluginCall call) {
        SmsTransferRuleStore.save(getContext(), call.getArray("rules"));
        call.resolve();
    }

    @PluginMethod
    public void setSmsCategorySuggestions(PluginCall call) {
        SmsCategorySuggestionStore.setFrequentCategories(
            getContext(), call.getArray("categories"), call.getBoolean("customSelection", false)
        );
        call.resolve();
    }

    @PluginMethod
    public void categorizePendingSms(PluginCall call) {
        String smsId = call.getString("smsId", "").trim();
        String categoryId = call.getString("categoryId", "").trim();
        String merchant = call.getString("merchant", "");
        if (smsId.isEmpty() || categoryId.isEmpty()) {
            call.reject("A transaction and expense category are required");
            return;
        }
        if (!SmsQueueStore.setAutomaticCategory(getContext(), smsId, categoryId, merchant)) {
            call.reject("This SMS is no longer available for merchant categorization");
            return;
        }
        FinanceSmsNotifications.dismissReplyForSaving(getContext(), smsId);
        SmsWorkScheduler.enqueue(getContext(), smsId);
        call.resolve();
    }

    @PluginMethod
    public void applyTransferRuleToPendingSms(PluginCall call) {
        String smsId = call.getString("smsId", "").trim();
        String destinationAccountId = call.getString("destinationAccountId", "").trim();
        String matchText = call.getString("matchText", "");
        if (smsId.isEmpty() || destinationAccountId.isEmpty()) {
            call.reject("A transaction and destination account are required");
            return;
        }
        if (!SmsQueueStore.setAutomaticTransferDestination(
            getContext(), smsId, destinationAccountId, matchText
        )) {
            call.reject("This SMS is no longer available for transfer logging");
            return;
        }
        FinanceSmsNotifications.dismissReplyForSaving(getContext(), smsId);
        SmsWorkScheduler.enqueue(getContext(), smsId);
        call.resolve();
    }

    private void postPendingNotifications() {
        JSONObject lastCheck = BalanceSnapshotStore.reconciliationState(getContext()).optJSONObject("lastCheck");
        if (ReconciliationReminderScheduler.hasDiscrepancy(lastCheck)) {
            ReconciliationReminderScheduler.scheduleNext(getContext());
        } else {
            ReconciliationReminderScheduler.cancel(getContext());
        }
        for (JSONObject item : SmsQueueStore.all(getContext())) {
            if (SmsQueueStore.isPendingNotification(item)) {
                FinanceSmsNotifications.showPending(
                    getContext(), item, item.optString("notificationError", null)
                );
            }
        }
        FinanceSmsNotifications.refreshSmsGroupSummary(getContext());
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
            String normalizedUrl = supabaseUrl.replaceAll("/+$", "");
            context.put("supabaseUrl", normalizedUrl);
            context.put("anonKey", anonKey);
            context.put("accessToken", accessToken);
            context.put("refreshToken", refreshToken);
            Object expiresValue = call.getData().opt("expiresAt");
            long expiresAt = expiresValue instanceof Number
                ? ((Number) expiresValue).longValue() : 0;
            if (expiresAt > 0) context.put("expiresAt", expiresAt);
            long updatedAt;
            synchronized (SESSION_LOCK) {
                String previousSession = SecureStore.get(getContext(), SmsQueueStore.SESSION_KEY, "");
                JSONObject previous = previousSession.isEmpty() ? new JSONObject() : new JSONObject(previousSession);
                if (!previousSession.isEmpty() && isOlderSession(context, previous)) {
                    JSObject result = new JSObject();
                    result.put("updatedAt", previous.optLong("updatedAt", 0));
                    call.resolve(result);
                    return;
                }
                boolean sameTokens = normalizedUrl.equals(previous.optString("supabaseUrl")) &&
                    anonKey.equals(previous.optString("anonKey")) &&
                    accessToken.equals(previous.optString("accessToken")) &&
                    refreshToken.equals(previous.optString("refreshToken"));
                long previousUpdatedAt = previous.optLong("updatedAt", 0);
                updatedAt = sameTokens && previousUpdatedAt > 0
                    ? previousUpdatedAt : System.currentTimeMillis();
                context.put("updatedAt", updatedAt);
                boolean expiryChanged = expiresAt != previous.optLong("expiresAt", 0);
                if (!sameTokens || previousUpdatedAt <= 0 || expiryChanged) {
                    SecureStore.put(getContext(), SmsQueueStore.SESSION_KEY, context.toString());
                    if (!sameTokens) SmsWorkScheduler.enqueueAll(getContext());
                }
            }
            JSObject result = new JSObject();
            result.put("updatedAt", updatedAt);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("Could not store the SMS sync session");
        }
    }

    @PluginMethod
    public void clearSessionContext(PluginCall call) {
        synchronized (SESSION_LOCK) {
            SecureStore.remove(getContext(), SmsQueueStore.SESSION_KEY);
        }
        MerchantCategoryRuleStore.save(getContext(), new JSONArray());
        SmsTransferRuleStore.clear(getContext());
        SmsCategorySuggestionStore.clear(getContext());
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
