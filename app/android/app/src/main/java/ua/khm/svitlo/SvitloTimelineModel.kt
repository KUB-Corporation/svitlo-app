package ua.khm.svitlo

import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale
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

data class QueueSchedule(
    val date: String,
    val timeline: List<TimelineSegment>,
    val currentSegment: TimelineSegment,
    val shifted: Boolean,
    val previousEnd: String?,
    val previousStart: String?,
    val nextSwitchTimestampMs: Long
) {
    val isLightOn: Boolean get() = currentSegment.on
    val nextChangeAt: String get() = currentSegment.to
}

object SvitloSchedule {
    private val kyivTimeZone = TimeZone.getTimeZone("Europe/Kyiv")

    private data class DayData(
        val date: String,
        val timeline: List<TimelineSegment>,
        val queueData: Any?
    )

    private data class AbsoluteSegment(
        val start: Long,
        val end: Long,
        val on: Boolean
    )

    fun getKyivNow(): KyivNow {
        val calendar = Calendar.getInstance(kyivTimeZone)
        val year = calendar.get(Calendar.YEAR)
        val month = calendar.get(Calendar.MONTH) + 1
        val day = calendar.get(Calendar.DAY_OF_MONTH)
        val hour = calendar.get(Calendar.HOUR_OF_DAY)
        val minute = calendar.get(Calendar.MINUTE)
        return KyivNow(
            dateStr = String.format(Locale.US, "%04d-%02d-%02d", year, month, day),
            totalMinutes = hour * 60 + minute
        )
    }

    fun hhmmToMinutes(hhmm: String?, isEnd: Boolean): Int? {
        if (hhmm.isNullOrBlank()) return null
        val parts = hhmm.trim().split(":")
        if (parts.size != 2) return null
        val hour = parts[0].toIntOrNull() ?: return null
        val minute = parts[1].toIntOrNull() ?: return null
        if (hour == 24 && minute == 0) return if (isEnd) 1440 else null
        if (hour !in 0..23 || minute !in 0..59) return null
        return hour * 60 + minute
    }

    fun timelineFor(root: JSONObject, queue: String, dayOffset: Int): List<TimelineSegment>? =
        dayData(root, queue, dayOffset)?.timeline

    fun currentQueueSchedule(root: JSONObject, queue: String): QueueSchedule? {
        if (root.optString("sourceStatus") in listOf("fallback_empty", "mock")) return null
        val day = dayData(root, queue, 0) ?: return null
        val now = getKyivNow().totalMinutes
        val active = day.timeline.firstOrNull { segment ->
            val start = hhmmToMinutes(segment.from, false) ?: return@firstOrNull false
            val end = hhmmToMinutes(segment.to, true) ?: return@firstOrNull false
            now in start until end
        } ?: return null

        val queueObject = day.queueData as? JSONObject
        val endMinute = hhmmToMinutes(active.to, true) ?: return null
        return QueueSchedule(
            date = day.date,
            timeline = day.timeline,
            currentSegment = active,
            shifted = queueObject?.optBoolean("shifted", false) ?: false,
            previousEnd = queueObject?.optString("previousEnd")?.takeIf { it.isNotBlank() && it != "null" },
            previousStart = queueObject?.optString("previousStart")?.takeIf { it.isNotBlank() && it != "null" },
            nextSwitchTimestampMs = timestampFor(day.date, endMinute)
        )
    }

    fun upcomingOutageTimestamp(root: JSONObject, queue: String, afterTimestamp: Long): Long? {
        if (root.optString("sourceStatus") in listOf("fallback_empty", "mock")) return null
        val absolute = mutableListOf<AbsoluteSegment>()
        for (dayOffset in 0..1) {
            val day = dayData(root, queue, dayOffset) ?: continue
            for (segment in day.timeline) {
                val startMinute = hhmmToMinutes(segment.from, false) ?: continue
                val endMinute = hhmmToMinutes(segment.to, true) ?: continue
                val start = timestampFor(day.date, startMinute)
                val end = timestampFor(day.date, endMinute)
                if (end > start) absolute.add(AbsoluteSegment(start, end, segment.on))
            }
        }
        val merged = absolute.sortedBy { it.start }.fold(mutableListOf<AbsoluteSegment>()) { result, segment ->
            val previous = result.lastOrNull()
            if (previous != null && previous.end == segment.start && previous.on == segment.on) {
                result[result.lastIndex] = previous.copy(end = segment.end)
            } else {
                result.add(segment)
            }
            result
        }
        return merged.firstOrNull { !it.on && it.start > afterTimestamp }?.start
    }

