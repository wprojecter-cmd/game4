import * as Cesium from "cesium";

const ASSET_ID = 6224060;
const DATA_ROOT = "https://raw.githubusercontent.com/mangtronix/moscow_metro_p5/main/";
const SPEED = 10.5;
const DWELL_SECONDS = 9;
const TRAINS_PER_BRANCH = 3;
const LOAD_RADIUS = 8500;
const UNLOAD_RADIUS = 10500;
const MAX_LOADED_TRAINS = 7;
const GROUND_OFFSET = 0.8;
const KEY = p => `${Number(p[0]).toFixed(5)},${Number(p[1]).toFixed(5)}`;
const STATION_TRACK_COLORS = {
  "#ffcd1c": "yellow", "#4fb04f": "darkgreen", "#f07e23": "orange",
  "#1ebcef": "lightblue", "#adacac": "gray", "#78c7c9": "#82c0c0",
  "#943e90": "#943e90", "#0072ba": "blue", "#a35539": "brown",
  "#e42313": "red", "#bac8e8": "#bac8e8", "#bed12c": "#b4d445",
  "#007763": "#03795f", "#f088b6": "lightgreen"
};
const IGNORED_TRACK_COLORS = new Set(["#888888"]);

async function loadMetroData() {
  const [tracksResponse, stationsResponse] = await Promise.all([
    fetch(DATA_ROOT + "moscow_metro_lines_cache.json"),
    fetch(DATA_ROOT + "moscow_metro_stations.json")
  ]);
  if (!tracksResponse.ok || !stationsResponse.ok) {
    throw new Error("Не удалось загрузить геометрию веток Московского метро.");
  }
  const [tracks, stations] = await Promise.all([tracksResponse.json(), stationsResponse.json()]);
  return { tracks, stations };
}

function segmentLength(coords) {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += Cesium.Cartesian3.distance(
      Cesium.Cartesian3.fromDegrees(coords[i - 1][1], coords[i - 1][0]),
      Cesium.Cartesian3.fromDegrees(coords[i][1], coords[i][0])
    );
  }
  return total;
}

// Split every colored line graph into continuous track branches. Each source
// segment is consumed once, so branches do not get silently replaced by one
// arbitrarily selected end-to-end route.
function buildBranchRoutes(tracks) {
  const graphs = new Map();
  for (const segment of tracks) {
    const color = String(segment.color || "").toLowerCase();
    if (IGNORED_TRACK_COLORS.has(color) || !Array.isArray(segment.coords) || segment.coords.length < 2) continue;
    const a = KEY(segment.coords[0]);
    const b = KEY(segment.coords[segment.coords.length - 1]);
    if (a === b) continue;
    let graph = graphs.get(color);
    if (!graph) graphs.set(color, graph = new Map());
    const edge = { a, b, coords: segment.coords, used: false };
    if (!graph.has(a)) graph.set(a, []);
    if (!graph.has(b)) graph.set(b, []);
    graph.get(a).push({ node: b, edge });
    graph.get(b).push({ node: a, edge });
  }

  const routes = [];
  for (const [color, graph] of graphs) {
    const walk = (start, first) => {
      const points = [];
      let node = start;
      let step = first;
      let guard = 0;
      while (step && !step.edge.used && guard++ < graph.size + 4) {
        step.edge.used = true;
        const coords = step.edge.a === node ? step.edge.coords : [...step.edge.coords].reverse();
        for (const point of coords) {
          if (!points.length || KEY(points[points.length - 1]) !== KEY(point)) points.push([point[0], point[1]]);
        }
        node = step.node;
        const adjacent = graph.get(node) || [];
        if (adjacent.length !== 2) break;
        step = adjacent.find(candidate => !candidate.edge.used);
      }
      const length = segmentLength(points);
      if (points.length > 1 && length >= 1500) routes.push({ color, points, length });
    };

    // Start at endpoints and junctions, then consume any remaining closed loops.
    for (const [node, edges] of graph) {
      if (edges.length === 2) continue;
      for (const edge of edges) if (!edge.edge.used) walk(node, edge);
    }
    for (const [node, edges] of graph) {
      for (const edge of edges) if (!edge.edge.used) walk(node, edge);
    }
  }
  return routes.sort((a, b) => b.length - a.length);
}

