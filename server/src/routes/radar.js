import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";

const router = Router();
const LIVEFEED_URL = "https://data-feed.flightradar24.com/fr24.feed.api.v1.Feed/LiveFeed";
const REQUEST_HEX = "00000000410a140dec515f421533335f421d48e116422500001742121d0a0b000102030405060708090a120c000102030405060708090a0b1803300138ac0240c07048005200";
const MAX_RESPONSE_BYTES = 1024 * 1024;
const TIMEOUT_MS = 12_000;

// Deliberately fixed demo credentials. Do not configure real account/session tokens here.
// Optional Render environment configuration. Values are never returned to the client or logs.
// Keep the bearer value fictional unless you are explicitly testing with an authorized test credential.
const DEMO_BEARER = process.env.FR24_LIVEFEED_BEARER?.trim() || "fictional_token";
const DEMO_DEVICE_ID = process.env.FR24_DEVICE_ID?.trim() || "web-00000000-0000-4000-8000-000000000000";
const DEMO_PLATFORM = process.env.FR24_PLATFORM?.trim() || "web-radar-lab";

function readVarint(buffer, state) {
  let value = 0n;
  let shift = 0n;
  for (let count = 0; count < 10; count += 1) {
    if (state.offset >= buffer.length) throw new Error("Оборванный Protobuf varint.");
    const byte = buffer[state.offset++];
    value |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return value;
    shift += 7n;
  }
  throw new Error("Protobuf varint длиннее 10 байт.");
}

