package com.nathan.personalfinance.sms;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.text.Normalizer;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

final class MerchantCategoryRuleStore {
    static final String RULES_KEY = "sms_merchant_category_rules";

    private MerchantCategoryRuleStore() {}

    static void save(Context context, JSONArray rules) {
        SecureStore.put(context, RULES_KEY, rules == null ? "[]" : rules.toString());
    }

    static String matchingCategoryId(Context context, JSONObject item) {
        if (item == null) return "";
        String kind = item.optString("transactionKind");
        if (!("purchase".equals(kind) || "unknown".equals(kind))) return "";
        if ("unknown".equals(kind) && item.optString("body").matches(
            "(?is).*\\b(?:transferr?ed|transfer|received|withdraw(?:al|n)?)\\b.*"
        )) return "";
        String merchant = normalize(item.optString("merchant", ""));
        if (merchant.isEmpty()) return "";

        JSONArray rules;
        try {
            rules = new JSONArray(SecureStore.get(context, RULES_KEY, "[]"));
        } catch (Exception ignored) {
            return "";
        }
        String provider = item.optString("provider", "");
        List<String> providerMatches = new ArrayList<>();
        List<String> generalMatches = new ArrayList<>();
        for (int i = 0; i < rules.length(); i++) {
            JSONObject rule = rules.optJSONObject(i);
            if (rule == null || !rule.optBoolean("enabled", true)) continue;
            String categoryId = rule.optString("categoryId", "").trim();
            if (categoryId.isEmpty() || !matchesMerchant(rule, merchant)) continue;
            String scope = rule.optString("provider", "Any");
            if (provider.equalsIgnoreCase(scope)) providerMatches.add(categoryId);
            else if ("Any".equalsIgnoreCase(scope)) generalMatches.add(categoryId);
        }

        if (!providerMatches.isEmpty()) {
            return providerMatches.size() == 1 ? providerMatches.get(0) : "";
        }
        return generalMatches.size() == 1 ? generalMatches.get(0) : "";
    }

    static String normalize(String value) {
        String normalized = Normalizer.normalize(value == null ? "" : value, Normalizer.Form.NFKC)
            .toLowerCase(Locale.ROOT);
        StringBuilder result = new StringBuilder();
        boolean needsSpace = false;
        for (int offset = 0; offset < normalized.length();) {
            int codePoint = normalized.codePointAt(offset);
            offset += Character.charCount(codePoint);
            if (Character.isLetterOrDigit(codePoint)) {
                if (needsSpace && result.length() > 0) result.append(' ');
                result.appendCodePoint(codePoint);
                needsSpace = false;
            } else {
                needsSpace = true;
            }
        }
        return result.toString().trim();
    }

    private static boolean matchesMerchant(JSONObject rule, String merchant) {
        if (merchant.equals(normalize(rule.optString("merchant", "")))) return true;
        JSONArray aliases = rule.optJSONArray("aliases");
        if (aliases == null) return false;
        for (int i = 0; i < aliases.length(); i++) {
            if (merchant.equals(normalize(aliases.optString(i, "")))) return true;
        }
        return false;
    }
}
