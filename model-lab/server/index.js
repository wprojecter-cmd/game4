import express from "express";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const app = express();
const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, "public");
const IMPORT_DIR = path.join(PUBLIC_DIR, "models", "imported");
const IMPORTER_DIR = path.join(ROOT, "importer");
const IMPORT_SCRIPT = path.join(IMPORTER_DIR, "import_model.py");
const DIST_DIR = path.join(ROOT, "dist");
const PORT = Number(process.env.PORT || 4174);
const PYTHON = process.env.PYTHON_BIN || (process.platform === "win32" ? "python" : "python3");

function describeProgress(token) {
  const [step, ...parts] = String(token || "").split("|");
  const messages = {
    "step:viewer": "Получаем данные публичного 3D-просмотра Sketchfab…",
    "step:keys": "Подготавливаем данные для обработки геометрии…",
    "step:keys_partial": "Получена часть параметров; продолжаем обработку…",
    "step:legacy": "Обрабатываем формат модели…",
    "step:mesh": "Скачиваем геометрию модели…",
    "step:decrypt": "Обрабатываем геометрию…",
    "step:textures": "Загружаем текстуры и материалы…",
    "step:anim": "Проверяем анимационные данные…",
    "step:convert": "Преобразуем модель в формат glTF…",
    "step:preview": "Получаем изображение предпросмотра…",
    "step:done": "Обработка модели завершена.",
    "step:format": "Определён формат исходных данных: " + (parts[0] || "unknown"),
    "step:model": "Модель: " + (parts[0] || "Sketchfab") + (parts[1] ? " · автор: " + parts[1] : ""),
    "step:export": "Подготовлен файл модели: " + (parts[0] || "glTF"),
    "step:anim_count": "Найдено анимационных клипов: " + (parts[0] || "0"),
    "step:textures_warn": "Предупреждение при загрузке текстур: " + parts.join("|"),
    "step:anim_warn": "Предупреждение при обработке анимации: " + parts.join("|"),
    "step:convert_fail": "Один из способов преобразования не сработал; пробуем другой…"
  };
  return messages[step] || (step.startsWith("step:") ? "Этап: " + step.slice(5) : token);
}

app.use(express.json({ limit: "16kb" }));


function sendEvent(res, payload) {
  if (!res.writableEnded) res.write("data: " + JSON.stringify(payload) + "\n\n");
}

function extractSketchfabUid(rawUrl) {
  let parsed;
  try { parsed = new URL(rawUrl); }
  catch { throw new Error("Вставь корректную ссылку на страницу модели."); }

  const hostname = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || !(hostname === "sketchfab.com" || hostname.endsWith(".sketchfab.com")) || parsed.username || parsed.password) {
    throw new Error("Разрешены только HTTPS-ссылки на Sketchfab и его поддомены.");
  }
  const match = parsed.pathname.match(/-([a-f0-9]{32})\/?$/i);
  if (!match) throw new Error("Не удалось найти ID модели в ссылке Sketchfab.");
  return match[1].toLowerCase();
}

async function readModelMetadata(uid) {
  try {
    const response = await fetch("https://api.sketchfab.com/v3/models/" + uid, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) return {};
    const data = await response.json();
    return {
      name: data.name || "",
      author: data.user?.displayName || data.user?.username || "",
      license: data.license?.label || data.license?.slug || ""
    };
  } catch {
    return {};
  }
}

function runImporter(url, outputRoot, onProgress, onDiagnostic) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, ["-u", IMPORT_SCRIPT, url, outputRoot], {
      cwd: IMPORTER_DIR,
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdoutBuffer = "";
    let stderrBuffer = "";
    let result = null;
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdoutBuffer += chunk;
      const lines = stdoutBuffer.split("\n");
      stdoutBuffer = lines.pop() || "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const event = JSON.parse(line);
          if (event.type === "progress") onProgress(event.message || "");
          else if (event.type === "result") result = event;
          else if (event.type === "error") fail(new Error(event.message || "Ошибка Python-импортёра."));
        } catch (error) {
          if (error instanceof SyntaxError) onDiagnostic("Импортёр: " + line.slice(0, 500));
          else fail(error);
        }
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderrBuffer += chunk;
      const lines = stderrBuffer.split("\n");
      stderrBuffer = lines.pop() || "";
      for (const line of lines) if (line.trim()) onDiagnostic(line.slice(0, 700));
    });

    child.on("error", (error) => fail(new Error("Не удалось запустить Python (" + PYTHON + "): " + error.message)));
    child.on("close", (code, signal) => {
      if (settled) return;
      if (stderrBuffer.trim()) onDiagnostic(stderrBuffer.slice(0, 700));
      if (stdoutBuffer.trim()) {
        try {
          const event = JSON.parse(stdoutBuffer);
          if (event.type === "result") result = event;
          else if (event.type === "error") return fail(new Error(event.message || "Ошибка Python-импортёра."));
          else if (event.type === "progress") onProgress(event.message || "");
        } catch {
          onDiagnostic("Импортёр завершил вывод без JSON: " + stdoutBuffer.slice(0, 500));
        }
      }
      if (code !== 0) return fail(new Error("Загрузчик завершился с кодом " + code + (signal ? " (" + signal + ")" : "") + "."));
      if (!result) return fail(new Error("Загрузчик завершился без результата импорта."));
      settled = true;
      resolve(result);
    });
  });
}

app.get("/health", (_req, res) => res.json({ ok: true, service: "model-lab" }));

