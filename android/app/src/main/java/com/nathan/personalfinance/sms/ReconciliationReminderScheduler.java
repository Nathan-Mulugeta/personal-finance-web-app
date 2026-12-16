package com.nathan.personalfinance.sms;

import android.content.Context;

import androidx.work.ExistingWorkPolicy;
import androidx.work.OneTimeWorkRequest;
import androidx.work.WorkManager;

import java.util.Calendar;
import java.util.concurrent.TimeUnit;

final class ReconciliationReminderScheduler {
    private static final String WORK_NAME = "finance-reconciliation-reminder";

    private ReconciliationReminderScheduler() {}

    static void scheduleNext(Context context) {
        scheduleNext(context, false);
    }

    static void scheduleNext(Context context, boolean afterWorkerRun) {
        Calendar next = Calendar.getInstance();
        next.set(Calendar.HOUR_OF_DAY, 20);
        next.set(Calendar.MINUTE, 0);
        next.set(Calendar.SECOND, 0);
        next.set(Calendar.MILLISECOND, 0);
        if (next.getTimeInMillis() <= System.currentTimeMillis()) {
            next.add(Calendar.DAY_OF_YEAR, 1);
        }
        long delay = Math.max(0, next.getTimeInMillis() - System.currentTimeMillis());
        OneTimeWorkRequest request = new OneTimeWorkRequest.Builder(ReconciliationReminderWorker.class)
            .setInitialDelay(delay, TimeUnit.MILLISECONDS)
            .build();
        WorkManager.getInstance(context.getApplicationContext()).enqueueUniqueWork(
            WORK_NAME,
            afterWorkerRun ? ExistingWorkPolicy.APPEND_OR_REPLACE : ExistingWorkPolicy.REPLACE,
            request
        );
    }
}
