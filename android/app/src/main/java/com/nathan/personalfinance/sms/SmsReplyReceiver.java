package com.nathan.personalfinance.sms;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import androidx.core.app.RemoteInput;
public class SmsReplyReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !FinanceSmsNotifications.ACTION_REPLY.equals(intent.getAction())) return;
        String id = intent.getStringExtra(FinanceSmsNotifications.EXTRA_SMS_ID);
        Bundle results = RemoteInput.getResultsFromIntent(intent);
        CharSequence reply = results == null ? null : results.getCharSequence(FinanceSmsNotifications.RESULT_KEY);
        if (id == null || reply == null || reply.toString().trim().isEmpty()) return;

        SmsQueueStore.updateReply(context, id, reply.toString().trim());
        FinanceSmsNotifications.dismissReplyForSaving(context, id);
        SmsWorkScheduler.enqueue(context, id);
    }
}
