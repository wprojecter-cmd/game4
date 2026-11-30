import React, { useEffect, useRef, useState } from "react";
import * as Cesium from "cesium";

const API = import.meta.env.VITE_API_URL || "";
const TOKEN_KEY = "my_subscribers_token";
const DEFAULT_REQUEST_HEX = "00000000410a140d9a995f421585eb5e421d1f85164225295c1742121d0a0b000102030405060708090a120c000102030405060708090a0b1803300138ac0240c07048005200";


function AircraftMap({ aircraft }) {
  const host = useRef(null);
  const viewerRef = useRef(null);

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
    // Use the same public Vite environment variable as the main game.
    // The token stays in the frontend environment configuration, not in source code.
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
      }).catch((error) => {
        console.error("Radar Cesium terrain failed:", error);
      });
    } else {
      console.warn("VITE_CESIUM_ION_TOKEN is not configured; radar uses fallback map.");
      addFallbackMap();
    }

    viewer.scene.globe.show = true;
    viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString("#8aa6b5");
    viewer.scene.globe.enableLighting = false;
    viewer.scene.screenSpaceCameraController.enableRotate = false;
    viewer.scene.screenSpaceCameraController.enableTilt = false;
    viewer.scene.screenSpaceCameraController.enableLook = false;
    viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(55, 42, 18000000) });
    return () => {
      if (!viewer.isDestroyed()) viewer.destroy();
      viewerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    viewer.entities.removeAll();
    for (const item of aircraft) {
      const callsign = item.callsign || (item.id ? "ID " + item.id : "Aircraft");
      viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(item.longitude, item.latitude),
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
        description: [
          "Позывной: " + callsign,
          "Координаты: " + item.latitude.toFixed(5) + ", " + item.longitude.toFixed(5),
          item.heading == null ? "" : "Курс (поле 4): " + item.heading,
          item.altitudeRaw == null ? "" : "Высота (поле 5, единицы не подтверждены): " + item.altitudeRaw,
          item.speedRaw == null ? "" : "Скорость (поле 6, единицы не подтверждены): " + item.speedRaw
        ].filter(Boolean).join("<br/>")
      });
    }
    if (aircraft.length) viewer.zoomTo(viewer.entities);
  }, [aircraft]);

  return <div ref={host} style={{ width: "100%", height: 470, marginTop: 12, borderRadius: 8, overflow: "hidden", border: "1px solid #475747" }} />;
}

export default function Radar({ onBack }) {
  const [payloadHex, setPayloadHex] = useState(DEFAULT_REQUEST_HEX);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const aircraft = result?.response?.decoded?.aircraft || [];

  async function send() {
    setBusy(true); setError(""); setResult(null);
    try {
      const token = localStorage.getItem(TOKEN_KEY);
      const response = await fetch(API + "/api/radar/livefeed-probe", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: JSON.stringify({ payloadHex: payloadHex.trim() })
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
    } catch (e) { setError(e.message || "Не удалось отправить запрос"); }
    finally { setBusy(false); }
  }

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
      <div style={{ color: "#9ba79c", fontSize: 11, marginTop: 7 }}>Длина: {payloadHex.trim().length} hex-символов · {Number.isInteger(payloadBytes) ? payloadBytes : "—"} байт</div>
      <button disabled={busy || !payloadHex.trim()} onClick={send} style={{ background: "#c9ff55", color: "#11170a", border: 0, borderRadius: 6, padding: "12px 18px", marginTop: 14, fontWeight: 800, cursor: busy ? "wait" : "pointer", opacity: busy || !payloadHex.trim() ? .6 : 1 }}>{busy ? "ОТПРАВКА..." : "ОТПРАВИТЬ РЕАЛЬНЫЙ POST"}</button>
      <p style={{ color: "#9ba79c", fontSize: 11, lineHeight: 1.6 }}>На сервер передаётся именно HEX из этого поля. Backend проверяет формат gRPC-Web frame и Protobuf перед отправкой. Bearer берётся из FR24_LIVEFEED_BEARER в Environment backend Render; если переменная не задана, используется fictional_token. Значение токена не показывается в интерфейсе. Не добавляйте реальные cookies или данные сессии.</p>
      {error && <div style={{ color: "#ffaaaa", background: "#351b1b", padding: 12, borderRadius: 6, fontSize: 12 }}>{error}</div>}
    </section>
    {result && aircraft.length > 0 && <section style={panel}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
        <strong>LIVEFEED MAP</strong>
        <span style={{ color: "#c9ff55", font: "12px 'DM Mono',monospace" }}>{aircraft.length} объектов</span>
      </div>
      <p style={{ color: "#9ba79c", fontSize: 11, lineHeight: 1.6 }}>Метки построены по предварительной интерпретации Protobuf: поля 2 и 3 считаются широтой и долготой. Это экспериментальный декодер, не подтверждённая схема FR24.</p>
      <AircraftMap aircraft={aircraft} />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(190px,1fr))", gap: 8, marginTop: 12 }}>
        {aircraft.slice(0, 12).map((item, index) => <div key={String(item.id || index)} style={{ background: "#080c0a", border: "1px solid #354238", borderRadius: 6, padding: 10, fontSize: 11 }}>
          <b style={{ color: "#c9ff55" }}>{item.callsign || ("ID " + (item.id ?? index))}</b>
          <div style={{ color: "#d4dfd2", marginTop: 4 }}>{item.latitude.toFixed(4)}, {item.longitude.toFixed(4)}</div>
          <div style={{ color: "#9ba79c", marginTop: 3 }}>Курс: {item.heading ?? "—"} · Поле 5: {item.altitudeRaw ?? "—"} · Поле 6: {item.speedRaw ?? "—"}</div>
        </div>)}
      </div>
      {aircraft.length > 12 && <p style={{ color: "#9ba79c", fontSize: 11 }}>Показаны первые 12 записей из {aircraft.length}; на карте отображаются все найденные объекты.</p>}
    </section>}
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
