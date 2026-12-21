package com.nathan.personalfinance.sms;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public class ReconciliationReminderWorker extends Worker {
    public ReconciliationReminderWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context context = getApplicationContext();
        JSONObject state = BalanceSnapshotStore.reconciliationState(context);
        JSONObject check = state.optJSONObject("lastCheck");
        if (!ReconciliationReminderScheduler.hasDiscrepancy(check)) {
            ReconciliationReminderScheduler.cancel(context);
            return Result.success();
        }

        String today = new SimpleDateFormat("yyyy-MM-dd", Locale.US).format(new Date());
        if (today.equals(state.optString("lastNotifiedDay")) || !FinanceSmsNotifications.canNotify(context)) {
            ReconciliationReminderScheduler.scheduleNext(context, true);
            return Result.success();
        }

        FinanceSmsNotifications.showReconciliationReminder(context, check);
        BalanceSnapshotStore.markReminderSent(context, today);
        ReconciliationReminderScheduler.scheduleNext(context, true);
        return Result.success();
    }
}
