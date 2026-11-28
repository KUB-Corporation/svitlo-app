(() => {
  const config = window.SVITLO_CONFIG;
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

  function getDay(date) {
    const now = new Date();
    const target = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (date === "tomorrow" ? 1 : 0));
    return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, "0")}-${String(target.getDate()).padStart(2, "0")}`;
  }

  function dayData(day = state.day) {
    const queueData = queues(state.data)[state.queue];
    const rootDay = day === "tomorrow" ? state.data?.tomorrow : state.data;
    const raw = day === "tomorrow"
      ? rootDay?.queues?.[state.queue]
      : queueData?.timeline;
    const legacy = queueData?.[day];
    const sourceAvailable = !["fallback_empty", "mock"].includes(state.data?.sourceStatus);
    const intervals = Array.isArray(raw)
      ? raw.map((item) => ({ start: item.from, end: item.to, state: item.on ? "on" : "off" }))
      : legacy?.intervals || [];
    return {
      date: rootDay?.date || legacy?.date || getDay(day),
      published: sourceAvailable && (Array.isArray(raw) || Boolean(legacy?.published)),
      intervals
    };
  }

  function toMinute(value) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(value || "");
    if (!match) return NaN;
    const hours = Number(match[1]);
    const minutes = Number(match[2]);
    return hours <= 24 && minutes < 60 ? hours * 60 + minutes : NaN;
  }

  function normalizeIntervals(intervals) {
    return intervals.map((item) => {
      const start = toMinute(item.start);
      const end = toMinute(item.end);
      const raw = String(item.state || item.status || "").toLowerCase();
      const on = raw === "on" || raw === "light" || raw === "true" || raw === "є";
      const validState = on || raw === "off" || raw === "dark" || raw === "false" || raw === "немає";
      return { start, end, on, valid: validState && Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end <= 1440 && start < end };
    }).filter((item) => item.valid).sort((a, b) => a.start - b.start);
  }

  function formatTime(minute) {
    const normalized = ((minute % 1440) + 1440) % 1440;
    return `${String(Math.floor(normalized / 60)).padStart(2, "0")}:${String(normalized % 60).padStart(2, "0")}`;
  }

  function formatDuration(minutes) {
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `${hours} год${hours === 1 ? "" : hours >= 2 && hours <= 4 ? "и" : "ин"}${rest ? ` ${rest} хв` : ""}`;
  }

  function currentMinute() {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  }

  function nextOutage(now = new Date()) {
    const nowTimestamp = now.getTime();
    for (const [day, offset] of [["today", 0], ["tomorrow", 1]]) {
      const schedule = dayData(day);
      if (!schedule.published) continue;
      const segments = normalizeIntervals(schedule.intervals);
      const base = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
      for (let index = 0; index < segments.length; index += 1) {
        const segment = segments[index];
        if (segment.on) continue;
        const timestamp = new Date(
          base.getFullYear(), base.getMonth(), base.getDate(),
          Math.floor(segment.start / 60), segment.start % 60
        ).getTime();
        if (timestamp <= nowTimestamp) continue;
        const previousOn = segments.slice(0, index).reverse().find((item) => item.on);
        const periodStart = previousOn
          ? new Date(
            base.getFullYear(), base.getMonth(), base.getDate(),
            Math.floor(previousOn.start / 60), previousOn.start % 60
          ).getTime()
          : new Date(base.getFullYear(), base.getMonth(), base.getDate()).getTime();
        return { day, timestamp, periodStart, minute: segment.start };
      }
    }
    return null;
  }

  function formatOutageDate(timestamp, day) {
    const label = day === "today" ? "Сьогодні" : "Завтра";
    const date = new Date(timestamp);
    const time = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    const dateText = new Intl.DateTimeFormat("uk-UA", { day: "numeric", month: "short" }).format(date);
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
    const off = known && active && !active.on;
    elements.hero.className = `hero-card ${known ? off ? "state-off" : "state-on" : "state-unknown"}`;
    elements.status.innerHTML = `<i></i><span>${statusText}</span>`;
    elements.heroCaption.textContent = "Наступне вимкнення";
    const target = nextOutage();
    if (target) {
      elements.countdown.hidden = false;
      elements.progressTrack.hidden = false;
      elements.progressLegend.hidden = false;
      elements.nextEvent.textContent = formatOutageDate(target.timestamp, target.day);
      elements.countdown.textContent = countdown(Math.max(0, Math.floor((target.timestamp - nowTimestamp) / 1000)));
      const duration = target.timestamp - target.periodStart;
      elements.progress.style.width = `${duration > 0
        ? Math.max(0, Math.min(100, ((nowTimestamp - target.periodStart) / duration) * 100))
        : 0}%`;
      const periodStart = new Date(target.periodStart);
      elements.periodStart.textContent = formatTime(periodStart.getHours() * 60 + periodStart.getMinutes());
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
    elements.updated.textContent = state.data?.updatedAt ? `Оновлено ${new Date(state.data.updatedAt).toLocaleTimeString("uk-UA", { hour: "2-digit", minute: "2-digit" })}` : "Графік не оновлено";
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
      row.innerHTML = `<span class="interval-time">${formatTime(segment.start)} — ${formatTime(segment.end)}</span><span class="interval-state"><i></i>${segment.on ? "Світло є" : "Світла немає"}</span>`;
      elements.intervals.append(row);
    }
  }

  function statusPayload() {
    return JSON.stringify(state.data || {});
  }

  function updateNative() {
    const native = window.Capacitor?.Plugins?.SvitloNative;
    if (!native) return;
    const queueData = queues(state.data)[state.queue];
    const raw = queueData?.timeline || queueData?.today?.intervals || [];
    const segments = normalizeIntervals(raw.map((item) => item.from
      ? { start: item.from, end: item.to, state: item.on ? "on" : "off" }
      : item));
    const now = currentMinute();
    const active = segments.find((item) => now >= item.start && now < item.end);
    const next = active || segments.find((item) => item.start > now);
    const usable = !["fallback_empty", "mock"].includes(state.data?.sourceStatus) && segments.length > 0;
    const status = !usable ? "Немає даних" : active ? (active.on ? "Світло є" : "Світла немає") : next ? (next.on ? "Світла немає" : "Світло є") : "Немає даних";
    const boundary = active ? active.end : next?.start;
    const date = getDay("today");
    const nextOutageTimestamp = nextOutage()?.timestamp || 0;
    const timestamp = boundary == null ? 0 : new Date(`${date}T${formatTime(boundary)}:00`).getTime();
    const signature = [state.queue, state.warn15MinEnabled, status, timestamp, nextOutageTimestamp, state.data?.updatedAt].join("|");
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
      intervals.length ? intervals.map((item) => `${formatTime(item.start)}–${formatTime(item.end)} ${item.on ? "світло є" : "світла немає"}`).join("\n") : "Графік ще не опубліковано",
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
