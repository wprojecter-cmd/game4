const CHUNK_SIZE = 512 * 1024;
const MAX_FILE_BYTES = 750 * 1024 * 1024;
const ALLOWED_S3_HOST = "renderhub.s3.amazonaws.com";

function assertRenderHubUrl(raw) {
  const url = new URL(raw);
  if (url.protocol !== "https:" || !["renderhub.com", "www.renderhub.com"].includes(url.hostname) ||
      url.username || url.password || !url.pathname.startsWith("/")) {
    throw new Error("Разрешены только HTTPS-ссылки на страницы RenderHub.");
  }
  return url;
}

function assertApiBase(raw) {
  const url = new URL(raw);
  const local = ["localhost", "127.0.0.1"].includes(url.hostname) && url.protocol === "http:";
  const hosted = url.protocol === "https:" &&
    (url.hostname.endsWith(".app.github.dev") || url.hostname.endsWith(".onrender.com"));
  if ((!local && !hosted) || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Неизвестный адрес Model Lab. Разрешены localhost, GitHub Codespaces и onrender.com.");
  }
  return url.origin;
}

async function waitForTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.status === "complete") return;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("RenderHub не завершил загрузку страницы за 60 секунд."));
    }, 60000);
    const listener = (id, info) => {
      if (id === tabId && info.status === "complete") {
        clearTimeout(timeout);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function postChunk(apiBase, sessionId, fileName, index, chunk) {
  const response = await fetch(apiBase + "/api/import/upload/chunk", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Upload-Id": sessionId,
      "X-Chunk-Index": String(index),
      "X-File-Name": encodeURIComponent(fileName)
    },
    body: chunk
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || "Model Lab отклонил часть " + (index + 1) + " (HTTP " + response.status + ").");
  }
}

async function uploadStream(apiBase, response, fileName, tabId, requestId) {
  const declared = Number(response.headers.get("content-length") || 0);
  if (declared > MAX_FILE_BYTES) throw new Error("ZIP превышает лимит 750 МБ.");
  if (!response.body) throw new Error("RenderHub не вернул поток файла.");
  const sessionId = crypto.randomUUID();
  const reader = response.body.getReader();
  let pending = new Uint8Array(0);
  let index = 0;
  let received = 0;

  const send = async (chunk) => {
    await postChunk(apiBase, sessionId, fileName, index, chunk);
    index += 1;
    if (index % 20 === 0) {
      chrome.tabs.sendMessage(tabId, {
        type: "IMPORT_PROGRESS",
        requestId,
        message: "Передано частей: " + index + " · " + Math.round(received / 1024 / 1024) + " МБ"
      }).catch(() => {});
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > MAX_FILE_BYTES) throw new Error("ZIP превысил лимит 750 МБ.");
      const merged = new Uint8Array(pending.length + value.length);
      merged.set(pending, 0);
      merged.set(value, pending.length);
      let offset = 0;
      while (merged.length - offset >= CHUNK_SIZE) {
        await send(merged.slice(offset, offset + CHUNK_SIZE));
        offset += CHUNK_SIZE;
      }
      pending = merged.slice(offset);
    }
    if (pending.length) await send(pending);
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }

  const complete = await fetch(apiBase + "/api/import/upload/complete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId, totalChunks: index })
  });
  const payload = await complete.json().catch(() => ({}));
  if (!complete.ok || !payload.model) {
    throw new Error(payload.error || "Model Lab не смог собрать ZIP (HTTP " + complete.status + ").");
  }
  return payload.model;
}

