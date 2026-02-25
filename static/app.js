/* ============================================================
   ChatView — WhatsApp Analytics Dashboard
   Client-side logic: fetches data from FastAPI backend,
   renders Chart.js charts, SVG heatmaps, and interactive UI.
   ============================================================ */

(function () {
  "use strict";

  // ----------------------------------------------------------
  // 1. Constants & Configuration
  // ----------------------------------------------------------

  const DEBOUNCE_MS = 300;
  const CHAT_PAGE_SIZE = 50;
  const MESSAGE_PAGE_SIZE = 50;
  const SEARCH_LIMIT = 50;
  const TOP_CHATS_LIMIT = 15;
  const MAX_DOUGHNUT_SLICES = 6;

  const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const DAY_NAMES_SHORT = ["", "Mon", "", "Wed", "", "Fri", ""];
  const MONTH_NAMES = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];

  const TYPE_BADGES = {
    image: "Image",
    video: "Video",
    audio: "Audio",
    document: "Document",
    sticker: "Sticker",
    location: "Location",
    live_location: "Live Location",
    contact: "Contact",
    gif: "GIF",
    poll: "Poll",
    reaction: "Reaction",
    deleted: "Deleted",
    missed_call: "Missed Call",
    product: "Product",
    pinned: "Pinned",
    event: "Event",
    template: "Template",
  };

  const CHART_COLORS = [
    "#3b82f6", "#10b981", "#f59e0b", "#ef4444",
    "#8b5cf6", "#ec4899", "#14b8a6", "#f97316",
    "#6366f1", "#84cc16",
  ];

  // ----------------------------------------------------------
  // 2. State
  // ----------------------------------------------------------

  const state = {
    // Data cache
    summary: null,
    timeline: null,
    messageTypes: null,
    heatmapData: null,
    hourOfWeekData: null,
    topChats: null,

    // Chat browser
    chatSearchQuery: "",
    chatOffset: 0,
    chatTotal: 0,
    chatListItems: [],
    selectedChatId: null,
    selectedChatName: "",
    messageOffset: 0,
    messageTotal: 0,
    messagesLoading: false,
    chatListLoading: false,

    // Network
    dormantData: null,
    balanceData: null,

    // Charts (for cleanup)
    charts: {},

    // Active view
    currentView: "dashboard",
  };

  // ----------------------------------------------------------
  // 3. Utility Functions
  // ----------------------------------------------------------

  /** Fetch JSON with error handling. */
  async function fetchJSON(url) {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error("API error: " + res.status + " " + res.statusText);
    }
    return res.json();
  }

  /** Format number with commas. */
  function fmtNum(n) {
    return n != null ? Number(n).toLocaleString() : "\u2014";
  }

  /** Debounce a function. */
  function debounce(fn, ms) {
    let timer;
    return function () {
      const args = arguments;
      const ctx = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(ctx, args); }, ms);
    };
  }

  /** Parse ISO timestamp to Date. */
  function parseTS(iso) {
    return iso ? new Date(iso) : null;
  }

  /** Format time as HH:MM. */
  function fmtTime(date) {
    if (!date) return "";
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }

  /** Format date as readable string (relative for recent, absolute otherwise). */
  function fmtDate(date) {
    if (!date) return "";
    var now = new Date();
    var diff = now - date;
    var dayMs = 86400000;

    if (diff < dayMs && now.getDate() === date.getDate()) return "Today";
    if (diff < 2 * dayMs) return "Yesterday";
    if (diff < 7 * dayMs) return DAY_NAMES[date.getDay()];

    return date.toLocaleDateString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
    });
  }

  /** Format date as full day label for message separators. */
  function fmtDaySeparator(date) {
    if (!date) return "";
    var now = new Date();
    var diff = now - date;

    if (diff < 86400000 && now.getDate() === date.getDate()) return "Today";
    if (diff < 172800000) return "Yesterday";

    return date.toLocaleDateString(undefined, {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  }

  /** Truncate string to max length with ellipsis. */
  function truncate(str, max) {
    if (!str || str.length <= max) return str || "";
    return str.slice(0, max) + "\u2026";
  }

  /** Escape HTML entities for safe DOM insertion. */
  function escapeHTML(str) {
    if (!str) return "";
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  /**
   * Highlight search terms in text for display.
   * The input text is escaped first, then highlight marks are inserted.
   * The marks use only safe static markup, not user-derived content.
   */
  function highlightText(text, query) {
    if (!text || !query) return escapeHTML(text);
    var escapedText = escapeHTML(text);
    var escapedQuery = escapeHTML(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    var regex = new RegExp("(" + escapedQuery + ")", "gi");
    return escapedText.replace(regex, '<mark class="search-highlight">$1</mark>');
  }

  /** Get chart theme colors based on current dark/light mode. */
  function getChartTheme() {
    var isDark = document.documentElement.classList.contains("dark");
    return {
      textColor: isDark ? "#8b949e" : "#6b7280",
      gridColor: isDark ? "rgba(48, 54, 61, 0.8)" : "rgba(229, 231, 235, 0.8)",
      bgPrimary: isDark ? "rgba(22, 163, 74, 0.25)" : "rgba(22, 163, 74, 0.12)",
      bgSecondary: isDark ? "rgba(34, 197, 94, 0.15)" : "rgba(134, 239, 172, 0.3)",
      borderPrimary: "#16a34a",
      borderSecondary: isDark ? "#4ade80" : "#86efac",
    };
  }

  /**
   * Create a DOM element with given tag, className, and textContent.
   * Returns the created element. Use this for safe DOM construction.
   */
  function el(tag, className, text) {
    var e = document.createElement(tag);
    if (className) e.className = className;
    if (text != null) e.textContent = text;
    return e;
  }

  /** Show an error message inside a container element. */
  function showError(container, message) {
    if (typeof container === "string") {
      container = document.getElementById(container);
    }
    if (!container) return;
    container.textContent = "";
    var wrapper = el("div", "error-state");
    wrapper.appendChild(el("p", null, "Failed to load data"));
    wrapper.appendChild(el("p", "error-detail", message));
    container.appendChild(wrapper);
  }

  /** Show a loading spinner inside a container. */
  function showLoading(container) {
    if (typeof container === "string") {
      container = document.getElementById(container);
    }
    if (!container) return;
    container.textContent = "";
    var wrapper = el("div", "loading-state");
    wrapper.appendChild(el("div", "spinner"));
    container.appendChild(wrapper);
  }

  // ----------------------------------------------------------
  // 4. Theme Toggle
  // ----------------------------------------------------------

  function initTheme() {
    var saved = localStorage.getItem("chatview-theme");
    if (saved === "dark" || (!saved && window.matchMedia("(prefers-color-scheme: dark)").matches)) {
      document.documentElement.classList.add("dark");
    }

    var btn = document.getElementById("theme-toggle");
    if (btn) {
      btn.addEventListener("click", toggleTheme);
    }
  }

  function toggleTheme() {
    var isDark = document.documentElement.classList.toggle("dark");
    localStorage.setItem("chatview-theme", isDark ? "dark" : "light");
    refreshAllCharts();
  }

  /** Re-render all Chart.js instances with updated theme. */
  function refreshAllCharts() {
    if (state.timeline) renderTimelineChart(state.timeline);
    if (state.messageTypes) renderTypesChart(state.messageTypes);
    // topChats is a DOM list, not a chart — no re-render needed on theme change
    if (state.balanceData) renderBalanceChart(state.balanceData);
  }

  // ----------------------------------------------------------
  // 5. Navigation
  // ----------------------------------------------------------

  function initNavigation() {
    var tabs = document.querySelectorAll("button[data-view]");
    tabs.forEach(function (tab) {
      tab.addEventListener("click", function () { switchView(tab.dataset.view); });
    });
  }

  function switchView(viewName) {
    state.currentView = viewName;

    // Update tab active states
    document.querySelectorAll("button[data-view]").forEach(function (tab) {
      tab.classList.toggle("active", tab.dataset.view === viewName);
    });

    // Toggle view visibility
    document.querySelectorAll(".view").forEach(function (view) {
      view.classList.toggle("active", view.id === "view-" + viewName);
    });

    // Lazy-load view data
    if (viewName === "dashboard") loadDashboard();
    if (viewName === "chat-browser") loadChatBrowser();
    if (viewName === "network") loadNetwork();
  }

  // ----------------------------------------------------------
  // 6. Dashboard — Summary Cards
  // ----------------------------------------------------------

  async function loadSummary() {
    var container = document.getElementById("summary-stats");
    if (state.summary) {
      renderSummaryStrip(state.summary);
      return;
    }

    showLoading(container);
    try {
      state.summary = await fetchJSON("/api/summary");
      renderSummaryStrip(state.summary);
    } catch (err) {
      showError(container, err.message);
    }
  }

  function renderSummaryStrip(data) {
    var container = document.getElementById("summary-stats");
    var stats = [
      { value: fmtNum(data.total_messages), label: "Messages" },
      { value: fmtNum(data.total_chats), label: "Conversations" },
      { value: fmtNum(data.groups), label: "Groups" },
      { value: fmtNum(data.avg_messages_per_day), label: "Avg / Day" },
      { value: fmtNum(data.sent), label: "Sent" },
      { value: fmtNum(data.received), label: "Received" },
      { value: data.date_range.start, label: "Since" },
    ];

    var frag = document.createDocumentFragment();
    stats.forEach(function (s) {
      var item = el("div", "stat-item");
      item.appendChild(el("span", "stat-value", s.value));
      item.appendChild(el("span", "stat-label", s.label));
      frag.appendChild(item);
    });

    container.textContent = "";
    container.appendChild(frag);
  }

  // ----------------------------------------------------------
  // 7. Dashboard — Timeline Chart (Chart.js line, stacked area)
  // ----------------------------------------------------------

  async function loadTimeline() {
    if (state.timeline) {
      renderTimelineChart(state.timeline);
      return;
    }

    try {
      state.timeline = await fetchJSON("/api/timeline");
      renderTimelineChart(state.timeline);
    } catch (err) {
      showError("chart-timeline", err.message);
    }
  }

  function renderTimelineChart(data) {
    var canvas = document.getElementById("chart-timeline");
    if (!canvas) return;

    destroyChart("timeline");
    var theme = getChartTheme();

    var labels = data.map(function (d) { return d.month; });
    var sent = data.map(function (d) { return d.sent; });
    var received = data.map(function (d) { return d.received; });

    state.charts.timeline = new Chart(canvas, {
      type: "line",
      data: {
        labels: labels,
        datasets: [
          {
            label: "Sent",
            data: sent,
            borderColor: theme.borderPrimary,
            backgroundColor: theme.bgPrimary,
            fill: true,
            tension: 0.3,
            pointRadius: 0,
            pointHoverRadius: 4,
            borderWidth: 2,
          },
          {
            label: "Received",
            data: received,
            borderColor: theme.borderSecondary,
            backgroundColor: theme.bgSecondary,
            fill: true,
            tension: 0.3,
            pointRadius: 0,
            pointHoverRadius: 4,
            borderWidth: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: {
            display: true,
            labels: { color: theme.textColor, usePointStyle: true, padding: 16 },
          },
          tooltip: {
            backgroundColor: "rgba(0,0,0,0.8)",
            titleColor: "#fff",
            bodyColor: "#fff",
            callbacks: {
              label: function (ctx) { return ctx.dataset.label + ": " + fmtNum(ctx.parsed.y); },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              color: theme.textColor,
              maxTicksLimit: 12,
              maxRotation: 0,
            },
          },
          y: {
            stacked: true,
            grid: { color: theme.gridColor },
            ticks: {
              color: theme.textColor,
              callback: function (v) { return v >= 1000 ? (v / 1000).toFixed(0) + "k" : v; },
            },
          },
        },
      },
    });
  }

  // ----------------------------------------------------------
  // 8. Dashboard — Message Types Doughnut (Chart.js)
  // ----------------------------------------------------------

  async function loadMessageTypes() {
    if (state.messageTypes) {
      renderTypesChart(state.messageTypes);
      return;
    }

    try {
      state.messageTypes = await fetchJSON("/api/message-types");
      renderTypesChart(state.messageTypes);
    } catch (err) {
      showError("chart-types", err.message);
    }
  }

  function renderTypesChart(data) {
    var canvas = document.getElementById("chart-types");
    if (!canvas) return;

    destroyChart("types");
    var theme = getChartTheme();

    // Top N types, remainder grouped as "Other"
    var top = data.slice(0, MAX_DOUGHNUT_SLICES);
    var rest = data.slice(MAX_DOUGHNUT_SLICES);
    var otherCount = rest.reduce(function (sum, d) { return sum + d.count; }, 0);

    var labels = top.map(function (d) { return d.type; });
    var values = top.map(function (d) { return d.count; });

    if (otherCount > 0) {
      labels.push("Other");
      values.push(otherCount);
    }

    var colors = labels.map(function (_, i) { return CHART_COLORS[i % CHART_COLORS.length]; });

    state.charts.types = new Chart(canvas, {
      type: "doughnut",
      data: {
        labels: labels,
        datasets: [
          {
            data: values,
            backgroundColor: colors,
            borderWidth: 0,
            hoverBorderWidth: 2,
            hoverBorderColor: "rgba(255,255,255,0.8)",
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: "60%",
        plugins: {
          legend: {
            position: "bottom",
            labels: { color: theme.textColor, padding: 12, usePointStyle: true },
          },
          tooltip: {
            backgroundColor: "rgba(0,0,0,0.8)",
            callbacks: {
              label: function (ctx) {
                var total = ctx.dataset.data.reduce(function (a, b) { return a + b; }, 0);
                var pct = ((ctx.parsed / total) * 100).toFixed(1);
                return " " + ctx.label + ": " + fmtNum(ctx.parsed) + " (" + pct + "%)";
              },
            },
          },
        },
      },
    });
  }

  // ----------------------------------------------------------
  // 9. Dashboard — Activity Heatmap (custom SVG, GitHub-style)
  // ----------------------------------------------------------

  async function loadHeatmap() {
    var container = document.getElementById("heatmap-container");
    if (state.heatmapData) {
      renderHeatmap(state.heatmapData);
      return;
    }

    showLoading(container);
    try {
      state.heatmapData = await fetchJSON("/api/activity/heatmap");
      renderHeatmap(state.heatmapData);
    } catch (err) {
      showError(container, err.message);
    }
  }

  function renderHeatmap(data) {
    var container = document.getElementById("heatmap-container");
    if (!container) return;

    // Build date-to-count lookup
    var countMap = {};
    data.forEach(function (d) { countMap[d.date] = d.count; });

    // Generate last 52 weeks of day entries, aligned to Sunday start
    var today = new Date();
    today.setHours(0, 0, 0, 0);
    var startDate = new Date(today);
    startDate.setDate(startDate.getDate() - 363);
    startDate.setDate(startDate.getDate() - startDate.getDay()); // align to Sunday

    var days = [];
    var cursor = new Date(startDate);
    while (cursor <= today) {
      var key = cursor.toISOString().slice(0, 10);
      days.push({ date: key, count: countMap[key] || 0, day: new Date(cursor) });
      cursor.setDate(cursor.getDate() + 1);
    }

    // Compute quantile thresholds for color scale (5 levels: 0-4)
    var nonZero = days
      .filter(function (d) { return d.count > 0; })
      .map(function (d) { return d.count; })
      .sort(function (a, b) { return a - b; });

    function quantile(arr, p) { return arr[Math.floor(arr.length * p)] || 0; }
    var thresholds = nonZero.length > 0
      ? [1, quantile(nonZero, 0.25), quantile(nonZero, 0.5), quantile(nonZero, 0.75)]
      : [1, 1, 1, 1];

    function getLevel(count) {
      if (count === 0) return 0;
      if (count < thresholds[1]) return 1;
      if (count < thresholds[2]) return 2;
      if (count < thresholds[3]) return 3;
      return 4;
    }

    // SVG layout
    var cellSize = 12;
    var gap = 2;
    var step = cellSize + gap;
    var leftPad = 32;
    var topPad = 20;
    var weeks = Math.ceil(days.length / 7);
    var width = leftPad + weeks * step + 10;
    var height = topPad + 7 * step + 10;

    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("class", "heatmap-svg");
    svg.style.width = "100%";
    svg.style.maxWidth = width + "px";

    // Tooltip element (absolutely positioned within container)
    var tooltip = el("div", "heatmap-tooltip");
    tooltip.style.display = "none";

    // Day labels along left edge (Mon, Wed, Fri)
    DAY_NAMES_SHORT.forEach(function (name, i) {
      if (!name) return;
      var text = document.createElementNS(ns, "text");
      text.setAttribute("x", leftPad - 6);
      text.setAttribute("y", topPad + i * step + cellSize - 1);
      text.setAttribute("text-anchor", "end");
      text.setAttribute("class", "heatmap-label");
      text.textContent = name;
      svg.appendChild(text);
    });

    // Month labels along top
    var lastMonth = -1;
    days.forEach(function (dayObj, i) {
      var col = Math.floor(i / 7);
      var month = dayObj.day.getMonth();
      if (month !== lastMonth && dayObj.day.getDay() === 0) {
        lastMonth = month;
        var text = document.createElementNS(ns, "text");
        text.setAttribute("x", leftPad + col * step);
        text.setAttribute("y", topPad - 6);
        text.setAttribute("class", "heatmap-label");
        text.textContent = MONTH_NAMES[month];
        svg.appendChild(text);
      }
    });

    // Day cells
    days.forEach(function (dayObj, i) {
      var col = Math.floor(i / 7);
      var row = i % 7;
      var level = getLevel(dayObj.count);

      var rect = document.createElementNS(ns, "rect");
      rect.setAttribute("x", leftPad + col * step);
      rect.setAttribute("y", topPad + row * step);
      rect.setAttribute("width", cellSize);
      rect.setAttribute("height", cellSize);
      rect.setAttribute("rx", 2);
      rect.setAttribute("class", "heatmap-cell heatmap-level-" + level);

      rect.addEventListener("mouseenter", function (e) {
        tooltip.textContent = dayObj.date + ": " + fmtNum(dayObj.count) + " messages";
        tooltip.style.display = "block";
        var cRect = container.getBoundingClientRect();
        var tRect = e.target.getBoundingClientRect();
        tooltip.style.left = (tRect.left - cRect.left + cellSize / 2) + "px";
        tooltip.style.top = (tRect.top - cRect.top - 28) + "px";
      });
      rect.addEventListener("mouseleave", function () {
        tooltip.style.display = "none";
      });

      svg.appendChild(rect);
    });

    container.textContent = "";
    container.style.position = "relative";
    container.appendChild(svg);
    container.appendChild(tooltip);
  }

  // ----------------------------------------------------------
  // 10. Dashboard — Hour-of-Week Grid (HTML table)
  // ----------------------------------------------------------

  async function loadHourOfWeek() {
    var container = document.getElementById("hour-grid-container");
    if (state.hourOfWeekData) {
      renderHourGrid(state.hourOfWeekData);
      return;
    }

    showLoading(container);
    try {
      state.hourOfWeekData = await fetchJSON("/api/activity/hour-of-week");
      renderHourGrid(state.hourOfWeekData);
    } catch (err) {
      showError(container, err.message);
    }
  }

  function renderHourGrid(data) {
    var container = document.getElementById("hour-grid-container");
    if (!container) return;

    // Build 7x24 grid from API data
    var grid = [];
    var maxCount = 0;
    for (var d = 0; d < 7; d++) {
      grid[d] = new Array(24).fill(0);
    }
    data.forEach(function (entry) {
      grid[entry.dow][entry.hour] = entry.count;
      if (entry.count > maxCount) maxCount = entry.count;
    });

    // Build HTML table
    var table = el("table", "hour-grid-table");

    // Header row — hour labels
    var thead = document.createElement("thead");
    var headerRow = document.createElement("tr");
    headerRow.appendChild(el("th"));
    for (var h = 0; h < 24; h++) {
      headerRow.appendChild(el("th", null, h % 6 === 0 ? String(h) : ""));
    }
    thead.appendChild(headerRow);
    table.appendChild(thead);

    // Body rows — one per day-of-week
    var tbody = document.createElement("tbody");
    for (var dow = 0; dow < 7; dow++) {
      var row = document.createElement("tr");
      row.appendChild(el("td", "hour-grid-day-label", DAY_NAMES[dow]));

      for (var hr = 0; hr < 24; hr++) {
        var count = grid[dow][hr];
        var intensity = maxCount > 0 ? count / maxCount : 0;
        var level = intensity === 0 ? 0 : intensity < 0.25 ? 1 : intensity < 0.5 ? 2 : intensity < 0.75 ? 3 : 4;
        var td = el("td", "hour-grid-cell heatmap-level-" + level);
        td.title = DAY_NAMES[dow] + " " + String(hr).padStart(2, "0") + ":00 \u2014 " + fmtNum(count) + " messages";
        row.appendChild(td);
      }
      tbody.appendChild(row);
    }
    table.appendChild(tbody);

    container.textContent = "";
    container.appendChild(table);
  }

  // ----------------------------------------------------------
  // 11. Dashboard — Top Chats (Chart.js horizontal bar)
  // ----------------------------------------------------------

  async function loadTopChats() {
    if (state.topChats) {
      renderTopChatsList(state.topChats);
      return;
    }

    var container = document.getElementById("top-chats-list");
    showLoading(container);
    try {
      state.topChats = await fetchJSON("/api/top-chats?limit=" + TOP_CHATS_LIMIT);
      renderTopChatsList(state.topChats);
    } catch (err) {
      showError("top-chats-list", err.message);
    }
  }

  function renderTopChatsList(data) {
    var container = document.getElementById("top-chats-list");
    if (!container || !data.length) return;

    var maxCount = data[0].message_count;
    var list = el("div", "ranked-list");

    data.forEach(function (chat, i) {
      var pct = maxCount > 0 ? (chat.message_count / maxCount * 100).toFixed(1) : 0;

      var item = el("div", "ranked-item");

      var num = el("span", "ranked-num", String(i + 1));
      var name = el("span", "ranked-name", truncate(chat.name, 22));
      name.title = chat.name;

      var track = el("div", "ranked-bar-track");
      var fill = el("div", "ranked-bar-fill");
      fill.style.width = pct + "%";
      track.appendChild(fill);

      var count = el("span", "ranked-count", fmtNum(chat.message_count));

      item.appendChild(num);
      item.appendChild(name);
      item.appendChild(track);
      item.appendChild(count);
      list.appendChild(item);
    });

    container.textContent = "";
    container.appendChild(list);
  }

  // ----------------------------------------------------------
  // 12. Dashboard — Main Loader
  // ----------------------------------------------------------

  var dashboardLoaded = false;

  async function loadDashboard() {
    if (dashboardLoaded) return;
    dashboardLoaded = true;

    // Fire all dashboard data loads in parallel
    await Promise.allSettled([
      loadSummary(),
      loadTimeline(),
      loadMessageTypes(),
      loadHeatmap(),
      loadHourOfWeek(),
      loadTopChats(),
    ]);
  }

  // ----------------------------------------------------------
  // 13. Chat Browser — Chat List
  // ----------------------------------------------------------

  var chatBrowserInitialized = false;

  async function loadChatBrowser() {
    if (chatBrowserInitialized) return;
    chatBrowserInitialized = true;

    await loadChatList();
    initChatSearch();
    initChatListScroll();
  }

  async function loadChatList(append) {
    if (state.chatListLoading) return;
    state.chatListLoading = true;

    var container = document.getElementById("chat-list");
    if (!append) {
      state.chatOffset = 0;
      state.chatListItems = [];
      showLoading(container);
    }

    try {
      var params = new URLSearchParams({
        limit: CHAT_PAGE_SIZE,
        offset: state.chatOffset,
      });
      if (state.chatSearchQuery) params.set("search", state.chatSearchQuery);

      var data = await fetchJSON("/api/chats?" + params.toString());
      state.chatTotal = data.total;
      state.chatListItems = append
        ? state.chatListItems.concat(data.chats)
        : data.chats;

      renderChatList(append);
    } catch (err) {
      if (!append) showError(container, err.message);
    } finally {
      state.chatListLoading = false;
    }
  }

  function renderChatList(append) {
    var container = document.getElementById("chat-list");
    if (!container) return;

    if (!append) container.textContent = "";

    var frag = document.createDocumentFragment();
    var startIdx = append ? state.chatListItems.length - CHAT_PAGE_SIZE : 0;
    var items = append
      ? state.chatListItems.slice(Math.max(0, startIdx))
      : state.chatListItems;

    items.forEach(function (chat) {
      var item = el("div", "chat-item");
      if (chat.id === state.selectedChatId) item.classList.add("active");
      item.dataset.chatId = chat.id;

      var lastDate = parseTS(chat.last_message_at);
      var dateStr = lastDate ? fmtDate(lastDate) : "";

      var infoDiv = el("div", "chat-item-info");

      var nameDiv = el("div", "chat-item-name");
      if (chat.is_group) {
        var badge = el("span", "group-badge", "G");
        badge.title = "Group";
        nameDiv.appendChild(badge);
      }
      nameDiv.appendChild(document.createTextNode(chat.name));
      infoDiv.appendChild(nameDiv);

      var metaDiv = el("div", "chat-item-meta");
      metaDiv.appendChild(el("span", "chat-item-count", fmtNum(chat.message_count)));
      if (dateStr) {
        metaDiv.appendChild(el("span", "chat-item-date", dateStr));
      }
      infoDiv.appendChild(metaDiv);

      item.appendChild(infoDiv);
      item.addEventListener("click", function () { selectChat(chat); });
      frag.appendChild(item);
    });

    container.appendChild(frag);
  }

  function initChatSearch() {
    var input = document.getElementById("chat-search");
    if (!input) return;

    input.addEventListener(
      "input",
      debounce(function () {
        state.chatSearchQuery = input.value.trim();
        state.chatOffset = 0;
        // Reset init flag to allow re-render, then load fresh
        var wasInit = chatBrowserInitialized;
        chatBrowserInitialized = false;
        loadChatList(false);
        chatBrowserInitialized = wasInit;
      }, DEBOUNCE_MS)
    );
  }

  function initChatListScroll() {
    var container = document.getElementById("chat-list");
    if (!container) return;

    container.addEventListener("scroll", function () {
      if (state.chatListLoading) return;
      if (container.scrollHeight - container.scrollTop - container.clientHeight < 100) {
        if (state.chatListItems.length < state.chatTotal) {
          state.chatOffset += CHAT_PAGE_SIZE;
          loadChatList(true);
        }
      }
    });
  }

  // ----------------------------------------------------------
  // 14. Chat Browser — Messages
  // ----------------------------------------------------------

  async function selectChat(chat) {
    state.selectedChatId = chat.id;
    state.selectedChatName = chat.name;
    state.messageOffset = 0;
    state.messageTotal = 0;

    // Highlight active chat in the sidebar
    document.querySelectorAll(".chat-item").forEach(function (item) {
      item.classList.toggle("active", Number(item.dataset.chatId) === chat.id);
    });

    // Update header
    var header = document.getElementById("chat-header");
    if (header) {
      header.textContent = "";
      header.appendChild(el("h2", null, chat.name));
      var meta = el("span", "chat-header-meta");
      var parts = [];
      if (chat.message_count != null) parts.push(fmtNum(chat.message_count) + " messages");
      if (chat.is_group) parts.push("Group");
      meta.textContent = parts.join(" \u00b7 ");
      header.appendChild(meta);
    }

    await loadMessages(chat.id, false);
  }

  async function loadMessages(chatId, prepend) {
    if (state.messagesLoading) return;
    state.messagesLoading = true;

    var container = document.getElementById("messages-container");
    if (!prepend) {
      showLoading(container);
    }

    try {
      var params = new URLSearchParams({
        limit: MESSAGE_PAGE_SIZE,
        offset: state.messageOffset,
      });

      var data = await fetchJSON("/api/chats/" + chatId + "/messages?" + params.toString());
      state.messageTotal = data.total;
      renderMessages(data.messages, prepend);
    } catch (err) {
      if (!prepend) showError(container, err.message);
    } finally {
      state.messagesLoading = false;
    }
  }

  function createLoadMoreButton() {
    var wrapper = el("div", "load-more-container");
    var btn = el("button", "load-more-btn", "Load earlier messages");
    btn.addEventListener("click", function () {
      state.messageOffset += MESSAGE_PAGE_SIZE;
      loadMessages(state.selectedChatId, true);
    });
    wrapper.appendChild(btn);
    return wrapper;
  }

  function renderMessages(messages, prepend) {
    var container = document.getElementById("messages-container");
    if (!container) return;

    var frag = document.createDocumentFragment();
    var lastDateStr = "";

    // "Load earlier" button if there are more messages beyond current page
    if (!prepend && state.messageOffset + MESSAGE_PAGE_SIZE < state.messageTotal) {
      frag.appendChild(createLoadMoreButton());
    }

    messages.forEach(function (msg) {
      var ts = parseTS(msg.timestamp);
      var dayStr = ts ? fmtDaySeparator(ts) : "";

      // Date separator between different days
      if (dayStr && dayStr !== lastDateStr) {
        lastDateStr = dayStr;
        var sep = el("div", "date-separator");
        sep.appendChild(el("span", null, dayStr));
        frag.appendChild(sep);
      }

      // Message bubble
      var wrapper = el("div", "message " + (msg.from_me ? "sent" : "received"));
      wrapper.dataset.messageId = msg.id;

      // Sender line for received messages in groups
      if (!msg.from_me && msg.sender_jid) {
        wrapper.appendChild(el("div", "message-sender", msg.sender_jid));
      }

      var bubble = el("div", "message-bubble");

      // Non-text type badge
      if (msg.type !== "text" && TYPE_BADGES[msg.type]) {
        bubble.appendChild(el("div", "message-type-badge", "[" + TYPE_BADGES[msg.type] + "]"));
      }

      // Message text or empty placeholder
      if (msg.text) {
        bubble.appendChild(el("div", "message-text", msg.text));
      } else if (msg.type === "text") {
        var emptyEl = el("div", "message-text empty-message", "(empty)");
        bubble.appendChild(emptyEl);
      }

      bubble.appendChild(el("div", "message-time", fmtTime(ts)));
      wrapper.appendChild(bubble);
      frag.appendChild(wrapper);
    });

    if (prepend) {
      // Remove old "Load earlier" button
      var oldBtn = container.querySelector(".load-more-container");
      if (oldBtn) oldBtn.remove();

      // Insert new load-more button if still more messages
      if (state.messageOffset + MESSAGE_PAGE_SIZE < state.messageTotal) {
        container.insertBefore(createLoadMoreButton(), container.firstChild);
      }

      // Prepend messages after load-more button
      var insertPoint = container.querySelector(".load-more-container");
      var nextSibling = insertPoint ? insertPoint.nextSibling : container.firstChild;
      var children = Array.from(frag.children);
      children.forEach(function (child) {
        container.insertBefore(child, nextSibling);
      });
    } else {
      container.textContent = "";
      container.appendChild(frag);
      // Scroll to bottom for initial load
      container.scrollTop = container.scrollHeight;
    }
  }

  // ----------------------------------------------------------
  // 15. Network View
  // ----------------------------------------------------------

  var networkLoaded = false;

  async function loadNetwork() {
    if (networkLoaded) return;
    networkLoaded = true;

    await Promise.allSettled([loadDormant(), loadBalance()]);
  }

  // --- Dormant Strong Ties ---

  async function loadDormant() {
    var container = document.getElementById("dormant-list");
    showLoading(container);

    try {
      state.dormantData = await fetchJSON("/api/network/dormant?months=6&min_messages=50");
      renderDormantList(state.dormantData);
    } catch (err) {
      showError(container, err.message);
    }
  }

  function renderDormantList(data) {
    var container = document.getElementById("dormant-list");
    if (!container) return;

    if (data.length === 0) {
      container.textContent = "";
      container.appendChild(el("div", "empty-state", "No dormant strong ties found. All your regular contacts are active."));
      return;
    }

    var frag = document.createDocumentFragment();
    data.forEach(function (contact) {
      var item = el("div", "dormant-item");

      // Severity coloring: >12mo = severe, >6mo = moderate, else mild
      var severityClass = "dormant-mild";
      if (contact.months_silent > 12) severityClass = "dormant-severe";
      else if (contact.months_silent > 6) severityClass = "dormant-moderate";

      var infoDiv = el("div", "dormant-info");
      infoDiv.appendChild(el("div", "dormant-name", contact.name));
      infoDiv.appendChild(el("div", "dormant-meta",
        fmtNum(contact.total_messages) + " messages \u00b7 First: " + (contact.first_message || "\u2014")
      ));
      item.appendChild(infoDiv);

      var statusDiv = el("div", "dormant-status " + severityClass);
      statusDiv.appendChild(el("div", "dormant-silent", contact.months_silent + " months silent"));
      statusDiv.appendChild(el("div", "dormant-last", "Last: " + (contact.last_message || "\u2014")));
      item.appendChild(statusDiv);

      frag.appendChild(item);
    });

    container.textContent = "";
    container.appendChild(frag);
  }

  // --- Communication Balance Chart ---

  async function loadBalance() {
    try {
      state.balanceData = await fetchJSON("/api/network/balance?limit=30");
      renderBalanceChart(state.balanceData);
    } catch (err) {
      showError("chart-balance", err.message);
    }
  }

  function renderBalanceChart(data) {
    var canvas = document.getElementById("chart-balance");
    if (!canvas) return;

    destroyChart("balance");
    var theme = getChartTheme();

    var labels = data.map(function (d) { return truncate(d.name, 20); });
    var sent = data.map(function (d) { return d.sent; });
    var received = data.map(function (d) { return d.received; });

    state.charts.balance = new Chart(canvas, {
      type: "bar",
      data: {
        labels: labels,
        datasets: [
          {
            label: "Sent",
            data: sent,
            backgroundColor: theme.borderPrimary,
            borderRadius: 2,
          },
          {
            label: "Received",
            data: received,
            backgroundColor: theme.borderSecondary,
            borderRadius: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: "y",
        plugins: {
          legend: {
            labels: { color: theme.textColor, usePointStyle: true, padding: 16 },
          },
          tooltip: {
            backgroundColor: "rgba(0,0,0,0.8)",
            callbacks: {
              afterBody: function (items) {
                var idx = items[0].dataIndex;
                return "Ratio: " + data[idx].ratio + ":1 (sent:received)";
              },
            },
          },
        },
        scales: {
          x: {
            stacked: true,
            grid: { color: theme.gridColor },
            ticks: {
              color: theme.textColor,
              callback: function (v) { return v >= 1000 ? (v / 1000).toFixed(0) + "k" : v; },
            },
          },
          y: {
            stacked: true,
            grid: { display: false },
            ticks: { color: theme.textColor },
          },
        },
      },
    });
  }

  // ----------------------------------------------------------
  // 16. Global Search (overlay with Cmd/Ctrl+K)
  // ----------------------------------------------------------

  function initSearch() {
    var globalInput = document.getElementById("global-search");
    var overlay = document.getElementById("search-overlay");
    var searchInput = document.getElementById("search-input");
    var resultsContainer = document.getElementById("search-results");
    var closeBtn = document.getElementById("search-close");

    if (!overlay || !searchInput) return;

    function openOverlay() {
      overlay.classList.add("active");
      searchInput.value = "";
      searchInput.focus();
      resultsContainer.textContent = "";
      resultsContainer.appendChild(el("div", "search-placeholder", "Type to search all messages..."));
    }

    function closeOverlay() {
      overlay.classList.remove("active");
      searchInput.value = "";
      resultsContainer.textContent = "";
    }

    // Open on focusing the nav search box
    if (globalInput) {
      globalInput.addEventListener("focus", function (e) {
        e.target.blur();
        openOverlay();
      });
    }

    // Close button
    if (closeBtn) {
      closeBtn.addEventListener("click", closeOverlay);
    }

    // Escape to close
    overlay.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeOverlay();
    });

    // Click on backdrop to close
    overlay.addEventListener("click", function (e) {
      if (e.target === overlay) closeOverlay();
    });

    // Cmd/Ctrl+K keyboard shortcut
    document.addEventListener("keydown", function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        if (overlay.classList.contains("active")) {
          closeOverlay();
        } else {
          openOverlay();
        }
      }
    });

    // Debounced search on input
    searchInput.addEventListener(
      "input",
      debounce(async function () {
        var query = searchInput.value.trim();
        if (query.length < 2) {
          resultsContainer.textContent = "";
          resultsContainer.appendChild(el("div", "search-placeholder", "Type at least 2 characters..."));
          return;
        }

        resultsContainer.textContent = "";
        showLoading(resultsContainer);

        try {
          var data = await fetchJSON("/api/search?q=" + encodeURIComponent(query) + "&limit=" + SEARCH_LIMIT);
          renderSearchResults(data.results, query, closeOverlay);
        } catch (err) {
          showError(resultsContainer, err.message);
        }
      }, DEBOUNCE_MS)
    );
  }

  function renderSearchResults(results, query, closeOverlay) {
    var container = document.getElementById("search-results");
    if (!container) return;

    if (results.length === 0) {
      container.textContent = "";
      container.appendChild(el("div", "search-placeholder", "No messages found."));
      return;
    }

    var frag = document.createDocumentFragment();
    results.forEach(function (r) {
      var item = el("div", "search-result-item");

      // Header: chat name + date
      var headerDiv = el("div", "search-result-header");
      headerDiv.appendChild(el("span", "search-result-chat", r.chat_name));
      var ts = parseTS(r.timestamp);
      var dateStr = ts ? fmtDate(ts) + " " + fmtTime(ts) : "";
      headerDiv.appendChild(el("span", "search-result-date", dateStr));
      item.appendChild(headerDiv);

      // Body: sender + snippet with highlights
      var bodyDiv = el("div", "search-result-body");
      bodyDiv.appendChild(el("span", "search-result-sender", r.from_me ? "You:" : r.chat_name + ":"));
      var textSpan = el("span", "search-result-text");
      // Use highlightText for search term emphasis — input is escaped, marks are safe static tags
      var snippet = r.text ? highlightText(truncate(r.text, 150), query) : "[" + escapeHTML(r.type) + "]";
      textSpan.innerHTML = snippet;
      bodyDiv.appendChild(textSpan);
      item.appendChild(bodyDiv);

      item.addEventListener("click", function () {
        closeOverlay();
        navigateToChat(r.chat_id, r.chat_name, r.id);
      });

      frag.appendChild(item);
    });

    container.textContent = "";
    container.appendChild(frag);
  }

  /** Navigate to a specific chat from search results, optionally highlighting a message. */
  function navigateToChat(chatId, chatName, messageId) {
    switchView("chat-browser");

    selectChat({
      id: chatId,
      name: chatName,
      message_count: null,
      is_group: false,
    }).then(function () {
      if (messageId) {
        setTimeout(function () {
          var msgEl = document.querySelector('[data-message-id="' + messageId + '"]');
          if (msgEl) {
            msgEl.scrollIntoView({ behavior: "smooth", block: "center" });
            msgEl.classList.add("message-highlight");
            setTimeout(function () { msgEl.classList.remove("message-highlight"); }, 2000);
          }
        }, 300);
      }
    });
  }

  // ----------------------------------------------------------
  // 17. Chart.js Utilities
  // ----------------------------------------------------------

  /** Destroy a chart instance if it exists, to prevent canvas reuse errors. */
  function destroyChart(key) {
    if (state.charts[key]) {
      state.charts[key].destroy();
      state.charts[key] = null;
    }
  }

  /** Set global Chart.js defaults for consistent typography. */
  function configureChartDefaults() {
    Chart.defaults.font.family = "'Inter', -apple-system, BlinkMacSystemFont, sans-serif";
    Chart.defaults.font.size = 12;
    Chart.defaults.animation.duration = 600;
    Chart.defaults.responsive = true;
  }

  // ----------------------------------------------------------
  // 18. Initialization
  // ----------------------------------------------------------

  function init() {
    configureChartDefaults();
    initTheme();
    initNavigation();
    initSearch();

    // Load the default view (dashboard)
    loadDashboard();
  }

  // Start the app when DOM is ready
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