async function sampleGroundHeights(viewer, points) {
  const waitUntil = Date.now() + 18000;
  while (!viewer.isDestroyed() &&
    viewer.terrainProvider instanceof Cesium.EllipsoidTerrainProvider &&
    Date.now() < waitUntil) {
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  if (viewer.isDestroyed()) return points.map(() => 155 + GROUND_OFFSET);
  const provider = viewer.terrainProvider;
  const heights = [];
  for (let start = 0; start < points.length; start += 100) {
    const batch = points.slice(start, start + 100).map(([lat, lon]) =>
      Cesium.Cartographic.fromDegrees(lon, lat)
    );
    try {
      const sampled = await Cesium.sampleTerrainMostDetailed(provider, batch);
      for (const p of sampled) heights.push((Number.isFinite(p.height) ? p.height : 155) + GROUND_OFFSET);
    } catch (error) {
      console.warn("Metro ground-height sampling failed; using approximate Moscow elevation.", error);
      for (let i = 0; i < batch.length; i++) heights.push(155 + GROUND_OFFSET);
    }
  }
  return heights;
}

function makeDistancePath(points, heights) {
  const positions = points.map(([lat, lon], i) =>
    Cesium.Cartesian3.fromDegrees(lon, lat, heights[i] ?? 155 + GROUND_OFFSET)
  );
  const cumulative = [0];
  for (let i = 1; i < positions.length; i++) {
    cumulative.push(cumulative[i - 1] + Cesium.Cartesian3.distance(positions[i - 1], positions[i]));
  }
  return { positions, cumulative, length: cumulative[cumulative.length - 1] || 0 };
}

function samplePath(path, distance) {
  const d = Cesium.Math.clamp(distance, 0, path.length);
  let lo = 0, hi = path.cumulative.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (path.cumulative[mid] < d) lo = mid + 1;
    else hi = mid;
  }
  const i = Math.max(1, lo);
  const a = path.positions[i - 1], b = path.positions[i];
  const span = path.cumulative[i] - path.cumulative[i - 1];
  const t = span > 0 ? (d - path.cumulative[i - 1]) / span : 0;
  return Cesium.Cartesian3.lerp(a, b, t, new Cesium.Cartesian3());
}

function headingAt(path, distance, direction) {
  const a = samplePath(path, distance);
  const b = samplePath(path, Cesium.Math.clamp(distance + direction * 8, 0, path.length));
  const ca = Cesium.Cartographic.fromCartesian(a);
  const cb = Cesium.Cartographic.fromCartesian(b);
  const dLon = Cesium.Math.negativePiToPi(cb.longitude - ca.longitude);
  return Math.atan2(Math.sin(dLon) * Math.cos(cb.latitude),
    Math.cos(ca.latitude) * Math.sin(cb.latitude) -
    Math.sin(ca.latitude) * Math.cos(cb.latitude) * Math.cos(dLon));
}

function stationStops(path, stations, routeColor) {
  const relevant = stations.filter(station =>
    (station.lineColors || []).some(c => STATION_TRACK_COLORS[String(c).toLowerCase()] === routeColor)
  );
  const stops = [];
  for (const station of relevant) {
    let best = { distance: Infinity, along: 0 };
    const p = Cesium.Cartesian3.fromDegrees(station.lon, station.lat, 155);
    for (let i = 0; i < path.positions.length; i++) {
      const d = Cesium.Cartesian3.distance(p, path.positions[i]);
      if (d < best.distance) best = { distance: d, along: path.cumulative[i] };
    }
    if (best.distance < 500) stops.push({ name: station.name, along: best.along });
  }
  return stops.sort((a, b) => a.along - b.along);
}

