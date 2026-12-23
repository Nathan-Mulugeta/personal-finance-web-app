package com.nathan.personalfinance.sms;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;

/** Cached category names and usage so notification replies can offer useful choices offline. */
final class SmsCategorySuggestionStore {
    private static final String KEY = "sms_category_suggestions";
    private static final int MAX_CHOICES = 3;
    private static final int MAX_HISTORY = 80;
    private static final Object LOCK = new Object();

    private SmsCategorySuggestionStore() {}

    static void setFrequentCategories(Context context, JSONArray categories, boolean customSelection) {
        synchronized (LOCK) {
            JSONObject state = read(context);
            JSONArray saved = new JSONArray();
            if (categories != null) {
                for (int i = 0; i < categories.length() && saved.length() < MAX_HISTORY; i++) {
                    JSONObject category = categories.optJSONObject(i);
                    if (category == null) continue;
                    String id = category.optString("categoryId").trim();
                    String name = category.optString("name").trim();
                    if (id.isEmpty() || name.isEmpty()) continue;
                    try {
                        saved.put(new JSONObject()
                            .put("categoryId", id)
                            .put("name", name)
                            .put("usageCount", Math.max(0, category.optInt("usageCount", 0)))
                            .put("lastUsed", category.optLong("lastUsed", 0)));
                    } catch (Exception ignored) {}
                }
            }
            try {
                state.put("frequentCategories", saved);
                state.put("customSelection", customSelection);
                SecureStore.put(context, KEY, state.toString());
            } catch (Exception ignored) {}
        }
    }

    static List<String> choices(Context context, JSONObject item) {
        synchronized (LOCK) {
            JSONObject state = read(context);
            List<Choice> ranked = new ArrayList<>();
            if (state.optBoolean("customSelection", false)) {
                appendInConfiguredOrder(ranked, state.optJSONArray("frequentCategories"));
                List<String> configured = new ArrayList<>();
                for (Choice choice : ranked) {
                    if (configured.size() >= MAX_CHOICES) break;
                    configured.add(choice.name);
                }
                return configured;
            }
            String merchantKey = MerchantCategoryRuleStore.normalize(item == null ? "" : item.optString("merchant"));
            JSONArray merchantHistory = state.optJSONArray("merchantHistory");
            if (!merchantKey.isEmpty() && merchantHistory != null) {
                for (int i = 0; i < merchantHistory.length(); i++) {
                    JSONObject saved = merchantHistory.optJSONObject(i);
                    if (saved != null && merchantKey.equals(saved.optString("merchantKey"))) {
                        addChoice(ranked, saved.optString("categoryId"), saved.optString("name"));
                        break;
                    }
                }
            }

            appendRanked(ranked, state.optJSONArray("frequentCategories"));
            appendRanked(ranked, state.optJSONArray("smsUsage"));
            List<String> result = new ArrayList<>();
            for (Choice choice : ranked) {
                if (result.size() >= MAX_CHOICES) break;
                result.add(choice.name);
            }
            return result;
        }
    }

    static void record(Context context, String merchant, String categoryId, String categoryName) {
        String id = categoryId == null ? "" : categoryId.trim();
        String name = categoryName == null ? "" : categoryName.trim();
        if (id.isEmpty() || name.isEmpty()) return;
        synchronized (LOCK) {
            JSONObject state = read(context);
            JSONArray usage = upsertUsage(state.optJSONArray("smsUsage"), id, name);
            try {
                state.put("smsUsage", usage);
                String merchantKey = MerchantCategoryRuleStore.normalize(merchant);
                if (!merchantKey.isEmpty()) {
                    state.put("merchantHistory", upsertMerchant(
                        state.optJSONArray("merchantHistory"), merchantKey, id, name
                    ));
                }
                SecureStore.put(context, KEY, state.toString());
            } catch (Exception ignored) {}
        }
    }

    static void clear(Context context) {
        SecureStore.remove(context, KEY);
    }

