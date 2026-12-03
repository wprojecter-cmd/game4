(() => {
  const host = location.hostname.toLowerCase();
  const isRenderHub =
    host === "renderhub.com" || host.endsWith(".renderhub.com");

  function extractDownloadInfo() {
    const directIds = new Set();
    let addUrl = null;

    for (const anchor of document.querySelectorAll("a[href]")) {
      let url;
      try { url = new URL(anchor.href, location.href); } catch { continue; }
      if (url.hostname !== "www.renderhub.com" && url.hostname !== "renderhub.com") continue;

      const direct = url.pathname.match(/^\\/dl\\/([a-f0-9]{8,64})$/i);
      if (direct) directIds.add(direct[1].toLowerCase());

      if (url.pathname === "/my-downloads") {
        const addId = url.searchParams.get("add");
        if (addId && /^[a-f0-9]{8,64}$/i.test(addId)) {
          addUrl = url.href;
        }
      }
    }

    // A product page's official Download button uses /my-downloads?add=<item-id>.
    // Keep this ID separate from direct /dl/ links: the item must first be added
    // through RenderHub's own authenticated page flow.
    return {
      ids: [...directIds],
      addUrl,
      pageUrl: location.href,
      title: document.title || "RenderHub model"
    };
  }

  function findMyDownloadsId(productUrl) {
    let target;
    try { target = new URL(productUrl); } catch { return null; }
    const targetPath = target.pathname.replace(/\\/$/, "");

    const product = [...document.querySelectorAll("a[href]")].find((anchor) => {
      try {
        const url = new URL(anchor.href, location.href);
        return url.hostname.endsWith("renderhub.com") &&
          url.pathname.replace(/\\/$/, "") === targetPath;
      } catch { return false; }
    });
    if (!product) return null;

    // RenderHub's page uses a wrapper per item inside a larger .itemBox list.
    // Climb from the product link and select the closest wrapper containing
    // exactly one /dl/ link, avoiding download IDs belonging to other models.
    let node = product.parentElement;
    for (let depth = 0; depth < 7 && node; depth++, node = node.parentElement) {
      const ids = [...node.querySelectorAll("a[href]")]
        .map((anchor) => {
          try { return new URL(anchor.href, location.href).pathname.match(/^\\/dl\\/([a-f0-9]{8,64})$/i)?.[1]?.toLowerCase() || null; }
          catch { return null; }
        })
        .filter(Boolean);
      if (ids.length === 1) return ids[0];
    }
    return null;
  }

  if (isRenderHub) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === "EXTRACT_RENDERHUB_PAGE") {
        sendResponse(extractDownloadInfo());
        return;
      }

      if (message?.type === "EXTRACT_MY_DOWNLOADS_MATCH") {
        sendResponse({ id: findMyDownloadsId(message.productUrl), pageUrl: location.href });
        return;
      }

      if (message?.type === "ACTIVATE_RENDERHUB_DOWNLOAD") {
        const addLink = [...document.querySelectorAll("a[href]")].find((anchor) => {
          try {
            const url = new URL(anchor.href, location.href);
            return url.hostname.endsWith("renderhub.com") &&
              url.pathname === "/my-downloads" && /^[a-f0-9]{8,64}$/i.test(url.searchParams.get("add") || "");
          } catch { return false; }
        });
        if (addLink) {
          sendResponse({ ok: true, targetUrl: addLink.href, addAction: true });
          return;
        }

        const candidates = [...document.querySelectorAll("a[href], button, [role='button'], input")];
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
