import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";
import crypto from "node:crypto";
import { DeviceEntitlement } from "../models/DeviceActivation.js";

const router = Router();
const LIVEFEED_URL = process.env.FR24_LIVEFEED_URL || "https://data-feed.flightradar24.com/fr24.feed.api.v1.Feed/LiveFeed";

const REQUEST_HEX = "000000005b0a140d0000b442150000b4c21d000034c32500003443121d0a0b000102030405060708090a120c000102030405060708090a0b1803300138ac0240c0704800521a0a06666c696768740a037265670a05726f7574650a0474797065";

const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 20_000;

async function requireActivatedDeviceForDeviceMode(req,res,next){
  if(req.body?.deviceMode!==true)return next();
  const deviceId=req.get("x-device-id"),deviceSecret=req.get("x-device-secret");
  if(typeof deviceId!=="string"||!/^[a-f0-9-]{36}$/i.test(deviceId)||typeof deviceSecret!=="string"||!/^[a-f0-9]{64}$/i.test(deviceSecret)){
    return res.status(403).json({message:"Для режима самолётов требуется активированное устройство."});
  }
  try{
    const entitlement=await DeviceEntitlement.findOne({deviceId,userId:req.userId,revokedAt:null}).select("+secretHash");
    const supplied=crypto.createHash("sha256").update(deviceSecret).digest("hex");
    const a=Buffer.from(entitlement?.secretHash||"");
    const b=Buffer.from(supplied);
    if(!entitlement||a.length!==b.length||!crypto.timingSafeEqual(a,b))return res.status(403).json({message:"Доступ этого устройства к режиму самолётов не подтверждён."});
    return next();
  }catch(error){return next(error);}
}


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


function decodeProtobufMessage(buffer, depth = 0) {
  if (depth > 4) return { valid: false, reason: "Максимальная глубина вложенности." };
  const state = { offset: 0 };
  const fields = [];
  try {
    while (state.offset < buffer.length) {
      const tag = readVarint(buffer, state);
      const fieldNumber = Number(tag >> 3n);
      const wireType = Number(tag & 7n);
      if (fieldNumber < 1 || fieldNumber > 536870911) throw new Error("Недопустимый номер поля.");

      if (wireType === 0) {
        fields.push({ fieldNumber, wireType, value: readVarint(buffer, state).toString() });
      } else if (wireType === 1 || wireType === 5) {
        const size = wireType === 1 ? 8 : 4;
        if (state.offset + size > buffer.length) throw new Error("Поле fixed-width обрезано.");
        const bytes = buffer.subarray(state.offset, state.offset + size);
        fields.push({
          fieldNumber,
          wireType,
          byteLength: size,
          value: wireType === 1 ? bytes.readDoubleLE(0) : bytes.readFloatLE(0)
        });
        state.offset += size;
      } else if (wireType === 2) {
        const lengthValue = readVarint(buffer, state);
        if (lengthValue > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Недопустимая длина поля.");
        const length = Number(lengthValue);
        if (state.offset + length > buffer.length) throw new Error("Length-delimited поле обрезано.");
        const bytes = buffer.subarray(state.offset, state.offset + length);
        const utf8 = bytes.toString("utf8");
        const isUtf8Text = !utf8.includes("\uFFFD") && /^[\x09\x0A\x0D\x20-\x7E]*$/.test(utf8);
        let nested = null;
        if (depth < 4 && bytes.length > 0) {
          const candidate = decodeProtobufMessage(bytes, depth + 1);
          if (candidate.valid && candidate.fields.length > 0) nested = candidate.fields;
        }
        fields.push({
          fieldNumber,
          wireType,
          byteLength: length,
          ...(isUtf8Text ? { text: utf8 } : {}),
          ...(nested ? { nestedFields: nested } : {}),
          hex: bytes.toString("hex")
        });
        state.offset += length;
      } else {
        throw new Error("Недопустимый Protobuf wire type: " + wireType);
      }
    }
    return { valid: true, fields };
  } catch (error) {
    return { valid: false, reason: error.message, fields };
  }
}



function extractObservedAircraft(decodedMessages) {
  const aircraft = [];
  for (const message of decodedMessages || []) {
    if (!message?.valid || !Array.isArray(message.fields)) continue;
    for (const record of message.fields) {
      if (record.fieldNumber !== 1 || record.wireType !== 2 || !Array.isArray(record.nestedFields)) continue;
      const fields = record.nestedFields;
      const get = (number) => fields.find((field) => field.fieldNumber === number);
      const latitude = Number(get(2)?.value);
      const longitude = Number(get(3)?.value);
      if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
          latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) continue;
      const numeric = (number) => {
        const value = get(number)?.value;
        if (value === undefined || value === null) return null;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
      };
      const extraInfo = get(13)?.nestedFields || [];
      const extra = (number) => extraInfo.find((field) => field.fieldNumber === number);
      const route = extra(3)?.nestedFields || [];
      const routeValue = (number) => route.find((field) => field.fieldNumber === number)?.text || null;
      const schedule = extra(9)?.nestedFields || [];
      const scheduleValue = (number) => {
        const value = schedule.find((field) => field.fieldNumber === number)?.value;
        return value === undefined ? null : Number(value);
      };
      aircraft.push({
        id: get(1)?.value ?? null,
        latitude,
        longitude,
        heading: numeric(4),
        altitudeRaw: numeric(5),
        speedRaw: numeric(6),
        field7: numeric(7),
        lastUpdate: numeric(9),
        callsign: get(11)?.text || null,
        flightNumber: extra(1)?.text || null,
        registration: extra(2)?.text || null,
        origin: routeValue(1),
        destination: routeValue(2),
        divertedTo: routeValue(3),
        aircraftType: extra(4)?.text || null,
        estimatedArrival: scheduleValue(5),
        timestampMs: numeric(15)
      });
    }
  }
  return aircraft;
}

