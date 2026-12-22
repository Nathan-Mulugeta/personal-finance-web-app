package com.nathan.personalfinance.sms;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.text.TextUtils;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.app.RemoteInput;
import androidx.core.content.ContextCompat;

import com.nathan.personalfinance.MainActivity;
import com.nathan.personalfinance.R;

import org.json.JSONObject;
import org.json.JSONArray;
import java.util.List;

final class FinanceSmsNotifications {
    static final String CHANNEL_ID = "finance_sms_transactions";
    static final String RECONCILIATION_CHANNEL_ID = "finance_reconciliation_reminders";
    static final String GROUP_KEY = "finance_sms_group";
    static final String ACTION_REPLY = "com.nathan.personalfinance.sms.REPLY";
    static final String ACTION_DISMISS = "com.nathan.personalfinance.sms.DISMISS";
    static final String ACTION_OPEN_RECONCILIATION = "com.nathan.personalfinance.action.OPEN_RECONCILIATION";
    static final String EXTRA_SMS_ID = "sms_id";
    static final String EXTRA_MERCHANT = "merchant";
    static final String EXTRA_PROVIDER = "provider";
    static final String EXTRA_SMS_TEXT = "sms_text";
    static final String EXTRA_DISMISS_ALL = "dismiss_all";
    static final String RESULT_KEY = "finance_category_reply";
    private static final int GROUP_SUMMARY_ID = 701001;

    private FinanceSmsNotifications() {}

