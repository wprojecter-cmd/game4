import * as Cesium from "cesium";

const ASSET_ID = 6224060;
const DATA_ROOT = "https://raw.githubusercontent.com/mangtronix/moscow_metro_p5/main/";
const LINE_COLOR = "red";
const TRAIN_ALTITUDE = -18;
const SPEED = 11.5;
const DWELL_SECONDS = 12;
const KEY = (p) => `${Number(p[0]).toFixed(5)},${Number(p[1]).toFixed(5)}`;

async function loadMetroData() {
  const [tracksResponse, stationsResponse] = await Promise.all([
    fetch(DATA_ROOT + "moscow_metro_lines_cache.json"),
    fetch(DATA_ROOT + "moscow_metro_stations.json")
  ]);
  if (!tracksResponse.ok || !stationsResponse.ok) {
    throw new Error("Не удалось загрузить геометрию путей Московского метро.");
  }
  const [tracks, stations] = await Promise.all([
    tracksResponse.json(), stationsResponse.json()
  ]);
  return { tracks, stations };
}

function buildTrackGraph(tracks) {
  const graph = new Map();
  const edges = [];
  for (const segment of tracks) {
    if (String(segment.color).toLowerCase() !== LINE_COLOR || !Array.isArray(segment.coords) || segment.coords.length < 2) continue;
    const coords = segment.coords;
    const a = KEY(coords[0]);
    const b = KEY(coords[coords.length - 1]);
    if (a === b) continue;
    const distance = coords.slice(1).reduce((sum, p, i) => {
      const prev = coords[i];
      return sum + Cesium.Cartesian3.distance(
        Cesium.Cartesian3.fromDegrees(prev[1], prev[0]),
        Cesium.Cartesian3.fromDegrees(p[1], p[0])
      );
    }, 0);
    const edge = { a, b, coords, distance };
    edges.push(edge);
    if (!graph.has(a)) graph.set(a, []);
    if (!graph.has(b)) graph.set(b, []);
    graph.get(a).push({ node: b, edge, forward: true, weight: distance });
    graph.get(b).push({ node: a, edge, forward: false, weight: distance });
  }
  return { graph, edges };
}

function nearestGraphNode(graph, station) {
  const p = Cesium.Cartesian3.fromDegrees(station.lon, station.lat);
  let best = null;
  let bestDistance = Infinity;
  for (const key of graph.keys()) {
    const [lat, lon] = key.split(",").map(Number);
    const d = Cesium.Cartesian3.distance(p, Cesium.Cartesian3.fromDegrees(lon, lat));
    if (d < bestDistance) { bestDistance = d; best = key; }
  }
  return bestDistance < 450 ? { key: best, distance: bestDistance } : null;
}

function shortestTrack(graph, start, finish) {
  const distances = new Map([[start, 0]]);
  const previous = new Map();
  const pending = new Set(graph.keys());
  while (pending.size) {
    let current = null;
    let best = Infinity;
    for (const key of pending) {
      const d = distances.get(key) ?? Infinity;
      if (d < best) { best = d; current = key; }
    }
    if (current === null || !Number.isFinite(best)) break;
    if (current === finish) break;
    pending.delete(current);
    for (const next of graph.get(current) || []) {
      if (!pending.has(next.node)) continue;
      const candidate = best + next.weight;
      if (candidate < (distances.get(next.node) ?? Infinity)) {
        distances.set(next.node, candidate);
        previous.set(next.node, { from: current, ...next });
      }
    }
  }
  if (!distances.has(finish)) return null;
  const steps = [];
  let cursor = finish;
  while (cursor !== start) {
    const step = previous.get(cursor);
    if (!step) return null;
    steps.push(step);
    cursor = step.from;
  }
  steps.reverse();
  const points = [];
  for (const step of steps) {
    const part = step.forward ? step.edge.coords : [...step.edge.coords].reverse();
    for (const p of part) {
      const last = points[points.length - 1];
      if (!last || KEY(last) !== KEY(p)) points.push([p[0], p[1]]);
    }
  }
  return points;
}

function makeDistancePath(points) {
  const positions = points.map(([lat, lon]) => Cesium.Cartesian3.fromDegrees(lon, lat, TRAIN_ALTITUDE));
  const cumulative = [0];
  for (let i = 1; i < positions.length; i++) {
    cumulative.push(cumulative[i - 1] + Cesium.Cartesian3.distance(positions[i - 1], positions[i]));
  }
  return { positions, cumulative, length: cumulative[cumulative.length - 1] || 0 };
}

