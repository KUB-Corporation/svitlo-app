#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const cheerio = require('cheerio');

const TIMEZONE = 'Europe/Kyiv';
const PRIMARY_URL = 'https://hoe.com.ua/page/pogodinni-vidkljuchennja';
const NEWS_URL = 'https://hoe.com.ua/post';
const OUTPUT_PATH = path.resolve(__dirname, '..', 'docs', 'status.json');
const ALL_QUEUES = [
  '1.1', '1.2',
  '2.1', '2.2',
  '3.1', '3.2',
  '4.1', '4.2',
  '5.1', '5.2',
  '6.1', '6.2'
];

const UKR_MONTHS = {
  'січня': 1, 'лютого': 2, 'березня': 3, 'квітня': 4,
  'травня': 5, 'червня': 6, 'липня': 7, 'серпня': 8,
  'вересня': 9, 'жовтня': 10, 'листопада': 11, 'грудня': 12
};

function getKyivTimeParts(date = new Date()) {
  const dtf = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    calendar: 'gregory',
    numberingSystem: 'latn',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });
  const parts = {};
  for (const part of dtf.formatToParts(date)) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const second = Number(parts.second);
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour,
    minute,
    second,
    nowMinutes: hour * 60 + minute,
    dateStr
  };
}

function getKyivTomorrowDateStr(baseDate = new Date()) {
  const today = getKyivTimeParts(baseDate);
  const next = new Date(Date.UTC(today.year, today.month - 1, today.day + 1, 12));
  return getKyivTimeParts(next).dateStr;
}

