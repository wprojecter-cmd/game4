import React, { useState } from "react";

const API = import.meta.env.VITE_API_URL || "";
const TOKEN_KEY = "my_subscribers_token";
const REQUEST_HEX = "00000000410a140dec515f421533335f421d48e116422500001742121d0a0b000102030405060708090a120c000102030405060708090a0b1803300138ac0240c07048005200";

export default function Radar({ onBack }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  async function send() {
    setBusy(true); setError(""); setResult(null);
    try {
      const token = localStorage.getItem(TOKEN_KEY);
      const response = await fetch(API + "/api/radar/livefeed-probe", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) },
        body: "{}"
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
            note: data.message || "Запрос к upstream не завершился; локальная проверка payload выполнена."
          });
          return;
        }
        throw new Error(data.message || "Ошибка запроса");
      }
      setResult(data);
    } catch (e) { setError(e.message || "Не удалось отправить запрос"); }
    finally { setBusy(false); }
  }
  const panel = { background: "#101715", border: "1px solid #354238", borderRadius: 9, padding: 18, marginTop: 14 };
  const mono = { fontFamily: "'DM Mono',monospace", fontSize: 11, lineHeight: 1.7, color: "#d4dfd2", overflowWrap: "anywhere", whiteSpace: "pre-wrap" };
  return <main style={{ minHeight: "100vh", background: "#090d0b", color: "#edf3eb", padding: "28px clamp(14px,4vw,54px)", fontFamily: "Manrope,Arial,sans-serif" }}>
    <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
      <div><div style={{ color: "#c9ff55", font: "11px 'DM Mono',monospace", letterSpacing: 2 }}>MY SUBSCRIBERS / NETWORK LAB</div><h1 style={{ margin: "8px 0", fontSize: 30 }}>RADAR <span style={{ color: "#c9ff55" }}>/ LiveFeed</span></h1><div style={{ color: "#9ba79c", fontSize: 12 }}>Реальный HTTP POST с фиктивной авторизацией</div></div>
      <button onClick={onBack} style={{ background: "#202a22", color: "#dce8d8", border: "1px solid #475747", borderRadius: 6, padding: "10px 14px", cursor: "pointer" }}>← Вернуться в игру</button>
    </header>
    <section style={panel}>
      <div style={{ color: "#c9ff55", font: "10px 'DM Mono',monospace", letterSpacing: 1.5 }}>OUTGOING REQUEST</div>
      <p style={{ ...mono, marginBottom: 4 }}>POST https://data-feed.flightradar24.com/fr24.feed.api.v1.Feed/LiveFeed</p>
      <p style={mono}>Content-Type: application/grpc-web+proto{"\n"}Authorization: Bearer [скрыто — FR24_LIVEFEED_BEARER из Render]{"\n"}x-grpc-web: 1{"\n"}x-user-agent: grpc-web-javascript/0.1</p>
      <div style={{ color: "#9ba79c", fontSize: 11, marginTop: 12 }}>Protobuf payload · {REQUEST_HEX.length / 2} bytes</div>
      <pre style={{ ...mono, background: "#080c0a", borderRadius: 6, padding: 12, maxHeight: 130, overflow: "auto" }}>{REQUEST_HEX}</pre>
      <button disabled={busy} onClick={send} style={{ background: "#c9ff55", color: "#11170a", border: 0, borderRadius: 6, padding: "12px 18px", fontWeight: 800, cursor: busy ? "wait" : "pointer", opacity: busy ? .6 : 1 }}>{busy ? "ОТПРАВКА..." : "ОТПРАВИТЬ РЕАЛЬНЫЙ POST"}</button>
      <p style={{ color: "#9ba79c", fontSize: 11, lineHeight: 1.6 }}>Запрос уходит с backend GAME4 на указанный endpoint. Bearer берётся из FR24_LIVEFEED_BEARER в Environment backend Render; если переменная не задана, используется fictional_token. Значение токена не показывается в интерфейсе. Не добавляйте реальные cookies или данные сессии.</p>
      {error && <div style={{ color: "#ffaaaa", background: "#351b1b", padding: 12, borderRadius: 6, fontSize: 12 }}>{error}</div>}
    </section>
    {result && <section style={panel}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}><strong>UPSTREAM RESPONSE</strong><span style={{ color: result.response.httpStatus >= 200 && result.response.httpStatus < 300 ? "#c9ff55" : "#ffbf69", font: "12px 'DM Mono',monospace" }}>HTTP {result.response.httpStatus} {result.response.httpStatusText} · {result.elapsedMs} ms</span></div>
      <p style={{ color: "#9ba79c", fontSize: 11 }}>Получено {result.response.byteLength} байт · {result.response.contentType || "content-type отсутствует"}</p>
      <h3 style={{ fontSize: 12, color: "#c9ff55" }}>Local gRPC-Web / Protobuf validation</h3><pre style={mono}>{JSON.stringify(result.payloadValidation, null, 2)}</pre>\n      <h3 style={{ fontSize: 12, color: "#c9ff55" }}>Response headers</h3><pre style={mono}>{JSON.stringify(result.response.headers, null, 2)}</pre>
      <h3 style={{ fontSize: 12, color: "#c9ff55" }}>Response HEX</h3><pre style={{ ...mono, background: "#080c0a", padding: 12, borderRadius: 6, maxHeight: 260, overflow: "auto" }}>{result.response.hex || "(пустой ответ)"}</pre>
      <h3 style={{ fontSize: 12, color: "#c9ff55" }}>UTF-8 preview</h3><pre style={{ ...mono, background: "#080c0a", padding: 12, borderRadius: 6, maxHeight: 180, overflow: "auto" }}>{result.response.utf8Preview || "(нет текстового содержимого)"}</pre>
      <button onClick={() => navigator.clipboard?.writeText(result.response.hex || "")} style={{ background: "#202a22", color: "#dce8d8", border: "1px solid #475747", borderRadius: 6, padding: "9px 12px", cursor: "pointer" }}>Копировать HEX ответа</button>
      <p style={{ color: "#9ba79c", fontSize: 11, marginTop: 12 }}>{result.note}</p>\n      {!result.upstreamOk && <p style={{ color: "#ffbf69", fontSize: 11 }}>Локальный payload прошёл проверку, но FR24 вернул HTTP-ошибку. Это не означает, что схема или авторизация приняты.</p>}
    </section>}
  </main>;
}