function samplePath(path, distance) {
  const d = ((distance % path.length) + path.length) % path.length;
  let lo = 0, hi = path.cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (path.cumulative[mid] < d) lo = mid + 1; else hi = mid;
  }
  const i = Math.max(1, lo);
  const a = path.positions[i - 1], b = path.positions[i];
  const span = path.cumulative[i] - path.cumulative[i - 1];
  const t = span > 0 ? (d - path.cumulative[i - 1]) / span : 0;
  return {
    position: Cesium.Cartesian3.lerp(a, b, t, new Cesium.Cartesian3()),
    next: b
  };
}

function headingAt(path, distance) {
  const a = samplePath(path, distance).position;
  const b = samplePath(path, distance + 8).position;
  const ca = Cesium.Cartographic.fromCartesian(a);
  const cb = Cesium.Cartographic.fromCartesian(b);
  const dLon = Cesium.Math.negativePiToPi(cb.longitude - ca.longitude);
  return Math.atan2(Math.sin(dLon) * Math.cos(cb.latitude),
    Math.cos(ca.latitude) * Math.sin(cb.latitude) -
    Math.sin(ca.latitude) * Math.cos(cb.latitude) * Math.cos(dLon));
}

export async function addMoscowMetroPilot(viewer, onEnter, onStatus) {
  const { tracks, stations } = await loadMetroData();
  if (viewer.isDestroyed()) return () => {};
  const { graph } = buildTrackGraph(tracks);
  const lineStations = stations.filter(s => String(s.line).split(",").map(x => x.trim()).includes("1"));
  const mapped = lineStations.map(station => ({ station, match: nearestGraphNode(graph, station) }))
    .filter(x => x.match);
  if (mapped.length < 2) throw new Error("Не удалось сопоставить станции с геометрией красной линии.");
  let pair = null;
  let points = null;
  let farthest = 0;
  for (let i = 0; i < mapped.length; i++) for (let j = i + 1; j < mapped.length; j++) {
    const candidate = shortestTrack(graph, mapped[i].match.key, mapped[j].match.key);
    if (!candidate || candidate.length < 3) continue;
    const length = makeDistancePath(candidate).length;
    if (length > farthest) { farthest = length; pair = [mapped[i], mapped[j]]; points = candidate; }
  }
  if (!pair || !points) throw new Error("Не найден непрерывный участок красной линии между станциями.");
  const path = makeDistancePath(points);
  if (path.length < 1000) throw new Error("Маршрут метро получился слишком коротким.");
  const stopDistances = mapped.map(({ station }) => {
    const p = Cesium.Cartesian3.fromDegrees(station.lon, station.lat, TRAIN_ALTITUDE);
    let best = { distance: Infinity, along: 0 };
    for (let i = 0; i < path.positions.length; i++) {
      const d = Cesium.Cartesian3.distance(p, path.positions[i]);
      if (d < best.distance) best = { distance: d, along: path.cumulative[i] };
    }
    return { name: station.name, along: best.along, distance: best.distance };
  }).filter(s => s.distance < 450).sort((a, b) => a.along - b.along);

  onStatus?.("Загружается тестовый поезд Сокольнической линии…");
  const tileset = await Cesium.Cesium3DTileset.fromIonAssetId(ASSET_ID);
  if (viewer.isDestroyed()) { tileset.destroy(); return () => {}; }
  tileset.maximumScreenSpaceError = 2;
  tileset.maximumMemoryUsage = 128;
  tileset.__moscowMetroTrain = true;
  viewer.scene.primitives.add(tileset);
  const sourceCenter = Cesium.Cartesian3.clone(tileset.boundingSphere.center);
  const sourceFrame = Cesium.Transforms.eastNorthUpToFixedFrame(sourceCenter);
  const inverseSourceFrame = Cesium.Matrix4.inverse(sourceFrame, new Cesium.Matrix4());

  let travelled = 0;
  let lastTime = performance.now();
  let dwellUntil = 0;
  let stopIndex = 0;
  let currentPosition = null;
  let currentHeading = 0;
  let currentFrame = null;

  // A floating, depth-test-independent marker makes the moving train easy to find
  // even while the 3D Tiles model is below the terrain surface.
  const markerPosition = new Cesium.CallbackProperty(() => {
    if (!currentPosition) return Cesium.Cartesian3.fromDegrees(37.620, 55.750, 260);
    const up = Cesium.Cartesian3.normalize(currentPosition, new Cesium.Cartesian3());
    return Cesium.Cartesian3.add(
      currentPosition,
      Cesium.Cartesian3.multiplyByScalar(up, 90, new Cesium.Cartesian3()),
      new Cesium.Cartesian3()
    );
  }, false);
  const trainMarker = viewer.entities.add({
    name: "Поезд Московского метро",
    position: markerPosition,
    point: {
      pixelSize: 13,
      color: Cesium.Color.fromCssColorString("#ff3030"),
      outlineColor: Cesium.Color.WHITE,
      outlineWidth: 3,
      disableDepthTestDistance: Number.POSITIVE_INFINITY
    },
    label: {
      text: "ПОЕЗД МЕТРО\nНАЖМИ, ЧТОБЫ ВОЙТИ",
      font: "bold 15px sans-serif",
      fillColor: Cesium.Color.WHITE,
      outlineColor: Cesium.Color.BLACK,
      outlineWidth: 4,
      style: Cesium.LabelStyle.FILL_AND_OUTLINE,
      showBackground: true,
      backgroundColor: Cesium.Color.fromCssColorString("#b51f2a").withAlpha(0.94),
      backgroundPadding: new Cesium.Cartesian2(12, 8),
      pixelOffset: new Cesium.Cartesian2(0, -25),
      verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      scaleByDistance: new Cesium.NearFarScalar(500, 1.15, 120000, 0.75)
    }
  });
  let lastCameraFrame = null;
  let entered = false;
  let frame = 0;
  let alive = true;
  const tick = now => {
    if (!alive || viewer.isDestroyed()) return;
    const dt = Math.min((now - lastTime) / 1000, 0.1);
    lastTime = now;
    if (now >= dwellUntil) {
      travelled = (travelled + SPEED * dt) % path.length;
      const nextStop = stopDistances.find((s, i) => i >= stopIndex && s.along >= travelled);
      if (nextStop && nextStop.along - travelled < SPEED * dt + 1.5) {
        travelled = nextStop.along;
        dwellUntil = now + DWELL_SECONDS * 1000;
        stopIndex = (stopDistances.indexOf(nextStop) + 1) % Math.max(stopDistances.length, 1);
        onStatus?.("Тестовый поезд: остановка «" + nextStop.name + "»");
      }
    }
    const sample = samplePath(path, travelled);
    currentPosition = sample.position;
    currentHeading = headingAt(path, travelled);
    const targetFrame = Cesium.Transforms.headingPitchRollToFixedFrame(
      currentPosition, new Cesium.HeadingPitchRoll(currentHeading, 0, 0)
    );
    const transform = Cesium.Matrix4.multiply(targetFrame, inverseSourceFrame, new Cesium.Matrix4());
    tileset.modelMatrix = transform;
    currentFrame = targetFrame;
    if (entered && lastCameraFrame) {
      const inversePrevious = Cesium.Matrix4.inverse(lastCameraFrame, new Cesium.Matrix4());
      const localPosition = Cesium.Matrix4.multiplyByPoint(inversePrevious, viewer.camera.positionWC, new Cesium.Cartesian3());
      const localDirection = Cesium.Matrix4.multiplyByPointAsVector(inversePrevious, viewer.camera.directionWC, new Cesium.Cartesian3());
      const localUp = Cesium.Matrix4.multiplyByPointAsVector(inversePrevious, viewer.camera.upWC, new Cesium.Cartesian3());
      const carriedPosition = Cesium.Matrix4.multiplyByPoint(targetFrame, localPosition, new Cesium.Cartesian3());
      const carriedDirection = Cesium.Cartesian3.normalize(Cesium.Matrix4.multiplyByPointAsVector(targetFrame, localDirection, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      const carriedUp = Cesium.Cartesian3.normalize(Cesium.Matrix4.multiplyByPointAsVector(targetFrame, localUp, new Cesium.Cartesian3()), new Cesium.Cartesian3());
      viewer.camera.setView({ destination: carriedPosition, orientation: { direction: carriedDirection, up: carriedUp } });
      lastCameraFrame = Cesium.Matrix4.clone(targetFrame, lastCameraFrame);
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);

  const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
  handler.setInputAction(evt => {
    const picked = viewer.scene.pick(evt.position);
    if (!picked) return;
    const object = picked.primitive || picked.tileset || picked.content?.tileset;
    if (picked.id === trainMarker || object === tileset || picked.tileset === tileset || picked.content?.tileset === tileset) {
      entered = true;
      onEnter?.({ enter: true, exit: () => { entered = false; lastCameraFrame = null; } });
      if (currentFrame) {
        const interiorOffset = Cesium.Matrix4.multiplyByPoint(currentFrame, new Cesium.Cartesian3(0, 0, 1.7), new Cesium.Cartesian3());
        viewer.camera.setView({ destination: interiorOffset, orientation: { heading: currentHeading, pitch: 0, roll: 0 } });
        lastCameraFrame = Cesium.Matrix4.clone(currentFrame, new Cesium.Matrix4());
      }
    }
  }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

  onStatus?.("Тестовый поезд движется по геометрии красной линии метро.");
  return () => {
    alive = false;
    cancelAnimationFrame(frame);
    handler.destroy();
    if (!viewer.isDestroyed()) {
      viewer.scene.primitives.remove(tileset);
      viewer.entities.remove(trainMarker);
    }
  };
}
