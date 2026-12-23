package com.nathan.personalfinance.sms;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;

final class SmsQueueStore {
    static final String QUEUE_KEY = "pending_sms_queue";
    static final String SESSION_KEY = "supabase_session";
    private static final String NOTIFICATION_DISMISSED_KEY = "notificationDismissed";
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
                        item.put("merchantResolutionPending", false);
                        item.remove("autoCategoryId");
                        item.remove("autoTransferToAccountId");
                        item.remove(NOTIFICATION_DISMISSED_KEY);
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

    static void markNotificationDismissed(Context context, String id) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item != null && id.equals(item.optString("id"))) {
                    try {
                        item.put(NOTIFICATION_DISMISSED_KEY, true);
                        SecureStore.put(context, QUEUE_KEY, queue.toString());
                    } catch (Exception ignored) {}
                    return;
                }
            }
        }
    }

    static boolean setAutomaticCategory(Context context, String id, String categoryId, String merchant) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item == null || !id.equals(item.optString("id"))) continue;
                String kind = item.optString("transactionKind");
                if (!("purchase".equals(kind) || "unknown".equals(kind)
                    || "cash_withdrawal".equals(kind) || "transfer".equals(kind))
                    || item.optBoolean("internalTransferCandidate", false)
                    || item.optDouble("amount", 0) <= 0) {
                    return false;
                }
                try {
                    item.put("autoCategoryId", categoryId);
                    item.put("transactionKind", "purchase");
                    item.put("reply", "");
                    item.put("status", "queued");
                    item.put("merchantResolutionPending", false);
                    item.remove("autoTransferToAccountId");
                    if (merchant != null && !merchant.trim().isEmpty()) {
                        item.put("merchant", merchant.trim());
                        item.put("description", merchant.trim());
                    }
                    item.remove("notificationError");
                    item.remove(NOTIFICATION_DISMISSED_KEY);
                    SecureStore.put(context, QUEUE_KEY, queue.toString());
                    return true;
                } catch (Exception ignored) {
                    return false;
                }
            }
            return false;
        }
    }

    static boolean setAutomaticTransferDestination(
        Context context,
        String id,
        String destinationAccountId,
        String matchText
    ) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item == null || !id.equals(item.optString("id"))) continue;
                if (!SmsTransferRuleStore.isTransferCandidate(item) || item.optDouble("amount", 0) <= 0) {
                    return false;
                }
                try {
                    item.put("autoTransferToAccountId", destinationAccountId);
                    item.put("reply", "");
                    item.put("status", "queued");
                    item.put("merchantResolutionPending", false);
                    item.remove("autoCategoryId");
                    if (matchText != null && !matchText.trim().isEmpty()) {
                        item.put("transferRuleMatchText", matchText.trim());
                    }
                    item.remove("notificationError");
                    item.remove(NOTIFICATION_DISMISSED_KEY);
                    SecureStore.put(context, QUEUE_KEY, queue.toString());
                    return true;
                } catch (Exception ignored) {
                    return false;
                }
            }
            return false;
        }
    }

    static void completeMerchantResolution(Context context, String id, String merchant, boolean internalTransfer) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item == null || !id.equals(item.optString("id"))) continue;
                try {
                    item.put("merchantResolutionPending", false);
                    if (internalTransfer) {
                        item.put("transactionKind", "transfer");
                        item.put("internalTransferCandidate", true);
                    }
                    if (merchant != null && !merchant.trim().isEmpty()) {
                        item.put("merchant", merchant.trim());
                        item.put("description", merchant.trim());
                        item.put("cbeReason", merchant.trim());
                    }
                    SecureStore.put(context, QUEUE_KEY, queue.toString());
                } catch (Exception ignored) {}
                return;
            }
        }
    }

    static List<String> markPendingNotificationsDismissed(Context context) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            List<String> dismissedIds = new ArrayList<>();
            boolean changed = false;
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item == null || !isPendingNotification(item)) continue;
                try {
                    item.put(NOTIFICATION_DISMISSED_KEY, true);
                    dismissedIds.add(item.optString("id"));
                    changed = true;
                } catch (Exception ignored) {}
            }
            if (changed) SecureStore.put(context, QUEUE_KEY, queue.toString());
            return dismissedIds;
        }
    }

    static List<String> workIds(Context context) {
        synchronized (LOCK) {
            JSONArray queue = read(context);
            List<String> ids = new ArrayList<>();
            for (int i = 0; i < queue.length(); i++) {
                JSONObject item = queue.optJSONObject(i);
                if (item != null && (!item.optString("reply").trim().isEmpty()
                    || !item.optString("autoCategoryId").trim().isEmpty()
                    || !item.optString("autoTransferToAccountId").trim().isEmpty()
                    || item.optBoolean("merchantResolutionPending", false)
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
                        item.put("merchantResolutionPending", false);
                        if (!item.optString("reply").trim().isEmpty()) {
                            item.remove(NOTIFICATION_DISMISSED_KEY);
                        }
                        SecureStore.put(context, QUEUE_KEY, queue.toString());
                    } catch (Exception ignored) {}
                    return;
                }
            }
        }
    }

    static boolean isPendingNotification(JSONObject item) {
        if (item == null || item.optDouble("amount", 0) <= 0) return false;
        if (item.optBoolean("merchantResolutionPending", false)
            && !"failed".equals(item.optString("status"))) return false;
        return "failed".equals(item.optString("status")) ||
            (item.optString("reply").trim().isEmpty()
                && item.optString("autoCategoryId").trim().isEmpty()
                && item.optString("autoTransferToAccountId").trim().isEmpty());
    }

    private static JSONArray read(Context context) {
        try {
            return new JSONArray(SecureStore.get(context, QUEUE_KEY, "[]"));
        } catch (Exception ignored) {
            return new JSONArray();
        }
    }
}