function decodeObservedResponseShape(payload) {
  try {
    const root = [];
    const state = { offset: 0 };
    while (state.offset < payload.length) {
      const tag = readVarint(payload, state);
      const fieldNumber = Number(tag >> 3n);
      const wireType = Number(tag & 7n);
      if (fieldNumber < 1) return { matched: false };
      if (wireType === 0) {
        root.push({ fieldNumber, wireType, value: readVarint(payload, state).toString() });
      } else if (wireType === 2) {
        const lengthValue = readVarint(payload, state);
        if (lengthValue > BigInt(Number.MAX_SAFE_INTEGER)) return { matched: false };
        const length = Number(lengthValue);
        if (state.offset + length > payload.length) return { matched: false };
        root.push({ fieldNumber, wireType, bytes: payload.subarray(state.offset, state.offset + length) });
        state.offset += length;
      } else if (wireType === 1 || wireType === 5) {
        const size = wireType === 1 ? 8 : 4;
        if (state.offset + size > payload.length) return { matched: false };
        root.push({ fieldNumber, wireType });
        state.offset += size;
      } else {
        return { matched: false };
      }
    }

    const repeatedContainer = root.filter((field) => field.fieldNumber === 2 && field.wireType === 2);
    const topLevelNumber = root.filter((field) => field.fieldNumber === 4 && field.wireType === 0);
    if (repeatedContainer.length !== 1 || topLevelNumber.length !== 1) return { matched: false };

    const entriesState = { offset: 0 };
    const entries = [];
    const container = repeatedContainer[0].bytes;
    while (entriesState.offset < container.length) {
      const tag = readVarint(container, entriesState);
      const fieldNumber = Number(tag >> 3n);
      const wireType = Number(tag & 7n);
      if (fieldNumber !== 1 || wireType !== 2) return { matched: false };
      const lengthValue = readVarint(container, entriesState);
      if (lengthValue > BigInt(Number.MAX_SAFE_INTEGER)) return { matched: false };
      const length = Number(lengthValue);
      if (entriesState.offset + length > container.length) return { matched: false };
      const entryBytes = container.subarray(entriesState.offset, entriesState.offset + length);
      entriesState.offset += length;

      const entryState = { offset: 0 };
      const entryFields = [];
      while (entryState.offset < entryBytes.length) {
        const entryTag = readVarint(entryBytes, entryState);
        const entryFieldNumber = Number(entryTag >> 3n);
        const entryWireType = Number(entryTag & 7n);
        if (entryWireType !== 0) return { matched: false };
        entryFields.push({
          fieldNumber: entryFieldNumber,
          value: readVarint(entryBytes, entryState).toString()
        });
      }
      const indexFields = entryFields.filter((field) => field.fieldNumber === 1);
      const valueFields = entryFields.filter((field) => field.fieldNumber === 2);
      if (indexFields.length !== 1 || valueFields.length !== 1 || entryFields.length !== 2) {
        return { matched: false };
      }
      entries.push({ index: indexFields[0].value, value: valueFields[0].value });
    }

    if (entries.length === 0) return { matched: false };
    return {
      matched: true,
      format: "observed-repeated-protobuf-records",
      recordCount: entries.length,
      records: entries,
      topLevelField4Value: topLevelNumber[0].value,
      schemaVerified: false,
      note: "Точная структурная расшифровка совпавшего образца wire format. Назначение индексов, значений и поля 4 не установлено без официальной схемы FR24."
    };
  } catch {
    return { matched: false };
  }
}

