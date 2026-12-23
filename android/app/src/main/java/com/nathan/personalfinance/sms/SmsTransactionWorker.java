package com.nathan.personalfinance.sms;

import android.content.Context;
import android.text.TextUtils;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;

public class SmsTransactionWorker extends Worker {
    private static final int TIMEOUT_MS = 20000;
    private static final int MAX_SERVER_RETRIES = 6;

    public SmsTransactionWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        String id = getInputData().getString("sms_id");
        if (TextUtils.isEmpty(id)) return Result.failure();
        Context context = getApplicationContext();
        JSONObject item = SmsQueueStore.get(context, id);
        if (item == null) return Result.success();

        JSONObject session = readSession(context);
        if (session == null || session.optString("accessToken").isEmpty()) {
            if (item.optDouble("amount", 0) > 0) {
                restoreReplyNotification(context, item, "Sign in to Finance to finish saving this transaction.");
            }
            return Result.success();
        }

        try {
            if (item.optBoolean("merchantResolutionPending", false)) {
                String reason = cbeReason(item);
                String merchant = "MB Transfer".equalsIgnoreCase(reason.trim()) ? "" : reason.trim();
                boolean receiptIndicatesInternalTransfer = isCbeInternalTransferReason(reason);
                SmsQueueStore.completeMerchantResolution(context, id, merchant, receiptIndicatesInternalTransfer);
                item.put("merchantResolutionPending", false);
                if (receiptIndicatesInternalTransfer) {
                    item.put("transactionKind", "transfer");
                    item.put("internalTransferCandidate", true);
                }
                if (!merchant.isEmpty()) {
                    item.put("merchant", merchant);
                    item.put("description", merchant);
                    item.put("cbeReason", merchant);
                }
                String transferDestinationId = SmsTransferRuleStore.matchingDestinationAccountId(context, item);
                if (!transferDestinationId.isEmpty()) {
                    SmsQueueStore.setAutomaticTransferDestination(context, id, transferDestinationId, merchant);
                    item.put("autoTransferToAccountId", transferDestinationId);
                } else {
                    String matchedCategoryId = MerchantCategoryRuleStore.matchingCategoryId(context, item);
                    if (!matchedCategoryId.isEmpty()) {
                        SmsQueueStore.setAutomaticCategory(context, id, matchedCategoryId, merchant);
                        item.put("autoCategoryId", matchedCategoryId);
                    } else {
                        FinanceSmsNotifications.showPending(context, item);
                        if (item.optDouble("feeAmount", 0) <= 0) return Result.success();
                    }
                }
            }

            JSONObject accountsResponse = getWithRefresh(session, "action=getAccounts&status=Active");
            JSONObject categoriesResponse = getWithRefresh(session, "action=getCategories");
            JSONArray accounts = accountsResponse.optJSONArray("data");
            JSONArray categories = categoriesResponse.optJSONArray("data");
            if (accounts == null || categories == null) throw new PermanentException("Could not load accounts and categories");

            String accountName = accountNameForProvider(item.optString("provider"));
            JSONObject account = findAccount(accounts, accountName);
            if (account == null) {
                throw new PermanentException("Create an active account named " + accountName + " to use SMS logging");
            }
            String eventId = item.optString("id");
            String endpoint = session.optString("supabaseUrl") + "/functions/v1/quick-expense";
            boolean feeWarning = false;
            double feeAmount = item.optDouble("feeAmount", item.optDouble("fee", 0));
            if (feeAmount > 0 && !item.optBoolean("feeLogged", false)) {
                String feeCategoryName = "Fees/" + item.optString("provider", "Bank") + " fee";
                CategoryMatch feeCategory = resolveCategory(feeCategoryName, categories);
                if (feeCategory == null) {
                    feeWarning = true;
                } else {
                    JSONObject feeBody = new JSONObject();
                    feeBody.put("action", "createTransaction");
                    feeBody.put("TransactionID", smsTransactionId(eventId, "fee"));
                    feeBody.put("AccountID", account.optString("AccountID"));
                    feeBody.put("CategoryID", feeCategory.id);
                    feeBody.put("Amount", feeAmount);
                    feeBody.put("Currency", account.optString("Currency", "ETB"));
                    feeBody.put("Description", item.optString("provider") + " service fee");
                    feeBody.put("Type", feeCategory.type);
                    feeBody.put("Date", isoDate(item.optLong("receivedAt", System.currentTimeMillis())));
                    try {
                        JSONObject feeResult = postWithRefresh(session, endpoint, feeBody);
                        feeWarning = !feeResult.optBoolean("success", false);
                        if (!feeWarning) {
                            SmsQueueStore.markFeeLogged(context, eventId);
                            JSONArray savedFeeRows = transactionRowsFromResult(feeResult);
                            if (savedFeeRows.length() == 0) savedFeeRows.put(transactionRowFromBody(feeBody));
                            CompletedSmsTransactionsStore.add(context, savedFeeRows);
                        }
                    } catch (HttpFailure failure) {
                        if (failure.status == 408 || failure.status == 429 || failure.status >= 500 || failure.status == 401) {
                            throw failure;
                        }
                        feeWarning = true;
                    }
                }
            }

            if (item.optDouble("amount", 0) <= 0) {
                SmsQueueStore.remove(context, id);
                FinanceSmsNotifications.cancel(context, id);
                if (feeWarning) {
                    FinanceSmsNotifications.showResult(
                        context,
                        id,
                        false,
                        "Service fee was not logged. Check the Fees category."
                    );
                }
                return Result.success();
            }
            String replyText = item.optString("reply").trim();
            String automaticCategoryId = item.optString("autoCategoryId").trim();
            String automaticTransferDestinationId = item.optString("autoTransferToAccountId").trim();
            if (replyText.isEmpty() && automaticCategoryId.isEmpty() && automaticTransferDestinationId.isEmpty()) {
                if (feeWarning) {
                    FinanceSmsNotifications.showPending(
                        context,
                        item,
                        "Service fee was not logged. Check the Fees category, then reply with the purchase category."
                    );
                }
                return Result.success();
            }

            JSONObject result;
            JSONArray fallbackRows = new JSONArray();
            if (!automaticTransferDestinationId.isEmpty() || (!replyText.isEmpty() && isTransferReply(replyText))) {
                JSONObject target = automaticTransferDestinationId.isEmpty()
                    ? resolveTransferTarget(replyText, accounts)
                    : findAccountById(accounts, automaticTransferDestinationId);
                if (target == null) {
                    throw new PermanentException(automaticTransferDestinationId.isEmpty()
                        ? "For an internal transfer, reply ‘transfer to’ followed by an account name: " + activeAccountNames(accounts)
                        : "The destination account in this transfer rule is no longer active. Update the rule in Settings.");
                }
                if (account.optString("AccountID").equals(target.optString("AccountID"))) {
                    throw new PermanentException("Choose a different destination account for this transfer.");
                }
                JSONObject body = new JSONObject();
                body.put("action", "createSmsTransfer");
                body.put("SmsEventID", eventId);
                body.put("FromAccountID", account.optString("AccountID"));
                body.put("ToAccountID", target.optString("AccountID"));
                body.put("Amount", item.optDouble("amount"));
                body.put("Currency", account.optString("Currency", "ETB"));
                body.put("Description", "Transfer to " + target.optString("Name"));
                body.put("Date", isoDate(item.optLong("receivedAt", System.currentTimeMillis())));
                result = postWithRefresh(session, endpoint, body);
                fallbackRows = transferRows(eventId, account, target, item.optDouble("amount"), body.optString("Currency"), body.optString("Description"), body.optString("Date"));
            } else {
                CategoryMatch category;
                double transactionAmount = item.optDouble("amount");
                if (!automaticCategoryId.isEmpty()) {
                    category = resolveCategoryById(automaticCategoryId, categories);
                    if (category == null || !"Expense".equalsIgnoreCase(category.type)) {
                        throw new PermanentException("The merchant rule's category is no longer an active expense category. Update the rule in Settings.");
                    }
                } else {
                    ReplyChoice reply = resolveReply(replyText, categories, transactionAmount);
                    category = reply.category;
                    transactionAmount = reply.amount;
                }
                if (category != null) {
                    JSONObject body = new JSONObject();
                    body.put("action", "createTransaction");
                    body.put("TransactionID", smsTransactionId(eventId, "main"));
                    body.put("AccountID", account.optString("AccountID"));
                    body.put("CategoryID", category.id);
                    body.put("Amount", transactionAmount);
                    body.put("Currency", account.optString("Currency", "ETB"));
                    String description = item.optString("description").trim();
                    if (description.isEmpty()) description = item.optString("merchant").trim();
                    if (description.isEmpty()) description = item.optString("provider");
                    body.put("Description", description);
                    body.put("Type", category.type);
                    body.put("Date", isoDate(item.optLong("receivedAt", System.currentTimeMillis())));
                    fallbackRows.put(transactionRowFromBody(body));
                    result = postWithRefresh(session, endpoint, body);
                } else {
                    JSONObject body = new JSONObject();
                    body.put("action", "parseTextAndCreate");
                    body.put("SmsEventID", eventId);
                    body.put("AccountID", account.optString("AccountID"));
                    body.put("Currency", account.optString("Currency", "ETB"));
                    body.put("Date", isoDate(item.optLong("receivedAt", System.currentTimeMillis())));
                    String reason = "CBE".equals(item.optString("provider")) ? cbeReason(item) : "";
                    body.put("Text", aiText(item, reason));
                    result = postWithRefresh(session, endpoint, body);
                    fallbackRows = aiRowsFromResult(result, account, categories, body.optString("Date"));
                }
            }

            if (!result.optBoolean("success", false)) {
                String message = result.optString("error", "Transaction was not accepted");
                throw new PermanentException(message);
            }
            JSONArray completedRows = transactionRowsFromResult(result);
            if (completedRows.length() == 0) completedRows = fallbackRows;
            recordCategorySuggestions(context, item, completedRows, categories);
            CompletedSmsTransactionsStore.add(context, completedRows);
            SmsQueueStore.remove(context, id);
            FinanceSmsNotifications.cancel(context, id);
            if (feeWarning) {
                FinanceSmsNotifications.showResult(
                    context,
                    id,
                    false,
                    "Expense saved, but its service fee was not logged. Check the Fees category."
                );
            }
            return Result.success();
        } catch (HttpFailure failure) {
            if (failure.status == 401 || failure.status == 408 || failure.status == 429 || failure.status >= 500) {
                return retryOrNotify(
                    context,
                    item,
                    "Finance service error: " + userFacingReason(failure)
                );
            }
            restoreReplyNotification(
                context,
                item,
                "Not saved: " + userFacingReason(failure) + ". Reply again after correcting it."
            );
            return Result.success();
        } catch (PermanentException failure) {
            if (item.optDouble("amount", 0) <= 0) {
                SmsQueueStore.remove(context, id);
                FinanceSmsNotifications.showResult(context, id, false, failure.getMessage());
            } else {
                restoreReplyNotification(context, item, failure.getMessage());
            }
            return Result.success();
        } catch (Exception failure) {
            return retryOrNotify(
                context,
                item,
                "Could not save this transaction: " + userFacingReason(failure)
            );
        }
    }

    private String userFacingReason(Exception failure) {
        String detail = failure == null ? "" : failure.getMessage();
        if (detail == null || detail.trim().isEmpty()) return "please check your connection and try again";
        if (failure instanceof HttpFailure) return detail.trim();
        if (failure instanceof java.net.UnknownHostException ||
            failure instanceof java.net.ConnectException ||
            failure instanceof java.net.SocketTimeoutException) {
            return "could not connect to the finance service; check your internet connection";
        }
        return detail.trim();
    }

    private JSONObject readSession(Context context) {
        try {
            return new JSONObject(SecureStore.get(context, SmsQueueStore.SESSION_KEY, "{}"));
        } catch (Exception ignored) { return null; }
    }

    private JSONObject getWithRefresh(JSONObject session, String query) throws Exception {
        String url = session.optString("supabaseUrl") + "/functions/v1/quick-expense?" + query;
        try {
            return request(session, "GET", url, null);
        } catch (HttpFailure failure) {
            if (failure.status != 401) throw failure;
            refreshSession(session);
            return request(session, "GET", url, null);
        }
    }

    private JSONObject postWithRefresh(JSONObject session, String url, JSONObject body) throws Exception {
        try {
            return request(session, "POST", url, body);
        } catch (HttpFailure failure) {
            if (failure.status != 401) throw failure;
            refreshSession(session);
            return request(session, "POST", url, body);
        }
    }

    private void refreshSession(JSONObject session) throws Exception {
        boolean refreshedSession = false;
        synchronized (FinanceSmsPlugin.SESSION_LOCK) {
            JSONObject saved;
            try {
                saved = new JSONObject(SecureStore.get(
                    getApplicationContext(), SmsQueueStore.SESSION_KEY, "{}"
                ));
            } catch (Exception error) {
                throw new PermanentException("Sign in again to resume SMS logging");
            }
            String savedRefreshToken = saved.optString("refreshToken", "");
            if (savedRefreshToken.isEmpty()) {
                throw new PermanentException("Sign in again to resume SMS logging");
            }

            // The app may have refreshed this session since this worker started.
            // Reuse that newer token instead of trying to consume an old refresh token.
            if (!savedRefreshToken.equals(session.optString("refreshToken", ""))) {
                copySessionFields(saved, session);
                return;
            }

            copySessionFields(saved, session);
            JSONObject body = new JSONObject().put("refresh_token", savedRefreshToken);
            JSONObject refreshed = request(session, "POST",
                session.optString("supabaseUrl") + "/auth/v1/token?grant_type=refresh_token", body, true);
            session.put("accessToken", refreshed.getString("access_token"));
            if (refreshed.has("refresh_token")) session.put("refreshToken", refreshed.getString("refresh_token"));
            long now = System.currentTimeMillis() / 1000L;
            long expiresAt = refreshed.optLong("expires_at", 0);
            if (expiresAt <= 0) expiresAt = now + refreshed.optLong("expires_in", 3600);
            session.put("expiresAt", expiresAt);
            session.put("updatedAt", System.currentTimeMillis());
            SecureStore.put(getApplicationContext(), SmsQueueStore.SESSION_KEY, session.toString());
            refreshedSession = true;
        }
        if (refreshedSession) {
            FinanceSmsPlugin.notifyAuthSessionRefreshed(getApplicationContext(), session);
        }
    }

    private static void copySessionFields(JSONObject source, JSONObject target) throws Exception {
        target.put("supabaseUrl", source.optString("supabaseUrl", ""));
        target.put("anonKey", source.optString("anonKey", ""));
        target.put("accessToken", source.optString("accessToken", ""));
        target.put("refreshToken", source.optString("refreshToken", ""));
        if (source.has("expiresAt")) target.put("expiresAt", source.optLong("expiresAt"));
        if (source.has("updatedAt")) target.put("updatedAt", source.optLong("updatedAt"));
    }

    private JSONObject request(JSONObject session, String method, String url, JSONObject body) throws Exception {
        return request(session, method, url, body, false);
    }

    private JSONObject request(JSONObject session, String method, String url, JSONObject body, boolean authRefresh) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(url).openConnection();
        connection.setRequestMethod(method);
        connection.setConnectTimeout(TIMEOUT_MS);
        connection.setReadTimeout(TIMEOUT_MS);
        connection.setRequestProperty("apikey", session.optString("anonKey"));
        connection.setRequestProperty("Authorization", "Bearer " +
            (authRefresh ? session.optString("anonKey") : session.optString("accessToken")));
        connection.setRequestProperty("Content-Type", "application/json");
        connection.setRequestProperty("Accept", "application/json");
        if (body != null) {
            connection.setDoOutput(true);
            byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
            try (OutputStream stream = connection.getOutputStream()) { stream.write(bytes); }
        }
        int status = connection.getResponseCode();
        InputStream stream = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
        String response = readAll(stream);
        connection.disconnect();
        JSONObject object;
        try { object = response.isEmpty() ? new JSONObject() : new JSONObject(response); }
        catch (Exception ignored) { object = new JSONObject().put("error", "Invalid server response"); }
        if (status < 200 || status >= 300) {
            throw new HttpFailure(status, object.optString("error", "Request failed"));
        }
        return object;
    }

    private String readAll(InputStream stream) throws Exception {
        if (stream == null) return "";
        StringBuilder result = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) result.append(line);
        }
        return result.toString();
    }

    private String accountNameForProvider(String provider) {
        if ("CBE".equalsIgnoreCase(provider)) return "CBE";
        if ("Telebirr".equalsIgnoreCase(provider)) return "Telebirr";
        return "Cash";
    }

    private JSONObject findAccount(JSONArray accounts, String name) {
        for (int i = 0; i < accounts.length(); i++) {
            JSONObject account = accounts.optJSONObject(i);
            if (account != null && name.equalsIgnoreCase(account.optString("Name").trim())) return account;
        }
        return null;
    }

    private JSONObject findAccountById(JSONArray accounts, String id) {
        for (int i = 0; i < accounts.length(); i++) {
            JSONObject account = accounts.optJSONObject(i);
            if (account != null && id.equals(account.optString("AccountID"))
                && "Active".equalsIgnoreCase(account.optString("Status", "Active"))) return account;
        }
        return null;
    }

    private void recordCategorySuggestions(
        Context context,
        JSONObject item,
        JSONArray transactionRows,
        JSONArray categories
    ) {
        Map<String, JSONObject> categoriesById = new HashMap<>();
        for (int i = 0; i < categories.length(); i++) {
            JSONObject category = categories.optJSONObject(i);
            if (category != null) categoriesById.put(category.optString("CategoryID"), category);
        }

        Map<String, JSONObject> savedExpenseCategories = new LinkedHashMap<>();
        for (int i = 0; i < transactionRows.length(); i++) {
            JSONObject row = transactionRows.optJSONObject(i);
            if (row == null) continue;
            String categoryId = valueString(row, "category_id", "CategoryID");
            if (categoryId.isEmpty()) continue;
            JSONObject category = categoriesById.get(categoryId);
            if (category == null || !"Expense".equalsIgnoreCase(category.optString("Type"))) continue;
            savedExpenseCategories.put(categoryId, category);
        }

        String merchant = item.optString("merchant").trim();
        boolean oneCategory = savedExpenseCategories.size() == 1;
        for (Map.Entry<String, JSONObject> saved : savedExpenseCategories.entrySet()) {
            String name = categoryPath(saved.getValue(), categoriesById, 0);
            SmsCategorySuggestionStore.record(
                context,
                oneCategory ? merchant : "",
                saved.getKey(),
                name
            );
        }
    }

    private String valueString(JSONObject object, String firstKey, String secondKey) {
        Object value = object.opt(firstKey);
        if (value == null || value == JSONObject.NULL) value = object.opt(secondKey);
        if (value == null || value == JSONObject.NULL) return "";
        return String.valueOf(value).trim();
    }

    private CategoryMatch resolveCategory(String reply, JSONArray categories) {
        String needle = normalizeCategory(reply);
        if (needle.isEmpty()) return null;
        Map<String, JSONObject> byId = new HashMap<>();
        for (int i = 0; i < categories.length(); i++) {
            JSONObject category = categories.optJSONObject(i);
            if (category != null) byId.put(category.optString("CategoryID"), category);
        }
        CategoryMatch uniqueLeaf = null;
        int leafCount = 0;
        for (int i = 0; i < categories.length(); i++) {
            JSONObject category = categories.optJSONObject(i);
            if (category == null) continue;
            String fullName = categoryPath(category, byId, 0);
            if (normalizeCategory(fullName).equals(needle)) return new CategoryMatch(category.optString("CategoryID"), category.optString("Type"));
            String leaf = category.optString("Name").trim();
            if (leaf.equalsIgnoreCase(needle)) {
                leafCount++;
                uniqueLeaf = new CategoryMatch(category.optString("CategoryID"), category.optString("Type"));
            }
        }
        return leafCount == 1 ? uniqueLeaf : null;
    }

    private CategoryMatch resolveCategoryById(String id, JSONArray categories) {
        for (int i = 0; i < categories.length(); i++) {
            JSONObject category = categories.optJSONObject(i);
            if (category == null || !id.equals(category.optString("CategoryID"))) continue;
            if (!"Active".equalsIgnoreCase(category.optString("Status", "Active"))) return null;
            return new CategoryMatch(category.optString("CategoryID"), category.optString("Type"));
        }
        return null;
    }

    private ReplyChoice resolveReply(String reply, JSONArray categories, double defaultAmount) {
        String candidate = reply == null ? "" : reply.trim();
        double amount = defaultAmount;
        CategoryMatch category = resolveCategory(candidate, categories);
        if (category != null) return new ReplyChoice(category, amount);

        java.util.regex.Matcher leading = java.util.regex.Pattern
            .compile("^([\\d,]+(?:\\.\\d+)?)\\s*(?:ETB\\s*)?(.+)$", java.util.regex.Pattern.CASE_INSENSITIVE)
            .matcher(candidate);
        if (leading.matches()) {
            category = resolveCategory(leading.group(2), categories);
            if (category != null) return new ReplyChoice(category, parseAmount(leading.group(1), defaultAmount));
        }

        java.util.regex.Matcher trailing = java.util.regex.Pattern
            .compile("^(.+?)\\s+([\\d,]+(?:\\.\\d+)?)\\s*(?:ETB)?$", java.util.regex.Pattern.CASE_INSENSITIVE)
            .matcher(candidate);
        if (trailing.matches()) {
            category = resolveCategory(trailing.group(1), categories);
            if (category != null) return new ReplyChoice(category, parseAmount(trailing.group(2), defaultAmount));
        }
        return new ReplyChoice(null, defaultAmount);
    }

    private boolean isTransferReply(String reply) {
        return java.util.regex.Pattern.compile("\\b(?:transfer|move)\\b", java.util.regex.Pattern.CASE_INSENSITIVE)
            .matcher(reply == null ? "" : reply).find();
    }

    private JSONObject resolveTransferTarget(String reply, JSONArray accounts) {
        if (reply == null) return null;
        for (int i = 0; i < accounts.length(); i++) {
            JSONObject account = accounts.optJSONObject(i);
            if (account == null) continue;
            String name = account.optString("Name").trim();
            if (name.isEmpty()) continue;
            String expression = "\\b(?:to|into)\\s+" + java.util.regex.Pattern.quote(name) + "(?:\\b|$)";
            if (java.util.regex.Pattern.compile(expression, java.util.regex.Pattern.CASE_INSENSITIVE).matcher(reply).find()) {
                return account;
            }
        }
        return null;
    }

    private String activeAccountNames(JSONArray accounts) {
        StringBuilder names = new StringBuilder();
        for (int i = 0; i < accounts.length(); i++) {
            JSONObject account = accounts.optJSONObject(i);
            if (account == null) continue;
            if (names.length() > 0) names.append(", ");
            names.append(account.optString("Name"));
        }
        return names.toString();
    }

    private double parseAmount(String raw, double fallback) {
        try {
            double value = Double.parseDouble(raw.replace(",", "").trim());
            return value > 0 ? value : fallback;
        } catch (Exception ignored) { return fallback; }
    }

    private String normalizeCategory(String value) {
        return value == null ? "" : value.trim().replaceAll("\\s*[/>]\\s*", "/").toLowerCase(Locale.ROOT);
    }

    private String smsTransactionId(String eventId, String kind) {
        return "TXN_SMS_" + eventId + "_" + kind;
    }

    private String categoryPath(JSONObject category, Map<String, JSONObject> byId, int depth) {
        String name = category.optString("Name").trim();
        String parentId = category.optString("ParentCategoryID");
        JSONObject parent = byId.get(parentId);
        if (parent == null || depth >= 8) return name;
        return categoryPath(parent, byId, depth + 1) + " > " + name;
    }

    private String aiText(JSONObject item, String reason) {
        StringBuilder text = new StringBuilder("Total: ")
            .append(String.format(Locale.US, "%.2f", item.optDouble("amount")))
            .append(", ").append(item.optString("reply"));
        String merchant = item.optString("merchant").trim();
        if (reason != null && !reason.trim().isEmpty()
            && !"MB Transfer".equalsIgnoreCase(reason.trim())
            && !reason.trim().equalsIgnoreCase(merchant)) {
            text.append(" (").append(reason.trim()).append(")");
        }
        if (!merchant.isEmpty()) text.append(" (").append(merchant).append(")");
        return text.toString();
    }

    private String cbeReason(JSONObject item) {
        String cachedReason = item.optString("cbeReason").trim();
        if (!cachedReason.isEmpty()) return cachedReason;
        String receiptId = item.optString("receiptId").trim();
        if (receiptId.isEmpty()) return "MB Transfer";
        HttpURLConnection connection = null;
        try {
            URL url = new URL("https://mb.cbe.com.et/api/v1/transactions/public/transaction-detail/" + receiptId);
            connection = (HttpURLConnection) url.openConnection();
            connection.setRequestMethod("GET");
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);
            connection.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/112.0.0.0 Mobile Safari/537.36");
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("x-app-id", "d1292e42-7400-49de-a2d3-9731caa4c819");
            connection.setRequestProperty("x-app-version", "0a01980b-9859-1369-8198-59f403820000");
            if (connection.getResponseCode() != 200) return "MB Transfer";
            JSONObject detail = new JSONObject(readAll(connection.getInputStream()));
            String reason = detail.optString("debitTheirRef").trim();
            if (reason.isEmpty()) reason = detail.optJSONObject("paymentDetails") == null
                ? "" : detail.optJSONObject("paymentDetails").optString("reason").trim();
            return reason.isEmpty() ? "MB Transfer" : reason;
        } catch (Exception ignored) {
            return "MB Transfer";
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private boolean isCbeInternalTransferReason(String reason) {
        String normalized = reason == null ? "" : reason.toLowerCase(Locale.ROOT);
        return normalized.matches("(?s).*\\btelebirr\\b.*")
            || normalized.matches("(?s).*\\b(?:own account|internal transfer|between own accounts)\\b.*");
    }

    private JSONArray transactionRowsFromResult(JSONObject result) {
        JSONObject data = result == null ? null : result.optJSONObject("data");
        if (data == null) return new JSONArray();
        JSONArray rows = data.optJSONArray("transactionRows");
        if (rows != null) return rows;
        JSONObject row = data.optJSONObject("transactionRow");
        return row == null ? new JSONArray() : new JSONArray().put(row);
    }

    private JSONObject transactionRowFromBody(JSONObject body) {
        JSONObject row = new JSONObject();
        try {
            row.put("transaction_id", body.optString("TransactionID"));
            row.put("account_id", body.optString("AccountID"));
            row.put("category_id", body.has("CategoryID") ? body.optString("CategoryID") : JSONObject.NULL);
            row.put("date", body.optString("Date"));
            row.put("amount", body.optDouble("Amount"));
            row.put("currency", body.optString("Currency", "ETB").toUpperCase(Locale.ROOT));
            row.put("description", body.optString("Description", ""));
            row.put("type", body.optString("Type", "Expense"));
            row.put("status", "Cleared");
            row.put("transfer_id", JSONObject.NULL);
            row.put("linked_transaction_id", JSONObject.NULL);
            row.put("entity_name", body.opt("EntityName") == null ? JSONObject.NULL : body.opt("EntityName"));
            row.put("created_at", isoDate(System.currentTimeMillis()));
        } catch (Exception ignored) {}
        return row;
    }

    private JSONArray transferRows(
        String eventId,
        JSONObject fromAccount,
        JSONObject toAccount,
        double amount,
        String currency,
        String description,
        String date
    ) {
        JSONArray rows = new JSONArray();
        String transferId = "TRF_SMS_" + eventId;
        String normalizedCurrency = currency.toUpperCase(Locale.ROOT);
        double roundedAmount = Math.round(amount * 100.0) / 100.0;
        String now = isoDate(System.currentTimeMillis());
        for (String[] leg : new String[][] {
            { "TXN_SMS_" + eventId + "_transfer_out", fromAccount.optString("AccountID"), "Transfer Out" },
            { "TXN_SMS_" + eventId + "_transfer_in", toAccount.optString("AccountID"), "Transfer In" },
        }) {
            JSONObject row = new JSONObject();
            try {
                row.put("transaction_id", leg[0]);
                row.put("account_id", leg[1]);
                row.put("category_id", JSONObject.NULL);
                row.put("date", date);
                row.put("amount", roundedAmount);
                row.put("currency", normalizedCurrency);
                row.put("description", description);
                row.put("type", leg[2]);
                row.put("status", "Cleared");
                row.put("transfer_id", transferId);
                row.put("linked_transaction_id", JSONObject.NULL);
                row.put("entity_name", JSONObject.NULL);
                row.put("created_at", now);
                rows.put(row);
            } catch (Exception ignored) {}
        }
        return rows;
    }

    private JSONArray aiRowsFromResult(JSONObject result, JSONObject account, JSONArray categories, String date) {
        JSONArray rows = new JSONArray();
        JSONObject data = result == null ? null : result.optJSONObject("data");
        JSONArray parsedRows = data == null ? null : data.optJSONArray("transactions");
        if (parsedRows == null) return rows;
        String now = isoDate(System.currentTimeMillis());
        for (int i = 0; i < parsedRows.length(); i++) {
            JSONObject parsed = parsedRows.optJSONObject(i);
            if (parsed == null) continue;
            String categoryId = parsed.optString("CategoryID");
            JSONObject matchedCategory = null;
            for (int j = 0; j < categories.length(); j++) {
                JSONObject candidate = categories.optJSONObject(j);
                if (candidate != null && categoryId.equals(candidate.optString("CategoryID"))) {
                    matchedCategory = candidate;
                    break;
                }
            }
            JSONObject row = new JSONObject();
            try {
                row.put("transaction_id", parsed.optString("TransactionID"));
                row.put("account_id", account.optString("AccountID"));
                row.put("category_id", categoryId);
                row.put("date", date);
                row.put("amount", parsed.optDouble("Amount"));
                row.put("currency", parsed.optString("Currency", account.optString("Currency", "ETB")));
                row.put("description", parsed.optString("Description", ""));
                row.put("type", matchedCategory == null ? "Expense" : matchedCategory.optString("Type", "Expense"));
                row.put("status", "Cleared");
                row.put("transfer_id", JSONObject.NULL);
                row.put("linked_transaction_id", JSONObject.NULL);
                row.put("entity_name", JSONObject.NULL);
                row.put("created_at", now);
                rows.put(row);
            } catch (Exception ignored) {}
        }
        return rows;
    }

    private String isoDate(long millis) {
        SimpleDateFormat format = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        format.setTimeZone(TimeZone.getTimeZone("UTC"));
        return format.format(new Date(millis));
    }

    private void restoreReplyNotification(Context context, JSONObject item, String error) {
        SmsQueueStore.markFailure(context, item.optString("id"), error);
        FinanceSmsNotifications.showPending(context, item, error);
    }

    private Result retryOrNotify(Context context, JSONObject item, String message) {
        if (getRunAttemptCount() < MAX_SERVER_RETRIES) return Result.retry();
        if (item.optDouble("amount", 0) <= 0) {
            String id = item.optString("id");
            SmsQueueStore.remove(context, id);
            FinanceSmsNotifications.cancel(context, id);
            FinanceSmsNotifications.showResult(context, id, false, "Service fee was not logged. Add it manually if needed.");
        } else {
            restoreReplyNotification(context, item, message);
        }
        return Result.success();
    }

    private static final class CategoryMatch {
        final String id;
        final String type;
        CategoryMatch(String id, String type) { this.id = id; this.type = type; }
    }

    private static final class ReplyChoice {
        final CategoryMatch category;
        final double amount;
        ReplyChoice(CategoryMatch category, double amount) { this.category = category; this.amount = amount; }
    }

    private static final class HttpFailure extends Exception {
        final int status;
        HttpFailure(int status, String message) { super(message); this.status = status; }
    }

    private static final class PermanentException extends Exception {
        PermanentException(String message) { super(message); }
    }
}