app.get("/api/models/:id/download", async (req, res) => {
  const id = String(req.params.id || "");
  let modelDir = null;
  let downloadName = "3d-model.zip";

  try {
    if (id === "ostankino") {
      modelDir = path.join(PUBLIC_DIR, "models", "ostankino");
      downloadName = "ostankino-tower.zip";
    } else if (id === "cesium-man") {
      modelDir = path.join(PUBLIC_DIR, "models", "cesium-man.glb");
      downloadName = "cesium-man.zip";
    } else if (/^import-(?:(?:[a-f0-9]{32}|generic)-[a-f0-9]{8}|upload-[a-f0-9]{16})$/.test(id)) {
      const entries = await fs.readdir(IMPORT_DIR, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(IMPORT_DIR, entry.name);
        try {
          const metadata = JSON.parse(await fs.readFile(path.join(dir, "model.json"), "utf8"));
          if (metadata.id === id) {
            modelDir = dir;
            downloadName = (String(metadata.name || "3d-model").replace(/[^a-z0-9а-яё_-]+/gi, "-").replace(/^-|-$/g, "").slice(0, 70) || "3d-model") + ".zip";
            break;
          }
        } catch { /* Ignore incomplete imports. */ }
      }
    }

    if (!modelDir) return res.status(404).json({ error: "Модель не найдена." });
    await fs.access(modelDir);

    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "model-lab-download-"));
    const archivePath = path.join(tempDir, "model.zip");
    const zipScript = [
      "import pathlib, sys, zipfile",
      "root = pathlib.Path(sys.argv[1]).resolve()",
      "target = pathlib.Path(sys.argv[2])",
      "with zipfile.ZipFile(target, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as archive:",
      "  files = [root] if root.is_file() else sorted(p for p in root.rglob('*') if p.is_file())",
      "  for item in files:",
      "    archive.write(item, item.name if root.is_file() else item.relative_to(root).as_posix())"
    ].join("\n");

    const child = spawn(PYTHON, ["-c", zipScript, modelDir, archivePath], {
      env: { ...process.env, PYTHONUNBUFFERED: "1" },
      stdio: ["ignore", "ignore", "pipe"]
    });
    let diagnostic = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => { diagnostic = (diagnostic + chunk).slice(-2000); });
    child.on("error", async (error) => {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      if (!res.headersSent) res.status(500).json({ error: "Не удалось запустить архиватор: " + error.message });
    });
    child.on("close", async (code) => {
      if (code !== 0) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        if (!res.headersSent) res.status(500).json({ error: "Не удалось создать ZIP-архив. " + diagnostic });
        return;
      }
      try {
        await fs.access(archivePath);
        res.download(archivePath, downloadName, async () => {
          await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        });
      } catch (error) {
        await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
        if (!res.headersSent) res.status(500).json({ error: "Ошибка подготовки скачивания: " + error.message });
      }
    });
  } catch (error) {
    if (!res.headersSent) res.status(500).json({ error: error.message || "Ошибка подготовки архива." });
  }
});

app.get("/api/models", async (_req, res) => {
  try {
    const entries = await fs.readdir(IMPORT_DIR, { withFileTypes: true });
    const models = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const metadata = JSON.parse(await fs.readFile(path.join(IMPORT_DIR, entry.name, "model.json"), "utf8"));
        models.push(metadata);
      } catch { /* Ignore incomplete imports. */ }
    }
    res.json(models);
  } catch {
    res.json([]);
  }
});


const MODEL_EXTENSIONS = new Set([".glb", ".gltf", ".zip"]);
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;
// Hard cap for expanded ZIP contents (1 GiB) to prevent ZIP bombs.
const MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024;
const MAX_PAGE_BYTES = 8 * 1024 * 1024;

function isPrivateAddress(address) {
  const value = String(address || "").toLowerCase();
  if (value.includes(":")) {
    return value === "::1" || value === "::" || value.startsWith("fc") || value.startsWith("fd") ||
      /^fe[89ab]/.test(value) || value.startsWith("::ffff:127.") || value.startsWith("::ffff:10.") ||
      value.startsWith("::ffff:192.168.") || value.startsWith("::ffff:169.254.");
  }
  const parts = value.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

async function validatePublicUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error("Некорректная ссылка на источник модели."); }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname || url.port && url.port !== "443") {
    throw new Error("Разрешены только общедоступные HTTPS-ссылки без авторизации.");
  }
  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) {
    throw new Error("Локальные и IP-адреса не поддерживаются.");
  }
  const { lookup } = await import("node:dns/promises");
  const addresses = await lookup(host, { all: true, verbatim: true }).catch(() => []);
  if (!addresses.length || addresses.some((item) => isPrivateAddress(item.address))) {
    throw new Error("Источник не разрешается в общедоступный IP-адрес.");
  }
  return url;
}

async function fetchPublicResource(rawUrl, maxBytes) {
  let current = rawUrl;
  for (let redirects = 0; redirects <= 4; redirects += 1) {
    const url = await validatePublicUrl(current);
    const response = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(30000),
      headers: { "User-Agent": "MySubscribers-ModelLab/1.0", "Accept": "text/html,application/octet-stream,*/*" }
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location) throw new Error("Источник вернул редирект без адреса.");
      current = new URL(location, url).toString();
      continue;
    }
    if (!response.ok) throw new Error("Источник вернул HTTP " + response.status + ".");
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > maxBytes) throw new Error("Файл превышает экспериментальный лимит " + Math.round(maxBytes / 1024 / 1024) + " МБ.");
    const chunks = [];
    let received = 0;
    if (!response.body) throw new Error("Источник не вернул содержимое файла.");
    for await (const chunk of response.body) {
      received += chunk.length;
      if (received > maxBytes) {
        await response.body.cancel().catch(() => {});
        throw new Error("Загруженный файл превышает допустимый размер.");
      }
      chunks.push(Buffer.from(chunk));
    }
    const data = Buffer.concat(chunks, received);
    return { data, url: response.url || current, contentType: response.headers.get("content-type") || "", contentDisposition: response.headers.get("content-disposition") || "" };
  }
  throw new Error("Слишком много перенаправлений источника.");
}

