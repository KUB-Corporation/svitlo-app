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
  const state = {
    data: null,
    queue: localStorage.getItem("svitlo.queue") || "1.1",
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
    toast: $("toast"), queueDialog: $("queueDialog")
  };
  const queues = (data) => data && data.queues && typeof data.queues === "object" ? data.queues : {};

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
    return addKyivDays(kyivDateTimeParts().dateStr, date === "tomorrow" ? 1 : 0);
  }

  function dayData(day = state.day) {
    const targetDate = getDay(day);
    const candidates = day === "today"
      ? [state.data?.today, state.data, state.data?.tomorrow]
      : [state.data?.tomorrow, state.data?.today, state.data];
    const source = candidates.find((candidate) => candidate && candidate.date === targetDate) ||
      (day === "today" && state.data && !state.data.date && !state.data.today ? state.data : null);
    const queueData = source ? queues(source)[state.queue] : null;
    const raw = Array.isArray(queueData) ? queueData : queueData?.timeline;
    const legacy = queueData?.[day] || queueData?.[day === "today" ? "today" : "tomorrow"];
    const sourceStatus = source?.sourceStatus || state.data?.sourceStatus;
    const sourceAvailable = !["fallback_empty", "mock"].includes(sourceStatus);
    const intervals = Array.isArray(raw)
      ? raw.map((item) => ({
        start: item.from || item.start,
        end: item.to || item.end,
        state: item.state || (typeof item.on === "boolean" ? (item.on ? "on" : "off") : item.status)
      }))
      : legacy?.intervals || queueData?.intervals || [];
    return {
      date: source?.date || legacy?.date || targetDate,
      published: Boolean(source && sourceAvailable && (Array.isArray(raw) || Boolean(legacy?.published))),
      intervals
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
    const schedule = dayData();
    const segments = normalizeIntervals(schedule.intervals);
    const todaySchedule = dayData("today");
    const todaySegments = normalizeIntervals(todaySchedule.intervals);
    const tomorrowSchedule = dayData("tomorrow");
    const now = currentMinute();
    const nowTimestamp = Date.now();
    const isViewingToday = state.day === "today";
    const active = todaySegments.find((item) => now >= item.start && now < item.end);
    const next = todaySegments.find((item) => item.start > now);
    const known = Boolean(todaySchedule.published && todaySegments.length);
    const onMinutes = segments.filter((item) => item.on).reduce((sum, item) => sum + item.end - item.start, 0);
    const offMinutes = segments.filter((item) => !item.on).reduce((sum, item) => sum + item.end - item.start, 0);
    const currentIsOn = active ? active.on : next ? !next.on : null;
    const statusText = !known ? "Немає даних" : currentIsOn === null ? "Немає даних" : currentIsOn ? "Світло є" : "Світла немає";
    const off = known && currentIsOn === false;
    elements.hero.className = `hero-card ${known ? off ? "state-off" : "state-on" : "state-unknown"}`;
    elements.status.innerHTML = `<i></i><span>${statusText}</span>`;
    elements.heroCaption.textContent = "Наступне вимкнення";
    const target = nextOutage();
    if (target) {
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
    } else if (todaySchedule.published && tomorrowSchedule.published) {
      elements.nextEvent.textContent = "Вимкнень не заплановано";
      elements.countdown.hidden = true;
      elements.progressTrack.hidden = true;
      elements.progressLegend.hidden = true;
      elements.progress.style.width = "0%";
      elements.periodStart.textContent = "—";
      elements.periodEnd.textContent = "—";
    } else if (!known) {
      elements.nextEvent.textContent = "Графік ще не опубліковано";
      elements.countdown.textContent = "--:--:--";
      elements.countdown.hidden = false;
      elements.progressTrack.hidden = false;
      elements.progressLegend.hidden = false;
      elements.progress.style.width = "0%";
      elements.periodStart.textContent = "—";
      elements.periodEnd.textContent = "—";
    } else {
      elements.nextEvent.textContent = "Графік на завтра ще не опубліковано";
      elements.countdown.hidden = true;
      elements.progressTrack.hidden = true;
      elements.progressLegend.hidden = true;
      elements.progress.style.width = "0%";
      elements.periodStart.textContent = "—";
      elements.periodEnd.textContent = "—";
    }

    const knownTotal = onMinutes + offMinutes;
    elements.balance.innerHTML = knownTotal
      ? `Зі світлом: ${formatDuration(onMinutes)} <span>•</span> Без світла: ${formatDuration(offMinutes)}`
      : "Зі світлом: — <span>•</span> Без світла: —";
    elements.date.textContent = schedule.date || (state.day === "today" ? "сьогодні" : "завтра");
    elements.tomorrowDot.hidden = !tomorrowSchedule.published;
    elements.updated.textContent = state.data?.updatedAt
      ? `Оновлено ${formatKyivTime(new Date(state.data.updatedAt))}`
      : "Графік не оновлено";
    renderTimeline(segments, now, isViewingToday);
    renderIntervals(segments);
    updateNative();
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

  function renderIntervals(segments) {
    elements.intervals.replaceChildren();
    elements.intervalCount.textContent = `${segments.length} інтервал${segments.length === 1 ? "" : "и"}`;
    if (!segments.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.textContent = "Графік ще не опубліковано";
      elements.intervals.append(empty);
      return;
    }
    for (const segment of segments) {
      const row = document.createElement("div");
      row.className = `interval-row ${segment.on ? "on" : "off"}`;
      row.innerHTML = `<span class="interval-time">${formatTime(segment.start)} — ${formatTime(segment.end, true)}</span><span class="interval-state"><i></i>${segment.on ? "Світло є" : "Світла немає"}</span>`;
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
    const status = !usable ? "Немає даних" : active ? (active.on ? "Світло є" : "Світла немає") : next ? (next.on ? "Світла немає" : "Світло є") : "Немає даних";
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

  async function fetchSchedule() {
    $("refreshButton").disabled = true;
    let lastError;
    for (const url of config.statusUrls) {
      try {
        const response = await fetch(`${url}?t=${Date.now()}`, { cache: "no-store" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (!data || !data.queues) throw new Error("Invalid schedule format");
        state.data = data;
        localStorage.setItem(config.storageKey, JSON.stringify(data));
        render();
        showToast("Графік оновлено");
        $("refreshButton").disabled = false;
        return data;
      } catch (error) {
        lastError = error;
      }
    }
    $("refreshButton").disabled = false;
    if (lastError) console.warn("Schedule refresh failed", lastError);
    showToast(state.data ? "Показано збережений графік" : "Не вдалося завантажити графік");
    return null;
  }

  function setupQueueSheet() {
    const grid = $("queueGrid");
    for (const queue of queueNames) {
      const button = document.createElement("button");
      button.className = `queue-option${queue === state.queue ? " selected" : ""}`;
      button.textContent = queue;
      button.addEventListener("click", () => {
        state.queue = queue;
        localStorage.setItem("svitlo.queue", queue);
        $("queueValue").textContent = queue;
        elements.queueDialog.close();
        render();
      });
      grid.append(button);
    }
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
    $("todayTab").classList.toggle("active", day === "today");
    $("tomorrowTab").classList.toggle("active", day === "tomorrow");
    $("todayTab").setAttribute("aria-selected", String(day === "today"));
    $("tomorrowTab").setAttribute("aria-selected", String(day === "tomorrow"));
    render();
  }
  $("refreshButton").addEventListener("click", fetchSchedule);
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
    if (cached?.queues) state.data = cached;
  } catch (error) {
    console.warn("Saved schedule is invalid", error);
    localStorage.removeItem(config.storageKey);
  }
  render();
  state.timer = setInterval(render, 1000);
  fetchSchedule();
  setInterval(fetchSchedule, config.refreshIntervalMs);
})();