function formatKyivIso(date) {
  const parts = getKyivTimeParts(date);
  const utcSecond = Math.floor(date.getTime() / 1000) * 1000;
  const localAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  const offsetMinutes = Math.round((localAsUtc - utcSecond) / 60000);
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const absoluteOffset = Math.abs(offsetMinutes);
  const offset = `${sign}${pad2(Math.floor(absoluteOffset / 60))}:${pad2(absoluteOffset % 60)}`;
  return `${parts.dateStr}T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}.${String(date.getMilliseconds()).padStart(3, '0')}${offset}`;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function minutesToHHMM(totalMinutes) {
  const clamped = Math.max(0, Math.min(1440, totalMinutes));
  if (clamped === 1440) return '24:00';
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${pad2(h)}:${pad2(m)}`;
}

function hhmmToMinutes(hhmm, isEnd = false) {
  if (!hhmm || typeof hhmm !== 'string') return null;
  const cleaned = hhmm.trim().replace('.', ':');
  const m = cleaned.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h === 24 && min === 0) return isEnd ? 1440 : null;
  if (h === 0 && min === 0 && isEnd) return 1440;
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function buildTimelineFromOutages(outageRanges) {
  // Build 1-minute resolution or boundary-split 24h timeline [0..1440]
  const normalized = [];
  for (const r of outageRanges || []) {
    const start = typeof r.fromMin === 'number' ? r.fromMin : hhmmToMinutes(r.from, false);
    const end = typeof r.toMin === 'number' ? r.toMin : hhmmToMinutes(r.to, true);
    if (start === null || end === null) continue;
    if (end > start) {
      normalized.push([Math.max(0, start), Math.min(1440, end)]);
    } else if (end < start && end > 0) {
      // Overnight split: start..24:00
      normalized.push([Math.max(0, start), 1440]);
    }
  }

  // Merge overlapping outage intervals
  normalized.sort((a, b) => a[0] - b[0]);
  const mergedOff = [];
  for (const [s, e] of normalized) {
    if (!mergedOff.length || s > mergedOff[mergedOff.length - 1][1]) {
      mergedOff.push([s, e]);
    } else {
      mergedOff[mergedOff.length - 1][1] = Math.max(mergedOff[mergedOff.length - 1][1], e);
    }
  }

  const timeline = [];
  let cursor = 0;
  for (const [offStart, offEnd] of mergedOff) {
    if (offStart > cursor) {
      timeline.push({
        from: minutesToHHMM(cursor),
        to: minutesToHHMM(offStart),
        on: true
      });
    }
    timeline.push({
      from: minutesToHHMM(offStart),
      to: minutesToHHMM(offEnd),
      on: false
    });
    cursor = offEnd;
  }
  if (cursor < 1440) {
    timeline.push({
      from: minutesToHHMM(cursor),
      to: '24:00',
      on: true
    });
  }
  if (timeline.length === 0) {
    timeline.push({ from: '00:00', to: '24:00', on: true });
  }
  return timeline;
}

function evaluateTimelineAtMinute(timeline, nowMinutes) {
  for (const seg of timeline) {
    const start = hhmmToMinutes(seg.from, false);
    const end = hhmmToMinutes(seg.to, true);
    if (start !== null && end !== null && nowMinutes >= start && nowMinutes < end) {
      return {
        isLightOn: Boolean(seg.on),
        currentPeriod: { from: seg.from, to: seg.to },
        nextChangeAt: seg.to
      };
    }
  }
  const fallback = timeline[timeline.length - 1] || { from: '00:00', to: '24:00', on: true };
  return {
    isLightOn: Boolean(fallback.on),
    currentPeriod: { from: fallback.from, to: fallback.to },
    nextChangeAt: fallback.to
  };
}

function findTargetOutage(timeline, nowMinutes) {
  const outages = timeline
    .filter((seg) => !seg.on)
    .map((seg) => ({
      from: seg.from,
      to: seg.to,
      fromMin: hhmmToMinutes(seg.from, false),
      toMin: hhmmToMinutes(seg.to, true)
    }))
    .filter((o) => o.fromMin !== null && o.toMin !== null);

  // Active outage right now
  const active = outages.find((o) => nowMinutes >= o.fromMin && nowMinutes < o.toMin);
  if (active) return active;

  // Or nearest upcoming outage today
  const upcoming = outages.find((o) => o.toMin > nowMinutes);
  return upcoming || null;
}

function findMatchingOutage(prevTimeline, target) {
  if (!Array.isArray(prevTimeline) || !target) return null;
  const prevOutages = prevTimeline
    .filter((seg) => !seg.on)
    .map((seg) => ({
      from: seg.from,
      to: seg.to,
      fromMin: hhmmToMinutes(seg.from, false),
      toMin: hhmmToMinutes(seg.to, true)
    }))
    .filter((o) => o.fromMin !== null && o.toMin !== null);

  // Best overlap or matching start/end
  let best = null;
  let bestOverlap = 0;
  for (const prev of prevOutages) {
    if (prev.from === target.from || prev.to === target.to) {
      return prev;
    }
    const overlap = Math.min(prev.toMin, target.toMin) - Math.max(prev.fromMin, target.fromMin);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = prev;
    }
  }
  return best;
}

function computeShiftState(newTimeline, prevQueue, nowMinutes, sameDay, nowIso) {
  if (!sameDay || !prevQueue || !Array.isArray(prevQueue.timeline)) {
    return { shifted: false, previousEnd: null, previousStart: null, shiftDetectedAt: null };
  }

  const targetOutage = findTargetOutage(newTimeline, nowMinutes);
  if (targetOutage) {
    const matchedPrev = findMatchingOutage(prevQueue.timeline, targetOutage);
    if (matchedPrev) {
      const endChanged = matchedPrev.to !== targetOutage.to;
      const startChanged = matchedPrev.from !== targetOutage.from;
      if (endChanged || startChanged) {
        return {
          shifted: true,
          previousEnd: endChanged ? matchedPrev.to : null,
          previousStart: startChanged ? matchedPrev.from : null,
          shiftDetectedAt: nowIso
        };
      }
    }
  }

  // Keep existing shift alert active while the shifted outage hasn't ended yet
  if (prevQueue.shifted && prevQueue.shiftDetectedAt && targetOutage) {
    if (nowMinutes < targetOutage.toMin) {
      return {
        shifted: true,
        previousEnd: prevQueue.previousEnd || null,
        previousStart: prevQueue.previousStart || null,
        shiftDetectedAt: prevQueue.shiftDetectedAt
      };
    }
  }

  return { shifted: false, previousEnd: null, previousStart: null, shiftDetectedAt: null };
}

function readExistingStatus() {
  try {
    if (!fs.existsSync(OUTPUT_PATH)) return null;
    const raw = fs.readFileSync(OUTPUT_PATH, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    console.warn('[scraper] Could not read existing status.json:', err.message);
    return null;
  }
}

function writeStatus(payload) {
  const previous = readExistingStatus();
  if (previous) {
    const withoutUpdatedAt = (value) => {
      const { updatedAt, ...content } = value;
      return JSON.stringify(content);
    };
    if (withoutUpdatedAt(previous) === withoutUpdatedAt(payload)) {
      payload.updatedAt = previous.updatedAt;
    }
  }
  const dir = path.dirname(OUTPUT_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8');
}

function findDayRecord(status, date) {
  const candidates = [status?.today, status, status?.tomorrow];
  if (Array.isArray(status?.days)) candidates.push(...status.days);
  else if (status?.days && typeof status.days === 'object') {
    for (const [key, value] of Object.entries(status.days)) {
      candidates.push(value && !value.date && /^\d{4}-\d{2}-\d{2}$/.test(key) ? { ...value, date: key } : value);
    }
  }
  if (status && typeof status === 'object') {
    for (const [key, value] of Object.entries(status)) {
      if (/^\d{4}-\d{2}-\d{2}$/.test(key)) {
        candidates.push(value && !value.date ? { ...value, date: key } : value);
      }
    }
  }
  return candidates.find((candidate) => candidate && candidate.date === date) || null;
}

function normalizeOutages(outages) {
  const ranges = (Array.isArray(outages) ? outages : []).map((outage) => ({
    from: typeof outage?.fromMin === 'number' ? minutesToHHMM(outage.fromMin) : outage?.from || outage?.start,
    to: typeof outage?.toMin === 'number' ? minutesToHHMM(outage.toMin) : outage?.to || outage?.end
  }));
  return buildTimelineFromOutages(ranges)
    .filter((segment) => !segment.on)
    .map(({ from, to }) => ({ from, to }));
}

function getQueueOutages(queue) {
  if (Array.isArray(queue?.outages)) return normalizeOutages(queue.outages);
  const timeline = Array.isArray(queue) ? queue : queue?.timeline;
  const outages = Array.isArray(timeline)
    ? timeline.filter((segment) => segment.on === false || segment.state === 'off' || segment.status === 'off')
    : [];
  return normalizeOutages(outages);
}

function addOutageHistory(queue, previousQueue) {
  const outages = getQueueOutages(queue);
  const previous = previousQueue ? getQueueOutages(previousQueue) : null;
  let previousOutages;
  if (previous && JSON.stringify(previous) !== JSON.stringify(outages)) {
    previousOutages = previous;
  } else if (Array.isArray(previousQueue?.previousOutages)) {
    previousOutages = normalizeOutages(previousQueue.previousOutages);
  }
  return {
    ...queue,
    outages,
    ...(previousOutages ? { previousOutages } : {})
  };
}

function parseTimeRangesFromText(text) {
  const ranges = [];
  if (!text) return ranges;

  // Normalize dashes, "з HH:MM до HH:MM", "HH.MM - HH.MM", "14-18"
  const normalized = text
    .replace(/[–—−]/g, '-')
    .replace(/(\d{1,2})\.(\d{2})/g, '$1:$2')
    .replace(/з\s*(\d{1,2}(?::\d{2})?)\s*(?:до|по|-)\s*(\d{1,2}(?::\d{2})?)/gi, '$1-$2');

  const regex = /\b([01]?\d|2[0-4])(?::([0-5]\d))?\s*-\s*([01]?\d|2[0-4])(?::([0-5]\d))?\b/g;
  let match;
  while ((match = regex.exec(normalized)) !== null) {
    // Skip dates like 28-11 or subqueue-like numbers if neither side has minutes and >24
    const h1 = Number(match[1]);
    const m1 = match[2] !== undefined ? Number(match[2]) : 0;
    const h2 = Number(match[3]);
    const m2 = match[4] !== undefined ? Number(match[4]) : 0;

    // Require at least one explicit ":MM" or realistic 2-digit hour range with word boundary
    const hasMinutes = match[2] !== undefined || match[4] !== undefined;
    if (!hasMinutes && (h1 > 23 || h2 > 24 || h1 === h2)) continue;
    if (h1 > 23 || h2 > 24) continue;
    if (h2 === 24 && m2 > 0) continue;

    const fromMin = h1 * 60 + m1;
    let toMin = h2 * 60 + m2;
    if (toMin === 0 && fromMin > 0) toMin = 1440;
    if (toMin > fromMin) {
      ranges.push({ fromMin, toMin });
    }
  }
  return ranges;
}

function resolveCandidateDateStr(day, month, explicitYear, todayParts) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  let year = explicitYear || todayParts.year;
  if (!explicitYear) {
    if (todayParts.month === 12 && month === 1) year = todayParts.year + 1;
    else if (todayParts.month === 1 && month === 12) year = todayParts.year - 1;
  } else if (year < 100) {
    year += 2000;
  }
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function classifyDateStr(candidate, todayParts, tomorrowDateStr) {
  if (!candidate) return null;
  if (candidate === todayParts.dateStr) return 'today';
  if (candidate === tomorrowDateStr) return 'tomorrow';
  return 'other';
}

function extractDateFromFragment(fragment, todayParts, tomorrowDateStr) {
  const lower = fragment.toLowerCase();
  if (/(?:^|\s)завтра(?=$|[\s.,:;!?\)])/i.test(lower)) return 'tomorrow';
  if (/(?:^|\s)сьогодні(?=$|[\s.,:;!?\)])/i.test(lower)) return 'today';

  // Match "28 листопада [2026]" (avoid \b after Cyrillic since JS \b treats Cyrillic as \W)
  for (const [monthName, monthNum] of Object.entries(UKR_MONTHS)) {
    const rx = new RegExp(
      `(?:^|[^\\d])(\\d{1,2})\\s+${monthName}(?:\\s+(\\d{4}))?(?=$|[\\s.,:;!?\\)])`,
      'i'
    );
    const um = lower.match(rx);
    if (um) {
      const candidate = resolveCandidateDateStr(
        Number(um[1]),
        monthNum,
        um[2] ? Number(um[2]) : null,
        todayParts
      );
      return classifyDateStr(candidate, todayParts, tomorrowDateStr);
    }
  }

  // Match DD.MM or DD.MM.YYYY (Ukrainian dates always use 2-digit month 01..12, which avoids subqueues like 1.1..6.2)
  const dotMatch = lower.match(/(?:^|[^\d.])(\d{1,2})\.(0[1-9]|1[0-2])(?:\.(\d{4}|\d{2}))?(?![\d\-–—:]\d|\d)/);
  if (dotMatch) {
    const candidate = resolveCandidateDateStr(
      Number(dotMatch[1]),
      Number(dotMatch[2]),
      dotMatch[3] ? Number(dotMatch[3]) : null,
      todayParts
    );
    return classifyDateStr(candidate, todayParts, tomorrowDateStr);
  }

  return null;
}

function detectDateContext(line, todayParts, tomorrowDateStr) {
  if (!line) return null;
  // Never treat an individual subqueue time line (e.g. "Підчерга 1.1 – ...") as a date header
  if (/(?:підчерг|^\s*[1-6]\.[12]\b)/iu.test(line)) return null;
  // Strip parenthesized update timestamp e.g. "(оновлено, 23:50, 27.11.2026)" first
  // so the schedule target date ("на 28 листопада") always takes precedence.
  const withoutUpdateParen = line.replace(/\([^)]*оновлен[^)]*\)/giu, ' ');
  const primaryCtx = extractDateFromFragment(withoutUpdateParen, todayParts, tomorrowDateStr);
  if (primaryCtx) return primaryCtx;

  return extractDateFromFragment(line, todayParts, tomorrowDateStr);
}

function extractQueuesFromTable($, tableEl) {
  const found = {};
  const rows = $(tableEl).find('tr').toArray();
  if (rows.length < 2) return found;

  // Detect hour columns in header rows
  let hourCols = [];
  for (let r = 0; r < Math.min(3, rows.length); r++) {
    const cells = $(rows[r]).find('th, td').toArray();
    const mapped = [];
    let colCursor = 0;
    for (const cell of cells) {
      const span = Math.max(1, Number($(cell).attr('colspan') || 1));
      const txt = $(cell).text().replace(/\s+/g, ' ').trim();
      const hm = txt.match(/^([01]?\d|2[0-3])(?::00)?(?:\s*[-–]\s*([01]?\d|2[0-4])(?::00)?)?$/);
      if (hm) {
        const startHour = Number(hm[1]);
        mapped.push({ colStart: colCursor, colEnd: colCursor + span, hour: startHour });
      }
      colCursor += span;
    }
    if (mapped.length >= 12) {
      hourCols = mapped;
      break;
    }
  }

  for (const row of rows) {
    const cells = $(row).find('th, td').toArray();
    if (!cells.length) continue;

    // Identify subqueue in first 1-2 cells
    let rowTextHead = '';
    for (let i = 0; i < Math.min(2, cells.length); i++) {
      rowTextHead += ' ' + $(cells[i]).text();
    }
    const qMatch = rowTextHead.match(/\b([1-6]\.[12])\b/);
    if (!qMatch) continue;
    const queueId = qMatch[1];

    if (hourCols.length >= 12) {
      const ranges = [];
      let colCursor = 0;
      for (const cell of cells) {
        const span = Math.max(1, Number($(cell).attr('colspan') || 1));
        const colInfo = hourCols.find((h) => colCursor >= h.colStart && colCursor < h.colEnd);
        if (colInfo) {
          const cellText = $(cell).text().replace(/\s+/g, ' ').trim().toLowerCase();
          const cls = ($(cell).attr('class') || '').toLowerCase();
          const style = ($(cell).attr('style') || '').toLowerCase();
          const isOff =
            cls.includes('off') ||
            cls.includes('outage') ||
            cls.includes('red') ||
            cls.includes('black') ||
            cls.includes('dark') ||
            cls.includes('disable') ||
            style.includes('#ff') ||
            style.includes('#ef') ||
            style.includes('#dc') ||
            style.includes('#e5') ||
            style.includes('red') ||
            style.includes('gray') ||
            style.includes('grey') ||
            cellText === '-' ||
            cellText === '×' ||
            cellText === 'x' ||
            cellText === 'в' ||
            cellText.includes('відкл') ||
            cellText.includes('нема');
          if (isOff) {
            const startMin = colInfo.hour * 60;
            const endMin = Math.min(1440, (colInfo.hour + span) * 60);
            ranges.push({ fromMin: startMin, toMin: endMin });
          }
        }
        colCursor += span;
      }
      if (ranges.length > 0) {
        found[queueId] = ranges;
      }
    } else {
      // Text-based table row: subqueue in first cell, time ranges in remaining cells
      const restText = cells.slice(1).map((c) => $(c).text()).join(' ');
      const ranges = parseTimeRangesFromText(restText);
      if (ranges.length > 0) {
        found[queueId] = ranges;
      }
    }
  }
  return found;
}

function parseBlockQueuesAndLines($chunk, todayParts, tomorrowDateStr) {
  const sections = [];
  const createSection = (dateCtx = null, isAdditive = false) => ({
    dateCtx,
    isAdditive,
    queues: {},
    groupOnly: {},
    explicitNoOutages: false
  });

  let current = createSection(null, false);

  // Parse tables in this chunk first
  $chunk('table').each((_, tableEl) => {
    const contextText = $chunk(tableEl).prevAll('h1,h2,h3,h4,p,div').slice(0, 3).text();
    const tCtx = detectDateContext(contextText, todayParts, tomorrowDateStr);
    if (tCtx && !current.dateCtx) current.dateCtx = tCtx;
    const parsedTable = extractQueuesFromTable($chunk, tableEl);
    for (const [q, ranges] of Object.entries(parsedTable)) {
      if (ranges.length > 0) {
        current.queues[q] = ranges;
      }
    }
  });

  const blockHtml = $chunk.html()
    .replace(/<\/(p|div|li|tr|h1|h2|h3|h4|h5|h6|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n');
  const cleanText = cheerio.load(blockHtml).text();
  const lines = cleanText
    .split(/\r?\n+/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const maybeDate = detectDateContext(line, todayParts, tomorrowDateStr);
    if (maybeDate && line.length < 180) {
      const hasAnyQueueAlready =
        Object.keys(current.queues).length > 0 || Object.keys(current.groupOnly).length > 0;
      if (hasAnyQueueAlready && current.dateCtx && maybeDate !== current.dateCtx) {
        sections.push(current);
        current = createSection(maybeDate, false);
      } else {
        current.dateCtx = maybeDate;
      }
    }

    if (/додатков\p{L}*\s+(?:годин|відключен)|додано\s+годин/iu.test(line)) {
      current.isAdditive = true;
    }
    if (
      /погодинн\p{L}*\s+відключен\p{L}*\s+не\s+(?:застосов|плану|передбач|ввод)/iu.test(line) ||
      /графік\p{L}*\s+не\s+ді(?:ють|є)/iu.test(line) ||
      /без\s+обмежень/iu.test(line)
    ) {
      current.explicitNoOutages = true;
    }

    const subMatch =
      line.match(/(?:підчерг[аи]|черг[аи]|п\/ч)?\s*\b([1-6]\.[12])\b(?:\.|\s|$|[:\-–—\)\(,])/i) ||
      line.match(/^\s*([1-6]\.[12])\b/);

    if (subMatch) {
      const queueId = subMatch[1];
      const segmentText = line
        .slice(line.indexOf(queueId) + queueId.length)
        .replace(/^[\.\s:\-–—\)]+/, '');
      let ranges = parseTimeRangesFromText(segmentText);

      if (ranges.length === 0 && i + 1 < lines.length && !/\b[1-6]\.[12]\b/.test(lines[i + 1])) {
        ranges = parseTimeRangesFromText(lines[i + 1]);
      }

      if (ranges.length > 0) {
        current.queues[queueId] = current.queues[queueId]
          ? [...current.queues[queueId], ...ranges]
          : ranges;
      }
      continue;
    }

    const mainMatch = line.match(/(?:черг[аи]\s*([1-6])|([1-6])\s*черг[аи])(?![\.\d])/i);
    if (mainMatch) {
      const g = mainMatch[1] || mainMatch[2];
      const ranges = parseTimeRangesFromText(line);
      if (ranges.length > 0) {
        current.groupOnly[g] = current.groupOnly[g]
          ? [...current.groupOnly[g], ...ranges]
          : ranges;
      }
    }
  }

  sections.push(current);

  return sections
    .map((sec) => {
      for (const [g, ranges] of Object.entries(sec.groupOnly)) {
        for (const sub of ['1', '2']) {
          const q = `${g}.${sub}`;
          if (!sec.queues[q]) sec.queues[q] = ranges;
        }
      }
      return sec;
    })
    .filter((sec) => Object.keys(sec.queues).length > 0 || sec.explicitNoOutages);
}

function assembleDayQueues(blocksForDay) {
  if (!blocksForDay || blocksForDay.length === 0) return {};

  const fullIdx = blocksForDay.findIndex((b) => Object.keys(b.queues).length >= 6);
  const merged = {};

  if (fullIdx !== -1) {
    for (const [q, ranges] of Object.entries(blocksForDay[fullIdx].queues)) {
      merged[q] = [...ranges];
    }
    // Apply partial/delta updates posted above the latest full block (oldest-above -> newest)
    for (let idx = fullIdx - 1; idx >= 0; idx--) {
      const partial = blocksForDay[idx];
      for (const [q, ranges] of Object.entries(partial.queues)) {
        if (partial.isAdditive && merged[q]) {
          merged[q] = [...merged[q], ...ranges];
        } else {
          merged[q] = [...ranges];
        }
      }
    }
    return merged;
  }

  // Only partial updates found: combine chronologically from bottom (older) to top (newer)
  for (let idx = blocksForDay.length - 1; idx >= 0; idx--) {
    const partial = blocksForDay[idx];
    for (const [q, ranges] of Object.entries(partial.queues)) {
      if (partial.isAdditive && merged[q]) {
        merged[q] = [...merged[q], ...ranges];
      } else {
        merged[q] = [...ranges];
      }
    }
  }
  return merged;
}

function extractQueuesFromHtml(html, todayParts, tomorrowDateStr) {
  const $ = cheerio.load(html);
  const links = $('a[href]')
    .toArray()
    .map((a) => ({
      href: $(a).attr('href') || '',
      text: $(a).text().replace(/\s+/g, ' ').trim()
    }));

  $('script, style, noscript, svg, header, nav, footer, aside').remove();

  const contentRoot = $('.post, .page__content .content-main, main, article').first();
  const rootHtml = contentRoot.length ? contentRoot.html() : $.html();
  const hrChunks = rootHtml.split(/<hr\s*\/?>/i).filter((chunk) => chunk.trim().length > 0);

  const allSections = [];
  for (const chunkHtml of hrChunks) {
    const $chunk = cheerio.load(`<div id="__chunk">${chunkHtml}</div>`);
    const parsedSections = parseBlockQueuesAndLines($chunk, todayParts, tomorrowDateStr);
    allSections.push(...parsedSections);
  }

  const todaySections = allSections.filter((s) => s.dateCtx === 'today');
  const tomorrowSections = allSections.filter((s) => s.dateCtx === 'tomorrow');

  const todayQueues = assembleDayQueues(todaySections);
  const tomorrowQueues = assembleDayQueues(tomorrowSections);
  const explicitNoOutages = todaySections.some((s) => s.explicitNoOutages);

  return {
    todayQueues,
    tomorrowQueues,
    explicitNoOutages,
    links
  };
}

async function fetchPage(url, timeoutMs = 20000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'uk-UA,uk;q=0.9,en;q=0.5',
        'Referer': 'https://hoe.com.ua/'
      }
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

function buildFinalQueues(parsedRangesByQueue, prevStatus, nowParts, nowIso) {
  const previousDay = findDayRecord(prevStatus, nowParts.dateStr);
  const sameDay = Boolean(previousDay && previousDay.sourceStatus !== 'mock' && prevStatus?.sourceStatus !== 'mock');
  const queues = {};

  for (const q of ALL_QUEUES) {
    const hasSchedule = Object.prototype.hasOwnProperty.call(parsedRangesByQueue, q);
    const ranges = parsedRangesByQueue[q] || [];
    const timeline = hasSchedule ? buildTimelineFromOutages(ranges) : [];
    const evaluated = timeline.length
      ? evaluateTimelineAtMinute(timeline, nowParts.nowMinutes)
      : { isLightOn: null, currentPeriod: null, nextChangeAt: null };
    const prevQueue = previousDay?.queues?.[q] || null;
    const shift = hasSchedule
      ? computeShiftState(timeline, prevQueue, nowParts.nowMinutes, sameDay, nowIso)
      : { shifted: false, previousEnd: null, previousStart: null, shiftDetectedAt: null };

    const queueData = {
      isLightOn: evaluated.isLightOn,
      currentPeriod: evaluated.currentPeriod,
      nextChangeAt: evaluated.nextChangeAt,
      shifted: shift.shifted,
      previousEnd: shift.previousEnd,
      ...(shift.previousStart ? { previousStart: shift.previousStart } : {}),
      shiftDetectedAt: shift.shiftDetectedAt,
      timeline
    };
    queues[q] = hasSchedule ? addOutageHistory(queueData, prevQueue) : { ...queueData, outages: [] };
  }

  return queues;
}

function generateMockPayload() {
  const now = new Date();
  const nowIso = formatKyivIso(now);
  const nowParts = getKyivTimeParts(now);

  // Anchor a guaranteed active outage + shift on 1.1 at any time of day
  let demoStartMin = 12 * 60;
  let demoPrevEndMin = 16 * 60;
  let demoNewEndMin = 17 * 60;

  if (nowParts.nowMinutes < demoStartMin || nowParts.nowMinutes >= demoNewEndMin) {
    const startH = Math.max(0, nowParts.hour - 1);
    const prevEndH = Math.min(23, nowParts.hour + 1);
    const newEndH = Math.min(24, prevEndH + 1);
    demoStartMin = startH * 60;
    demoPrevEndMin = prevEndH * 60;
    demoNewEndMin = newEndH * 60;
    if (demoNewEndMin <= demoPrevEndMin) {
      demoPrevEndMin = Math.max(demoStartMin + 60, demoNewEndMin - 60);
    }
  }

  const demoOutagesByQueue = {
    '1.1': [
      ...(demoStartMin > 360 ? [{ fromMin: 180, toMin: 360 }] : []),
      { fromMin: demoStartMin, toMin: demoNewEndMin },
      ...(demoNewEndMin < 1260 ? [{ fromMin: 1260, toMin: 1440 }] : [])
    ],
    '1.2': [{ fromMin: 360, toMin: 600 }, { fromMin: 960, toMin: 1200 }],
    '2.1': [{ fromMin: 0, toMin: 240 }, { fromMin: demoStartMin, toMin: demoNewEndMin }],
    '2.2': [{ fromMin: 240, toMin: 480 }, { fromMin: 780, toMin: 1020 }, { fromMin: 1320, toMin: 1440 }],
    '3.1': [{ fromMin: 480, toMin: 720 }, { fromMin: 1080, toMin: 1320 }],
    '3.2': [{ fromMin: 120, toMin: 360 }, { fromMin: 660, toMin: 900 }],
    '4.1': [{ fromMin: demoStartMin, toMin: demoNewEndMin }, { fromMin: 1200, toMin: 1380 }],
    '4.2': [{ fromMin: 300, toMin: 540 }, { fromMin: 900, toMin: 1140 }],
    '5.1': [{ fromMin: 60, toMin: 300 }, { fromMin: 720, toMin: 960 }, { fromMin: 1260, toMin: 1440 }],
    '5.2': [{ fromMin: 420, toMin: 660 }, { fromMin: 1020, toMin: 1260 }],
    '6.1': [{ fromMin: demoStartMin, toMin: demoNewEndMin }],
    '6.2': [{ fromMin: 180, toMin: 420 }, { fromMin: 840, toMin: 1080 }]
  };

  const shiftedQueues = new Set(['1.1', '2.1', '4.1', '6.1']);
  const queues = {};

  for (const q of ALL_QUEUES) {
    const timeline = buildTimelineFromOutages(demoOutagesByQueue[q]);
    const evaluated = evaluateTimelineAtMinute(timeline, nowParts.nowMinutes);
    const isShifted = shiftedQueues.has(q);

    queues[q] = {
      isLightOn: evaluated.isLightOn,
      currentPeriod: evaluated.currentPeriod,
      nextChangeAt: evaluated.nextChangeAt,
      shifted: isShifted,
      previousEnd: isShifted ? minutesToHHMM(demoPrevEndMin) : null,
      shiftDetectedAt: isShifted ? nowIso : null,
      timeline,
      outages: normalizeOutages(demoOutagesByQueue[q])
    };
  }

  return {
    updatedAt: nowIso,
    date: nowParts.dateStr,
    timezone: TIMEZONE,
    source: PRIMARY_URL,
    sourceStatus: 'mock',
    region: 'Хмельницька область',
    queues,
    tomorrow: null
  };
}

async function runLiveScrape() {
  const now = new Date();
  const nowIso = formatKyivIso(now);
  const nowParts = getKyivTimeParts(now);
  const tomorrowDateStr = getKyivTomorrowDateStr(now);
  const prevStatus = readExistingStatus();

  try {
    console.log(`[scraper] Fetching ${PRIMARY_URL} ...`);
    const mainHtml = await fetchPage(PRIMARY_URL);
    const mainParsed = extractQueuesFromHtml(mainHtml, nowParts, tomorrowDateStr);

    let todayQueues = { ...mainParsed.todayQueues };
    let tomorrowQueues = { ...mainParsed.tomorrowQueues };
    let explicitNoOutages = mainParsed.explicitNoOutages;

    // If main page links to recent outage posts and didn't list all subqueues directly
    if (Object.keys(todayQueues).length < 6) {
      const candidateLinks = mainParsed.links
        .filter((l) => /\/post\//i.test(l.href))
        .filter((l) => /(погодин|графік|відключ|гпв|змін)/i.test(`${l.text} ${l.href}`))
        .slice(0, 4)
        .map((l) => (l.href.startsWith('http') ? l.href : `https://hoe.com.ua${l.href.startsWith('/') ? '' : '/'}${l.href}`));

      // Also check news listing if no links found directly
      if (candidateLinks.length === 0) {
        try {
          const newsHtml = await fetchPage(NEWS_URL);
          const $news = cheerio.load(newsHtml);
          $news('a[href*="/post/"]').each((_, el) => {
            const href = $news(el).attr('href') || '';
            const txt = $news(el).text();
            if (/(погодин|графік|відключ|гпв|змін)/i.test(txt) && candidateLinks.length < 4) {
              const full = href.startsWith('http') ? href : `https://hoe.com.ua${href.startsWith('/') ? '' : '/'}${href}`;
              if (!candidateLinks.includes(full)) candidateLinks.push(full);
            }
          });
        } catch (newsErr) {
          console.warn('[scraper] News listing fetch skipped:', newsErr.message);
        }
      }

      for (const postUrl of candidateLinks) {
        try {
          console.log(`[scraper] Checking related post: ${postUrl}`);
          const postHtml = await fetchPage(postUrl);
          const postParsed = extractQueuesFromHtml(postHtml, nowParts, tomorrowDateStr);
          for (const [q, ranges] of Object.entries(postParsed.todayQueues)) {
            if (!todayQueues[q]) todayQueues[q] = ranges;
          }
          for (const [q, ranges] of Object.entries(postParsed.tomorrowQueues)) {
            if (!tomorrowQueues[q]) tomorrowQueues[q] = ranges;
          }
          if (postParsed.explicitNoOutages) explicitNoOutages = true;
          if (Object.keys(todayQueues).length >= 12) break;
        } catch (postErr) {
          console.warn(`[scraper] Related post error (${postUrl}):`, postErr.message);
        }
      }
    }

    const parsedCount = Object.keys(todayQueues).length;
    console.log(`[scraper] Parsed today subqueues: ${parsedCount}/12, tomorrow: ${Object.keys(tomorrowQueues).length}/12`);

    if (parsedCount === 0 && Object.keys(tomorrowQueues).length === 0 && !explicitNoOutages) {
      throw new Error('Parsed 0 subqueues and no explicit no-outages banner found (possible image-only update or layout change)');
    }

    if (parsedCount === 0 && explicitNoOutages) {
      for (const q of ALL_QUEUES) todayQueues[q] = [];
    }
    const queues = buildFinalQueues(todayQueues, prevStatus, nowParts, nowIso);
    const payload = {
      updatedAt: nowIso,
      date: nowParts.dateStr,
      timezone: TIMEZONE,
      source: PRIMARY_URL,
      sourceStatus: explicitNoOutages && parsedCount === 0 ? 'no_outages' : 'live',
      region: 'Хмельницька область',
      queues,
      tomorrow: null
    };

    if (Object.keys(tomorrowQueues).length > 0) {
      const tomorrowMap = {};
      const previousTomorrow = findDayRecord(prevStatus, tomorrowDateStr);
      for (const q of ALL_QUEUES) {
        const hasSchedule = Object.prototype.hasOwnProperty.call(tomorrowQueues, q);
        const timeline = hasSchedule ? buildTimelineFromOutages(tomorrowQueues[q]) : [];
        const queueData = { timeline };
        tomorrowMap[q] = hasSchedule
          ? addOutageHistory(queueData, previousTomorrow?.queues?.[q])
          : { ...queueData, outages: [] };
      }
      payload.tomorrow = {
        date: tomorrowDateStr,
        queues: tomorrowMap
      };
    }

    writeStatus(payload);
    console.log(`[scraper] Updated ${OUTPUT_PATH} (${payload.sourceStatus})`);
  } catch (err) {
    console.warn('[scraper] Live scrape fallback triggered:', err.message);

    const canReusePreviousData = prevStatus && !['fallback_empty', 'mock'].includes(prevStatus.sourceStatus);
    const previousToday = canReusePreviousData ? findDayRecord(prevStatus, nowParts.dateStr) : null;
    const previousTomorrow = canReusePreviousData ? findDayRecord(prevStatus, tomorrowDateStr) : null;
    const previousQueues = previousToday?.queues || {};
    const refreshedQueues = {};
    for (const q of ALL_QUEUES) {
      const oldQueue = previousQueues[q];
      const oldTimeline = Array.isArray(oldQueue) ? oldQueue : oldQueue?.timeline;
      const timeline = Array.isArray(oldTimeline) ? oldTimeline : [];
      const evaluated = timeline.length ? evaluateTimelineAtMinute(timeline, nowParts.nowMinutes) : null;
      refreshedQueues[q] = {
        isLightOn: evaluated?.isLightOn ?? null,
        currentPeriod: evaluated?.currentPeriod ?? null,
        nextChangeAt: evaluated?.nextChangeAt ?? null,
        shifted: Boolean(!Array.isArray(oldQueue) && oldQueue?.shifted),
        previousEnd: !Array.isArray(oldQueue) ? (oldQueue?.previousEnd || null) : null,
        ...(!Array.isArray(oldQueue) && oldQueue?.previousStart ? { previousStart: oldQueue.previousStart } : {}),
        shiftDetectedAt: !Array.isArray(oldQueue) ? (oldQueue?.shiftDetectedAt || null) : null,
        timeline,
        outages: getQueueOutages(oldQueue),
        ...(Array.isArray(oldQueue?.previousOutages)
          ? { previousOutages: normalizeOutages(oldQueue.previousOutages) }
          : {})
      };
    }
    const hasCachedSchedule = Object.values(refreshedQueues).some((queue) => queue.timeline.length > 0);
    const fallbackPayload = {
      updatedAt: nowIso,
      date: nowParts.dateStr,
      timezone: TIMEZONE,
      source: PRIMARY_URL,
      sourceStatus: hasCachedSchedule || previousTomorrow ? 'cached_fallback' : 'fallback_empty',
      lastError: err.message,
      region: 'Хмельницька область',
      queues: refreshedQueues,
      tomorrow: previousTomorrow
    };
    writeStatus(fallbackPayload);
    console.log('[scraper] Preserved only schedules matching Kyiv calendar dates.');
  }
}

async function main() {
  const isMock = process.argv.includes('--mock');
  if (isMock) {
    const payload = generateMockPayload();
    writeStatus(payload);
    console.log(`[scraper] Mock schedule generated at ${OUTPUT_PATH} (updatedAt=${payload.updatedAt})`);
    return;
  }
  await runLiveScrape();
}

main().catch((err) => {
  console.error('[scraper] Fatal error:', err);
  process.exit(1);
});