    fun timestampFor(date: String, minute: Int): Long {
        val targetDate = if (minute >= 1440) addDays(date, 1) else date
        val targetMinute = if (minute >= 1440) 0 else minute
        val dateParts = targetDate.split("-")
        if (dateParts.size != 3) return 0L
        val year = dateParts[0].toIntOrNull() ?: return 0L
        val month = dateParts[1].toIntOrNull() ?: return 0L
        val day = dateParts[2].toIntOrNull() ?: return 0L
        return Calendar.getInstance(kyivTimeZone).apply {
            clear()
            set(year, month - 1, day, targetMinute / 60, targetMinute % 60, 0)
            set(Calendar.MILLISECOND, 0)
        }.timeInMillis
    }

    private fun dayData(root: JSONObject, queue: String, dayOffset: Int): DayData? {
        val today = getKyivNow().dateStr
        val targetDate = addDays(today, dayOffset)
        for (container in dayContainers(root)) {
            if (container.optString("date") != targetDate) continue
            val queueData = container.optJSONObject("queues")?.opt(queue) ?: continue
            val timelineJson = when (queueData) {
                is JSONArray -> queueData
                is JSONObject -> queueData.optJSONArray("timeline")
                    ?: queueData.optJSONArray("intervals")
                    ?: queueData.optJSONObject(if (dayOffset == 0) "today" else "tomorrow")?.optJSONArray("intervals")
                else -> null
            } ?: continue
            val timeline = parseTimeline(timelineJson)
            if (timeline.isNotEmpty()) return DayData(targetDate, timeline, queueData)
        }
        return null
    }

    private fun dayContainers(root: JSONObject): List<JSONObject> {
        val result = mutableListOf<JSONObject>()
        root.optJSONObject("today")?.let(result::add)
        result.add(root)
        root.optJSONObject("tomorrow")?.let(result::add)
        when (val days = root.opt("days")) {
            is JSONArray -> {
                for (index in 0 until days.length()) {
                    days.optJSONObject(index)?.let(result::add)
                }
            }
            is JSONObject -> {
                val keys = days.keys()
                while (keys.hasNext()) {
                    days.optJSONObject(keys.next())?.let(result::add)
                }
            }
        }
        val keys = root.keys()
        while (keys.hasNext()) {
            val key = keys.next()
            if (key.matches(Regex("\\d{4}-\\d{2}-\\d{2}"))) root.optJSONObject(key)?.let(result::add)
        }
        return result
    }

    private fun parseTimeline(timelineJson: JSONArray): List<TimelineSegment> {
        val parsed = mutableListOf<Pair<Int, TimelineSegment>>()
        for (index in 0 until timelineJson.length()) {
            val interval = timelineJson.optJSONObject(index) ?: continue
            val from = interval.optString("from", interval.optString("start", ""))
            val to = interval.optString("to", interval.optString("end", ""))
            val start = hhmmToMinutes(from, false) ?: continue
            val end = hhmmToMinutes(to, true) ?: continue
            if (start >= end) continue
            val state = interval.optString("state").lowercase()
            val on = if (state.isNotEmpty()) {
                state in setOf("on", "light", "true", "є")
            } else {
                interval.optBoolean("on", false)
            }
            parsed.add(start to TimelineSegment(from, to, on))
        }
        return parsed.sortedBy { it.first }.map { it.second }
    }

    private fun addDays(date: String, days: Int): String {
        val parts = date.split("-")
        if (parts.size != 3) return date
        val year = parts[0].toIntOrNull() ?: return date
        val month = parts[1].toIntOrNull() ?: return date
        val day = parts[2].toIntOrNull() ?: return date
        val utc = Calendar.getInstance(TimeZone.getTimeZone("UTC")).apply {
            clear()
            set(year, month - 1, day, 12, 0, 0)
            add(Calendar.DAY_OF_YEAR, days)
        }
        return String.format(
            Locale.US,
            "%04d-%02d-%02d",
            utc.get(Calendar.YEAR),
            utc.get(Calendar.MONTH) + 1,
            utc.get(Calendar.DAY_OF_MONTH)
        )
    }
}
