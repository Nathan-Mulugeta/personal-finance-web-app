package com.nathan.personalfinance.sms;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;

final class SmsQueueStore {
    static final String QUEUE_KEY = "pending_sms_queue";
    static final String SESSION_KEY = "supabase_session";
    private static final Object LOCK = new Object();

    private SmsQueueStore() {}

    static boolean add(Context context, JSONObject item) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            String id = item.optString("id");
            for (int i = 0; i < queue.length(); i++) {
                JSONObject current = queue.optJSONObject(i);
                if (current != null && id.equals(current.optString("id"))) return false;
            }
            queue.put(item);
            SecureStore.put(context, QUEUE_KEY, queue.toString());
            return true;
        }
    }

    static JSONObject get(Context context, String id) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item != null && id.equals(item.optString("id"))) return item;
            }
            return null;
        }
    }

    static void updateReply(Context context, String id, String reply) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item != null && id.equals(item.optString("id"))) {
                    try {
                        item.put("reply", reply);
                        item.put("status", "queued");
                        item.remove("notificationError");
                        SecureStore.put(context, QUEUE_KEY, queue.toString());
                    } catch (Exception ignored) {}
                    return;
                }
            }
        }
    }

    static void remove(Context context, String id) {
        synchronized (LOCK) {
            JSONArray current = read(context);
            JSONArray kept = new JSONArray();
            for (int i = 0; i < current.length(); i++) {
                JSONObject item = current.optJSONObject(i);
                if (item != null && !id.equals(item.optString("id"))) kept.put(item);
            }
            SecureStore.put(context, QUEUE_KEY, kept.toString());
        }
    }

    static List<String> workIds(Context context) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            List<String> ids = new ArrayList<>();
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item != null && (!item.optString("reply").trim().isEmpty()
                    || (item.optDouble("feeAmount", 0) > 0 && !item.optBoolean("feeLogged", false)))) {
                    ids.add(item.optString("id"));
                }
            }
            return ids;
        }
    }

    static List<JSONObject> all(Context context) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            List<JSONObject> items = new ArrayList<>();
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item != null) items.add(item);
            }
            return items;
        }
    }

    static void markFeeLogged(Context context, String id) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item != null && id.equals(item.optString("id"))) {
                    try {
                        item.put("feeLogged", true);
                        SecureStore.put(context, QUEUE_KEY, queue.toString());
                    } catch (Exception ignored) {}
                    return;
                }
            }
        }
    }

    static void markFailure(Context context, String id, String message) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item != null && id.equals(item.optString("id"))) {
                    try {
                        item.put("status", "failed");
                        item.put("notificationError", message);
                        SecureStore.put(context, QUEUE_KEY, queue.toString());
                    } catch (Exception ignored) {}
                    return;
                }
            }
        }
    }

    private static JSONArray read(Context context) {
        try {
            return new JSONArray(SecureStore.get(context, QUEUE_KEY, "[]"));
        } catch (Exception ignored) {
            return new JSONArray();
        }
    }
}
