import React, { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";

const API = import.meta.env.VITE_API_URL || "";
const TOKEN_KEY = "my_subscribers_token";
const DEFAULT_REQUEST_HEX = "000000005b0a140d0000b442150000b4c21d000034c32500003443121d0a0b000102030405060708090a120c000102030405060708090a0b1803300138ac0240c0704800521a0a06666c696768740a037265670a05726f7574650a0474797065";

function encodeFloat32LE(value) {
  const buffer = new ArrayBuffer(4);
  new DataView(buffer).setFloat32(0, value, true);
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}


function distanceKm(a, b) {
  if (!a || !b || !Number.isFinite(a.latitude) || !Number.isFinite(a.longitude) ||
      !Number.isFinite(b.latitude) || !Number.isFinite(b.longitude)) return Infinity;
  const radians = (degrees) => degrees * Math.PI / 180;
  const dLat = radians(b.latitude - a.latitude);
  const dLon = radians(b.longitude - a.longitude);
  const lat1 = radians(a.latitude);
  const lat2 = radians(b.latitude);
  const h = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 6371.0088 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function buildViewportPayload(baseHex, bounds) {
  const clean = baseHex.replace(/\s+/g, "").toLowerCase();
  // Observed protobuf: field 1 is a 20-byte message containing four fixed32 fields.
  // Keep the protobuf tags (0d, 15, 1d, 25) and replace only their 4-byte values.
  if (
    clean.length < 108 ||
    clean.slice(10, 14) !== "0a14" ||
    clean.slice(14, 16) !== "0d" ||
    clean.slice(24, 26) !== "15" ||
    clean.slice(34, 36) !== "1d" ||
    clean.slice(44, 46) !== "25"
  ) {
    throw new Error("Структура исходного payload не совпадает с ожидаемым блоком BoundingBox.");
  }
  const values = [bounds.north, bounds.south, bounds.west, bounds.east];
  if (!values.every(Number.isFinite)) throw new Error("Не удалось вычислить границы видимой области.");
  if (bounds.north < bounds.south || bounds.north > 90 || bounds.south < -90 ||
      bounds.west < -180 || bounds.west > 180 || bounds.east < -180 || bounds.east > 180) {
    throw new Error("Границы камеры выходят за допустимый географический диапазон.");
  }
  const [north, south, west, east] = values.map(encodeFloat32LE);
  return clean.slice(0, 16) + north +
    clean.slice(24, 26) + south +
    clean.slice(34, 36) + west +
    clean.slice(44, 46) + east +
    clean.slice(54);
}


function AircraftMap({ aircraft, onSelectAircraft, onBoundsChange }) {
  const host = useRef(null);
  const viewerRef = useRef(null);
  const entitiesRef = useRef(new Map());
  const firstFrameRef = useRef(true);
  const aircraftRef = useRef(aircraft);
  const onSelectRef = useRef(onSelectAircraft);
  const onBoundsRef = useRef(onBoundsChange);
  aircraftRef.current = aircraft;
  onSelectRef.current = onSelectAircraft;
  onBoundsRef.current = onBoundsChange;

  useEffect(() => {
    if (!host.current) return;
    const viewer = new Cesium.Viewer(host.current, {
      animation: false, timeline: false, geocoder: false, homeButton: false,
      sceneModePicker: false, baseLayerPicker: false, navigationHelpButton: false,
      fullscreenButton: false, infoBox: false, selectionIndicator: false,
      shouldAnimate: false, terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      baseLayer: false
    });
    viewerRef.current = viewer;
    Cesium.Ion.defaultAccessToken = import.meta.env.VITE_CESIUM_ION_TOKEN || "";

    const addFallbackMap = () => {
      if (viewer.isDestroyed()) return;
      viewer.imageryLayers.removeAll();
      viewer.imageryLayers.addImageryProvider(new Cesium.UrlTemplateImageryProvider({
        url: "https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png",
        credit: "© OpenStreetMap contributors © CARTO"
      }));
    };

    if (import.meta.env.VITE_CESIUM_ION_TOKEN) {
      Cesium.IonImageryProvider.fromAssetId(2).then((imagery) => {
        if (viewer.isDestroyed()) return;
        viewer.imageryLayers.removeAll();
        viewer.imageryLayers.addImageryProvider(imagery);
      }).catch((error) => {
        console.error("Radar Cesium Ion imagery failed; using fallback map:", error);
        addFallbackMap();
      });
      Cesium.createWorldTerrainAsync({
        requestWaterMask: true,
        requestVertexNormals: true
      }).then((terrain) => {
        if (!viewer.isDestroyed()) viewer.terrainProvider = terrain;
      }).catch((error) => console.error("Radar Cesium terrain failed:", error));
    } else {
      addFallbackMap();
    }

    viewer.scene.globe.show = true;
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#8aa6b5");
    viewer.scene.globe.enableLighting = false;
    viewer.scene.screenSpaceCameraController.enableRotate = false;
    viewer.scene.screenSpaceCameraController.enableTilt = false;
    viewer.scene.screenSpaceCameraController.enableLook = false;
    viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(55, 42, 18000000) });

    const publishCameraBounds = () => {
      if (viewer.isDestroyed()) return;
      const rectangle = viewer.camera.computeViewRectangle(viewer.scene.globe.ellipsoid);
      if (!rectangle) return;
      const west = Cesium.Math.toDegrees(rectangle.west);
      const east = Cesium.Math.toDegrees(rectangle.east);
      const south = Cesium.Math.toDegrees(rectangle.south);
      const north = Cesium.Math.toDegrees(rectangle.north);
      const crossesDateLine = west > east;
      // Use the geographic point under the screen center, not the camera's aerial position.
      const screenCenter = new Cesium.Cartesian2(
        viewer.scene.canvas.clientWidth / 2,
        viewer.scene.canvas.clientHeight / 2
      );
      const centerCartesian = viewer.camera.pickEllipsoid(screenCenter, viewer.scene.globe.ellipsoid);
      const centerCartographic = centerCartesian
        ? Cesium.Cartographic.fromCartesian(centerCartesian, viewer.scene.globe.ellipsoid)
        : viewer.camera.positionCartographic;
      onBoundsRef.current?.({
        north: Math.min(90, north),
        south: Math.max(-90, south),
        west: crossesDateLine ? -180 : Math.max(-180, west),
        east: crossesDateLine ? 180 : Math.min(180, east),
        center: centerCartographic ? {
          latitude: Cesium.Math.toDegrees(centerCartographic.latitude),
          longitude: Cesium.Math.toDegrees(centerCartographic.longitude),
          // Keep the screen-center coordinates, but use actual camera altitude for zoom comparisons.
          height: viewer.camera.positionCartographic?.height ?? null
        } : null
      });
    };
    const removeCameraMoveEnd = viewer.camera.moveEnd.addEventListener(publishCameraBounds);
    publishCameraBounds();

    const clickHandler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    clickHandler.setInputAction((movement) => {
      const picked = viewer.scene.pick(movement.position);
      const entity = picked?.id;
      if (!entity || typeof entity.id !== "string" || !entity.id.startsWith("aircraft-")) return;
      const aircraftId = entity.id.slice("aircraft-".length);
      const current = aircraftRef.current.find((item, index) =>
        String(item.id ?? item.callsign ?? `${item.latitude}:${item.longitude}:${index}`) === aircraftId
      );
      if (current) onSelectRef.current?.(current);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    // Advance each marker along a short, smooth ECEF interpolation on every rendered frame.
    const removePreRender = viewer.scene.preRender.addEventListener(() => {
      const now = performance.now();
      for (const entry of entitiesRef.current.values()) {
        if (!entry.moving) continue;
        const t = Math.min(1, Math.max(0, (now - entry.startedAt) / entry.duration));
        const eased = t * t * (3 - 2 * t);
        const position = Cesium.Cartesian3.lerp(entry.from, entry.to, eased, new Cesium.Cartesian3());
        entry.entity.position = position;
        if (t >= 1) {
          entry.entity.position = entry.to;
          entry.moving = false;
        }
      }
    });

    return () => {
      clickHandler.destroy();
      removeCameraMoveEnd();
      removePreRender();
      entitiesRef.current.clear();
      if (!viewer.isDestroyed()) viewer.destroy();
      viewerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    const seen = new Set();
    const now = performance.now();
    const moveDuration = 2800;

    for (let index = 0; index < aircraft.length; index += 1) {
      const item = aircraft[index];
      if (!Number.isFinite(item.latitude) || !Number.isFinite(item.longitude)) continue;
      const key = String(item.id ?? item.callsign ?? `${item.latitude}:${item.longitude}:${index}`);
      seen.add(key);
      const target = Cesium.Cartesian3.fromDegrees(item.longitude, item.latitude);
      const callsign = item.callsign || (item.id ? "ID " + item.id : "Aircraft");
      let entry = entitiesRef.current.get(key);

      if (!entry) {
        const entity = viewer.entities.add({
          id: "aircraft-" + key,
          position: target,
          point: {
            pixelSize: 9,
            color: Cesium.Color.fromCssColorString("#c9ff55"),
            outlineColor: Cesium.Color.fromCssColorString("#101715"),
            outlineWidth: 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY
          },
          label: {
            text: callsign,
            font: "11px sans-serif",
            fillColor: Cesium.Color.WHITE,
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 3,
            style: Cesium.LabelStyle.FILL_AND_OUTLINE,
            pixelOffset: new Cesium.Cartesian2(0, -15),
            distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 900000)
          },
          description: ""
        });
        entry = { entity, from: target, to: target, startedAt: now, duration: moveDuration, moving: false };
        entitiesRef.current.set(key, entry);
      } else {
        const current = entry.moving
          ? Cesium.Cartesian3.lerp(entry.from, entry.to,
              Math.min(1, Math.max(0, (now - entry.startedAt) / entry.duration)),
              new Cesium.Cartesian3())
          : entry.to;
        const distance = Cesium.Cartesian3.distance(current, target);
        if (distance > 1) {
          entry.from = current;
          entry.to = target;
          entry.startedAt = now;
          entry.duration = moveDuration;
          entry.moving = true;
        }
        entry.entity.label.text = callsign;
      }

      entry.entity.description = [
        "Позывной: " + callsign,
        "Координаты: " + item.latitude.toFixed(5) + ", " + item.longitude.toFixed(5),
        item.heading == null ? "" : "Курс (поле 4): " + item.heading,
        item.altitudeRaw == null ? "" : "Высота (поле 5, единицы не подтверждены): " + item.altitudeRaw,
        item.speedRaw == null ? "" : "Скорость (поле 6, единицы не подтверждены): " + item.speedRaw
      ].filter(Boolean).join("<br/>");
    }

    // Keep missing aircraft briefly; a single incomplete response should not make the map flicker.
    for (const [key, entry] of entitiesRef.current.entries()) {
      if (!seen.has(key)) {
        viewer.entities.remove(entry.entity);
        entitiesRef.current.delete(key);
      }
    }

    if (firstFrameRef.current && aircraft.length) {
      firstFrameRef.current = false;
      viewer.zoomTo(viewer.entities).catch(() => {});
    }
  }, [aircraft]);

  return <div ref={host} style={{ width: "100%", height: 470, marginTop: 12, borderRadius: 8, overflow: "hidden", border: "1px solid #475747" }} />;
}

export default function Radar({ onBack }) {
  const [payloadHex, setPayloadHex] = useState(DEFAULT_REQUEST_HEX);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [liveEnabled, setLiveEnabled] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [selectedAircraft, setSelectedAircraft] = useState(null);
  const [viewportBounds, setViewportBounds] = useState(null);
  const viewportBoundsRef = useRef(null);
  const sendRef = useRef(null);
  const requestInFlightRef = useRef(false);
  const initialLiveRequestSentRef = useRef(false);
  const lastRequestedCenterRef = useRef(null);
  const lastRequestedZoomRef = useRef(null);
  const aircraft = result?.response?.decoded?.aircraft || [];

  useEffect(() => {
    if (!selectedAircraft) return;
    const latest = aircraft.find((item, index) =>
      String(item.id ?? item.callsign ?? `${item.latitude}:${item.longitude}:${index}`) ===
      String(selectedAircraft.id ?? selectedAircraft.callsign ?? `${selectedAircraft.latitude}:${selectedAircraft.longitude}`)
    );
    if (latest) setSelectedAircraft(latest);
  }, [aircraft, selectedAircraft]);

  async function send({ silent = false } = {}) {
    if (requestInFlightRef.current) return;
    requestInFlightRef.current = true;
    if (!silent) { setBusy(true); setError(""); }
    try {
      const token = localStorage.getItem(TOKEN_KEY);
      const currentBounds = viewportBoundsRef.current || viewportBounds;
      if (silent && liveEnabled && currentBounds?.center && lastRequestedCenterRef.current) {
        const movedKm = distanceKm(lastRequestedCenterRef.current, currentBounds.center);
        const previousHeight = lastRequestedZoomRef.current;
        const currentHeight = currentBounds.center.height;
        const zoomChanged = Number.isFinite(previousHeight) && Number.isFinite(currentHeight) &&
          Math.abs(Math.log(Math.max(1, currentHeight) / Math.max(1, previousHeight))) >= Math.log(1.10);
        if (movedKm < 100 && !zoomChanged) return;
      }
      const effectivePayload = currentBounds ? buildViewportPayload(payloadHex, currentBounds) : payloadHex.trim();
      const response = await fetch(API + "/api/radar/livefeed-probe", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: JSON.stringify({ payloadHex: effectivePayload })
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (data.payloadValidation) {
          setResult({
            ok: false,
            upstreamOk: false,
            payloadValidation: data.payloadValidation,
            response: { httpStatus: response.status, httpStatusText: response.statusText, headers: {}, contentType: "", byteLength: 0, hex: "", utf8Preview: "" },
            elapsedMs: data.elapsedMs || 0,
            note: data.message || data.detail || "Запрос к upstream не завершился; локальная проверка payload выполнена."
          });
          return;
        }
        throw new Error(data.message || data.detail || "Ошибка запроса");
      }
      setResult(data);
      setLastUpdatedAt(new Date());
      if (data.upstreamOk && currentBounds?.center) {
        lastRequestedCenterRef.current = currentBounds.center;
        lastRequestedZoomRef.current = currentBounds.center.height;
      }
      if (silent && !data.upstreamOk) setError("Последнее автоматическое обновление не удалось; сохраняем предыдущие метки.");
    } catch (e) {
      if (!silent) setError(e.message || "Не удалось отправить запрос");
      else setError("Ошибка автоматического обновления: " + (e.message || "неизвестная ошибка"));
    } finally {
      requestInFlightRef.current = false;
      if (!silent) setBusy(false);
    }
  }

  sendRef.current = send;
  useEffect(() => {
    if (!liveEnabled) {
      initialLiveRequestSentRef.current = false;
      lastRequestedCenterRef.current = null;
      lastRequestedZoomRef.current = null;
      return undefined;
    }
    // Wait for Cesium to publish the first real viewport bounds, then send once immediately.
    if (viewportBounds && !initialLiveRequestSentRef.current) {
      initialLiveRequestSentRef.current = true;
      sendRef.current?.();
    }
    const timer = window.setInterval(() => {
      if (sendRef.current) sendRef.current({ silent: true });
    }, 3000);
    return () => window.clearInterval(timer);
  }, [liveEnabled, Boolean(viewportBounds)]);

  const panel = { background: "#101715", border: "1px solid #354238", borderRadius: 9, padding: 18, marginTop: 14 };
  const mono = { fontFamily: "'DM Mono',monospace", fontSize: 11, lineHeight: 1.7, color: "#d4dfd2", overflowWrap: "anywhere", whiteSpace: "pre-wrap" };
  const payloadBytes = payloadHex.trim().length / 2;

  return <main style={{ minHeight: "100vh", background: "#090d0b", color: "#edf3eb", padding: "28px clamp(14px,4vw,54px)", fontFamily: "Manrope,Arial,sans-serif" }}>
    <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
      <div><div style={{ color: "#c9ff55", font: "11px 'DM Mono',monospace", letterSpacing: 2 }}>MY SUBSCRIBERS / NETWORK LAB</div><h1 style={{ margin: "8px 0", fontSize: 30 }}>RADAR <span style={{ color: "#c9ff55" }}>/ LiveFeed</span></h1><div style={{ color: "#9ba79c", fontSize: 12 }}>Реальный HTTP POST с фиктивной авторизацией</div></div>
      <button onClick={onBack} style={{ background: "#202a22", color: "#dce8d8", border: "1px solid #475747", borderRadius: 6, padding: "10px 14px", cursor: "pointer" }}>← Вернуться в игру</button>
    </header>
    <section style={panel}>
      <div style={{ color: "#c9ff55", font: "10px 'DM Mono',monospace", letterSpacing: 1.5 }}>OUTGOING REQUEST</div>
      <p style={{ ...mono, marginBottom: 4 }}>POST https://data-feed.flightradar24.com/fr24.feed.api.v1.Feed/LiveFeed</p>
      <p style={mono}>Content-Type: application/grpc-web+proto{"\n"}Authorization: Bearer [скрыто — FR24_LIVEFEED_BEARER из Render]{"\n"}x-grpc-web: 1{"\n"}x-user-agent: grpc-web-javascript/0.1</p>
      <label htmlFor="radar-payload" style={{ display: "block", color: "#c9ff55", font: "10px 'DM Mono',monospace", letterSpacing: 1.5, marginTop: 16 }}>REQUEST PAYLOAD · HEX</label>
      <textarea
        id="radar-payload"
        value={payloadHex}
        onChange={(event) => setPayloadHex(event.target.value)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        style={{ ...mono, display: "block", boxSizing: "border-box", width: "100%", minHeight: 125, marginTop: 8, padding: 12, color: "#d4dfd2", background: "#080c0a", border: "1px solid #475747", borderRadius: 6, resize: "vertical" }}
        placeholder="Вставь сюда gRPC-Web payload в HEX"
      />
      <div style={{ color: "#9ba79c", fontSize: 11, marginTop: 7 }}>Шаблон: {payloadHex.trim().length} hex-символов · {Number.isInteger(payloadBytes) ? payloadBytes : "—"} байт. Перед отправкой координаты автоматически заменяются границами текущего экрана.</div>
      {viewportBounds && <div style={{ color: "#c9ff55", fontSize: 11, marginTop: 7 }}>Границы экрана N/S/W/E: {viewportBounds.north.toFixed(3)} / {viewportBounds.south.toFixed(3)} / {viewportBounds.west.toFixed(3)} / {viewportBounds.east.toFixed(3)}</div>}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginTop: 14 }}><button disabled={busy || !payloadHex.trim()} onClick={() => send()} style={{ background: "#c9ff55", color: "#11170a", border: 0, borderRadius: 6, padding: "12px 18px", fontWeight: 800, cursor: busy ? "wait" : "pointer", opacity: busy || !payloadHex.trim() ? .6 : 1 }}>{busy ? "ОТПРАВКА..." : "ОТПРАВИТЬ POST СЕЙЧАС"}</button><button onClick={() => setLiveEnabled((value) => !value)} style={{ background: liveEnabled ? "#512d25" : "#202a22", color: liveEnabled ? "#ffd1b8" : "#c9ff55", border: "1px solid #475747", borderRadius: 6, padding: "12px 18px", fontWeight: 800, cursor: "pointer" }}>{liveEnabled ? "■ ОСТАНОВИТЬ LIVE" : "▶ ВКЛЮЧИТЬ LIVE · 3 СЕК"}</button></div><p style={{ color: "#9ba79c", fontSize: 11, marginTop: 8 }}>Проверка камеры каждые 3 секунды; новый запрос отправляется при смещении центра на 100 км или изменении высоты камеры (зума) минимум на 10%. Запросы не накладываются друг на друга.</p>
      <p style={{ color: "#9ba79c", fontSize: 11, lineHeight: 1.6 }}>На сервер передаётся именно HEX из этого поля. Backend проверяет формат gRPC-Web frame и Protobuf перед отправкой. Bearer берётся из FR24_LIVEFEED_BEARER в Environment backend Render; если переменная не задана, используется fictional_token. Значение токена не показывается в интерфейсе. Не добавляйте реальные cookies или данные сессии.</p>
      {error && <div style={{ color: "#ffaaaa", background: "#351b1b", padding: 12, borderRadius: 6, fontSize: 12 }}>{error}</div>}
    </section>
    <section style={panel}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <strong>LIVEFEED MAP</strong>
        <span style={{ color: liveEnabled ? "#c9ff55" : "#9ba79c", font: "12px 'DM Mono',monospace" }}>{liveEnabled ? "● LIVE" : "○ PAUSED"} · {aircraft.length} объектов{lastUpdatedAt ? " · " + lastUpdatedAt.toLocaleTimeString() : ""}</span>
      </div>
      <p style={{ color: "#9ba79c", fontSize: 11, lineHeight: 1.6 }}>Метки построены по предварительной интерпретации Protobuf: поля 2 и 3 считаются широтой и долготой. Это экспериментальный декодер, не подтверждённая схема FR24.</p>
      <AircraftMap aircraft={aircraft} onSelectAircraft={setSelectedAircraft} onBoundsChange={(bounds) => { viewportBoundsRef.current = bounds; setViewportBounds(bounds); }} />
      {selectedAircraft && <div style={{ background: "#080c0a", border: "1px solid #c9ff55", borderRadius: 8, padding: 14, marginTop: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <strong style={{ color: "#c9ff55" }}>ИНФОРМАЦИЯ О РЕЙСЕ</strong>
          <button onClick={() => setSelectedAircraft(null)} style={{ background: "#202a22", color: "#dce8d8", border: "1px solid #475747", borderRadius: 5, padding: "6px 10px", cursor: "pointer" }}>Закрыть ✕</button>
        </div>
        <div style={{ fontSize: 20, fontWeight: 800, marginTop: 10 }}>{selectedAircraft.callsign || "Позывной неизвестен"}</div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(145px,1fr))", gap: 10, marginTop: 12 }}>
          {[
            ["Номер рейса", selectedAircraft.flightNumber],
            ["Вылет · аэропорт IATA", selectedAircraft.origin],
            ["Прилёт · аэропорт IATA", selectedAircraft.destination],
            ["Альтернативный аэропорт", selectedAircraft.divertedTo],
            ["Регистрация", selectedAircraft.registration],
            ["Тип самолёта", selectedAircraft.aircraftType],
            ["Ожидаемое прибытие", selectedAircraft.estimatedArrival ? new Date(selectedAircraft.estimatedArrival * 1000).toLocaleString() : null],
            ["ID объекта", selectedAircraft.id],
            ["Широта", Number.isFinite(selectedAircraft.latitude) ? selectedAircraft.latitude.toFixed(5) + "°" : null],
            ["Долгота", Number.isFinite(selectedAircraft.longitude) ? selectedAircraft.longitude.toFixed(5) + "°" : null],
            ["Курс", selectedAircraft.heading],
            ["Высота · сырое значение", selectedAircraft.altitudeRaw],
            ["Скорость · сырое значение", selectedAircraft.speedRaw],
            ["Последнее обновление", selectedAircraft.lastUpdate],
            ["Время", selectedAircraft.timestampMs == null ? null : new Date(selectedAircraft.timestampMs).toLocaleString()]
          ].filter(([, value]) => value !== null && value !== undefined && value !== "").map(([label, value]) => <div key={label} style={{ background: "#101715", borderRadius: 5, padding: 9 }}>
            <div style={{ color: "#9ba79c", fontSize: 10 }}>{label}</div>
            <div style={{ color: "#edf3eb", font: "12px 'DM Mono',monospace", marginTop: 4, overflowWrap: "anywhere" }}>{String(value)}</div>
          </div>)}
        </div>
        <p style={{ color: "#9ba79c", fontSize: 10, lineHeight: 1.5, marginBottom: 0 }}>Маршрут и сведения о самолёте берутся из extra_info LiveFeed. Если аэропорты не указаны, FR24 не прислал их для этого рейса в текущем ответе. Единицы измерения высоты и скорости отображаются как сырые значения.</p>
      </div>}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 8, marginTop: 12 }}>
        {aircraft.slice(0, 12).map((item, index) => <div key={String(item.id || index)} style={{ background: "#080c0a", border: "1px solid #354238", borderRadius: 6, padding: 10, fontSize: 11 }}>
          <b style={{ color: "#c9ff55" }}>{item.callsign || ("ID " + (item.id ?? index))}</b>
          <div style={{ color: "#d4dfd2", marginTop: 4 }}>{item.latitude.toFixed(4)}, {item.longitude.toFixed(4)}</div>
          <div style={{ color: "#9ba79c", marginTop: 3 }}>Курс: {item.heading ?? "—"} · Поле 5: {item.altitudeRaw ?? "—"} · Поле 6: {item.speedRaw ?? "—"}</div>
        </div>)}
      </div>
      {aircraft.length > 12 && <p style={{ color: "#9ba79c", fontSize: 11 }}>Показаны первые 12 записей из {aircraft.length}; на карте отображаются все найденные объекты.</p>}
    </section>
    {result && <section style={panel}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}><strong>UPSTREAM RESPONSE</strong><span style={{ color: result.response.httpStatus >= 200 && result.response.httpStatus < 300 ? "#c9ff55" : "#ffbf69", font: "12px 'DM Mono',monospace" }}>HTTP {result.response.httpStatus} {result.response.httpStatusText} · {result.elapsedMs} ms</span></div>
      <p style={{ color: "#9ba79c", fontSize: 11 }}>Получено {result.response.byteLength} байт · {result.response.contentType || "content-type отсутствует"}</p>
      <h3 style={{ fontSize: 12, color: "#c9ff55" }}>Local gRPC-Web / Protobuf validation</h3><pre style={mono}>{JSON.stringify(result.payloadValidation, null, 2)}</pre>
      <h3 style={{ fontSize: 12, color: "#c9ff55" }}>Response headers</h3><pre style={mono}>{JSON.stringify(result.response.headers, null, 2)}</pre>
      <h3 style={{ fontSize: 12, color: "#c9ff55" }}>Response HEX</h3><pre style={{ ...mono, background: "#080c0a", padding: 12, borderRadius: 6, maxHeight: 260, overflow: "auto" }}>{result.response.hex || "(пустой ответ)"}</pre>
      <h3 style={{ fontSize: 12, color: "#c9ff55" }}>UTF-8 preview</h3><pre style={{ ...mono, background: "#080c0a", padding: 12, borderRadius: 6, maxHeight: 180, overflow: "auto" }}>{result.response.utf8Preview || "(нет текстового содержимого)"}</pre>
      <button onClick={() => navigator.clipboard?.writeText(result.response.hex || "")} style={{ background: "#202a22", color: "#dce8d8", border: "1px solid #475747", borderRadius: 6, padding: "9px 12px", cursor: "pointer" }}>Копировать HEX ответа</button>
      <p style={{ color: "#9ba79c", fontSize: 11, marginTop: 12 }}>{result.note}</p>
      {!result.upstreamOk && <p style={{ color: "#ffbf69", fontSize: 11 }}>Локальный payload прошёл проверку, но FR24 вернул HTTP-ошибку. Это не означает, что схема или авторизация приняты.</p>}
    </section>}
  </main>;
}