function createTrain(route, path, stops, index) {
  const fraction = (index + 1) / (TRAINS_PER_BRANCH + 1);
  return {
    route, path, stops, index,
    progress: path.length * fraction,
    direction: index % 2 === 1 ? -1 : 1,
    dwellUntil: 0,
    lastStop: "",
    position: samplePath(path, path.length * fraction),
    heading: 0,
    frame: null,
    tileset: null,
    loading: false,
    entered: false,
    lastCameraFrame: null,
    inverseSourceFrame: null,
    labelEntity: null
  };
}

function updateTrainPosition(train) {
  train.position = samplePath(train.path, train.progress);
  train.heading = headingAt(train.path, train.progress, train.direction);
  train.frame = Cesium.Transforms.headingPitchRollToFixedFrame(
    train.position, new Cesium.HeadingPitchRoll(train.heading, 0, 0)
  );
  if (train.tileset && train.inverseSourceFrame) {
    train.tileset.modelMatrix = Cesium.Matrix4.multiply(
      train.frame, train.inverseSourceFrame, new Cesium.Matrix4()
    );
  }
}

function distanceToCamera(viewer, train) {
  return Cesium.Cartesian3.distance(viewer.camera.positionWC, train.position);
}

async function loadTrainModel(viewer, train, isAlive) {
  if (train.loading || train.tileset || !isAlive()) return;
  train.loading = true;
  try {
    const tileset = await Cesium.Cesium3DTileset.fromIonAssetId(ASSET_ID);
    if (!isAlive() || viewer.isDestroyed()) {
      tileset.destroy();
      return;
    }
    tileset.maximumScreenSpaceError = 2;
    tileset.maximumMemoryUsage = 48;
    tileset.__moscowMetroTrain = train;
    const sourceCenter = Cesium.Cartesian3.clone(tileset.boundingSphere.center);
    const sourceFrame = Cesium.Transforms.eastNorthUpToFixedFrame(sourceCenter);
    train.inverseSourceFrame = Cesium.Matrix4.inverse(sourceFrame, new Cesium.Matrix4());
    train.tileset = tileset;
    viewer.scene.primitives.add(tileset);
    train.labelEntity = viewer.entities.add({
      name: `Поезд метро · ветка ${train.route.number} · поезд ${train.index + 1}`,
      position: new Cesium.CallbackProperty(() => {
        if (!train.frame) return train.position;
        return Cesium.Matrix4.multiplyByPoint(
          train.frame, new Cesium.Cartesian3(0, 0, 5), new Cesium.Cartesian3()
        );
      }, false),
      // A small point makes the moving label entity reliably pickable,
      // matching the previously working clickable train marker.
      point: {
        pixelSize: 10,
        color: Cesium.Color.fromCssColorString("#ff3030"),
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY
      },
      label: {
        text: `МЕТРО · ВЕТКА ${train.route.number} · ПОЕЗД ${train.index + 1}`,
        font: "bold 13px sans-serif",
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 3,
        showBackground: true,
        backgroundColor: Cesium.Color.fromBytes(20, 30, 42, 210),
        backgroundPadding: new Cesium.Cartesian2(7, 5),
        pixelOffset: new Cesium.Cartesian2(0, -12),
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        disableDepthTestDistance: 1200,
        distanceDisplayCondition: new Cesium.DistanceDisplayCondition(0, 12000),
        scaleByDistance: new Cesium.NearFarScalar(100, 1, 9000, 0.65)
      }
    });
    // Let clicks on the visible label enter the same train as clicks on its 3D tileset.
    train.labelEntity.__moscowMetroTrain = train;
    updateTrainPosition(train);
  } catch (error) {
    console.error("Metro train model failed to load:", error);
  } finally {
    train.loading = false;
  }
}

