const statusEl = document.getElementById("status");
const metaEl = document.getElementById("meta");
const refreshButton = document.getElementById("refresh");

refreshButton.addEventListener("click", async () => {
  refreshButton.disabled = true;
  statusEl.textContent = "正在刷新题库页状态…";
  metaEl.textContent = "";

  try {
    const tab = await getActiveTab();
    const response = await chrome.tabs.sendMessage(tab.id, { type: "yoj-status:refresh" });
    if (!response || !response.ok) {
      throw new Error(response?.reason || "当前页面不是题库页");
    }
    statusEl.textContent = "刷新完成";
    metaEl.textContent = `AC ${response.acceptedCount} 题，尝试未通过 ${response.attemptedCount} 题`;
  } catch (error) {
    statusEl.textContent = "无法刷新";
    metaEl.textContent = error.message || String(error);
  } finally {
    refreshButton.disabled = false;
  }
});

init().catch((error) => {
  statusEl.textContent = "初始化失败";
  metaEl.textContent = error.message || String(error);
});

async function init() {
  const tab = await getActiveTab();
  let state = null;

  try {
    state = await chrome.tabs.sendMessage(tab.id, { type: "yoj-status:get-page-state" });
  } catch (_error) {
    statusEl.textContent = "当前标签页未加载插件";
    metaEl.textContent = "请在 YOJ 题库页面打开弹窗。";
    return;
  }

  if (!state?.isProblemListPage) {
    statusEl.textContent = "当前不是题库页";
    metaEl.textContent = "请打开 http://yoj.ruc.edu.cn/index.php/index/problem/index.html";
    return;
  }

  statusEl.textContent = state.hasCache ? "题库页已启用状态标记" : "题库页已启用，等待首次同步";
  if (state.hasCache) {
    metaEl.textContent =
      `AC ${state.acceptedCount} 题，尝试未通过 ${state.attemptedCount} 题，最近更新 ${formatTime(state.savedAt)}`;
  } else {
    metaEl.textContent = "插件会在题库页自动读取个人数据和提交记录。";
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    throw new Error("未找到活动标签页");
  }
  return tab;
}

function formatTime(timestamp) {
  if (!timestamp) {
    return "未知";
  }
  return new Date(timestamp).toLocaleString("zh-CN", { hour12: false });
}
