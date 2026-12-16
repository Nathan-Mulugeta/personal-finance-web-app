package com.nathan.personalfinance.sms;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

/** Stores only the latest reported bank balances, encrypted with the SMS queue. */
final class BalanceSnapshotStore {
    private static final String KEY = "latest_bank_balance_snapshots";
    private static final String RECONCILIATION_KEY = "reconciliation_state";
    private static final Object LOCK = new Object();

    private BalanceSnapshotStore() {}

    static void save(Context context, String provider, double balance, long receivedAt, String sender) {
        if (!"CBE".equals(provider) && !"Telebirr".equals(provider)) return;
        synchronized (LOCK) {
            JSONObject snapshots = read(context);
            JSONObject previous = snapshots.optJSONObject(provider);
            if (previous != null && previous.optLong("receivedAt", 0) > receivedAt) return;
            try {
                JSONObject snapshot = new JSONObject();
                snapshot.put("provider", provider);
                snapshot.put("balance", balance);
                snapshot.put("receivedAt", receivedAt);
                snapshot.put("sender", sender == null ? "" : sender);
                snapshots.put(provider, snapshot);
                SecureStore.put(context, KEY, snapshots.toString());
            } catch (Exception ignored) {
                // A bad SMS must not block transaction notifications.
            }
        }
    }

    static JSONArray all(Context context) {
        synchronized (LOCK) {
            JSONObject snapshots = read(context);
            JSONArray result = new JSONArray();
            for (String provider : new String[] { "CBE", "Telebirr" }) {
                JSONObject snapshot = snapshots.optJSONObject(provider);
                if (snapshot != null) result.put(snapshot);
            }
            return result;
        }
    }

    static JSONObject reconciliationState(Context context) {
        synchronized (LOCK) {
            try {
                JSONObject value = new JSONObject(SecureStore.get(context, RECONCILIATION_KEY, "{}"));
                if (!value.has("lastCheck")) value.put("lastCheck", JSONObject.NULL);
                if (!value.has("lastNotifiedDay")) value.put("lastNotifiedDay", "");
                return value;
            } catch (Exception ignored) {
                JSONObject value = new JSONObject();
                try {
                    value.put("lastCheck", JSONObject.NULL);
                    value.put("lastNotifiedDay", "");
                } catch (Exception ignoredAgain) {}
                return value;
            }
        }
    }

    static JSONObject saveReconciliationCheck(Context context, JSONObject lastCheck) {
        synchronized (LOCK) {
            JSONObject state = reconciliationState(context);
            try {
                state.put("lastCheck", lastCheck == null ? JSONObject.NULL : lastCheck);
                SecureStore.put(context, RECONCILIATION_KEY, state.toString());
            } catch (Exception ignored) {}
            return state;
        }
    }

    static void markReminderSent(Context context, String localDay) {
        synchronized (LOCK) {
            JSONObject state = reconciliationState(context);
            try {
                state.put("lastNotifiedDay", localDay == null ? "" : localDay);
                SecureStore.put(context, RECONCILIATION_KEY, state.toString());
            } catch (Exception ignored) {}
        }
    }

    private static JSONObject read(Context context) {
        try {
            return new JSONObject(SecureStore.get(context, KEY, "{}"));
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }
}