async function importRenderHub(message, sender) {
  const pageUrl = assertRenderHubUrl(message.pageUrl);
  const apiBase = assertApiBase(message.apiBase);
  const modelLabTabId = sender.tab?.id;
  if (!Number.isInteger(modelLabTabId)) throw new Error("Не удалось определить вкладку Model Lab.");

  chrome.tabs.sendMessage(modelLabTabId, {
    type: "IMPORT_PROGRESS", requestId: message.requestId,
    message: "Расширение получило запрос · открываем RenderHub…"
  }).catch(() => {});

  let renderTabId = null;
  try {
    const tab = await chrome.tabs.create({ url: pageUrl.toString(), active: false });
    renderTabId = tab.id;
    await waitForTab(renderTabId);
    let page = await chrome.tabs.sendMessage(renderTabId, { type: "EXTRACT_RENDERHUB_PAGE" });
    let ids = Array.isArray(page?.ids) ? page.ids : [];
    const productUrl = pageUrl.toString();

    // For a model not yet in My Downloads, use the exact official Download
    // action discovered on its product page. RenderHub's own page adds it to
    // the account; the extension never fabricates IDs or bypasses access.
    if (!ids.length && page?.addUrl) {
      const addUrl = assertRenderHubUrl(page.addUrl);
      if (addUrl.pathname !== "/my-downloads" || !addUrl.searchParams.get("add")) {
        throw new Error("RenderHub вернул неожиданный адрес добавления модели.");
      }
      await chrome.tabs.update(renderTabId, { url: addUrl.toString() });
      await waitForTab(renderTabId);
      page = await chrome.tabs.sendMessage(renderTabId, { type: "EXTRACT_RENDERHUB_PAGE" });
      ids = Array.isArray(page?.ids) ? page.ids : [];

      // The add ID is also the /dl/ ID for this official RenderHub flow.
      // Use it only after navigating through the site's own add action.
      if (!ids.length) {
        const addId = addUrl.searchParams.get("add");
        if (addId && /^[a-f0-9]{8,64}$/i.test(addId)) ids = [addId.toLowerCase()];
      }
    }

    // If the item was already in My Downloads, find its download link inside
    // the matching product card only (never take another item's /dl/ link).
    if (!ids.length) {
      const downloadsUrl = new URL("https://www.renderhub.com/my-downloads");
      await chrome.tabs.update(renderTabId, { url: downloadsUrl.toString() });
      await waitForTab(renderTabId);
      const match = await chrome.tabs.sendMessage(renderTabId, {
        type: "EXTRACT_MY_DOWNLOADS_MATCH",
        productUrl
      });
      if (match?.id) ids = [match.id];
    }

    // Fallback: retain the explicit normal Download action for page variants
    // that expose a button but not a standard add link.
    if (!ids.length) {
      const action = await chrome.tabs.sendMessage(renderTabId, { type: "ACTIVATE_RENDERHUB_DOWNLOAD" });
      if (!action?.ok) {
        throw new Error(action?.error || "Не удалось найти официальную кнопку Download на странице RenderHub.");
      }
      if (action.targetUrl) {
        const target = assertRenderHubUrl(action.targetUrl);
        await chrome.tabs.update(renderTabId, { url: target.toString() });
        await waitForTab(renderTabId);
        const refreshed = await chrome.tabs.sendMessage(renderTabId, { type: "EXTRACT_RENDERHUB_PAGE" });
        ids = Array.isArray(refreshed?.ids) ? refreshed.ids : [];
        if (!ids.length && action.addAction) {
          const addId = target.searchParams.get("add");
          if (addId && /^[a-f0-9]{8,64}$/i.test(addId)) ids = [addId.toLowerCase()];
        }
      }
    }

    if (!ids.length) {
      throw new Error("Не удалось найти загрузку этой модели в My Downloads. Проверь вход в RenderHub и доступность модели для твоего аккаунта.");
    }

    let downloadResponse = null;
    let lastError = null;
    for (const id of ids) {
      try {
        const response = await fetch("https://www.renderhub.com/dl/" + encodeURIComponent(id), {
          method: "GET",
          credentials: "include",
          redirect: "follow",
          headers: { "Accept": "application/zip,application/octet-stream,*/*" }
        });
        if (!response.ok) throw new Error("RenderHub /dl вернул HTTP " + response.status + ".");
        const finalUrl = new URL(response.url);
        if (finalUrl.hostname !== ALLOWED_S3_HOST || finalUrl.protocol !== "https:") {
          throw new Error("RenderHub перенаправил загрузку на неожиданный домен; передача остановлена.");
        }
        const type = (response.headers.get("content-type") || "").toLowerCase();
        if (type.includes("text/html")) throw new Error("Вместо ZIP RenderHub вернул HTML. Возможно, требуется подтверждение доступа.");
        downloadResponse = response;
        break;
      } catch (error) { lastError = error; }
    }
    if (!downloadResponse) throw lastError || new Error("Не удалось получить ZIP через сессию браузера.");

    let fileName = "renderhub-model.zip";
    const disposition = downloadResponse.headers.get("content-disposition") || "";
    const nameMatch = disposition.match(/filename\*?=(?:UTF-8''|")?([^";]+)/i);
    if (nameMatch) {
      try { fileName = decodeURIComponent(nameMatch[1].replace(/^"|"$/g, "").trim()); }
      catch { fileName = nameMatch[1].replace(/^"|"$/g, "").trim(); }
    }
    fileName = fileName.split(/[\\/]/).pop().replace(/[^a-z0-9а-яё ._()-]/gi, "_").slice(0, 180);
    if (!fileName.toLowerCase().endsWith(".zip")) fileName = "renderhub-model.zip";

    chrome.tabs.sendMessage(modelLabTabId, {
      type: "IMPORT_PROGRESS", requestId: message.requestId,
      message: "RenderHub выдал ZIP · передаём файл в Model Lab частями…"
    }).catch(() => {});
    const model = await uploadStream(apiBase, downloadResponse, fileName, modelLabTabId, message.requestId);
    return { ok: true, model };
  } finally {
    if (renderTabId !== null) await chrome.tabs.remove(renderTabId).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type !== "IMPORT_RENDERHUB") return;
  importRenderHub(message, sender)
    .then(sendResponse)
    .catch((error) => sendResponse({ ok: false, error: error?.message || "Неизвестная ошибка браузерного импорта." }));
  return true;
});
