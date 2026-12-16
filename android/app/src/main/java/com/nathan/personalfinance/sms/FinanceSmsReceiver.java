package com.nathan.personalfinance.sms;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.provider.Telephony;
import android.telephony.SmsMessage;

import org.json.JSONObject;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

public class FinanceSmsReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Telephony.Sms.Intents.SMS_RECEIVED_ACTION.equals(intent.getAction())) return;
        SmsMessage[] messages = Telephony.Sms.Intents.getMessagesFromIntent(intent);
        if (messages == null || messages.length == 0) return;
        String sender = messages[0].getOriginatingAddress();
        StringBuilder body = new StringBuilder();
        long receivedAt = messages[0].getTimestampMillis();
        for (SmsMessage message : messages) {
            if (message != null && message.getMessageBody() != null) body.append(message.getMessageBody());
            if (message != null) receivedAt = Math.min(receivedAt, message.getTimestampMillis());
        }
        try {
            JSONObject parsed = FinanceSmsParser.parse(sender, body.toString(), receivedAt);
            if (parsed == null) return;
            if (parsed.has("reportedBalance")) {
                BalanceSnapshotStore.save(
                    context,
                    parsed.optString("provider"),
                    parsed.optDouble("reportedBalance"),
                    parsed.optLong("receivedAt", receivedAt),
                    parsed.optString("sender")
                );
            }
            if (parsed.optDouble("amount", 0) <= 0 && parsed.optDouble("feeAmount", 0) <= 0) return;
            String id = makeId(sender, receivedAt, body.toString());
            parsed.put("id", id);
            parsed.put("body", body.toString());
            if (SmsQueueStore.add(context, parsed)) {
                if (parsed.optDouble("amount", 0) > 0) {
                    FinanceSmsNotifications.showPending(context, parsed);
                }
                if (parsed.optDouble("feeAmount", 0) > 0) {
                    SmsWorkScheduler.enqueue(context, id);
                }
            }
        } catch (Exception ignored) {
            // A malformed SMS must not crash the telephony broadcast.
        }
    }

    private String makeId(String sender, long timestamp, String body) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] bytes = digest.digest((sender + "|" + timestamp + "|" + body).getBytes(StandardCharsets.UTF_8));
        StringBuilder result = new StringBuilder();
        for (int i = 0; i < 12; i++) result.append(String.format(java.util.Locale.US, "%02x", bytes[i]));
        return result.toString();
    }
}
