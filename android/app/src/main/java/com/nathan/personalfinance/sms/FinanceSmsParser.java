package com.nathan.personalfinance.sms;

import org.json.JSONObject;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class FinanceSmsParser {
    private static final String AMOUNT = "([\\d,]+(?:\\.\\d+)?)";
    private FinanceSmsParser() {}

    static JSONObject parse(String sender, String body, long receivedAt) throws Exception {
        String normalizedSender = (sender == null ? "" : sender).trim();
        String text = body == null ? "" : body;
        String lowerSender = normalizedSender.toLowerCase(Locale.ROOT);
        String provider;
        Double reportedBalance;
        JSONObject result;
        if (lowerSender.equals("127") || lowerSender.contains("telebirr")) {
            provider = "Telebirr";
            reportedBalance = numberOrNull(find(text, "balance is\\s*ETB\\s*" + AMOUNT));
            result = parseTelebirr(text);
        } else if (lowerSender.equals("889") || lowerSender.contains("cbe")) {
            provider = "CBE";
            reportedBalance = numberOrNull(find(text, "Your Current Balance is ETB\\s*" + AMOUNT));
            result = parseCbe(text);
        } else {
            return null;
        }
        if (result == null && reportedBalance == null) return null;
        if (result == null) result = new JSONObject();
        result.put("provider", provider);
        if (reportedBalance != null) result.put("reportedBalance", round(reportedBalance));
        result.put("sender", normalizedSender);
        result.put("receivedAt", receivedAt);
        result.put("currency", "ETB");
        if (result.optDouble("amount", 0) <= 0 && result.optDouble("feeAmount", 0) <= 0) {
            result.put("balanceOnly", true);
            return result;
        }
        result.put("accountHint", provider);
        result.put("type", "Expense");
        result.put("status", "pending");
        return result;
    }

    private static JSONObject parseTelebirr(String text) throws Exception {
        Matcher transfer = match(text, "transferred ETB\\s*" + AMOUNT);
        Matcher paid = match(text, "paid ETB\\s*" + AMOUNT);
        boolean isTransfer = transfer.find();
        boolean isPaid = !isTransfer && paid.find();
        double amount = isTransfer || isPaid ? number(isTransfer ? transfer.group(1) : paid.group(1)) : 0;
        double service = number(find(text, "The service fee is\\s+ETB\\s*" + AMOUNT));
        double vat = number(find(text, "\\d+% VAT on the service fee is ETB\\s*" + AMOUNT));
        double fee = service + vat;
        String merchant = "";
        if (isTransfer) {
            String[] pieces = text.split("(?i)\\bto\\b", 2);
            if (pieces.length > 1) merchant = pieces[1].split("(?i)\\b(?:account|on)\\b|\\(", 2)[0].trim();
        } else if (isPaid) {
            String[] pieces = text.split("(?i)\\bfrom\\b", 2);
            if (pieces.length > 1) {
                merchant = pieces[1].split("(?i)\\bon\\b", 2)[0].replaceFirst("^\\s*\\d+\\s*-\\s*", "").trim();
            }
        }
        if (amount <= 0 && fee <= 0) return null;
        return transaction(amount, fee, merchant, isTransfer ? "transfer" : isPaid ? "purchase" : "unknown");
    }

    private static JSONObject parseCbe(String text) throws Exception {
        Matcher transfer = match(text, "transferred ETB\\s*" + AMOUNT);
        boolean hasTransfer = transfer.find();
        Matcher debitTransaction = match(text, "debit transaction of ETB\\s*" + AMOUNT);
        boolean hasDebitTransaction = debitTransaction.find();
        boolean excludedTransaction = Pattern.compile("(?i)credited with ETB|debited with ETB|received ETB").matcher(text).find();
        double service = number(find(text, "(?:S\\.?charge|Service charge)\\s*(?:of\\s*)?ETB\\s*" + AMOUNT));
        double vat = number(find(text, "VAT(?:\\s*\\(\\s*\\d+%\\s*\\))?\\s*(?:of\\s*)?ETB\\s*" + AMOUNT));
        double disaster = number(find(text, "Disaster (?:Fund|Recovery)(?:\\s*\\(\\s*\\d+%\\s*\\))?\\s*(?:of\\s*)?(?:ETB\\s*)?" + AMOUNT));
        if (disaster == 0) {
            disaster = number(find(text, "(?:S\\.?charge|Service charge)\\s*(?:of\\s*)?ETB\\s*[\\d,.]+\\s*[^\\w\\s]*\\s*ETB\\s*" + AMOUNT));
        }
        double fee = service + vat + disaster;
        boolean atmWithdrawal = Pattern.compile("(?i)debited with ETB[\\d.,\\s]*including Service charge").matcher(text).find()
            && Pattern.compile("(?i)shorturl\\.at").matcher(text).find();
        boolean cashWithdrawal = atmWithdrawal || Pattern.compile(
            "(?i)\\b(?:ATM|cash withdrawal|withdrawn cash)\\b"
        ).matcher(text).find();
        if (atmWithdrawal && fee == 0) {
            double debit = number(find(text, "debited with ETB\\s*" + AMOUNT));
            double remainder = Math.round((debit - Math.floor(debit / 100.0) * 100.0) * 100.0) / 100.0;
            if (remainder > 0 && remainder < 100) fee = remainder;
        }
        Matcher recipientMatch = Pattern.compile(
            "(?i)\\bto\\s+account\\s+[^\\s(]+\\s*\\(([^)]+)\\)"
        ).matcher(text);
        String merchant = recipientMatch.find() ? recipientMatch.group(1).trim() : extractPurchaseMerchant(text);
        double amount = hasTransfer && !excludedTransaction
            ? number(transfer.group(1))
            : hasDebitTransaction ? number(debitTransaction.group(1)) : 0;
        if (amount <= 0 && fee <= 0) return null;
        String transactionKind = hasTransfer && !excludedTransaction
            ? "transfer"
            : cashWithdrawal ? "cash_withdrawal"
                : hasDebitTransaction ? "purchase" : "unknown";
        JSONObject result = transaction(amount, fee, merchant, transactionKind);
        Matcher receiptUrl = Pattern.compile("https?://[^\\s]+", Pattern.CASE_INSENSITIVE).matcher(text);
        if (receiptUrl.find()) {
            String[] parts = receiptUrl.group().split("/");
            String receiptId = parts.length == 0 ? "" : parts[parts.length - 1].replaceAll("[?#].*$", "").replaceAll("[.,;]+$", "").trim();
            if (!receiptId.isEmpty()) result.put("receiptId", receiptId);
        }
        return result;
    }

    private static String extractPurchaseMerchant(String text) {
        Matcher labelled = Pattern.compile(
            "(?i)\\b(?:merchant(?:\\s+name)?|payee|store\\s+name)\\s*[:=\\-]\\s*([^\\r\\n.]+)"
        ).matcher(text);
        if (labelled.find()) return cleanMerchant(labelled.group(1));

        Matcher paidTo = Pattern.compile(
            "(?i)\\bpaid\\s+to\\s+(.+?)(?=\\s+(?:on\\s+your\\s+account|from\\s+account|service\\s+charge|VAT|your\\s+current\\s+balance)\\b|[.;]|$)"
        ).matcher(text);
        return paidTo.find() ? cleanMerchant(paidTo.group(1)) : "";
    }

    private static String cleanMerchant(String value) {
        return value == null ? "" : value.trim().replaceAll("^[\\s:=-]+|[\\s:=-]+$", "");
    }

    private static JSONObject transaction(double amount, double fee, String merchant, String transactionKind) throws Exception {
        JSONObject result = new JSONObject();
        // Tasker records the transfer amount and service fee as two transactions.
        result.put("amount", round(amount));
        result.put("baseAmount", round(amount));
        result.put("fee", round(fee));
        result.put("feeAmount", round(fee));
        result.put("merchant", merchant == null ? "" : merchant);
        result.put("description", merchant == null ? "" : merchant);
        result.put("transactionKind", transactionKind);
        return result;
    }

    static boolean isTransferTransaction(JSONObject item) {
        if (item == null) return false;
        if ("transfer".equals(item.optString("transactionKind"))) return true;
        String body = item.optString("body", "");
        return Pattern.compile(
            "(?i)\\b(?:you have successfully transferred|successfully transferred|transferred ETB|transfer to account|account to account|interbank transfer)\\b"
        ).matcher(body).find();
    }

    private static Matcher match(String text, String expression) {
        return Pattern.compile(expression, Pattern.CASE_INSENSITIVE).matcher(text);
    }

    private static String find(String text, String expression) {
        Matcher matcher = match(text, expression);
        return matcher.find() ? matcher.group(1) : "";
    }

    private static Double numberOrNull(String value) {
        if (value == null || value.trim().isEmpty()) return null;
        try { return Double.parseDouble(value.replace(",", "").trim()); }
        catch (NumberFormatException ignored) { return null; }
    }

    private static double number(String value) {
        if (value == null || value.trim().isEmpty()) return 0;
        try { return Double.parseDouble(value.replace(",", "").trim()); }
        catch (NumberFormatException ignored) { return 0; }
    }

    private static double round(double value) { return Math.round(value * 100.0) / 100.0; }
}