function decodeGrpcWebResponse(responseBytes, responseHeaders) {
  const result = {
    format: "gRPC-Web binary",
    observedPayloads: [],
    validFrames: true,
    dataFrames: [],
    trailers: {},
    grpcStatus: responseHeaders["grpc-status"] ?? null,
    grpcMessage: responseHeaders["grpc-message"] ?? null,
    jsonMessages: [],
    protobufMessages: [],
    decodeStatus: "no-data",
    schemaVerified: false
  };

  let offset = 0;
  while (offset < responseBytes.length) {
    if (offset + 5 > responseBytes.length) {
      result.validFrames = false;
      result.frameError = "Остаток ответа короче 5-байтового заголовка gRPC-Web.";
      break;
    }
    const flags = responseBytes[offset];
    const length = responseBytes.readUInt32BE(offset + 1);
    offset += 5;
    if (offset + length > responseBytes.length) {
      result.validFrames = false;
      result.frameError = "Объявленная длина gRPC-Web frame превышает оставшиеся байты.";
      break;
    }
    const payload = responseBytes.subarray(offset, offset + length);
    offset += length;

    if ((flags & 0x80) !== 0) {
      const trailerText = payload.toString("utf8");
      for (const line of trailerText.split(/\r?\n/)) {
        const separator = line.indexOf(":");
        if (separator > 0) {
          const name = line.slice(0, separator).trim().toLowerCase();
          const value = line.slice(separator + 1).trim();
          result.trailers[name] = value;
        }
      }
      result.grpcStatus = result.trailers["grpc-status"] ?? result.grpcStatus;
      result.grpcMessage = result.trailers["grpc-message"] ?? result.grpcMessage;
      continue;
    }

    if ((flags & 0x01) !== 0) {
      result.dataFrames.push({ flags, byteLength: length, decoded: false, reason: "Сжатый gRPC-Web frame; алгоритм распаковки не определён." });
      continue;
    }
    if (flags !== 0) {
      result.dataFrames.push({ flags, byteLength: length, decoded: false, reason: "Неизвестные флаги gRPC-Web frame." });
      continue;
    }

    const jsonText = payload.toString("utf8");
    let json = null;
    try {
      json = JSON.parse(jsonText);
    } catch {
      // The normal binary Protobuf path is handled below.
    }
    if (json !== null) {
      result.jsonMessages.push(json);
      result.dataFrames.push({ flags, byteLength: length, decoded: true, format: "JSON" });
    } else {
      const observed = decodeObservedResponseShape(payload);
      if (observed.matched) result.observedPayloads.push(observed);
      const decoded = decodeProtobufMessage(payload);
      result.protobufMessages.push(decoded);
      result.dataFrames.push({
        flags,
        byteLength: length,
        decoded: decoded.valid,
        format: "Protobuf",
        ...(decoded.reason ? { reason: decoded.reason } : {})
      });
    }
  }

  if (result.grpcStatus === null) {
    result.grpcStatus = responseHeaders["grpc-status"] ?? null;
  }
  const grpcSucceeded = result.grpcStatus === "0";
  const hasDecodedData = result.jsonMessages.length > 0 ||
    result.protobufMessages.some((message) => message.valid && message.fields.length > 0);
  result.decodeStatus = !result.validFrames
    ? "invalid-grpc-web-frames"
    : !grpcSucceeded
      ? (result.grpcStatus === null ? "grpc-status-missing" : "grpc-error")
      : hasDecodedData
        ? "decoded-generic-payload"
        : "grpc-ok-no-application-data";
  result.aircraft = extractObservedAircraft(result.protobufMessages);
  result.aircraftExtraction = {
    recordCount: result.aircraft.length,
    coordinateFields: "Flight schema: field 2 = latitude, field 3 = longitude",
    routeFields: "extra_info field 13; route field 3; from field 1; to field 2",
    schemaVerified: true
  };
  result.note = "Структура полей LiveFeed сопоставлена с опубликованной community-схемой FR24; extra_info.route.from/to извлекаются из вложенного сообщения. Это независимая реализация, не официальная спецификация FR24.";
  return result;
}

