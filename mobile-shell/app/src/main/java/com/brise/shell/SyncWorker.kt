package com.brise.shell

import android.content.Context
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * 앱이 닫혀 있어도 15분(안드로이드 최소 간격 — 절전 상태에선 더 밀린다)마다 [SyncEngine.runOnce] 를 부른다: PC 가 `ping` 에 답하면 대기열을 올리고
 * 읽기용 사본을 미리 받는다. "집에 오면 곧 올라가 있다"이지 "즉시"가 아니다(계획 §3.3).
 * 올리는 주체가 하나라 이 워커는 엔진을 **부를 뿐**이다 — 앱이 같은 때 돌고 있으면 엔진의 락이 이쪽을 돌려보낸다(다음 주기에 다시).
 */
class SyncWorker(ctx: Context, params: WorkerParameters) : Worker(ctx, params) {
    override fun doWork(): Result {
        SyncEngine.shared(applicationContext).runOnce()
        return Result.success() // 실패(PC 안 닿음 포함)도 다음 주기가 다시 한다 — retry 백오프를 쓰지 않는다
    }

    companion object {
        private const val UNIQUE = "brise-sync"

        /** 앱 시작마다 불러도 된다(KEEP — 이미 걸려 있으면 그대로). */
        fun schedule(ctx: Context) {
            val req = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(ctx.applicationContext).enqueueUniquePeriodicWork(UNIQUE, ExistingPeriodicWorkPolicy.KEEP, req)
        }
    }
}
