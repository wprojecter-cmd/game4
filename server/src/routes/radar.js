import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const LIVEFEED_URL = "https://data-feed.flightradar24.com/fr24.feed.api.v1.Feed/LiveFeed";
const REQUEST_HEX = "00000000410a140dec515f421533335f421d48e116422500001742121d0a0b000102030405060708090a120c000102030405060708090a0b1803300138ac0240c07048005200";
const MAX_RESPONSE_BYTES = 1024 * 1024;

router.post("/livefeed-probe", requireAuth, async (_req, res) => {
  const bearer = process.env.FR24_LIVEFEED_BEARER || "fictional_token";
  if (bearer !== "fictional_token") return res.status(400).json({ message: "Для этой лаборатории разрешён только фиктивный FR24_LIVEFEED_BEARER=fictional_token." });
  const deviceId = process.env.FR24_DEVICE_ID || "web-00000000-0000-4000-8000-000000000000";
  const platform = process.env.FR24_PLATFORM || "web-radar-lab";
  const requestBytes = Buffer.from(REQUEST_HEX, "hex");
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);

  try {
    const upstream = await fetch(LIVEFEED_URL, {
      method: "POST",
      headers: {
        "authorization": `Bearer ${bearer}`,
        "content-type": "application/grpc-web+proto",
        "accept": "application/grpc-web+proto",
        "origin": "https://www.flightradar24.com",
        "x-grpc-web": "1",
        "x-user-agent": "grpc-web-javascript/0.1",
        "fr24-device-id": deviceId,
        "fr24-platform": platform
      },
      body: requestBytes,
      signal: controller.signal
    });

    const chunks = [];
    let total = 0;
    for await (const chunk of upstream.body) {
      total += chunk.length;
      if (total > MAX_RESPONSE_BYTES) {
        controller.abort();
        return res.status(502).json({ message: "Ответ FR24 превышает лимит 1 MiB; чтение остановлено." });
      }
      chunks.push(chunk);
    }
    const responseBytes = Buffer.concat(chunks);
    const responseHeaders = {};
    for (const name of ["content-type", "grpc-status", "grpc-message", "server", "date", "content-encoding"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders[name] = value;
    }

    res.json({
      ok: true,
      endpoint: LIVEFEED_URL,
      method: "POST",
      request: {
        contentType: "application/grpc-web+proto",
        byteLength: requestBytes.length,
        hex: REQUEST_HEX,
        authorization: "Bearer fictional_token (or configured placeholder; never returned)"
      },
      response: {
        httpStatus: upstream.status,
        httpStatusText: upstream.statusText,
        headers: responseHeaders,
        contentType: upstream.headers.get("content-type") || "",
        byteLength: responseBytes.length,
        hex: responseBytes.toString("hex"),
        base64: responseBytes.toString("base64"),
        utf8Preview: responseBytes.toString("utf8").replace(/[^\x20-\x7E\r\n\t]/g, ".").slice(0, 4000)
      },
      elapsedMs: Date.now() - startedAt,
      note: "A real HTTP request was sent with placeholder credentials. Any authorization failure is the genuine upstream response."
    });
  } catch (error) {
    const aborted = error?.name === "AbortError";
    res.status(aborted ? 504 : 502).json({
      message: aborted ? "Истекло время ожидания ответа FR24 (12 секунд)." : "Не удалось выполнить запрос к FR24.",
      detail: String(error?.cause?.message || error?.message || error).slice(0, 500),
      elapsedMs: Date.now() - startedAt
    });
  } finally {
    clearTimeout(timeout);
  }
});

export default router;