function htmlText(value) {
  return String(value || "").replace(/&amp;/gi, "&").replace(/&#x2f;/gi, "/").replace(/\\\//g, "/");
}

function pageTitle(html, fallback) {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) ||
    html.match(/property=["']og:title["'][^>]*content=["']([^"']+)/i);
  return htmlText(match?.[1] || fallback).replace(/<[^>]+>/g, "").trim().slice(0, 140) || fallback;
}

function decodePageValue(value) {
  return String(value || "")
    .replace(/&amp;/gi, "&")
    .replace(/&#x2f;/gi, "/")
    .replace(/&#x3a;/gi, ":")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\\u0026/gi, "&")
    .replace(/\\u003d/gi, "=")
    .replace(/\\u002f/gi, "/")
    .replace(/\\\//g, "/");
}

function findModelLinks(html, pageUrl) {
  const source = decodePageValue(html);
  const found = new Set();
  const add = (raw) => {
    if (!raw) return;
    const cleaned = decodePageValue(String(raw).trim()).replace(/^["']|["']$/g, "");
    try {
      const url = new URL(cleaned, pageUrl);
      if (url.protocol === "https:" && MODEL_EXTENSIONS.has(path.extname(url.pathname).toLowerCase())) {
        found.add(url.toString());
      }
    } catch { /* Ignore non-URL page data. */ }
  };

  // Standard HTML attributes, including lazy-loaded and provider-specific data attributes.
  const attributes = /(?:href|src|content|data-[\w:-]+)\s*=\s*(["'])(.*?)\1/gi;
  let match;
  while ((match = attributes.exec(source))) add(match[2]);

  // URLs embedded in JSON, hydration state, script strings, or escaped page data.
  const urlPatterns = [
    /https?:\/\/[^"'\s<>\\]+/gi,
    /["'](?:url|src|uri|download|downloadUrl|download_url|file|fileUrl|file_url|asset|assetUrl|asset_url|model|modelUrl|model_url)["']\s*:\s*["']([^"']+)["']/gi
  ];
  for (const pattern of urlPatterns) {
    while ((match = pattern.exec(source))) add(match[1] || match[0]);
  }
  return [...found].slice(0, 60);
}

function detectLoginGate(html) {
  const source = decodePageValue(html);
  const hasLoginAction = /(?:showLogin\s*\(|login-form|name=["']password["'])/i.test(source);
  const hasDownloadIntent = /(?:download|download-item|download_item)/i.test(source);
  return hasLoginAction && hasDownloadIntent;
}

async function extractZipSafely(buffer, destination) {
  const directory = await import("node:fs/promises");
  const unzipper = (await import("unzipper")).default;
  const parser = unzipper.Parse({ forceStream: true });
  parser.end(buffer);
  let count = 0;
  let total = 0;
  for await (const entry of parser) {
    const relative = String(entry.path || "").replace(/\\/g, "/");
    if (entry.type === "Directory") { entry.autodrain(); continue; }
    if (!relative || relative.startsWith("/") || /^[a-zA-Z]:/.test(relative) ||
        relative.split("/").some((part) => !part || part === "." || part === "..")) {
      entry.autodrain();
      throw new Error("В архиве обнаружен недопустимый путь.");
    }
    count += 1;
    if (count > 2000) { entry.autodrain(); throw new Error("В архиве слишком много файлов."); }
    const chunks = [];
    let size = 0;
    for await (const chunk of entry) {
      size += chunk.length;
      total += chunk.length;
      if (size > MAX_EXTRACTED_BYTES || total > MAX_EXTRACTED_BYTES) throw new Error("Распакованный архив превышает 1 ГБ.");
      chunks.push(chunk);
    }
    const target = path.resolve(destination, relative);
    if (!target.startsWith(path.resolve(destination) + path.sep)) throw new Error("Путь файла выходит за пределы архива.");
    await directory.mkdir(path.dirname(target), { recursive: true });
    await directory.writeFile(target, Buffer.concat(chunks), { flag: "wx" });
  }
}


function extractRenderHubCandidates(html, pageUrl) {
  const source = htmlText(html);
  const candidates = new Set(findModelLinks(source, pageUrl));
  const add = (raw) => {
    if (!raw) return;
    try {
      const url = new URL(String(raw).replace(/\\u0026/g, "&").replace(/\\\//g, "/"), pageUrl);
      // Download buttons may point to a separate CDN host with opaque file names.
      // Only URLs extracted from explicit download metadata/buttons are passed here;
      // fetchPublicResource validates the host, redirects, and public IPs before fetching.
      if (url.protocol === "https:") candidates.add(url.toString());
    } catch { /* Ignore malformed candidates. */ }
  };
  const anchors = source.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || [];
  for (const anchor of anchors) {
    if (!/download|download-item|download_item/i.test(anchor)) continue;
    const href = anchor.match(/(?:href|data-href|data-url|data-download-url|data-file-url|data-download|data-file)=["']([^"']+)["']/i);
    if (href) add(href[1]);
  }
  const tags = source.match(/<(?:button|form)[^>]*>/gi) || [];
  for (const tag of tags) {
    if (!/download|download-item|download_item/i.test(tag)) continue;
    const href = tag.match(/(?:href|action|data-href|data-url|data-download-url|data-file-url)=["']([^"']+)["']/i);
    if (href) add(href[1]);
  }
  const patterns = [
    /["'](?:downloadUrl|download_url|fileUrl|file_url|assetUrl|asset_url)["']\s*:\s*["']([^"']+)["']/gi,
    /(?:href|data-href|data-url|data-download-url)=["']([^"']*(?:download|file)[^"']*)["']/gi
  ];
  for (const pattern of patterns) {
    let match;
    while ((match = pattern.exec(source))) add(match[1]);
  }
  return [...candidates].slice(0, 40);
}

function extractRenderHubDownloadIds(html) {
  const source = decodePageValue(html);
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
    while ((match = pattern.exec(source))) ids.add(match[1].toLowerCase());
  }
  return [...ids].slice(0, 10);
}

function inferAssetExtension(url, contentType, contentDisposition = "") {
  const dispositionName = contentDisposition.match(/filename\*?=(?:UTF-8''|["']?)([^;"']+)/i)?.[1] || "";
  for (const candidate of [path.extname(new URL(url).pathname), path.extname(dispositionName)]) {
    const ext = candidate.toLowerCase();
    if ([".glb", ".gltf", ".zip", ".fbx", ".obj", ".rar", ".7z"].includes(ext)) return ext;
  }
  const type = String(contentType).toLowerCase();
  if (type.includes("model/gltf-binary")) return ".glb";
  if (type.includes("model/gltf+json")) return ".gltf";
  if (type.includes("zip") || type.includes("compressed")) return ".zip";
  return "";
}

async function importPublicAsset(sourceUrl, workDir, log) {
  const parsed = await validatePublicUrl(sourceUrl);
  const ext = path.extname(parsed.pathname).toLowerCase();
  let assetUrl = sourceUrl;
  let title = path.basename(parsed.pathname).replace(/\.[^.]+$/, "") || "3D model";
  let sourceHost = parsed.hostname.replace(/^www\./, "");
  const isRenderHubHost = parsed.hostname === "renderhub.com" || parsed.hostname.endsWith(".renderhub.com");
  const isRenderHubDownload = isRenderHubHost && /^\/dl\/[a-f0-9]{8,64}\/?$/i.test(parsed.pathname);
  if (isRenderHubDownload) {
    log("Обнаружена прямая ссылка RenderHub /dl/ · проверяем выдачу файла…");
    const attempt = await fetchPublicResource(sourceUrl, MAX_DOWNLOAD_BYTES);
    const responseLooksHtml = attempt.contentType.includes("text/html") ||
      /^\s*<(?:!doctype|html|head|body)/i.test(attempt.data.toString("utf8", 0, 300));
    if (responseLooksHtml) {
      throw new Error("RenderHub вернул HTML вместо файла. Сервер Model Lab не использует cookies твоего браузера; если ссылка требует авторизованную сессию, скачай файл в браузере и загрузи его через кнопку импорта файла.");
    }
    const directExt = inferAssetExtension(attempt.url || sourceUrl, attempt.contentType, attempt.contentDisposition);
    if (![".glb", ".gltf", ".zip"].includes(directExt)) {
      throw new Error("RenderHub /dl/ не вернул поддерживаемый GLB, GLTF или ZIP. Content-Type: " + (attempt.contentType || "не указан"));
    }
    assetUrl = attempt.url || sourceUrl;
    await saveAndPrepareAsset(attempt.data, directExt, workDir, title, log);
  } else if (!MODEL_EXTENSIONS.has(ext)) {
    const isRenderHub = parsed.hostname === "renderhub.com" || parsed.hostname.endsWith(".renderhub.com");
    const listingPath = /^\/(?:free-3d-models|3d-models|glb-3d-models|fbx-3d-models|obj-3d-models)(?:\/|$)/i.test(parsed.pathname);
    if (isRenderHub && listingPath) throw new Error("Для RenderHub пришли ссылку на страницу конкретной модели, а не на каталог.");
    log(isRenderHub ? "Источник распознан: RenderHub · ищем открытый файл модели…" : "Открываем общедоступную страницу источника…");
    const page = await fetchPublicResource(sourceUrl, MAX_PAGE_BYTES);
    if (!page.contentType.includes("text/html") && !/^\s*</.test(page.data.toString("utf8", 0, 200))) {
      throw new Error("Это не HTML-страница модели и не прямая ссылка на поддерживаемый файл.");
    }
    const html = page.data.toString("utf8");
    title = pageTitle(html, title);
    const loginGate = isRenderHub && detectLoginGate(html);
    const candidates = isRenderHub
      ? extractRenderHubCandidates(html, page.url || sourceUrl)
      : findModelLinks(html, page.url || sourceUrl);
    if (isRenderHub) {
      // RenderHub product pages may keep the file behind a download action rather
      // than exposing a .glb/.zip URL. If the page embeds a concrete download ID,
      // derive the documented /dl/<id> endpoint and try it like any other public URL.
      // Do not call /my-downloads?add=...: that endpoint may mutate the user's account.
      const downloadIds = extractRenderHubDownloadIds(html);
      for (const id of downloadIds) candidates.unshift(new URL("/dl/" + id, page.url || sourceUrl).toString());
      if (downloadIds.length) log("На странице найдены идентификаторы загрузки RenderHub: " + downloadIds.length + " · проверяем прямые download-ссылки…");
    }
    if (!candidates.length) throw new Error(isRenderHub
      ? (loginGate
        ? "Страница RenderHub открыта, но доступная кнопка загрузки требует входа в аккаунт; публичная ссылка на файл в HTML не найдена. Скачай разрешённую модель вручную и загрузи её файлом."
        : "RenderHub не показал публичную прямую ссылку на файл модели. Возможно, загрузка доступна только после входа или загружается динамически.")
      : "На странице не найдена публичная прямая ссылка на поддерживаемый GLB, GLTF или ZIP. Возможны авторизация, динамическая загрузка или отсутствие открытого файла.");
    let lastError = null;
    let downloaded = null;
    let assetExt = "";
    for (const candidate of candidates) {
      try {
        log("Проверяем общедоступную ссылку: " + new URL(candidate).hostname);
        const attempt = await fetchPublicResource(candidate, MAX_DOWNLOAD_BYTES);
        const responseLooksHtml = attempt.contentType.includes("text/html") ||
          /^\s*<(?:!doctype|html|head|body)/i.test(attempt.data.toString("utf8", 0, 300));
        if (responseLooksHtml) throw new Error("Ссылка ведёт на HTML-страницу (возможно, требуется вход или подтверждение загрузки).");
        const candidateExt = inferAssetExtension(attempt.url || candidate, attempt.contentType, attempt.contentDisposition);
        if (![".glb", ".gltf", ".zip"].includes(candidateExt)) {
          throw new Error("Найден файл формата " + (candidateExt || "неизвестного типа") + "; пока поддерживаются только GLB, GLTF и ZIP с этими форматами.");
        }
        downloaded = attempt;
        assetUrl = attempt.url || candidate;
        assetExt = candidateExt;
        break;
      } catch (error) { lastError = error; }
    }
    if (!downloaded) {
      if (isRenderHub) {
        const idsFound = extractRenderHubDownloadIds(html);
        throw new Error("Страница RenderHub обработана, но файл не удалось получить автоматически. " +
          (idsFound.length
            ? "Найдена ссылка на загрузку /dl/, однако RenderHub вернул не файл — вероятно, требуется активная сессия аккаунта. "
            : "В HTML не найден открытый URL файла или идентификатор загрузки; возможно, кнопка формируется динамически либо требует входа. ") +
          "Сервер Model Lab не получает cookies браузера и не обходит авторизацию. Скачай модель в своём браузере и загрузи ZIP/GLB через форму ниже. Деталь: " +
          (lastError?.message || "ссылка недоступна"));
      }
      throw lastError || new Error("Не удалось загрузить файл модели.");
    }
    await saveAndPrepareAsset(downloaded.data, assetExt, workDir, title, log);
  } else {
    log("Загружаем общедоступный файл модели…");
    const downloaded = await fetchPublicResource(sourceUrl, MAX_DOWNLOAD_BYTES);
    assetUrl = downloaded.url;
    await saveAndPrepareAsset(downloaded.data, ext, workDir, title, log);
  }
  const modelFiles = [];
  async function walk(dir) {
    for (const item of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) await walk(full);
      else if ([".glb", ".gltf"].includes(path.extname(item.name).toLowerCase())) modelFiles.push(full);
    }
  }
  await walk(workDir);
  if (!modelFiles.length) throw new Error("В загруженном архиве не найден файл .glb или .gltf.");
  const modelPath = modelFiles.find((item) => item.toLowerCase().endsWith(".glb")) || modelFiles[0];
  const relative = path.relative(workDir, modelPath).split(path.sep).join("/");
  return { directory: workDir, model_file: relative, name: title, author: "Не указан источником", source_url: sourceUrl, asset_url: assetUrl, source_host: sourceHost };
}

async function saveAndPrepareAsset(data, ext, workDir, title, log) {
  if (ext === ".zip") {
    log("Распаковываем публичный ZIP-архив и проверяем структуру файлов…");
    await extractZipSafely(data, workDir);
  } else {
    const safeName = (path.basename(title).replace(/[^a-z0-9а-яё_-]+/gi, "-").slice(0, 60) || "model") + ext;
    await fs.writeFile(path.join(workDir, safeName), data, { flag: "wx" });
  }
}





// Dedicated Marmoset Viewer page importer. Kept separate from /api/import and uploads.
app.post("/api/import/mview-page", async (req, res) => {
  const sourceUrl = String(req.body?.url || "").trim();
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  let disconnected = false;
  res.on("close", () => { if (!res.writableEnded) disconnected = true; });
  const log = (message, level = "info") => {
    if (!disconnected) sendEvent(res, { type: "log", message, level });
  };
  let workDir = null;
  let finalDir = null;
  try {
    if (!sourceUrl) throw new Error("Вставь ссылку на публичную страницу 3D-модели.");
    const parsed = await validatePublicUrl(sourceUrl);
    const sourceHost = parsed.hostname.replace(/^www\\./, "");
    const isRenderHub = parsed.hostname === "renderhub.com" || parsed.hostname.endsWith(".renderhub.com");
    let pageTitleText = path.basename(parsed.pathname).replace(/[-_]+/g, " ") || "Marmoset preview";
    let candidates = [];

    if (path.extname(parsed.pathname).toLowerCase() === ".mview") {
      candidates = [sourceUrl];
      log("Получена прямая ссылка на Marmoset Viewer .mview-файл.");
    } else {
      log("Открываем публичную страницу и ищем Marmoset Viewer preview…");
      const page = await fetchPublicResource(sourceUrl, MAX_PAGE_BYTES);
      if (!page.contentType.includes("text/html") && !/^\\s*</.test(page.data.toString("utf8", 0, 200))) {
        throw new Error("Ссылка не ведёт на HTML-страницу модели.");
      }
      const html = page.data.toString("utf8");
      const pageUrl = page.url || sourceUrl;
      pageTitleText = pageTitle(html, pageTitleText);
      const decoded = decodePageValue(html);
      const found = new Set();
      const addMview = (raw) => {
        if (!raw) return;
        try {
          const u = new URL(decodePageValue(raw), pageUrl);
          if (u.protocol === "https:" && /\\.mview$/i.test(u.pathname)) found.add(u.toString());
        } catch { /* Ignore malformed page metadata. */ }
      };
      const attrs = /(?:href|src|content|data-[\\w:-]+)\\s*=\\s*(["'])(.*?)\\1/gi;
      let match;
      while ((match = attrs.exec(decoded))) addMview(match[2]);
      const absolute = /https?:\\/\\/[^"'\\s<>\\\\]+\\.mview(?:\\?[^"'\\s<>\\\\]*)?/gi;
      while ((match = absolute.exec(decoded))) addMview(match[0]);
      const jsonFields = /["'](?:url|src|uri|preview|viewer|mview|file)["']\\s*:\\s*["']([^"']+\\.mview(?:\\?[^"']*)?)["']/gi;
      while ((match = jsonFields.exec(decoded))) addMview(match[1]);

      if (isRenderHub && found.size === 0) {
        const segments = parsed.pathname.split("/").filter(Boolean);
        const slug = segments[segments.length - 1];
        if (segments.length >= 2 && slug && /^[a-z0-9-]+$/i.test(slug)) {
          const author = segments[segments.length - 2];
          const derived = new URL("/" + author + "/" + slug + "/" + slug + ".mview", parsed.origin);
          found.add(derived.toString());
        }
      }
      candidates = [...found].slice(0, 12);
      if (!candidates.length) {
        if (isRenderHub && detectLoginGate(html)) throw new Error("Страница показывает загрузку только после входа. Импортёр не обходит авторизацию; нужна публичная ссылка на MVIEW preview.");
        throw new Error("На странице не найден публичный файл Marmoset .mview.");
      }
      log("Найдено потенциальных MVIEW preview: " + candidates.length);
    }

    await fs.mkdir(IMPORT_DIR, { recursive: true });
    workDir = await fs.mkdtemp(path.join(os.tmpdir(), "model-lab-mview-"));
    let downloaded = null;
    let lastError = null;
    for (const candidate of candidates) {
      try {
        log("Проверяем MVIEW preview: " + new URL(candidate).hostname);
        const attempt = await fetchPublicResource(candidate, MAX_DOWNLOAD_BYTES);
        if (attempt.contentType.includes("text/html") || /^\\s*<(?:!doctype|html)/i.test(attempt.data.toString("utf8", 0, 200))) {
          throw new Error("Вместо .mview получена HTML-страница.");
        }
        downloaded = attempt;
        break;
      } catch (error) { lastError = error; }
    }
    if (!downloaded) throw lastError || new Error("Не удалось получить MVIEW preview.");
    if (disconnected) return;
    const mviewPath = path.join(workDir, "preview.mview");
    const glbPath = path.join(workDir, "preview.glb");
    await fs.writeFile(mviewPath, downloaded.data, { flag: "wx" });
    log("MVIEW-файл получен · размер " + (downloaded.data.length / 1024 / 1024).toFixed(2) + " МБ", "success");
    log("Извлекаем геометрию и преобразуем её в GLB…");
    await new Promise((resolve, reject) => {
      const child = spawn(PYTHON, [path.join(IMPORTER_DIR, "mview_to_glb.py"), mviewPath, glbPath], {
        cwd: IMPORTER_DIR,
        env: { ...process.env, PYTHONUNBUFFERED: "1" },
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", chunk => { stdout = (stdout + chunk).slice(-4000); });
      child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
      child.on("error", reject);
      child.on("close", code => {
        if (code !== 0) return reject(new Error(stderr.trim() || "Не удалось преобразовать MVIEW в GLB."));
        try {
          const stats = JSON.parse(stdout.trim().split("\\n").pop());
          log("Геометрия извлечена · мешей: " + stats.meshes + " · вершин: " + stats.vertices, "success");
          resolve();
        } catch { reject(new Error("Конвертер завершился без подтверждения результата. " + stderr)); }
      });
    });
    await fs.access(glbPath);
    if (disconnected) return;

    const folder = "generic-" + crypto.randomBytes(4).toString("hex");
    finalDir = path.join(IMPORT_DIR, folder);
    await fs.mkdir(finalDir, { recursive: false });
    await fs.copyFile(glbPath, path.join(finalDir, "preview.glb"));
    const safeTitle = pageTitleText.replace(/\\s*[|·].*$/, "").trim().slice(0, 120) || "Marmoset preview";
    const model = {
      id: "import-" + folder,
      name: safeTitle,
      subtitle: "Получено из Marmoset Viewer",
      url: "/models/imported/" + folder + "/preview.glb",
      author: "Не указан источником",
      license: "Не указана · проверь условия использования исходной модели",
      credit: "Геометрия извлечена из публичного Marmoset Viewer preview. Автор и лицензия требуют проверки на странице источника.",
      source: sourceUrl,
      normalize: true
    };
    await fs.writeFile(path.join(finalDir, "model.json"), JSON.stringify(model, null, 2));
    log("Модель добавлена в Model Lab.", "success");
    sendEvent(res, { type: "done", model });
    res.end();
  } catch (error) {
    if (finalDir) await fs.rm(finalDir, { recursive: true, force: true }).catch(() => {});
    sendEvent(res, { type: "error", message: error.message || "Ошибка MVIEW-импорта." });
    res.end();
  } finally {
    if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
});

app.post("/api/import", async (req, res) => {
  const sourceUrl = String(req.body?.url || "").trim();
  let sketchfabUid = null;
  try { sketchfabUid = extractSketchfabUid(sourceUrl); } catch { /* Other public sources use the generic resolver. */ }

  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();

  let disconnected = false;
  res.on("close", () => { if (!res.writableEnded) disconnected = true; });
  const log = (message, level = "info") => {
    if (!disconnected) sendEvent(res, { type: "log", message, level });
  };
  let workDir = null;
  let finalDir = null;
  try {
    if (!sourceUrl) throw new Error("Вставь ссылку на публичную страницу или файл модели.");
    await fs.mkdir(IMPORT_DIR, { recursive: true });
    workDir = await fs.mkdtemp(path.join(os.tmpdir(), "model-lab-import-"));
    let imported;
    let metadata = {};
    let folder;
    if (sketchfabUid) {
      log("Определён источник: Sketchfab · сохраняем существующий загрузчик.");
      log("Проверяем публичные сведения модели…");
      metadata = await readModelMetadata(sketchfabUid);
      const outputRoot = path.join(workDir, "output");
      await fs.mkdir(outputRoot, { recursive: true });
      imported = await runImporter(
        sourceUrl, outputRoot,
        (message) => log(describeProgress(message)),
        (message) => log(message, "system")
      );
      folder = sketchfabUid + "-" + crypto.randomBytes(4).toString("hex");
    } else {
      log("Определён универсальный режим импорта · без API и учётной записи.");
      imported = await importPublicAsset(sourceUrl, workDir, (message) => log(message));
      folder = "generic-" + crypto.randomBytes(4).toString("hex");
      metadata = { name: imported.name, author: imported.author, license: "" };
      log("Источник: " + imported.source_host, "success");
    }

    if (disconnected) return;
    const sourceDir = path.resolve(imported.directory);
    const modelRelative = path.posix.normalize(String(imported.model_file || "").replace(/\\/g, "/"));
    if (!modelRelative || modelRelative.startsWith("../") || path.isAbsolute(modelRelative)) {
      throw new Error("Загрузчик вернул недопустимый путь к файлу модели.");
    }
    const sourceModel = path.resolve(sourceDir, modelRelative);
    if (!sourceModel.startsWith(sourceDir + path.sep)) throw new Error("Путь к модели выходит за пределы каталога импорта.");
    await fs.access(sourceModel);

    finalDir = path.join(IMPORT_DIR, folder);
    await fs.cp(sourceDir, finalDir, { recursive: true, errorOnExist: true, force: false });
    const modelName = metadata.name || imported.name || path.parse(modelRelative).name;
    const author = metadata.author || imported.author || "Неизвестный автор";
    const license = metadata.license || "Не указана источником · проверь условия использования";
    const isSketchfab = Boolean(sketchfabUid);
    const sourceLabel = isSketchfab ? "Sketchfab" : (imported.source_host || "внешнего источника");
    const model = {
      id: "import-" + folder,
      name: modelName,
      subtitle: "Импортировано из " + sourceLabel,
      url: "/models/imported/" + folder + "/" + modelRelative.split("/").map(encodeURIComponent).join("/"),
      author,
      license,
      credit: "Источник: " + sourceLabel + ". Автор: " + author + ". Лицензия: " + license + ".",
      source: sourceUrl,
      normalize: true
    };
    await fs.writeFile(path.join(finalDir, "model.json"), JSON.stringify(model, null, 2));
    log("Файл модели подготовлен: " + modelRelative, "success");
    log("Модель сохранена в public/models/imported/" + folder, "success");
    sendEvent(res, { type: "done", model });
    res.end();
  } catch (error) {
    if (finalDir) await fs.rm(finalDir, { recursive: true, force: true }).catch(() => {});
    sendEvent(res, { type: "error", message: error.message || "Неизвестная ошибка импорта." });
    res.end();
  } finally {
    if (workDir) await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
});


async function processUploadedModel(data, originalName) {
  const ext = path.extname(originalName).toLowerCase();
  if (![".glb", ".gltf", ".zip"].includes(ext)) throw new Error("Поддерживаются только файлы GLB, GLTF и ZIP.");
  if (!Buffer.isBuffer(data) || data.length === 0) throw new Error("Файл пуст или не был передан.");
  if (data.length > MAX_DOWNLOAD_BYTES) throw new Error("Файл превышает лимит 500 МБ.");
  const title = path.basename(originalName, ext).replace(/[^a-z0-9а-яё _-]+/gi, "").trim().slice(0, 100) || "3D model";
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "model-lab-upload-"));
  let finalDir = null;
  try {
    if (ext === ".zip") {
      if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) throw new Error("Файл с расширением ZIP не похож на ZIP-архив.");
      await extractZipSafely(data, workDir);
    } else if (ext === ".glb") {
      if (data.length < 12 || data.toString("ascii", 0, 4) !== "glTF") throw new Error("Файл не содержит корректную сигнатуру GLB.");
      await fs.writeFile(path.join(workDir, "model.glb"), data, { flag: "wx" });
    } else {
      let document;
      try { document = JSON.parse(data.toString("utf8")); }
      catch { throw new Error("Файл GLTF содержит некорректный JSON."); }
      if (document.asset?.version !== "2.0" && !String(document.asset?.version || "").startsWith("1.")) throw new Error("Не удалось распознать структуру glTF.");
      await fs.writeFile(path.join(workDir, "model.gltf"), data, { flag: "wx" });
    }
    const modelFiles = [];
    async function walk(dir) {
      for (const item of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name);
        if (item.isDirectory()) await walk(full);
        else if ([".glb", ".gltf"].includes(path.extname(item.name).toLowerCase())) modelFiles.push(full);
      }
    }
    await walk(workDir);
    if (!modelFiles.length) throw new Error("В ZIP-архиве не найден файл GLB или GLTF.");
    const modelPath = modelFiles.find((file) => file.toLowerCase().endsWith(".glb")) || modelFiles[0];
    const relative = path.relative(workDir, modelPath).split(path.sep).join("/");
    const folder = "upload-" + crypto.randomBytes(8).toString("hex");
    finalDir = path.join(IMPORT_DIR, folder);
    await fs.mkdir(IMPORT_DIR, { recursive: true });
    await fs.cp(workDir, finalDir, { recursive: true, errorOnExist: true, force: false });
    const model = {
      id: "import-" + folder,
      name: title,
      subtitle: "Импортировано с устройства",
      url: "/models/imported/" + folder + "/" + relative.split("/").map(encodeURIComponent).join("/"),
      author: "Пользовательская загрузка",
      license: "Не указана · проверь условия использования",
      credit: "Файл загружен вручную. Укажи автора и проверь лицензию перед использованием.",
      source: "",
      normalize: true
    };
    await fs.writeFile(path.join(finalDir, "model.json"), JSON.stringify(model, null, 2));
    return model;
  } catch (error) {
    if (finalDir) await fs.rm(finalDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

const uploadSessions = new Map();
const CHUNK_LIMIT = 512 * 1024;
app.post("/api/import/upload/chunk", express.raw({ type: "application/octet-stream", limit: "600kb" }), async (req, res) => {
  let directory;
  try {
    const session = String(req.headers["x-upload-id"] || "");
    const index = Number(req.headers["x-chunk-index"]);
    const fileName = decodeURIComponent(String(req.headers["x-file-name"] || "model").slice(0, 240));
    if (!/^[a-f0-9-]{36}$/i.test(session) || !Number.isSafeInteger(index) || index < 0) return res.status(400).json({ error: "Некорректные параметры части файла." });
    if (!Buffer.isBuffer(req.body) || req.body.length === 0 || req.body.length > CHUNK_LIMIT) return res.status(400).json({ error: "Пустая или слишком большая часть файла." });
    const ext = path.extname(fileName).toLowerCase();
    if (![".glb", ".gltf", ".zip"].includes(ext)) return res.status(400).json({ error: "Поддерживаются только GLB, GLTF и ZIP." });
    directory = path.join(os.tmpdir(), "model-lab-chunks-" + session);
    await fs.mkdir(directory, { recursive: true });
    const existing = uploadSessions.get(session);
    if (existing && existing.fileName !== fileName) return res.status(409).json({ error: "Имя файла не совпадает между частями." });
    uploadSessions.set(session, { fileName, directory, touchedAt: Date.now() });
    await fs.writeFile(path.join(directory, String(index).padStart(8, "0") + ".part"), req.body, { flag: "wx" });
    res.json({ ok: true, index });
  } catch (error) {
    res.status(400).json({ error: error.message || "Не удалось принять часть файла." });
  }
});

async function processUploadedModelFile(filePath, originalName) {
  const ext = path.extname(originalName).toLowerCase();
  if (![".glb", ".gltf", ".zip"].includes(ext)) throw new Error("Поддерживаются только GLB, GLTF и ZIP.");
  const stat = await fs.stat(filePath);
  if (!stat.size) throw new Error("Файл пуст или не был передан.");
  if (stat.size > MAX_DOWNLOAD_BYTES) throw new Error("Файл превышает лимит 750 МБ.");
  if (ext !== ".zip") {
    const data = await fs.readFile(filePath);
    return processUploadedModel(data, originalName);
  }

  const title = path.basename(originalName, ext).replace(/[^a-z0-9а-яё _-]+/gi, "").trim().slice(0, 100) || "3D model";
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "model-lab-stream-upload-"));
  let finalDir = null;
  try {
    if (stat.size < 4) throw new Error("ZIP-архив слишком мал.");
    const unzipper = (await import("unzipper")).default;
    const archive = await unzipper.Open.file(filePath);
    if (archive.files.length > 2000) throw new Error("В архиве слишком много файлов.");
    let totalExtracted = 0;

    for (const entry of archive.files) {
      if (entry.type === "Directory") continue;
      const relative = String(entry.path || "").replace(/\\\\/g, "/");
      if (!relative || relative.startsWith("/") || /^[a-zA-Z]:/.test(relative) ||
          relative.split("/").some((part) => !part || part === "." || part === "..")) {
        throw new Error("В архиве обнаружен недопустимый путь.");
      }
      const target = path.resolve(workDir, relative);
      if (!target.startsWith(path.resolve(workDir) + path.sep)) throw new Error("Путь файла выходит за пределы архива.");
      await fs.mkdir(path.dirname(target), { recursive: true });
      const output = await fs.open(target, "wx");
      try {
        for await (const chunk of entry.stream()) {
          totalExtracted += chunk.length;
          if (totalExtracted > MAX_EXTRACTED_BYTES) throw new Error("Распакованный архив превышает 1 ГБ.");
          await output.write(chunk);
        }
      } finally {
        await output.close();
      }
    }

    const modelFiles = [];
    async function walk(dir) {
      for (const item of await fs.readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, item.name);
        if (item.isDirectory()) await walk(full);
        else if ([".glb", ".gltf"].includes(path.extname(item.name).toLowerCase())) modelFiles.push(full);
      }
    }
    await walk(workDir);
    if (!modelFiles.length) throw new Error("В ZIP-архиве не найден файл GLB или GLTF.");
    const modelPath = modelFiles.find((file) => file.toLowerCase().endsWith(".glb")) || modelFiles[0];
    const relative = path.relative(workDir, modelPath).split(path.sep).join("/");
    const folder = "upload-" + crypto.randomBytes(8).toString("hex");
    finalDir = path.join(IMPORT_DIR, folder);
    await fs.mkdir(IMPORT_DIR, { recursive: true });
    await fs.cp(workDir, finalDir, { recursive: true, errorOnExist: true, force: false });
    const model = {
      id: "import-" + folder,
      name: title,
      subtitle: "Импортировано через браузерный мост",
      url: "/models/imported/" + folder + "/" + relative.split("/").map(encodeURIComponent).join("/"),
      author: "Проверь страницу автора",
      license: "Не указана · проверь условия использования",
      credit: "Файл получен через авторизованный браузерный сеанс. Проверь автора и лицензию перед использованием.",
      source: "",
      normalize: true
    };
    await fs.writeFile(path.join(finalDir, "model.json"), JSON.stringify(model, null, 2));
    return model;
  } catch (error) {
    if (finalDir) await fs.rm(finalDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

app.post("/api/import/upload/complete", async (req, res) => {
  const session = String(req.body?.sessionId || "");
  const totalChunks = Number(req.body?.totalChunks);
  const entry = uploadSessions.get(session);
  if (!/^[a-f0-9-]{36}$/i.test(session) || !entry || !Number.isSafeInteger(totalChunks) || totalChunks < 1 || totalChunks > 1600) {
    return res.status(400).json({ error: "Сессия загрузки не найдена или параметры неверны." });
  }
  const archivePath = path.join(entry.directory, "assembled-upload" + path.extname(entry.fileName).toLowerCase());
  try {
    const output = await fs.open(archivePath, "wx");
    let total = 0;
    try {
      for (let i = 0; i < totalChunks; i++) {
        const part = await fs.readFile(path.join(entry.directory, String(i).padStart(8, "0") + ".part"));
        total += part.length;
        if (total > MAX_DOWNLOAD_BYTES) throw new Error("Файл превышает лимит 750 МБ.");
        await output.write(part);
      }
    } finally {
      await output.close();
    }
    const model = await processUploadedModelFile(archivePath, entry.fileName);
    res.json({ ok: true, model });
  } catch (error) {
    res.status(400).json({ error: error.message || "Не удалось собрать загруженный файл." });
  } finally {
    uploadSessions.delete(session);
    await fs.rm(entry.directory, { recursive: true, force: true }).catch(() => {});
  }
});

app.use("/models", express.static(path.join(PUBLIC_DIR, "models")));
app.use(express.static(DIST_DIR));
app.get("*", async (_req, res, next) => {
  try { await fs.access(path.join(DIST_DIR, "index.html")); res.sendFile(path.join(DIST_DIR, "index.html")); }
  catch { next(); }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("[Model Lab] API listening on port " + PORT);
  console.log("[Model Lab] Multi-source public model importer enabled; Sketchfab Python: " + PYTHON);
});
