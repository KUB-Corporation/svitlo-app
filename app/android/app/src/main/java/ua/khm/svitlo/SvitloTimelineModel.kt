package ua.khm.svitlo

import java.util.Calendar
import java.util.TimeZone

data class TimelineSegment(
    val from: String,
    val to: String,
    val on: Boolean
)

data class KyivNow(
    val dateStr: String,
    val totalMinutes: Int
)

object SvitloSchedule {
    private val kyivTimeZone = TimeZone.getTimeZone("Europe/Kyiv")

    fun getKyivNow(): KyivNow {
        val calendar = Calendar.getInstance(kyivTimeZone)
        val year = calendar.get(Calendar.YEAR)
        val month = calendar.get(Calendar.MONTH) + 1
        val day = calendar.get(Calendar.DAY_OF_MONTH)
        val hour = calendar.get(Calendar.HOUR_OF_DAY)
        val minute = calendar.get(Calendar.MINUTE)
        return KyivNow(
            dateStr = String.format("%04d-%02d-%02d", year, month, day),
            totalMinutes = hour * 60 + minute
        )
    }

    fun hhmmToMinutes(hhmm: String?, isEnd: Boolean): Int? {
        if (hhmm.isNullOrBlank()) return null
        val parts = hhmm.trim().split(":")
        if (parts.size != 2) return null
        val hour = parts[0].toIntOrNull() ?: return null
        val minute = parts[1].toIntOrNull() ?: return null
        if (hour == 24 && minute == 0) return 1440
        if (hour == 0 && minute == 0 && isEnd) return 1440
        if (hour !in 0..23 || minute !in 0..59) return null
        return hour * 60 + minute
    }
}