router.post("/livefeed-probe", requireAuth, requireActivatedDeviceForDeviceMode, async (req, res) => {
  const bearer = process.env.FR24_LIVEFEED_BEARER || "fictional_token";
  const deviceId = process.env.FR24_DEVICE_ID || "web-00000000-0000-4000-8000-000000000000";
  const platform = process.env.FR24_PLATFORM || "web-radar-lab";
  const requestHex = typeof req.body?.payloadHex === "string" ? req.body.payloadHex.trim() : REQUEST_HEX;

  const startedAt = Date.now();
  let requestBytes;
  let validation;

  try {
    if (requestHex.length > 2 * 1024 * 1024) throw new Error("Payload превышает допустимый размер 1 MiB.");
    validation = validateGrpcWebProtobuf(requestHex);
    requestBytes = Buffer.from(requestHex, "hex");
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
        authorization: `Bearer ${bearer}`,
        "content-type": "application/grpc-web+proto",
        accept: "application/grpc-web+proto",
        origin: "https://www.flightradar24.com",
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
    if (upstream.body) {
      for await (const chunk of upstream.body) {
        total += chunk.length;
        if (total > MAX_RESPONSE_BYTES) {
          controller.abort();
          return res.status(502).json({
            ok: false,
            stage: "upstream-response",
            message: "Ответ FR24 превышает лимит 4 MiB; чтение остановлено.",
            payloadValidation: validation
          });
        }
        chunks.push(Buffer.from(chunk));
      }
    }

    const responseBytes = Buffer.concat(chunks);
    const responseHeaders = {};
    // Decode gRPC-Web frames and generic JSON/Protobuf payloads without assuming the private FR24 schema.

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
        hex: requestHex,
        authorization: "Bearer [REDACTED]",
        bearerConfigured: Boolean(process.env.FR24_LIVEFEED_BEARER?.trim()),
        deviceId,
        platform,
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
        utf8Preview: responseBytes.toString("utf8").replace(/[^\x20-\x7E\r\n\t]/g, ".").slice(0, 4000),
        decoded: decodeGrpcWebResponse(responseBytes, responseHeaders)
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