    private static JSONObject read(Context context) {
        try {
            return new JSONObject(SecureStore.get(context, KEY, "{}"));
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private static void appendRanked(List<Choice> output, JSONArray rows) {
        if (rows == null) return;
        List<JSONObject> sorted = new ArrayList<>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row != null) sorted.add(row);
        }
        Collections.sort(sorted, new Comparator<JSONObject>() {
            @Override
            public int compare(JSONObject first, JSONObject second) {
                int count = Integer.compare(second.optInt("usageCount", 0), first.optInt("usageCount", 0));
                if (count != 0) return count;
                return Long.compare(second.optLong("lastUsed", 0), first.optLong("lastUsed", 0));
            }
        });
        for (JSONObject row : sorted) {
            addChoice(output, row.optString("categoryId"), row.optString("name"));
        }
    }

    private static void appendInConfiguredOrder(List<Choice> output, JSONArray rows) {
        if (rows == null) return;
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row != null) addChoice(output, row.optString("categoryId"), row.optString("name"));
        }
    }

    private static void addChoice(List<Choice> output, String id, String name) {
        String cleanId = id == null ? "" : id.trim();
        String cleanName = name == null ? "" : name.trim();
        if (cleanId.isEmpty() || cleanName.isEmpty()) return;
        for (Choice choice : output) if (cleanId.equals(choice.id)) return;
        output.add(new Choice(cleanId, cleanName));
    }

    private static JSONArray upsertUsage(JSONArray existing, String id, String name) {
        JSONArray updated = new JSONArray();
        boolean found = false;
        long now = System.currentTimeMillis();
        if (existing != null) {
            for (int i = 0; i < existing.length(); i++) {
                JSONObject row = existing.optJSONObject(i);
                if (row == null) continue;
                if (id.equals(row.optString("categoryId"))) {
                    try {
                        updated.put(new JSONObject()
                            .put("categoryId", id)
                            .put("name", name)
                            .put("usageCount", row.optInt("usageCount", 0) + 1)
                            .put("lastUsed", now));
                        found = true;
                    } catch (Exception ignored) {}
                } else {
                    updated.put(row);
                }
            }
        }
        if (!found) {
            try {
                updated.put(new JSONObject()
                    .put("categoryId", id)
                    .put("name", name)
                    .put("usageCount", 1)
                    .put("lastUsed", now));
            } catch (Exception ignored) {}
        }
        return trimOldest(updated, MAX_HISTORY);
    }

    private static JSONArray upsertMerchant(JSONArray existing, String merchantKey, String id, String name) {
        JSONArray updated = new JSONArray();
        boolean found = false;
        long now = System.currentTimeMillis();
        if (existing != null) {
            for (int i = 0; i < existing.length(); i++) {
                JSONObject row = existing.optJSONObject(i);
                if (row == null) continue;
                if (merchantKey.equals(row.optString("merchantKey"))) {
                    try {
                        updated.put(new JSONObject()
                            .put("merchantKey", merchantKey)
                            .put("categoryId", id)
                            .put("name", name)
                            .put("lastUsed", now));
                        found = true;
                    } catch (Exception ignored) {}
                } else {
                    updated.put(row);
                }
            }
        }
        if (!found) {
            try {
                updated.put(new JSONObject()
                    .put("merchantKey", merchantKey)
                    .put("categoryId", id)
                    .put("name", name)
                    .put("lastUsed", now));
            } catch (Exception ignored) {}
        }
        return trimOldest(updated, MAX_HISTORY);
    }

    private static JSONArray trimOldest(JSONArray rows, int limit) {
        if (rows.length() <= limit) return rows;
        List<JSONObject> sorted = new ArrayList<>();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.optJSONObject(i);
            if (row != null) sorted.add(row);
        }
        Collections.sort(sorted, new Comparator<JSONObject>() {
            @Override
            public int compare(JSONObject first, JSONObject second) {
                return Long.compare(second.optLong("lastUsed", 0), first.optLong("lastUsed", 0));
            }
        });
        JSONArray trimmed = new JSONArray();
        for (int i = 0; i < sorted.size() && i < limit; i++) trimmed.put(sorted.get(i));
        return trimmed;
    }

    private static final class Choice {
        final String id;
        final String name;
        Choice(String id, String name) {
            this.id = id;
            this.name = name;
        }
    }
}
