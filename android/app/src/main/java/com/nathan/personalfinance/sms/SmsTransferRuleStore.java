package com.nathan.personalfinance.sms;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** Maps an outgoing bank SMS pattern to the destination account for an internal transfer. */
final class SmsTransferRuleStore {
    static final String RULES_KEY = "sms_transfer_rules";

    private SmsTransferRuleStore() {}

    static void save(Context context, JSONArray rules) {
        SecureStore.put(context, RULES_KEY, rules == null ? "[]" : rules.toString());
    }

    static String matchingDestinationAccountId(Context context, JSONObject item) {
        if (item == null || !isTransferCandidate(item)) return "";
        String provider = item.optString("provider", "");
        String haystack = MerchantCategoryRuleStore.normalize(
            item.optString("merchant") + " " + item.optString("cbeReason") + " " + item.optString("body")
        );
        if (haystack.isEmpty()) return "";

        JSONArray rules;
        try {
            rules = new JSONArray(SecureStore.get(context, RULES_KEY, "[]"));
        } catch (Exception ignored) {
            return "";
        }
        List<String> providerMatches = new ArrayList<>();
        List<String> generalMatches = new ArrayList<>();
        for (int i = 0; i < rules.length(); i++) {
            JSONObject rule = rules.optJSONObject(i);
            if (rule == null || !rule.optBoolean("enabled", true)) continue;
            String destinationId = rule.optString("destinationAccountId", "").trim();
            String scope = rule.optString("provider", "Any");
            if (destinationId.isEmpty() || !matchesText(rule, haystack)) continue;
            if (provider.equalsIgnoreCase(scope)) providerMatches.add(destinationId);
            else if ("Any".equalsIgnoreCase(scope)) generalMatches.add(destinationId);
        }
        if (!providerMatches.isEmpty()) return uniqueDestination(providerMatches);
        return uniqueDestination(generalMatches);
    }

    static boolean isTransferCandidate(JSONObject item) {
        String kind = item.optString("transactionKind");
        return "transfer".equals(kind) || "purchase".equals(kind) || "unknown".equals(kind);
    }

    static void clear(Context context) {
        SecureStore.remove(context, RULES_KEY);
    }

    private static boolean matchesText(JSONObject rule, String haystack) {
        if (containsPhrase(haystack, rule.optString("matchText", ""))) return true;
        JSONArray aliases = rule.optJSONArray("aliases");
        if (aliases == null) return false;
        for (int i = 0; i < aliases.length(); i++) {
            if (containsPhrase(haystack, aliases.optString(i, ""))) return true;
        }
        return false;
    }

    private static boolean containsPhrase(String haystack, String phrase) {
        String normalized = MerchantCategoryRuleStore.normalize(phrase);
        return normalized.length() >= 3 && haystack.contains(normalized);
    }

    private static String uniqueDestination(List<String> matches) {
        if (matches.isEmpty()) return "";
        String result = matches.get(0);
        for (String match : matches) if (!result.equals(match)) return "";
        return result;
    }
}