function inspectProtobuf(buffer) {
  const state = { offset: 0 };
  const fields = [];
  while (state.offset < buffer.length) {
    const tag = readVarint(buffer, state);
    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (fieldNumber < 1) throw new Error("Недопустимый номер Protobuf-поля 0.");

    if (wireType === 0) {
      const value = readVarint(buffer, state);
      fields.push({ fieldNumber, wireType, value: value.toString() });
    } else if (wireType === 1 || wireType === 5) {
      const size = wireType === 1 ? 8 : 4;
      if (state.offset + size > buffer.length) throw new Error("Protobuf fixed-width поле выходит за границы сообщения.");
      fields.push({ fieldNumber, wireType, byteLength: size });
      state.offset += size;
    } else if (wireType === 2) {
      const lengthValue = readVarint(buffer, state);
      if (lengthValue > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Слишком большая длина Protobuf-поля.");
      const byteLength = Number(lengthValue);
      if (state.offset + byteLength > buffer.length) throw new Error("Protobuf length-delimited поле выходит за границы сообщения.");
      fields.push({ fieldNumber, wireType, byteLength });
      state.offset += byteLength;
    } else {
      throw new Error(`Неподдерживаемый/недопустимый Protobuf wire type: ${wireType}.`);
    }
  }
  return fields;
}

function validateGrpcWebProtobuf(hex) {
  if (typeof hex !== "string" || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    throw new Error("REQUEST_HEX должен быть непустой HEX-строкой чётной длины.");
  }

  const frame = Buffer.from(hex, "hex");
  if (frame.length < 5) throw new Error("gRPC-Web frame короче 5-байтового заголовка.");

  const flags = frame[0];
  if (flags !== 0) throw new Error(`Ожидался обычный gRPC-Web data frame (flags=0), получено ${flags}.`);

  const declaredLength = frame.readUInt32BE(1);
  const payload = frame.subarray(5);
  if (declaredLength !== payload.length) {
    throw new Error(`Длина gRPC-Web frame не совпадает: в заголовке ${declaredLength}, фактически ${payload.length}.`);
  }

  const fields = inspectProtobuf(payload);
  // Field 2 in this sample is itself a length-delimited Protobuf message.
  const field2 = fields.filter((field) => field.fieldNumber === 2 && field.wireType === 2);
  if (field2.length !== 1) throw new Error("Ожидалось ровно одно вложенное Protobuf-поле №2.");
  const state = { offset: 0 };
  const nested = [];
  while (state.offset < payload.length) {
    const tag = readVarint(payload, state);
    const fieldNumber = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (wireType === 2) {
      const length = Number(readVarint(payload, state));
      if (state.offset + length > payload.length) throw new Error("Вложенное поле выходит за границы.");
      const bytes = payload.subarray(state.offset, state.offset + length);
      if (fieldNumber === 2) nested.push(...inspectProtobuf(bytes));
      state.offset += length;
    } else if (wireType === 0) {
      readVarint(payload, state);
    } else if (wireType === 1) {
      state.offset += 8;
    } else if (wireType === 5) {
      state.offset += 4;
    } else {
      throw new Error(`Недопустимый wire type ${wireType}.`);
    }
  }

  return {
    valid: true,
    frameBytes: frame.length,
    frameFlags: flags,
    declaredPayloadBytes: declaredLength,
    actualPayloadBytes: payload.length,
    protobufWireFormat: "valid",
    topLevelFields: fields,
    nestedField2Fields: nested,
    schemaVerified: false,
    note: "Проверена целостность gRPC-Web frame и синтаксис Protobuf wire format. Семантика полей и соответствие закрытой схеме LiveFeed этим тестом не подтверждаются."
  };
}

router.post("/livefeed-probe", requireAuth, async (_req, res) => {
  // Safety gate: this lab only sends requests with the exact fictional placeholder.
  // Any non-demo bearer value configured in Render is rejected before network I/O.
  if (DEMO_BEARER !== "fictional_token") {
    return res.status(403).json({
      ok: false,
      stage: "credential-safety-check",
      message: "Запрос заблокирован: разрешён только Bearer fictional_token. Значение из FR24_LIVEFEED_BEARER не отправлено.",
      bearerRejected: true
    });
  }

  const startedAt = Date.now();
  let requestBytes;
  let validation;

  try {
    validation = validateGrpcWebProtobuf(REQUEST_HEX);
    requestBytes = Buffer.from(REQUEST_HEX, "hex");
  } catch (error) {
    return res.status(500).json({
      ok: false,
      stage: "local-payload-validation",
      message: "Локальная проверка Protobuf/gRPC-Web не пройдена.",
      detail: String(error?.message || error)
    });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const upstream = await fetch(LIVEFEED_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${DEMO_BEARER}`,
        "content-type": "application/grpc-web+proto",
        accept: "application/grpc-web+proto",
        origin: "https://www.flightradar24.com",
        "x-grpc-web": "1",
        "x-user-agent": "grpc-web-javascript/0.1",
        "fr24-device-id": DEMO_DEVICE_ID,
        "fr24-platform": DEMO_PLATFORM
      },
      body: requestBytes,
      signal: controller.signal
    });

    const chunks = [];
    let total = 0;
    if (upstream.body) {
      for await (const chunk of upstream.body) {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES) {
          controller.abort();
          return res.status(502).json({
            ok: false,
            stage: "upstream-response",
            message: "Ответ FR24 превышает лимит 1 MiB; чтение остановлено.",
            payloadValidation: validation
          });
        }
        chunks.push(Buffer.from(chunk));
      }
    }

    const responseBytes = Buffer.concat(chunks);
    const responseHeaders = {};
    for (const name of ["content-type", "grpc-status", "grpc-message", "server", "date", "content-encoding", "content-length"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders[name] = value;
    }

    res.set("Cache-Control", "no-store");
    return res.json({
      ok: true,
      upstreamOk: upstream.ok,
      endpoint: LIVEFEED_URL,
      method: "POST",
      request: {
        contentType: "application/grpc-web+proto",
        byteLength: requestBytes.length,
        hex: REQUEST_HEX,
        authorization: "Bearer [REDACTED]",
        bearerConfigured: Boolean(process.env.FR24_LIVEFEED_BEARER?.trim()),
        deviceId: DEMO_DEVICE_ID,
        platform: DEMO_PLATFORM,
        deviceIdConfigured: Boolean(process.env.FR24_DEVICE_ID?.trim()),
        platformConfigured: Boolean(process.env.FR24_PLATFORM?.trim())
      },
      payloadValidation: validation,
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
      note: "Локальная проверка payload выполнена отдельно. Затем отправлен HTTP-запрос с заведомо фиктивными credentials; HTTP-ответ FR24 приведён без подмены."
    });
  } catch (error) {
    const aborted = error?.name === "AbortError";
    return res.status(aborted ? 504 : 502).json({
      ok: false,
      stage: "upstream-request",
      message: aborted ? `Истекло время ожидания ответа FR24 (${TIMEOUT_MS / 1000} секунд).` : "Не удалось выполнить запрос к FR24.",
      detail: String(error?.cause?.message || error?.message || error).slice(0, 500),
      payloadValidation: validation,
      elapsedMs: Date.now() - startedAt
    });
  } finally {
    clearTimeout(timeout);
  }
});

export default router;
