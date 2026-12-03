(() => {
  const host = location.hostname.toLowerCase();
  const isRenderHub =
    host === "renderhub.com" || host.endsWith(".renderhub.com");

  function findDownloadIds() {
    const source = document.documentElement?.innerHTML || "";
    const ids = new Set();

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
      if (message?.type !== "EXTRACT_RENDERHUB_PAGE") return;

      sendResponse({
        title: document.title || "RenderHub model",
        ids: findDownloadIds(),
        pageUrl: location.href
      });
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