function unloadTrain(viewer, train) {
  if (!train.tileset || train.entered || viewer.isDestroyed()) return;
  viewer.scene.primitives.remove(train.tileset);
  if (train.labelEntity) viewer.entities.remove(train.labelEntity);
  train.labelEntity = null;
  train.tileset = null;
  train.inverseSourceFrame = null;
}

export async function addMoscowMetroPilot(viewer, onEnter, onStatus) {
  const { tracks, stations } = await loadMetroData();
  if (viewer.isDestroyed()) return () => {};
  const branches = buildBranchRoutes(tracks);
  if (!branches.length) throw new Error("В данных метро не найдены непрерывные ветки.");

  const trains = [];
  let branchNumber = 0;
  for (const branch of branches) {
    const heights = await sampleGroundHeights(viewer, branch.points);
    if (viewer.isDestroyed()) return () => {};
    const path = makeDistancePath(branch.points, heights);
    if (path.length < 1500) continue;
    const stops = stationStops(path, stations, branch.color);
    for (let i = 0; i < TRAINS_PER_BRANCH; i++) {
      trains.push(createTrain({ ...branch, number: ++branchNumber }, path, stops, i));
    }
  }
  if (!trains.length) throw new Error("Не удалось построить маршруты для поездов метро.");

  onStatus?.(`Подготовлено веток метро: ${branches.length}. Поезда подгружаются рядом с игроком.`);

  let alive = true;
  let lastTime = performance.now();
  let lastStreamingCheck = 0;
  let frame = 0;
  let activeTrain = null;

  const tick = now => {
    if (!alive || viewer.isDestroyed()) return;
    const dt = Math.min((now - lastTime) / 1000, 0.08);
    lastTime = now;

    for (const train of trains) {
      if (now >= train.dwellUntil) {
        const nextProgress = train.progress + train.direction * SPEED * dt;
        const reachedEnd = nextProgress >= train.path.length || nextProgress <= 0;
        if (reachedEnd) {
          train.progress = Cesium.Math.clamp(nextProgress, 0, train.path.length);
          train.direction *= -1;
          train.dwellUntil = now + 1800;
          train.lastStop = "";
        } else {
          train.progress = nextProgress;
          const nextStop = train.stops.find(stop =>
            (train.direction > 0 && stop.along > train.progress && stop.along - train.progress < SPEED * dt + 1.2) ||
            (train.direction < 0 && stop.along < train.progress && train.progress - stop.along < SPEED * dt + 1.2)
          );
          if (nextStop && train.lastStop !== nextStop.name) {
            train.progress = nextStop.along;
            train.dwellUntil = now + DWELL_SECONDS * 1000;
            train.lastStop = nextStop.name;
          }
        }
      }
      updateTrainPosition(train);

      if (train.entered && train.lastCameraFrame && train.frame) {
        const inversePrevious = Cesium.Matrix4.inverse(train.lastCameraFrame, new Cesium.Matrix4());
        const localPosition = Cesium.Matrix4.multiplyByPoint(inversePrevious, viewer.camera.positionWC, new Cesium.Cartesian3());
        const localDirection = Cesium.Matrix4.multiplyByPointAsVector(inversePrevious, viewer.camera.directionWC, new Cesium.Cartesian3());
        const localUp = Cesium.Matrix4.multiplyByPointAsVector(inversePrevious, viewer.camera.upWC, new Cesium.Cartesian3());
        const carriedPosition = Cesium.Matrix4.multiplyByPoint(train.frame, localPosition, new Cesium.Cartesian3());
        const carriedDirection = Cesium.Cartesian3.normalize(Cesium.Matrix4.multiplyByPointAsVector(train.frame, localDirection, new Cesium.Cartesian3()), new Cesium.Cartesian3());
        const carriedUp = Cesium.Cartesian3.normalize(Cesium.Matrix4.multiplyByPointAsVector(train.frame, localUp, new Cesium.Cartesian3()), new Cesium.Cartesian3());
        viewer.camera.setView({ destination: carriedPosition, orientation: { direction: carriedDirection, up: carriedUp } });
        train.lastCameraFrame = Cesium.Matrix4.clone(train.frame, train.lastCameraFrame);
      }
    }

    if (now - lastStreamingCheck > 650) {
      lastStreamingCheck = now;
      const camera = viewer.camera.positionWC;
      const candidates = trains.map(train => ({
        train,
        distance: Cesium.Cartesian3.distance(camera, train.position)
      })).sort((a, b) => a.distance - b.distance);
      const keep = new Set(candidates.filter(x =>
        x.distance < UNLOAD_RADIUS && (x.train.tileset || x.train.loading)
      ).map(x => x.train));
      for (const item of candidates) {
        if (keep.size >= MAX_LOADED_TRAINS) break;
        if (item.distance <= LOAD_RADIUS) keep.add(item.train);
      }
      for (const train of trains) {
        if (keep.has(train) || train.entered) {
          if (!train.tileset && !train.loading) loadTrainModel(viewer, train, () => alive);
        } else {
          unloadTrain(viewer, train);
        }
      }
    }
    frame = requestAnimationFrame(tick);
  };
  frame = requestAnimationFrame(tick);

  // Resolve marker clicks in screen space, without triggering Cesium's GPU picking pass.
  const enterTrain = train => {
    if (!train || !train.frame || !train.tileset) return false;
    if (activeTrain && activeTrain !== train) {
      activeTrain.entered = false;
      activeTrain.lastCameraFrame = null;
    }
    activeTrain = train;
    train.entered = true;

    const interior = Cesium.Matrix4.multiplyByPoint(
      train.frame, new Cesium.Cartesian3(0, 0, 1.7), new Cesium.Cartesian3()
    );
    viewer.camera.setView({
      destination: interior,
      orientation: { heading: train.heading, pitch: 0, roll: 0 }
    });
    train.lastCameraFrame = Cesium.Matrix4.clone(train.frame, new Cesium.Matrix4());

    onEnter?.({
      enter: true,
      exit: () => {
        train.entered = false;
        train.lastCameraFrame = null;
        if (activeTrain === train) activeTrain = null;
      }
    });
    return true;
  };

  const handleTrainMarkerClick = position => {
    if (!position || viewer.isDestroyed()) return false;
    let nearestTrain = null;
    let nearestDistance = 34;
    for (const train of trains) {
      if (!train.labelEntity || !train.frame || !train.tileset) continue;
      const markerWorld = Cesium.Matrix4.multiplyByPoint(
        train.frame, new Cesium.Cartesian3(0, 0, 5), new Cesium.Cartesian3()
      );
      const markerScreen = Cesium.SceneTransforms.worldToWindowCoordinates(viewer.scene, markerWorld);
      if (!markerScreen) continue;
      const distance = Math.hypot(markerScreen.x - position.x, markerScreen.y - position.y);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestTrain = train;
      }
    }
    return nearestTrain ? enterTrain(nearestTrain) : false;
  };

  viewer.__moscowMetroHandleClick = handleTrainMarkerClick;

  onStatus?.(`Поезда движутся по ${branches.length} участкам веток метро. Загружаются только ближайшие составы.`);
  return () => {
    alive = false;
    cancelAnimationFrame(frame);
    if (viewer.__moscowMetroHandleClick === handleTrainMarkerClick) {
      delete viewer.__moscowMetroHandleClick;
    }
    if (!viewer.isDestroyed()) {
      for (const train of trains) {
        if (train.tileset) viewer.scene.primitives.remove(train.tileset);
        if (train.labelEntity) viewer.entities.remove(train.labelEntity);
        train.labelEntity = null;
        train.tileset = null;
      }
    }
  };
}
