(() => {
  const host = location.hostname.toLowerCase();
  const isRenderHub =
    host === "renderhub.com" || host.endsWith(".renderhub.com");

  function findDownloadIds() {
    const source = document.documentElement?.innerHTML || "";
    const ids = new Set();

    // RenderHub may expose the item ID only after its official Download action.
    try {
      const current = new URL(location.href);
      for (const key of ["add", "item", "item_id", "id"]) {
        const value = current.searchParams.get(key);
        if (value && /^[a-f0-9]{8,64}$/i.test(value)) ids.add(value.toLowerCase());
      }
    } catch { /* Ignore malformed location data. */ }

    const patterns = [
      /\/dl\/([a-f0-9]{8,64})/gi,
      /(?:my-downloads|my_downloads)[^"'<>]{0,180}?[?&](?:add|item|item_id|id)=([a-f0-9]{8,64})/gi,
      /(?:download_item|downloadItem|addToDownloads|add_to_downloads)\s*\(\s*["']?([a-f0-9]{8,64})/gi,
      /["'](?:itemId|item_id|modelId|model_id|productId|product_id|downloadId|download_id)["']\s*:\s*["']?([a-f0-9]{8,64})/gi,
      /(?:data-item-id|data-model-id|data-product-id|data-download-id)=["']([a-f0-9]{8,64})["']/gi
    ];

    for (const pattern of patterns) {
      let match;
      while ((match = pattern.exec(source))) {
        ids.add(match[1].toLowerCase());
      }
    }

    for (const anchor of document.querySelectorAll("a[href]")) {
      const match = anchor.getAttribute("href")?.match(
        /\/dl\/([a-f0-9]{8,64})/i
      );
      if (match) ids.add(match[1].toLowerCase());
    }

    return [...ids].slice(0, 10);
  }

  if (isRenderHub) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === "EXTRACT_RENDERHUB_PAGE") {
        sendResponse({
          title: document.title || "RenderHub model",
          ids: findDownloadIds(),
          pageUrl: location.href
        });
        return;
      }

      if (message?.type === "ACTIVATE_RENDERHUB_DOWNLOAD") {
        const candidates = [...document.querySelectorAll("a[href], button, [role='button'], input[type='submit']")];
        const isDownloadLabel = (element) => {
          const label = [
            element.innerText,
            element.textContent,
            element.getAttribute("aria-label"),
            element.getAttribute("title"),
            element.value
          ].filter(Boolean).join(" ").replace(/\\s+/g, " ").trim();
          return /^download(?:\\s+(?:now|model|file|3d model))?$/i.test(label);
        };
        const control = candidates.find(isDownloadLabel);
        if (!control) {
          sendResponse({ ok: false, error: "На странице не найдена обычная кнопка Download." });
          return;
        }

        if (control.matches("a[href]")) {
          const target = new URL(control.href, location.href);
          if (target.protocol !== "https:" || !["renderhub.com", "www.renderhub.com"].includes(target.hostname)) {
            sendResponse({ ok: false, error: "Кнопка Download ведёт не на RenderHub; действие остановлено." });
            return;
          }
          sendResponse({ ok: true, targetUrl: target.href });
          return;
        }

        control.click();
        sendResponse({ ok: true, clicked: true });
      }
    });
    return;
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;

    const data = event.data;
    if (
      !data ||
      data.source !== "model-lab-page" ||
      data.type !== "IMPORT_RENDERHUB"
    ) return;

    chrome.runtime.sendMessage({
      type: "IMPORT_RENDERHUB",
      requestId: data.requestId,
      pageUrl: data.url,
      apiBase: location.origin
    }).then((reply) => {
      window.postMessage({
        source: "model-lab-renderhub-bridge",
        requestId: data.requestId,
        type: reply?.ok ? "result" : "error",
        model: reply?.model,
        error: reply?.error
      }, location.origin);
    }).catch((error) => {
      window.postMessage({
        source: "model-lab-renderhub-bridge",
        requestId: data.requestId,
        type: "error",
        error: error?.message || "Расширение не ответило."
      }, location.origin);
    });
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "IMPORT_PROGRESS") {
      window.postMessage({
        source: "model-lab-renderhub-bridge",
        requestId: message.requestId,
        type: "progress",
        message: message.message
      }, location.origin);
    }
  });
})();
