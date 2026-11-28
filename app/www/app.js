(() => {
  const config = window.SVITLO_CONFIG;
  const KYIV_TIME_ZONE = "Europe/Kyiv";
  const kyivDateTimeFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: KYIV_TIME_ZONE,
    calendar: "gregory",
    numberingSystem: "latn",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });
  const queueNames = Array.from({ length: 6 }, (_, index) => [`${index + 1}.1`, `${index + 1}.2`]).flat();
  const savedQueue = localStorage.getItem("selectedQueue") || localStorage.getItem("svitlo.queue") || "1.1";
  const state = {
    data: null,
    dayRecords: new Map(),
    queue: queueNames.includes(savedQueue) ? savedQueue : "1.1",
    day: "today",
    warn15MinEnabled: localStorage.getItem("svitlo.warn15MinEnabled") !== "false",
    timer: null,
    toastTimer: null,
    nativeSignature: ""
  };
  const $ = (id) => document.getElementById(id);
  const elements = {
    hero: $("heroCard"), status: $("statusBadge"), heroCaption: $("heroCaption"), nextEvent: $("nextEvent"),
    countdown: $("countdown"), progress: $("progressFill"), periodStart: $("periodStart"), periodEnd: $("periodEnd"),
    progressTrack: document.querySelector(".progress-track"), progressLegend: document.querySelector(".progress-legend"),
    updated: $("updatedLabel"), balance: $("balance"), date: $("scheduleDate"), timeline: $("timeline"),
    intervals: $("intervalList"), intervalCount: $("intervalCount"), tomorrowDot: $("tomorrowDot"),
    scheduleEmpty: $("scheduleEmpty"), scheduleEmptyText: $("scheduleEmptyText"),
    timelineCard: $("timelineCard"), intervalsSection: $("intervalsSection"),
    toast: $("toast"), queueDialog: $("queueDialog")
  };
  const queues = (data) => data && data.queues && typeof data.queues === "object" ? data.queues : {};
  const queueHistoryPrefix = "svitlo.schedule.";

  function queueHistoryKey(date, queue) {
    return `${queueHistoryPrefix}${date}.${queue}`;
  }

  function clearExpiredQueueHistory() {
    const today = kyivCalendarDates().kyivTodayStr;
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      const match = key && key.startsWith(queueHistoryPrefix)
        ? /^svitlo\.schedule\.(\d{4}-\d{2}-\d{2})\./.exec(key)
        : null;
      if (match && match[1] < today) localStorage.removeItem(key);
    }
  }

  function kyivDateTimeParts(date = new Date()) {
    const parts = {};
    for (const part of kyivDateTimeFormatter.formatToParts(date)) {
      if (part.type !== "literal") parts[part.type] = part.value;
    }
    const hour = Number(parts.hour);
    const minute = Number(parts.minute);
    const second = Number(parts.second);
    return {
      year: Number(parts.year),
      month: Number(parts.month),
      day: Number(parts.day),
      hour,
      minute,
      second,
      totalMinutes: hour * 60 + minute + second / 60,
      dateStr: `${parts.year}-${parts.month}-${parts.day}`
    };
  }

  function addKyivDays(dateStr, days) {
    const [year, month, day] = dateStr.split("-").map(Number);
    return kyivDateTimeParts(new Date(Date.UTC(year, month - 1, day + days, 12))).dateStr;
  }

  function kyivDateTimeToTimestamp(dateStr, minute) {
    const targetDate = minute >= 1440 ? addKyivDays(dateStr, 1) : dateStr;
    const targetMinute = minute >= 1440 ? 0 : minute;
    const [year, month, day] = targetDate.split("-").map(Number);
    const hour = Math.floor(targetMinute / 60);
    const mins = targetMinute % 60;
    const targetAsUtc = Date.UTC(year, month - 1, day, hour, mins);
    let timestamp = targetAsUtc;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const local = kyivDateTimeParts(new Date(timestamp));
      const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second);
      const correction = targetAsUtc - localAsUtc;
      if (!correction) break;
      timestamp += correction;
    }
    return timestamp;
  }

  function formatKyivTime(date) {
    const parts = kyivDateTimeParts(date);
    return `${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")}`;
  }

  function getDay(date) {
    const dates = kyivCalendarDates();
    return date === "tomorrow" ? dates.kyivTomorrowStr : dates.kyivTodayStr;
  }

  function kyivCalendarDates() {
    const kyivTodayStr = kyivDateTimeParts().dateStr;
    return {
      kyivTodayStr,
      kyivTomorrowStr: addKyivDays(kyivTodayStr, 1)
    };
  }

  function isCalendarDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
    const [year, month, day] = value.split("-").map(Number);
    return kyivDateTimeParts(new Date(Date.UTC(year, month - 1, day, 12))).dateStr === value;
  }

  function collectDayRecords(data) {
    const candidates = [];
    const add = (value, dateKey = null) => {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        candidates.push(!value.date && dateKey ? { ...value, date: dateKey } : value);
      }
    };
    add(data);
    add(data?.today);
    add(data?.tomorrow);
    if (Array.isArray(data?.days)) {
      data.days.forEach(add);
    } else if (data?.days && typeof data.days === "object") {
      for (const [dateKey, value] of Object.entries(data.days)) add(value, dateKey);
    }
    if (data && typeof data === "object" && !Array.isArray(data)) {
      for (const [key, value] of Object.entries(data)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(key)) add(value, key);
      }
    }

    const { kyivTodayStr } = kyivCalendarDates();
    const byDate = new Map();
    for (const candidate of candidates) {
      if (isCalendarDate(candidate.date) && candidate.date >= kyivTodayStr) {
        byDate.set(candidate.date, candidate);
      }
    }
    return byDate;
  }

  function setScheduleData(data) {
    state.data = data;
    state.dayRecords = collectDayRecords(data);
    clearExpiredQueueHistory();
  }

  function dayData(day = state.day) {
    const targetDate = getDay(day);
    const { kyivTodayStr } = kyivCalendarDates();
    for (const date of state.dayRecords.keys()) {
      if (date < kyivTodayStr) state.dayRecords.delete(date);
    }
    const source = state.dayRecords.get(targetDate);
    const queueData = source ? queues(source)[state.queue] : null;
    let raw = Array.isArray(queueData) ? queueData : queueData?.timeline;
    const legacy = queueData?.[day];
    if (!Array.isArray(raw) || raw.length === 0) {
      raw = Array.isArray(legacy) ? legacy : legacy?.intervals || queueData?.intervals;
    }
    const sourceStatus = source?.sourceStatus || state.data?.sourceStatus;
    const sourceAvailable = !["fallback_empty", "mock"].includes(sourceStatus);
    const intervals = Array.isArray(raw)
      ? raw.map((item) => ({
        start: item.from || item.start,
        end: item.to || item.end,
        state: item.state || (typeof item.on === "boolean" ? (item.on ? "on" : "off") : item.status)
      }))
      : legacy?.intervals || queueData?.intervals || [];
    const normalized = normalizeIntervals(intervals);
    const outages = normalizeOutages(
      Array.isArray(queueData?.outages)
        ? queueData.outages
        : normalized.filter((item) => !item.on).map((item) => ({ from: formatTime(item.start), to: formatTime(item.end, true) }))
    );
    const hasSchedule = Boolean(source && sourceAvailable && normalized.length > 0);
    let previousOutages = Array.isArray(queueData?.previousOutages)
      ? normalizeOutages(queueData.previousOutages)
      : null;
    if (source && hasSchedule) {
      const key = queueHistoryKey(targetDate, state.queue);
      let saved = null;
      try {
        saved = JSON.parse(localStorage.getItem(key) || "null");
      } catch (error) {
        console.warn("Saved queue history is invalid", error);
        localStorage.removeItem(key);
      }
      if (saved?.date === targetDate && Array.isArray(saved.outages)) {
        const savedOutages = normalizeOutages(saved.outages);
        if (previousOutages === null) {
          previousOutages = JSON.stringify(savedOutages) !== JSON.stringify(outages)
            ? savedOutages
            : Array.isArray(saved.previousOutages) ? normalizeOutages(saved.previousOutages) : null;
        }
      }
      const history = {
        date: targetDate,
        outages,
        ...(previousOutages ? { previousOutages } : {})
      };
      if (localStorage.getItem(key) !== JSON.stringify(history)) {
        localStorage.setItem(key, JSON.stringify(history));
      }
    }
    return {
      date: targetDate,
      published: hasSchedule,
      intervals,
      outages,
      previousOutages: previousOutages || []
    };
  }

  function toMinute(value, isEnd = false) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(value || "");
    if (!match) return NaN;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    if (hours === 24 && minutes === 0 && isEnd) return 1440;
    return hours <= 23 && minutes < 60 ? hours * 60 + minutes : NaN;
  }

  function normalizeIntervals(intervals) {
    return intervals.map((item) => {
      const start = toMinute(item.start);
      const end = toMinute(item.end, true);
      const raw = String(item.state || item.status || "").toLowerCase();
      const on = raw === "on" || raw === "light" || raw === "true" || raw === "є";
      const validState = on || raw === "off" || raw === "dark" || raw === "false" || raw === "немає";
      return { start, end, on, valid: validState && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= 1440 && start < end };
    }).filter((item) => item.valid).sort((a, b) => a.start - b.start).reduce((merged, item) => {
      const previous = merged[merged.length - 1];
      if (previous && previous.end === item.start && previous.on === item.on) {
        previous.end = item.end;
      } else {
        merged.push({ ...item });
      }
      return merged;
    }, []);
  }

  function normalizeOutages(outages) {
    const intervals = Array.isArray(outages) ? outages : [];
    return normalizeIntervals(intervals.map((item) => ({
      start: item.from || item.start,
      end: item.to || item.end,
      state: "off"
    }))).filter((item) => !item.on).map((item) => ({
      from: formatTime(item.start),
      to: formatTime(item.end, true)
    }));
  }

  function formatTime(minute, isEnd = false) {
    if (isEnd && minute === 1440) return "24:00";
    const normalized = ((minute % 1440) + 1440) % 1440;
    return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
  }

  function formatDuration(minutes) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `${hours} год${hours === 1 ? "" : hours >= 2 && hours <= 4 ? "и" : "ин"}${rest ? ` ${rest} хв` : ""}`;
  }

  function currentMinute() {
    return kyivDateTimeParts().totalMinutes;
  }

  function absoluteTimeline() {
    const result = [];
    for (const day of ["today", "tomorrow"]) {
      const schedule = dayData(day);
      if (!schedule.published) continue;
      for (const segment of normalizeIntervals(schedule.intervals)) {
        const startTimestamp = kyivDateTimeToTimestamp(schedule.date, segment.start);
        const endTimestamp = kyivDateTimeToTimestamp(schedule.date, segment.end);
        if (endTimestamp > startTimestamp) {
          result.push({ ...segment, startTimestamp, endTimestamp, date: schedule.date });
        }
      }
    }
    result.sort((left, right) => left.startTimestamp - right.startTimestamp);
    return result.reduce((merged, segment) => {
      const previous = merged[merged.length - 1];
      if (previous && previous.endTimestamp === segment.startTimestamp && previous.on === segment.on) {
        previous.endTimestamp = segment.endTimestamp;
      } else {
        merged.push({ ...segment });
      }
      return merged;
    }, []);
  }

  function nextOutage(nowTimestamp = Date.now()) {
    const timeline = absoluteTimeline();
    const targetIndex = timeline.findIndex((segment) => !segment.on && segment.startTimestamp > nowTimestamp);
    if (targetIndex < 0) return null;
    const target = timeline[targetIndex];
    const previousLight = timeline.slice(0, targetIndex).reverse().find((segment) => segment.on);
    const startParts = kyivDateTimeParts(new Date(target.startTimestamp));
    return {
      day: startParts.dateStr === getDay("today") ? "today" : "tomorrow",
      date: startParts.dateStr,
      timestamp: target.startTimestamp,
      periodStart: previousLight?.startTimestamp || kyivDateTimeToTimestamp(startParts.dateStr, 0),
      minute: startParts.totalMinutes
    };
  }

  function formatOutageDate(timestamp, dateStr) {
    const label = dateStr === getDay("today") ? "Сьогодні" : "Завтра";
    const date = new Date(timestamp);
    const time = formatKyivTime(date);
    const dateText = new Intl.DateTimeFormat("uk-UA", {
      timeZone: KYIV_TIME_ZONE,
      day: "numeric",
      month: "short"
    }).format(date);
    return `${time} • ${label}, ${dateText}`;
  }

  function render() {
    updateDayTabs();
    const schedule = dayData();
    const segments = normalizeIntervals(schedule.intervals);
    const todaySchedule = dayData("today");
    const todaySegments = normalizeIntervals(todaySchedule.intervals);
    const tomorrowSchedule = dayData("tomorrow");
    const hasSchedule = schedule.published && segments.length > 0;
    const hasTodaySchedule = todaySchedule.published && todaySegments.length > 0;
    const hasTomorrowSchedule = tomorrowSchedule.published && normalizeIntervals(tomorrowSchedule.intervals).length > 0;
    const now = currentMinute();
    const nowTimestamp = Date.now();
    const isViewingToday = state.day === "today";
    const active = todaySegments.find((item) => now >= item.start && now < item.end);
    const next = todaySegments.find((item) => item.start > now);
    const onMinutes = segments.filter((item) => item.on).reduce((sum, item) => sum + item.end - item.start, 0);
    const offMinutes = segments.filter((item) => !item.on).reduce((sum, item) => sum + item.end - item.start, 0);
    const currentIsOn = active ? active.on : next ? !next.on : null;
    const statusText = !hasTodaySchedule
      ? "Немає графіка"
      : currentIsOn === null ? "Немає даних" : currentIsOn ? "Світло є" : "Світла немає";
    const off = hasTodaySchedule && currentIsOn === false;
    elements.hero.className = `hero-card ${hasTodaySchedule ? off ? "state-off" : "state-on" : "state-unknown"}`;
    elements.status.innerHTML = `<i></i><span>${statusText}</span>`;
    const target = hasTodaySchedule ? nextOutage() : null;
    if (!hasTodaySchedule) {
      elements.heroCaption.textContent = "Статус черги";
      elements.nextEvent.textContent = "Немає графіка на сьогодні";
      elements.countdown.hidden = true;
      elements.progressTrack.hidden = true;
      elements.progressLegend.hidden = true;
      elements.progress.style.width = "0%";
      elements.periodStart.textContent = "—";
      elements.periodEnd.textContent = "—";
    } else if (target) {
      elements.heroCaption.textContent = "Наступне вимкнення";
      elements.countdown.hidden = false;
      elements.progressTrack.hidden = false;
      elements.progressLegend.hidden = false;
      elements.nextEvent.textContent = formatOutageDate(target.timestamp, target.date);
      elements.countdown.textContent = countdown(Math.max(0, Math.floor((target.timestamp - nowTimestamp) / 1000)));
      const duration = target.timestamp - target.periodStart;
      elements.progress.style.width = `${duration > 0
        ? Math.max(0, Math.min(100, ((nowTimestamp - target.periodStart) / duration) * 100))
        : 0}%`;
      const periodStart = kyivDateTimeParts(new Date(target.periodStart));
      elements.periodStart.textContent = formatTime(periodStart.totalMinutes);
      elements.periodEnd.textContent = formatTime(target.minute);
    } else if (hasTodaySchedule && hasTomorrowSchedule) {
      elements.heroCaption.textContent = "Наступне вимкнення";
      elements.nextEvent.textContent = "Вимкнень не заплановано";
      elements.countdown.hidden = true;
      elements.progressTrack.hidden = true;
      elements.progressLegend.hidden = true;
      elements.progress.style.width = "0%";
      elements.periodStart.textContent = "—";
      elements.periodEnd.textContent = "—";
    } else {
      elements.heroCaption.textContent = "Наступне вимкнення";
      elements.nextEvent.textContent = "Графік на завтра ще не опубліковано";
      elements.countdown.textContent = "--:--:--";
      elements.countdown.hidden = true;
      elements.progressTrack.hidden = true;
      elements.progressLegend.hidden = true;
      elements.progress.style.width = "0%";
      elements.periodStart.textContent = "—";
      elements.periodEnd.textContent = "—";
    }

    const knownTotal = onMinutes + offMinutes;
    elements.balance.hidden = !hasSchedule;
    elements.balance.innerHTML = hasSchedule && knownTotal
      ? `Зі світлом: ${formatDuration(onMinutes)} <span>•</span> Без світла: ${formatDuration(offMinutes)}`
      : "Зі світлом: — <span>•</span> Без світла: —";
    elements.scheduleEmpty.hidden = hasSchedule;
    elements.scheduleEmptyText.textContent = state.day === "today" ? "Немає графіка" : "Немає графіка на завтра";
    elements.timelineCard.hidden = !hasSchedule;
    elements.intervalsSection.hidden = !hasSchedule;
    elements.date.textContent = schedule.date;
    elements.tomorrowDot.hidden = !hasTomorrowSchedule;
    elements.updated.textContent = state.data?.updatedAt
      ? `Оновлено ${formatKyivTime(new Date(state.data.updatedAt))}`
      : "Графік не оновлено";
    renderTimeline(segments, now, isViewingToday);
    renderIntervals(segments, schedule);
    updateNative();
  }

  function updateDayTabs() {
    $("todayTab").classList.toggle("active", state.day === "today");
    $("tomorrowTab").classList.toggle("active", state.day === "tomorrow");
    $("todayTab").setAttribute("aria-selected", String(state.day === "today"));
    $("tomorrowTab").setAttribute("aria-selected", String(state.day === "tomorrow"));
  }

  let lastKyivTodayStr = kyivCalendarDates().kyivTodayStr;
  function clockTick() {
    const { kyivTodayStr } = kyivCalendarDates();
    if (kyivTodayStr !== lastKyivTodayStr) {
      lastKyivTodayStr = kyivTodayStr;
      state.day = "today";
      if (state.data) state.dayRecords = collectDayRecords(state.data);
      clearExpiredQueueHistory();
      state.nativeSignature = "";
      render();
      fetchSchedule({ silent: true });
      return;
    }
    render();
  }

  function countdown(total) {
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }

  function renderTimeline(segments, now, showNow) {
    elements.timeline.replaceChildren();
    for (const segment of segments) {
      const bar = document.createElement("span");
      bar.className = `timeline-segment ${segment.on ? "on" : "off"}`;
      bar.style.left = `${segment.start / 14.4}%`;
      bar.style.width = `${(segment.end - segment.start) / 14.4}%`;
      elements.timeline.append(bar);
    }
    if (showNow && now < 1440) {
      const marker = document.createElement("span");
      marker.className = "now-marker";
      marker.style.left = `${now / 14.4}%`;
      elements.timeline.append(marker);
    }
  }

  function compareOutages(previous, current) {
    const changed = new Map();
    const cancelled = [];
    const usedCurrent = new Set();
    const minuteRange = (outage) => ({
      start: toMinute(outage.from),
      end: toMinute(outage.to, true)
    });
    const oldOutages = normalizeOutages(previous).map(minuteRange);
    const newOutages = normalizeOutages(current).map(minuteRange);

    oldOutages.forEach((oldOutage, oldIndex) => {
      const exactIndex = newOutages.findIndex((outage, index) =>
        !usedCurrent.has(index) && outage.start === oldOutage.start && outage.end === oldOutage.end
      );
      if (exactIndex >= 0) {
        usedCurrent.add(exactIndex);
        return;
      }

      let candidateIndex = -1;
      let candidateScore = Infinity;
      newOutages.forEach((outage, index) => {
        if (usedCurrent.has(index)) return;
        const overlap = Math.max(0, Math.min(oldOutage.end, outage.end) - Math.max(oldOutage.start, outage.start));
        const startDelta = Math.abs(oldOutage.start - outage.start);
        const endDelta = Math.abs(oldOutage.end - outage.end);
        if (!overlap && (startDelta > 120 || endDelta > 120)) return;
        const score = startDelta + endDelta - overlap * 2;
        if (score < candidateScore) {
          candidateIndex = index;
          candidateScore = score;
        }
      });
      if (candidateIndex >= 0) {
        usedCurrent.add(candidateIndex);
        changed.set(candidateIndex, previous[oldIndex]);
      } else {
        cancelled.push(previous[oldIndex]);
      }
    });
    return { changed, cancelled };
  }

  function renderIntervals(segments, schedule) {
    elements.intervals.replaceChildren();
    const outageChanges = compareOutages(schedule.previousOutages, schedule.outages);
    elements.intervalCount.textContent = `${segments.length + outageChanges.cancelled.length} інтервал${segments.length + outageChanges.cancelled.length === 1 ? "" : "и"}`;
    if (!segments.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "Графік ще не опубліковано";
      elements.intervals.append(empty);
      return;
    }
    let outageIndex = 0;
    for (const segment of segments) {
      const row = document.createElement("div");
      row.className = `interval-row ${segment.on ? "on" : "off"}`;
      const intervalTime = `${formatTime(segment.start)} — ${formatTime(segment.end, true)}`;
      const previous = segment.on ? null : outageChanges.changed.get(outageIndex);
      const timeContent = previous
        ? `<del class="time-old">${previous.from} — ${previous.to}</del><span class="time-new">${intervalTime}</span>`
        : intervalTime;
      row.innerHTML = `<span class="interval-time">${timeContent}</span><span class="interval-state"><i></i>${segment.on ? "Світло є" : "Світла немає"}</span>`;
      elements.intervals.append(row);
      if (!segment.on) outageIndex += 1;
    }
    for (const outage of outageChanges.cancelled) {
      const row = document.createElement("div");
      row.className = "interval-row off cancelled";
      row.innerHTML = `<span class="interval-time"><del class="time-old">${outage.from} — ${outage.to}</del></span><span class="interval-state"><i></i>Вимкнення скасовано</span>`;
      elements.intervals.append(row);
    }
  }

  function statusPayload() {
    return JSON.stringify(state.data || {});
  }

  function updateNative() {
    const native = window.Capacitor?.Plugins?.SvitloNative;
    if (!native) return;
    const schedule = dayData("today");
    const segments = normalizeIntervals(schedule.intervals);
    const now = currentMinute();
    const active = segments.find((item) => now >= item.start && now < item.end);
    const next = active || segments.find((item) => item.start > now);
    const usable = schedule.published && segments.length > 0;
    const status = !usable
      ? "Немає графіка на сьогодні"
      : active ? (active.on ? "Світло є" : "Світла немає") : next ? (next.on ? "Світла немає" : "Світло є") : "Немає даних";
    const boundary = active ? active.end : next?.start;
    const nextOutageTimestamp = nextOutage()?.timestamp || 0;
    const timestamp = boundary == null ? 0 : kyivDateTimeToTimestamp(schedule.date, boundary);
    const signature = [state.queue, state.warn15MinEnabled, status, timestamp, nextOutageTimestamp, schedule.date, state.data?.updatedAt].join("|");
    if (signature === state.nativeSignature) return;
    state.nativeSignature = signature;
    native.setSettings({
      queue: state.queue,
      warn15MinEnabled: state.warn15MinEnabled,
      statusJson: statusPayload(),
      statusText: status,
      nextSwitchTimestampMs: timestamp
    }).catch((error) => {
      console.warn("Native status update failed", error);
    });
  }

  function showToast(message) {
    elements.toast.textContent = message;
    elements.toast.classList.add("show");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => elements.toast.classList.remove("show"), 2300);
  }

  async function fetchSchedule({ silent = false } = {}) {
    $("refreshButton").disabled = true;
    let lastError;
    for (const url of config.statusUrls) {
      try {
        const response = await fetch(`${url}?t=${Date.now()}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid schedule format");
        setScheduleData(data);
        localStorage.setItem(config.storageKey, JSON.stringify(data));
        render();
        if (!silent) showToast("Графік оновлено");
        $("refreshButton").disabled = false;
        return data;
      } catch (error) {
        lastError = error;
      }
    }
    $("refreshButton").disabled = false;
    if (lastError) console.warn("Schedule refresh failed", lastError);
    if (!silent) showToast(state.data ? "Показано збережений графік" : "Не вдалося завантажити графік");
    return null;
  }

  function setupQueueSheet() {
    const grid = $("queueGrid");
    function renderQueueOptions() {
      grid.replaceChildren();
      for (const queue of queueNames) {
        const button = document.createElement("button");
        button.className = `queue-option${queue === state.queue ? " selected" : ""}`;
        button.textContent = queue;
        button.setAttribute("aria-pressed", String(queue === state.queue));
        button.addEventListener("click", () => {
          state.queue = queue;
          localStorage.setItem("svitlo.queue", queue);
          localStorage.setItem("selectedQueue", queue);
          $("queueValue").textContent = queue;
          renderQueueOptions();
          elements.queueDialog.close();
          render();
        });
        grid.append(button);
      }
    }
    renderQueueOptions();
    $("queueButton").addEventListener("click", () => elements.queueDialog.showModal());
    $("closeQueue").addEventListener("click", () => elements.queueDialog.close());
  }

  async function shareSchedule() {
    const schedule = dayData();
    const intervals = normalizeIntervals(schedule.intervals);
    const date = schedule.date || getDay(state.day);
    const text = [
      `Графік відключень — черга ${state.queue}`,
      `${date === getDay("today") ? "Сьогодні" : "Завтра"}, ${date}`,
      intervals.length ? intervals.map((item) => `${formatTime(item.start)}–${formatTime(item.end, true)} ${item.on ? "світло є" : "світла немає"}`).join("\n") : "Графік ще не опубліковано",
      "Джерело: Хмельницькобленерго"
    ].join("\n");
    try {
      if (navigator.share) await navigator.share({ title: "Світло — графік", text });
      else if (navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        showToast("Графік скопійовано");
      } else {
        showToast("Поширення недоступне на цьому пристрої");
      }
    } catch (error) {
      if (error.name !== "AbortError") {
        console.warn("Sharing failed", error);
        showToast("Не вдалося поділитися графіком");
      }
    }
  }

  $("todayTab").addEventListener("click", () => setDay("today"));
  $("tomorrowTab").addEventListener("click", () => setDay("tomorrow"));
  function setDay(day) {
    state.day = day;
    render();
  }
  $("refreshButton").addEventListener("click", () => fetchSchedule());
  $("shareButton").addEventListener("click", shareSchedule);
  $("warn15MinToggle").checked = state.warn15MinEnabled;
  $("warn15MinToggle").addEventListener("change", (event) => {
    state.warn15MinEnabled = event.target.checked;
    localStorage.setItem("svitlo.warn15MinEnabled", String(state.warn15MinEnabled));
    render();
  });

  setupQueueSheet();
  $("queueValue").textContent = state.queue;
  try {
    const cached = JSON.parse(localStorage.getItem(config.storageKey) || "null");
    if (cached && typeof cached === "object" && !Array.isArray(cached)) setScheduleData(cached);
  } catch (error) {
    console.warn("Saved schedule is invalid", error);
    localStorage.removeItem(config.storageKey);
  }
  clearExpiredQueueHistory();
  render();
  state.timer = setInterval(clockTick, 1000);
  fetchSchedule();
  setInterval(fetchSchedule, config.refreshIntervalMs);
})();
