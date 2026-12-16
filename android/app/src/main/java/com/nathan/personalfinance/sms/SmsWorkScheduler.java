package com.nathan.personalfinance.sms;

import android.content.Context;
import androidx.work.BackoffPolicy;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;
import java.util.concurrent.TimeUnit;

final class SmsWorkScheduler {
    private SmsWorkScheduler() {}

    static void enqueue(Context context, String id) {
        Data input = new Data.Builder().putString("sms_id", id).build();
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        OneTimeWorkRequest work = new OneTimeWorkRequest.Builder(SmsTransactionWorker.class)
            .setInputData(input)
            .setConstraints(constraints)
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, OneTimeWorkRequest.MIN_BACKOFF_MILLIS, TimeUnit.MILLISECONDS)
            .build();
        WorkManager.getInstance(context).enqueueUniqueWork(
            "finance-sms-" + id,
            ExistingWorkPolicy.APPEND_OR_REPLACE,
            work
        );
    }

    static void enqueueAll(Context context) {
        for (String id : SmsQueueStore.workIds(context)) enqueue(context, id);
    }
}
