(function () {
  const HOST_PATTERN = /(^|\.)yoj\.ruc\.edu\.cn$/i;
  const CACHE_KEY = "yoj-status-cache-v1";
  const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  const MAX_SUBMISSION_PAGES = 80;
  const USER_DETAIL_PATH = "/index.php/index/user/detail.html";
  const SUBMISSIONS_INDEX_PATH = "/index.php/index/submissions/index.html";

  if (!HOST_PATTERN.test(location.hostname)) {
    return;
  }

  let toolbarElements = null;
  let latestCache = null;
  let refreshPromise = null;
  let tableObserver = null;

  const statusPriority = {
    Accepted: 1000,
    "Partially Correct": 700,
    "Wrong Answer": 600,
    "Time Limit Exceeded": 500,
    "Memory Limit Exceeded": 490,
    "Runtime Error": 480,
    "Compile Error": 470,
    Waiting: 100,
    Unknown: 10
  };

  const shortStatusMap = {
    Accepted: "AC",
    "Wrong Answer": "WA",
    "Runtime Error": "RE",
    "Time Limit Exceeded": "TLE",
    "Memory Limit Exceeded": "MLE",
    "Compile Error": "CE",
    "Partially Correct": "PC",
    Waiting: "等待中"
  };

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) {
      return;
    }

    if (message.type === "yoj-status:get-page-state") {
      sendResponse(getPageState());
      return;
    }

    if (message.type === "yoj-status:refresh") {
      if (!isProblemListPage()) {
        sendResponse({ ok: false, reason: "not_problem_list" });
        return;
      }

      refreshData(true)
        .then((cache) => {
          sendResponse({
            ok: true,
            savedAt: cache.savedAt,
            acceptedCount: cache.acceptedIds.length,
            attemptedCount: countAttemptedWithoutAccepted(cache.states)
          });
        })
        .catch((error) => {
          sendResponse({ ok: false, reason: String(error) });
        });

      return true;
    }
  });

  if (!isProblemListPage()) {
    return;
  }

  bootstrap().catch((error) => {
    ensureToolbar();
    setToolbarState(`状态同步失败：${error.message || error}`, "warning");
  });

  async function bootstrap() {
    ensureToolbar();
    observeProblemTable();

    const cached = await readCache();
    if (cached) {
      latestCache = cached;
      renderProblemStatuses(cached);
      if (isFresh(cached)) {
        setToolbarReady(cached, true);
      } else {
        setToolbarState("正在使用缓存并后台刷新提交状态…", "loading");
      }
    } else {
      setToolbarState("首次使用，正在读取个人数据和提交记录…", "loading");
    }

    if (!cached || !isFresh(cached)) {
      await refreshData(Boolean(cached));
    }
  }

  function getPageState() {
    return {
      isProblemListPage: isProblemListPage(),
      hasCache: Boolean(latestCache),
      savedAt: latestCache ? latestCache.savedAt : null,
      acceptedCount: latestCache ? latestCache.acceptedIds.length : 0,
      attemptedCount: latestCache ? countAttemptedWithoutAccepted(latestCache.states) : 0
    };
  }

  function isProblemListPage() {
    return location.pathname === "/index.php/index/problem/index.html";
  }

  function ensureToolbar() {
    if (toolbarElements && document.body.contains(toolbarElements.root)) {
      return toolbarElements;
    }

    const table = document.querySelector("#ptable");
    if (!table) {
      return null;
    }

    const root = document.createElement("div");
    root.className = "yoj-status-toolbar";

    const text = document.createElement("div");
    text.className = "yoj-status-toolbar__text";

    const actions = document.createElement("div");
    actions.className = "yoj-status-toolbar__actions";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "yoj-status-button";
    button.textContent = "刷新状态";
    button.addEventListener("click", () => {
      refreshData(true).catch((error) => {
        setToolbarState(`刷新失败：${error.message || error}`, "warning");
      });
    });

    actions.appendChild(button);
    root.appendChild(text);
    root.appendChild(actions);
    table.parentElement.insertBefore(root, table);

    toolbarElements = { root, text, button };
    return toolbarElements;
  }

  function setToolbarState(message, tone) {
    const toolbar = ensureToolbar();
    if (!toolbar) {
      return;
    }

    toolbar.text.innerHTML = `<div>${escapeHtml(message)}</div>`;
    toolbar.text.classList.toggle("yoj-status-toolbar__warning", tone === "warning");
    toolbar.button.disabled = tone === "loading";
    toolbar.button.textContent = tone === "loading" ? "同步中…" : "刷新状态";
  }

  function setToolbarReady(cache, fromCache) {
    const toolbar = ensureToolbar();
    if (!toolbar) {
      return;
    }

    const attemptedCount = countAttemptedWithoutAccepted(cache.states);
    const visible = summarizeVisibleRows(cache.states);
    const sourceText = fromCache ? "来自本地缓存" : "已完成同步";
    const pageScope = `当前页命中 ${visible.accepted + visible.attempted} 题`;
    const meta = [
      `${sourceText}：AC ${cache.acceptedIds.length} 题`,
      `尝试未通过 ${attemptedCount} 题`,
      pageScope,
      `最近更新 ${formatDateTime(cache.savedAt)}`
    ];

    if (cache.totalSubmissionPages > cache.scannedSubmissionPages) {
      meta.push(`仅扫描最近 ${cache.scannedSubmissionPages}/${cache.totalSubmissionPages} 页提交`);
    }

    toolbar.text.innerHTML =
      `<div>YOJ 状态助手已就绪</div>` +
      `<div class="yoj-status-toolbar__meta">${escapeHtml(meta.join(" · "))}</div>`;
    toolbar.text.classList.remove("yoj-status-toolbar__warning");
    toolbar.button.disabled = false;
    toolbar.button.textContent = "刷新状态";
  }

  async function refreshData(hadCachedData) {
    if (refreshPromise) {
      return refreshPromise;
    }

    refreshPromise = (async () => {
      setToolbarState("正在读取个人通过列表…", "loading");
      const cache = await buildCache((message) => {
        setToolbarState(message, "loading");
      });
      latestCache = cache;
      await writeCache(cache);
      renderProblemStatuses(cache);
      setToolbarReady(cache, false);
      return cache;
    })().catch((error) => {
      if (hadCachedData && latestCache) {
        renderProblemStatuses(latestCache);
        setToolbarState(`刷新失败，继续使用缓存：${error.message || error}`, "warning");
      }
      throw error;
    }).finally(() => {
      refreshPromise = null;
    });

    return refreshPromise;
  }

  async function buildCache(onProgress) {
    const userDoc = await fetchDocument(USER_DETAIL_PATH);
    const acceptedIds = parseAcceptedProblemIds(userDoc);
    const userId = parseUserId(userDoc);
    const states = {};

    acceptedIds.forEach((problemId) => {
      states[problemId] = {
        problemId,
        attempts: 0,
        accepted: true,
        bestScore: 100,
        bestStatus: "Accepted",
        latestStatus: "Accepted",
        latestScore: 100,
        latestTimestamp: 0
      };
    });

    onProgress("正在读取提交记录首页…");
    const firstPageDoc = await fetchDocument(SUBMISSIONS_INDEX_PATH);
    parseSubmissionRows(firstPageDoc, states);

    const totalSubmissionPages = parseSubmissionPageCount(firstPageDoc);
    const scannedSubmissionPages = Math.min(totalSubmissionPages, MAX_SUBMISSION_PAGES);

    for (let page = 2; page <= scannedSubmissionPages; page += 1) {
      onProgress(`正在同步提交记录（${page}/${scannedSubmissionPages}）…`);
      const pageDoc = await fetchDocument(getSubmissionPagePath(page));
      parseSubmissionRows(pageDoc, states);
    }

    return {
      version: 1,
      savedAt: Date.now(),
      userId,
      acceptedIds: acceptedIds.sort((left, right) => Number(left) - Number(right)),
      states,
      totalSubmissionPages,
      scannedSubmissionPages
    };
  }

  function renderProblemStatuses(cache) {
    const rows = getProblemRows();
    rows.forEach(({ row, link, problemId }) => {
      clearRowDecoration(row, link);
      const state = cache.states[problemId];
      if (!state) {
        return;
      }

      const badges = document.createElement("span");
      badges.className = "yoj-status-badges";

      if (state.accepted) {
        badges.appendChild(createBadge("已通过", "accepted", buildAcceptedTitle(state)));
        row.classList.add("yoj-row--accepted");
      } else if (state.attempts > 0) {
        badges.appendChild(createBadge("已尝试", "attempted", buildAttemptedTitle(state)));
        row.classList.add("yoj-row--attempted");
      }

      if (state.latestStatus && state.latestStatus !== "Accepted") {
        badges.appendChild(
          createBadge(shortStatusMap[state.latestStatus] || state.latestStatus, "detail", `最近状态：${state.latestStatus}`)
        );
      }

      if (Number.isFinite(state.bestScore) && state.bestScore > 0 && !state.accepted) {
        badges.appendChild(createBadge(`${state.bestScore}分`, "score", `最高分：${state.bestScore}`));
      }

      link.insertAdjacentElement("afterend", badges);
    });
  }

  function buildAcceptedTitle(state) {
    const parts = ["存在 Accepted 记录"];
    if (state.attempts > 0) {
      parts.push(`共 ${state.attempts} 次提交`);
    }
    if (state.latestTimestamp) {
      parts.push(`最近提交 ${formatDateTime(state.latestTimestamp * 1000)}`);
    }
    return parts.join(" | ");
  }

  function buildAttemptedTitle(state) {
    const parts = [`共 ${state.attempts} 次提交`];
    if (state.latestStatus) {
      parts.push(`最近状态 ${state.latestStatus}`);
    }
    if (Number.isFinite(state.bestScore)) {
      parts.push(`最高分 ${state.bestScore}`);
    }
    if (state.latestTimestamp) {
      parts.push(`最近提交 ${formatDateTime(state.latestTimestamp * 1000)}`);
    }
    return parts.join(" | ");
  }

  function clearRowDecoration(row, link) {
    row.classList.remove("yoj-row--accepted", "yoj-row--attempted");
    const existing = link.parentElement.querySelector(".yoj-status-badges");
    if (existing) {
      existing.remove();
    }
  }

  function createBadge(text, tone, title) {
    const badge = document.createElement("span");
    badge.className = `yoj-status-badge yoj-status-badge--${tone}`;
    badge.textContent = text;
    if (title) {
      badge.title = title;
    }
    return badge;
  }

  function getProblemRows() {
    return Array.from(document.querySelectorAll("#ptable tbody tr"))
      .map((row) => {
        const link = row.querySelector('a[href*="/problem/detail/pno/"]');
        const problemId = extractProblemId(link ? link.getAttribute("href") || link.href : "");
        if (!link || !problemId) {
          return null;
        }
        return { row, link, problemId };
      })
      .filter(Boolean);
  }

  function observeProblemTable() {
    const tbody = document.querySelector("#ptable tbody");
    if (!tbody) {
      window.setTimeout(observeProblemTable, 300);
      return;
    }

    if (tableObserver) {
      tableObserver.disconnect();
    }

    tableObserver = new MutationObserver(() => {
      if (latestCache) {
        renderProblemStatuses(latestCache);
      }
    });

    tableObserver.observe(tbody, { childList: true });
  }

  async function fetchDocument(path) {
    const response = await fetch(new URL(path, location.origin).toString(), {
      credentials: "include",
      cache: "no-store"
    });
    if (!response.ok) {
      throw new Error(`请求失败：${response.status} ${path}`);
    }
    const html = await response.text();
    return new DOMParser().parseFromString(html, "text/html");
  }

  function parseAcceptedProblemIds(doc) {
    const acceptedIds = new Set();
    const header = Array.from(doc.querySelectorAll("h1, h2, h3, h4, h5, h6")).find((node) =>
      node.textContent.includes("通过的题目")
    );

    const candidates = [];
    if (header) {
      if (header.nextElementSibling) {
        candidates.push(header.nextElementSibling);
      }
      if (header.parentElement) {
        candidates.push(header.parentElement);
      }
      const column = header.closest(".column");
      if (column) {
        candidates.push(column);
      }
    }

    candidates.forEach((scope) => {
      scope.querySelectorAll('a[href*="/problem/detail/pno/"]').forEach((anchor) => {
        const problemId = extractProblemId(anchor.getAttribute("href") || anchor.href);
        if (problemId) {
          acceptedIds.add(problemId);
        }
      });
    });

    return Array.from(acceptedIds);
  }

  function parseUserId(doc) {
    const input = doc.querySelector("#uidhelp");
    return input ? String(input.value || "") : "";
  }

  function parseSubmissionRows(doc, states) {
    const rows = doc.querySelectorAll("table tbody tr");
    rows.forEach((row) => {
      const problemLink = row.querySelector('a[href*="/problem/detail/pno/"]');
      const problemId = extractProblemId(problemLink ? problemLink.getAttribute("href") || problemLink.href : "");
      if (!problemId) {
        return;
      }

      const status = normalizeStatus(
        (row.querySelector(".status") || row.children[2])?.textContent || "Unknown"
      );
      const score = parseInteger((row.querySelector(".score") || row.children[3])?.textContent);
      const timestamp = parseInteger((row.querySelector(".stime") || row.lastElementChild)?.textContent);

      const nextState = states[problemId] || createEmptyState(problemId);
      nextState.attempts += 1;
      nextState.accepted = nextState.accepted || status === "Accepted";

      if (
        score > nextState.bestScore ||
        (score === nextState.bestScore && statusPriority[status] > statusPriority[nextState.bestStatus || "Unknown"])
      ) {
        nextState.bestScore = score;
        nextState.bestStatus = status;
      }

      if (timestamp >= nextState.latestTimestamp) {
        nextState.latestTimestamp = timestamp;
        nextState.latestStatus = status;
        nextState.latestScore = score;
      }

      if (nextState.accepted && nextState.bestStatus !== "Accepted") {
        nextState.bestStatus = "Accepted";
      }

      states[problemId] = nextState;
    });
  }

  function parseSubmissionPageCount(doc) {
    const pager = doc.querySelector(".page");
    if (!pager) {
      return 1;
    }

    const text = pager.textContent.replace(/\s+/g, " ");
    const match = text.match(/(\d+)\s*\/\s*(\d+)\s*页/);
    if (match) {
      return Number(match[2]);
    }

    let maxPage = 1;
    pager.querySelectorAll("a").forEach((anchor) => {
      const pageText = anchor.textContent.trim();
      if (/^\d+$/.test(pageText)) {
        maxPage = Math.max(maxPage, Number(pageText));
      }
    });
    return maxPage;
  }

  function getSubmissionPagePath(page) {
    if (page <= 1) {
      return SUBMISSIONS_INDEX_PATH;
    }
    return `/index.php/submissions/index/p/${page}.html`;
  }

  function createEmptyState(problemId) {
    return {
      problemId,
      attempts: 0,
      accepted: false,
      bestScore: 0,
      bestStatus: "",
      latestStatus: "",
      latestScore: 0,
      latestTimestamp: 0
    };
  }

  function summarizeVisibleRows(states) {
    return getProblemRows().reduce(
      (summary, entry) => {
        const state = states[entry.problemId];
        if (!state) {
          return summary;
        }
        if (state.accepted) {
          summary.accepted += 1;
        } else if (state.attempts > 0) {
          summary.attempted += 1;
        }
        return summary;
      },
      { accepted: 0, attempted: 0 }
    );
  }

  function countAttemptedWithoutAccepted(states) {
    return Object.values(states).filter((state) => !state.accepted && state.attempts > 0).length;
  }

  async function readCache() {
    const data = await chrome.storage.local.get(CACHE_KEY);
    return data[CACHE_KEY] || null;
  }

  async function writeCache(cache) {
    await chrome.storage.local.set({ [CACHE_KEY]: cache });
  }

  function isFresh(cache) {
    return Date.now() - Number(cache.savedAt || 0) < CACHE_TTL_MS;
  }

  function extractProblemId(url) {
    const match = String(url).match(/\/pno\/(\d+)\.html/i);
    return match ? match[1] : "";
  }

  function normalizeStatus(text) {
    return String(text || "").replace(/\s+/g, " ").trim() || "Unknown";
  }

  function parseInteger(text) {
    const match = String(text || "").match(/-?\d+/);
    return match ? Number(match[0]) : 0;
  }

  function formatDateTime(timestampMs) {
    if (!timestampMs) {
      return "未知";
    }
    return new Date(timestampMs).toLocaleString("zh-CN", { hour12: false });
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  }
})();
