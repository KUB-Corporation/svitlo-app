package ua.khm.svitlo

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF

object SvitloTimelineRenderer {
    private const val WIDTH = 720
    private const val HEIGHT_WITH_LABELS = 80
    private const val HEIGHT_COMPACT = 28

    fun render(timeline: List<TimelineSegment>?): Bitmap {
        return render(
            timeline = timeline,
            includeHourLabels = true,
            labelColor = Color.parseColor("#94A3B8")
        )
    }

    fun render(
        timeline: List<TimelineSegment>?,
        includeHourLabels: Boolean,
        labelColor: Int = Color.parseColor("#94A3B8")
    ): Bitmap {
        val height = if (includeHourLabels) HEIGHT_WITH_LABELS else HEIGHT_COMPACT
        val barTop = if (includeHourLabels) 6f else 4f
        val barBottom = if (includeHourLabels) 44f else 24f
        val barRadius = if (includeHourLabels) 12f else 9f

        val bitmap = Bitmap.createBitmap(WIDTH, height, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)

        val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#1E293B")
            style = Paint.Style.FILL
        }
        val onPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#10B981")
            style = Paint.Style.FILL
        }
        val offPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#EF4444")
            style = Paint.Style.FILL
        }
        val dividerPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#0F172A")
            strokeWidth = 2f
        }
        val tickPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(90, 15, 23, 42)
            strokeWidth = 1.5f
        }
        val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(45, 255, 255, 255)
            style = Paint.Style.STROKE
            strokeWidth = 1.5f
        }

        val barRect = RectF(4f, barTop, WIDTH - 4f, barBottom)
        val clipPath = Path().apply {
            addRoundRect(barRect, barRadius, barRadius, Path.Direction.CW)
        }

        val barWidth = barRect.width()
        canvas.save()
        canvas.clipPath(clipPath)
        canvas.drawRect(barRect, bgPaint)

        if (!timeline.isNullOrEmpty()) {
            for ((index, seg) in timeline.withIndex()) {
                val startMin = SvitloSchedule.hhmmToMinutes(seg.from, false) ?: continue
                val endMin = SvitloSchedule.hhmmToMinutes(seg.to, true) ?: continue
                if (endMin <= startMin) continue

                val left = barRect.left + (startMin / 1440f) * barWidth
                val right = barRect.left + (endMin / 1440f) * barWidth
                canvas.drawRect(left, barRect.top, right, barRect.bottom, if (seg.on) onPaint else offPaint)

                if (index > 0) {
                    canvas.drawLine(left, barRect.top, left, barRect.bottom, dividerPaint)
                }
            }
        }

        // Subtle 6h ticks
        for (h in listOf(6, 12, 18)) {
            val x = barRect.left + ((h * 60f) / 1440f) * barWidth
            canvas.drawLine(x, barRect.top, x, barRect.bottom, tickPaint)
        }

        canvas.restore()
        canvas.drawRoundRect(barRect, barRadius, barRadius, borderPaint)

        // White vertical current-time cursor
        val kyiv = SvitloSchedule.getKyivNow()
        val cursorX = (barRect.left + (kyiv.totalMinutes / 1440f) * barWidth)
            .coerceIn(barRect.left + 3f, barRect.right - 3f)

        val cursorHaloPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.argb(180, 10, 13, 18)
            strokeWidth = if (includeHourLabels) 7f else 6f
            strokeCap = Paint.Cap.ROUND
        }
        val cursorPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            strokeWidth = if (includeHourLabels) 3.5f else 3f
            strokeCap = Paint.Cap.ROUND
        }
        val cursorTop = (barTop - 2.5f).coerceAtLeast(1f)
        val cursorBottom = (barBottom + 2.5f).coerceAtMost(height - 1f)
        canvas.drawLine(cursorX, cursorTop, cursorX, cursorBottom, cursorHaloPaint)
        canvas.drawLine(cursorX, cursorTop, cursorX, cursorBottom, cursorPaint)
        if (includeHourLabels) {
            canvas.drawCircle(cursorX, barTop - 2f, 4f, cursorPaint)
        }

        if (includeHourLabels) {
            val labelPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
                color = labelColor
                textSize = 20f
            }
            val labelY = 72f

            labelPaint.textAlign = Paint.Align.LEFT
            canvas.drawText("00:00", barRect.left, labelY, labelPaint)

            labelPaint.textAlign = Paint.Align.CENTER
            canvas.drawText("06:00", barRect.left + barWidth * 0.25f, labelY, labelPaint)
            canvas.drawText("12:00", barRect.left + barWidth * 0.50f, labelY, labelPaint)
            canvas.drawText("18:00", barRect.left + barWidth * 0.75f, labelY, labelPaint)

            labelPaint.textAlign = Paint.Align.RIGHT
            canvas.drawText("24:00", barRect.right, labelY, labelPaint)
        }

        return bitmap
    }
}