    static void ensureChannel(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = context.getSystemService(NotificationManager.class);
            if (manager != null && manager.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "Bank transaction messages",
                    NotificationManager.IMPORTANCE_DEFAULT
                );
                channel.setDescription("Reply to bank transaction messages with a category");
                manager.createNotificationChannel(channel);
            }
            if (manager != null && manager.getNotificationChannel(RECONCILIATION_CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                    RECONCILIATION_CHANNEL_ID,
                    "Reconciliation reminders",
                    NotificationManager.IMPORTANCE_DEFAULT
                );
                channel.setDescription("A daily reminder when a saved balance check has a discrepancy");
                manager.createNotificationChannel(channel);
            }
        }
    }

    static int notificationId(String id) {
        int value = id == null ? 0 : id.hashCode();
        value = Math.abs(value == Integer.MIN_VALUE ? 1 : value);
        return value == GROUP_SUMMARY_ID ? value + 1 : value + 100;
    }

    static void showPending(Context context, JSONObject item) {
        showPending(context, item, null);
    }

    static void showPending(Context context, JSONObject item, String statusText) {
        if (!canNotify(context)) return;
        ensureChannel(context);
        String id = item.optString("id");
        int notificationId = notificationId(id);
        JSONObject storedItem = SmsQueueStore.get(context, id);
        if (storedItem != null && storedItem.optBoolean("notificationDismissed", false)) {
            refreshSmsGroupSummary(context);
            return;
        }
        String provider = item.optString("provider", "Bank");
        double amount = item.optDouble("amount", 0);
        String merchant = item.optString("merchant", "").trim();
        String title = provider + " · ETB " + String.format(java.util.Locale.US, "%.2f", amount);
        String content = TextUtils.isEmpty(merchant)
            ? "Reply with a category, or ‘transfer to account’ for an internal transfer"
            : merchant + " · reply with a category or ‘transfer to account’";
        if (!TextUtils.isEmpty(statusText)) content = statusText;

        Intent openIntent = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(EXTRA_SMS_ID, id);
        PendingIntent contentIntent = PendingIntent.getActivity(
            context, notificationId, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent replyIntent = new Intent(context, SmsReplyReceiver.class)
            .setAction(ACTION_REPLY)
            .putExtra(EXTRA_SMS_ID, id);
        PendingIntent replyPendingIntent = PendingIntent.getBroadcast(
            context, notificationId, replyIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_MUTABLE
        );
        List<String> categorySuggestions = SmsCategorySuggestionStore.choices(context, item);
        CharSequence[] categoryChoices = categorySuggestions.toArray(new CharSequence[0]);
        RemoteInput remoteInput = new RemoteInput.Builder(RESULT_KEY)
            .setLabel("Category or transfer description")
            .setChoices(categoryChoices)
            .setAllowFreeFormInput(true)
            .build();
        NotificationCompat.Action replyAction = new NotificationCompat.Action.Builder(
            android.R.drawable.ic_menu_send,
            "Categorize",
            replyPendingIntent
        ).addRemoteInput(remoteInput).setAllowGeneratedReplies(false).build();

        Intent dismissIntent = new Intent(context, SmsReplyReceiver.class)
            .setAction(ACTION_DISMISS)
            .putExtra(EXTRA_SMS_ID, id);
        PendingIntent dismissPendingIntent = PendingIntent.getBroadcast(
            context, notificationId, dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(content)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(content))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setGroup(GROUP_KEY)
            .setContentIntent(contentIntent)
            .setDeleteIntent(dismissPendingIntent)
            .setAutoCancel(false)
            .setOnlyAlertOnce(false)
            .addAction(replyAction);
        String transactionKind = item.optString("transactionKind");
        if ("purchase".equals(transactionKind) || "unknown".equals(transactionKind)) {
            Intent addRuleIntent = new Intent(context, MainActivity.class)
                .setAction(FinanceSmsPlugin.ACTION_ADD_MERCHANT_RULE)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(EXTRA_SMS_ID, id)
                .putExtra(EXTRA_MERCHANT, merchant)
                .putExtra(EXTRA_PROVIDER, provider)
                .putExtra(EXTRA_SMS_TEXT, item.optString("body", ""));
            PendingIntent addRulePendingIntent = PendingIntent.getActivity(
                context, notificationId, addRuleIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            builder.addAction(android.R.drawable.ic_menu_manage, "Add merchant rule", addRulePendingIntent);
        }
        boolean cbeReceiptDebit = "CBE".equalsIgnoreCase(provider)
            && ("purchase".equals(transactionKind) || "unknown".equals(transactionKind))
            && !item.optString("receiptId").trim().isEmpty();
        if ("transfer".equals(transactionKind) || cbeReceiptDebit) {
            Intent addTransferRuleIntent = new Intent(context, MainActivity.class)
                .setAction(FinanceSmsPlugin.ACTION_ADD_TRANSFER_RULE)
                .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra(EXTRA_SMS_ID, id)
                .putExtra(EXTRA_MERCHANT, merchant)
                .putExtra(EXTRA_PROVIDER, provider)
                .putExtra(EXTRA_SMS_TEXT, item.optString("body", ""));
            PendingIntent addTransferRulePendingIntent = PendingIntent.getActivity(
                context, notificationId + 1, addTransferRuleIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            builder.addAction(android.R.drawable.ic_menu_manage, "Add transfer rule", addTransferRulePendingIntent);
        }
        NotificationManagerCompat.from(context).notify(notificationId, builder.build());
        refreshSmsGroupSummary(context);
    }

    static void showResult(Context context, String id, boolean success, String detail) {
        if (!canNotify(context)) return;
        ensureChannel(context);
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(success ? "Transaction saved" : "Transaction needs attention")
            .setContentText(detail == null || detail.trim().isEmpty()
                ? (success ? "Added to your finance app" : "Open Finance to retry")
                : detail)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true);
        NotificationManagerCompat.from(context).notify(notificationId(id), builder.build());
    }

    static void showReconciliationReminder(Context context, JSONObject check) {
        if (!canNotify(context)) return;
        ensureChannel(context);
        String detail = "Your last balance check found a discrepancy. Review it in Finance.";
        if (check != null) {
            JSONArray balances = check.optJSONArray("balances");
            if (balances != null) {
                int count = 0;
                for (int i = 0; i < balances.length(); i++) {
                    JSONObject row = balances.optJSONObject(i);
                    if (row != null && Math.abs(row.optDouble("difference", 0)) >= 0.01) count++;
                }
                if (count > 0) detail = count == 1
                    ? "One account still has a balance difference. Review it in Finance."
                    : count + " accounts still have balance differences. Review them in Finance.";
            }
        }
        Intent openIntent = new Intent(context, MainActivity.class)
            .setAction(ACTION_OPEN_RECONCILIATION)
            .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
            context, 701002, openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        NotificationCompat.Builder builder = new NotificationCompat.Builder(context, RECONCILIATION_CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Balance discrepancy to review")
            .setContentText(detail)
            .setStyle(new NotificationCompat.BigTextStyle().bigText(detail))
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setContentIntent(contentIntent)
            .setAutoCancel(true)
            .setOnlyAlertOnce(true);
        NotificationManagerCompat.from(context).notify(701002, builder.build());
    }

    static void cancel(Context context, String id) {
        NotificationManagerCompat.from(context).cancel(notificationId(id));
        refreshSmsGroupSummary(context);
    }

    static void dismissReplyForSaving(Context context, String id) {
        NotificationManagerCompat.from(context).cancel(notificationId(id));
        refreshSmsGroupSummary(context);
    }

    static void dismissPendingNotifications(Context context) {
        List<String> ids = SmsQueueStore.markPendingNotificationsDismissed(context);
        NotificationManagerCompat manager = NotificationManagerCompat.from(context);
        for (String id : ids) manager.cancel(notificationId(id));
        refreshSmsGroupSummary(context);
    }

    static void refreshSmsGroupSummary(Context context) {
        boolean hasVisiblePendingItem = false;
        for (JSONObject item : SmsQueueStore.all(context)) {
            if (SmsQueueStore.isPendingNotification(item) &&
                !item.optBoolean("notificationDismissed", false)) {
                hasVisiblePendingItem = true;
                break;
            }
        }
        if (hasVisiblePendingItem) showGroupSummary(context);
        else NotificationManagerCompat.from(context).cancel(GROUP_SUMMARY_ID);
    }

    static void cancelReconciliationReminder(Context context) {
        NotificationManagerCompat.from(context).cancel(701002);
    }

    private static void showGroupSummary(Context context) {
        if (!canNotify(context)) return;
        Intent dismissIntent = new Intent(context, SmsReplyReceiver.class)
            .setAction(ACTION_DISMISS)
            .putExtra(EXTRA_DISMISS_ALL, true);
        PendingIntent dismissPendingIntent = PendingIntent.getBroadcast(
            context, GROUP_SUMMARY_ID, dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        NotificationCompat.Builder summary = new NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Finance SMS")
            .setContentText("Bank transaction updates")
            .setStyle(new NotificationCompat.InboxStyle().setSummaryText("Finance SMS"))
            .setGroup(GROUP_KEY)
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_CHILDREN)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setDeleteIntent(dismissPendingIntent)
            .setAutoCancel(false);
        NotificationManagerCompat.from(context).notify(GROUP_SUMMARY_ID, summary.build());
    }

    static boolean canNotify(Context context) {
        return Build.VERSION.SDK_INT < 33 || ContextCompat.checkSelfPermission(
            context, Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED;
    }
}
