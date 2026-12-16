package com.nathan.personalfinance.sms;

import android.content.Context;
import android.content.Intent;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.LinkedHashMap;
import java.util.Map;

/** Persists committed SMS transactions until the web app has cached them. */
final class CompletedSmsTransactionsStore {
    static final String ACTION_SAVED = "com.nathan.personalfinance.sms.TRANSACTIONS_SAVED";
    static final String EXTRA_ROWS = "transaction_rows";
    private static final String KEY = "completed_sms_transactions";
    private static final int MAX_ROWS = 500;
    private static final Object LOCK = new Object();

    private CompletedSmsTransactionsStore() {}

    static void add(Context context, JSONArray rows) {
        if (rows == null || rows.length() == 0) return;
        synchronized (LOCK) {
            JSONArray existing = read(context);
            Map<String, JSONObject> byId = new LinkedHashMap<>();
            for (int i = 0; i < existing.length(); i++) {
                JSONObject row = existing.optJSONObject(i);
                if (row != null && !row.optString("transaction_id").isEmpty()) {
                    byId.put(row.optString("transaction_id"), row);
                }
            }

            JSONArray changed = new JSONArray();
            for (int i = 0; i < rows.length(); i++) {
                JSONObject row = rows.optJSONObject(i);
                if (row == null || row.optString("transaction_id").isEmpty()) continue;
                byId.put(row.optString("transaction_id"), row);
                changed.put(row);
            }

            while (byId.size() > MAX_ROWS) {
                String oldestId = byId.keySet().iterator().next();
                byId.remove(oldestId);
            }
            SecureStore.put(context, KEY, new JSONArray(byId.values()).toString());

            Intent update = new Intent(ACTION_SAVED)
                .setPackage(context.getPackageName())
                .putExtra(EXTRA_ROWS, changed.toString());
            context.sendBroadcast(update);
        }
    }

    static JSONArray all(Context context) {
        synchronized (LOCK) {
            return read(context);
        }
    }

    static void acknowledge(Context context, JSONArray ids) {
        if (ids == null || ids.length() == 0) return;
        synchronized (LOCK) {
            Map<String, Boolean> acknowledged = new LinkedHashMap<>();
            for (int i = 0; i < ids.length(); i++) {
                String id = ids.optString(i);
                if (!id.isEmpty()) acknowledged.put(id, true);
            }
            JSONArray existing = read(context);
            JSONArray remaining = new JSONArray();
            for (int i = 0; i < existing.length(); i++) {
                JSONObject row = existing.optJSONObject(i);
                if (row != null && !acknowledged.containsKey(row.optString("transaction_id"))) {
                    remaining.put(row);
                }
            }
            SecureStore.put(context, KEY, remaining.toString());
        }
    }

    private static JSONArray read(Context context) {
        try {
            return new JSONArray(SecureStore.get(context, KEY, "[]"));
        } catch (Exception ignored) {
            return new JSONArray();
        }
    }
}
