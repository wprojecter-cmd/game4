(() => {
  const TOKEN_KEY = "tuman.cesiumToken";
  let menu = null, panel = null, viewer = null, frame = 0, keys = new Set(), active = false;
  let satelliteObjectUrls = [], satellitePostRenderRemove = null, satelliteLastBounds = null, satelliteLastCamera = null, satelliteRequestId = 0, satelliteCurrentImageUrl = null, satelliteRefreshBusy = false, satelliteRefreshPending = false;
  let pointerMove = null, keyDown = null, keyUp = null, satelliteRefreshTimer = 0;
  const css = [
    '#tuman3d-menu{position:fixed;z-index:10001;min-width:176px;padding:6px;background:#151b20;border:1px solid #59634d;border-radius:8px;box-shadow:0 12px 32px #0009}',
    '#tuman3d-menu button,#tuman3d-toolbar button,#tuman3d-token button{font:600 13px Arial,sans-serif;cursor:pointer;border:1px solid #68764f;border-radius:6px;background:#34452d;color:#f3eedc;padding:9px 13px}',
    '#tuman3d-menu button{width:100%;text-align:left}',
    '#tuman3d-panel{position:fixed;inset:0;z-index:10000;background:#0b1014;color:#e8e5d8;font:14px Arial,sans-serif}',
    '#tuman3d-toolbar{position:absolute;z-index:2;top:0;left:0;right:0;height:52px;display:flex;align-items:center;gap:12px;padding:0 14px;background:#151b20;border-bottom:1px solid #46513e;box-sizing:border-box}',
    '#tuman3d-toolbar strong{font-size:14px;letter-spacing:.06em}',
    '#tuman3d-toolbar .hint{font-size:12px;color:#b8b5a8;flex:1}',
    '#tuman3d-toolbar button{background:#252d27}',
    '#tuman3d-scene{position:absolute;inset:52px 0 0}',
    '#tuman3d-token{position:absolute;z-index:3;inset:52px 0 0;display:grid;place-items:center;background:#0b1014}',
    '#tuman3d-token[hidden]{display:none}',
    '#tuman3d-token-card{width:min(460px,calc(100% - 36px));padding:24px;background:#171e20;border:1px solid #59634d;border-radius:10px;box-sizing:border-box}',
    '#tuman3d-token-card h2{margin:0 0 10px;font-size:19px}',
    '#tuman3d-token-card p{color:#b9b9ad;line-height:1.5;font-size:13px}',
    '#tuman3d-token-card input{box-sizing:border-box;width:100%;padding:12px;border:1px solid #56614b;border-radius:6px;background:#0d1315;color:#fff;font:13px monospace;margin:8px 0 12px}',
    '#tuman3d-token-card button{width:100%}',
    '#tuman3d-status{position:absolute;z-index:4;left:14px;bottom:14px;padding:8px 11px;border-radius:6px;background:#111a;max-width:min(600px,90vw);font-size:12px;color:#e5dfc9;pointer-events:none}',
    '#tuman3d-scene canvas{outline:none}'
  ].join("");
  function styles() {
    if (document.getElementById("tuman3d-style")) return;
    const s = document.createElement("style"); s.id = "tuman3d-style"; s.textContent = css; document.head.appendChild(s);
  }
  function closeMenu() { if (menu) { menu.remove(); menu = null; } }
  function inverseProject(grid, x, y) {
    const p = grid && grid.proj;
    if (!p) throw new Error("Нет географической проекции карты.");
    const rad = Math.PI / 180;
    const p1 = p.parallels[0] * rad, p2 = p.parallels[1] * rad;
    const n = Math.abs(p1-p2) < 1e-9 ? Math.sin(p1) :
      Math.log(Math.cos(p1)/Math.cos(p2)) /
      Math.log(Math.tan(Math.PI/4+p2/2)/Math.tan(Math.PI/4+p1/2));
    const F = Math.cos(p1) * Math.pow(Math.tan(Math.PI/4+p1/2),n) / n;
    const rho0 = F / Math.pow(Math.tan(Math.PI/4+p.center[1]*rad/2),n);
    const centerY = F-rho0;
    const X = (x*grid.cell+grid.x0)/p.scale;
    const Y = centerY-(y*grid.cell+grid.y0)/p.scale;
    const dy = F-Y, rho = Math.hypot(X,dy);
    if (!Number.isFinite(rho) || rho <= 0) throw new Error("Не удалось преобразовать координаты.");
    const theta = Math.atan2(X,dy);
    const lat = (2*Math.atan(Math.exp(Math.log(F/rho)/n))-Math.PI/2)/rad;
    const lon = theta/n/rad-p.rotate[0];
    return [lon,lat];
  }
  function setStatus(message) {
    const el = document.getElementById("tuman3d-status");
    if (el) el.textContent = message;
  }
  function loadCesium() {
    // Tuman requires Cesium 1.130 for OSM 3D Tileset imageryLayers.
    // Do not accept an older global Cesium instance loaded by another page module.
    if (window.Cesium && window.Cesium.VERSION === "1.130") {
      return Promise.resolve(window.Cesium);
    }
    if (window.__tumanCesiumLoading) return window.__tumanCesiumLoading;
    window.__tumanCesiumLoading = new Promise((resolve,reject) => {
      if (!document.querySelector('link[data-tuman-cesium]')) {
        const link = document.createElement("link");
        link.rel = "stylesheet"; link.dataset.tumanCesium = "1";
        link.href = "https://cesium.com/downloads/cesiumjs/releases/1.130/Build/Cesium/Widgets/widgets.css";
        document.head.appendChild(link);
      }
      const script = document.createElement("script");
      script.src = "https://cesium.com/downloads/cesiumjs/releases/1.130/Build/Cesium/Cesium.js";
      script.onload = () => window.Cesium ? resolve(window.Cesium) : reject(new Error("CesiumJS не создал глобальный объект."));
      script.onerror = () => reject(new Error("Не удалось загрузить CesiumJS. Проверь подключение к интернету."));
      document.head.appendChild(script);
    });
    return window.__tumanCesiumLoading;
  }
  function addFrontLine(C, mapView, grid, v) {
    const data = mapView.front, len = Math.min(mapView.frontLen || 0, data ? data.length : 0);
    if (!data || len < 4) return 0;
    const collection = v.scene.primitives.add(new C.PolylineCollection());
    let count = 0;
    for (let i=0; i+3<len; i+=4) {
      try {
        const a = inverseProject(grid,data[i],data[i+1]);
        const b = inverseProject(grid,data[i+2],data[i+3]);
        if (![a[0],a[1],b[0],b[1]].every(Number.isFinite)) continue;
        collection.add({
          positions:[C.Cartesian3.fromDegrees(a[0],a[1],4),C.Cartesian3.fromDegrees(b[0],b[1],4)],
          width:3,
          material:C.Material.fromType(C.Material.ColorType,{color:C.Color.fromCssColorString("#ffd34d").withAlpha(.96)})
        });
        count++;
      } catch (_) {}
    }
    return count;
  }
  function stopControls() {
    active = false; keys.clear();
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (pointerMove) document.removeEventListener("mousemove",pointerMove);
    if (keyDown) document.removeEventListener("keydown",keyDown);
    if (keyUp) document.removeEventListener("keyup",keyUp);
    if (document.pointerLockElement) document.exitPointerLock();
  }
  function startControls(C, v, status) {
    active = true;
    const camera = v.camera;
    pointerMove = e => {
      if (document.pointerLockElement !== document.getElementById("tuman3d-scene")) return;
      camera.lookRight(-e.movementX*.002);
      camera.lookUp(e.movementY*.002);
    };
    keyDown = e => {
      if (["KeyW","KeyA","KeyS","KeyD","ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.code)) { keys.add(e.code); e.preventDefault(); }
    };
    keyUp = e => keys.delete(e.code);
    document.addEventListener("mousemove",pointerMove);
    document.addEventListener("keydown",keyDown);
    document.addEventListener("keyup",keyUp);
    let last = performance.now();
    const tick = now => {
      if (!active || !viewer) return;
      const dt = Math.min(.05,(now-last)/1000); last=now;
      const speed = keys.has("ShiftLeft") || keys.has("ShiftRight") ? 24 : 7;
      if (keys.has("KeyW")||keys.has("ArrowUp")) camera.moveForward(speed*dt);
      if (keys.has("KeyS")||keys.has("ArrowDown")) camera.moveBackward(speed*dt);
      if (keys.has("KeyA")||keys.has("ArrowLeft")) camera.moveLeft(speed*dt);
      if (keys.has("KeyD")||keys.has("ArrowRight")) camera.moveRight(speed*dt);
      const carto = camera.positionCartographic;
      if (carto) {
        let ground = null;
        try { ground = v.scene.sampleHeight ? v.scene.sampleHeight(carto) : null; } catch (_) {}
        if (ground == null && v.scene.globe && v.scene.globe.show) ground = v.scene.globe.getHeight(carto);
        if (ground != null && carto.height < ground+1.7) {
          camera.setView({destination:C.Cartesian3.fromRadians(carto.longitude,carto.latitude,ground+1.7),orientation:{heading:camera.heading,pitch:camera.pitch,roll:camera.roll}});
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    status.textContent = "WASD — движение · мышь — обзор · Shift — быстрее. Нажми «Захватить мышь».";
  }
  function getVisibleSatelliteBounds(C, v, context) {
    const rect = v.camera.computeViewRectangle(v.scene.globe.ellipsoid);
    let west, south, east, north;
    if (rect && [rect.west,rect.south,rect.east,rect.north].every(Number.isFinite)) {
      west = C.Math.toDegrees(rect.west);
      south = C.Math.toDegrees(rect.south);
      east = C.Math.toDegrees(rect.east);
      north = C.Math.toDegrees(rect.north);
      if (east < west) east += 360;
    } else {
      const latSpan = 0.06;
      const lonSpan = latSpan / Math.max(0.25, Math.cos(context.lat * Math.PI / 180));
      west = context.lon-lonSpan/2; east = context.lon+lonSpan/2;
      south = context.lat-latSpan/2; north = context.lat+latSpan/2;
    }
    const lonSpan = Math.max(0.002, east-west);
    const latSpan = Math.max(0.002, north-south);
    const padLon = lonSpan*0.35, padLat = latSpan*0.35;
    west -= padLon; east += padLon;
    south = Math.max(-85, south-padLat);
    north = Math.min(85, north+padLat);
    // Keep the ArcGIS export request bounded; the next camera update will refresh it as needed.
    if (east-west > 35) { const c=(west+east)/2; west=c-17.5; east=c+17.5; }
    return {west,south,east,north};
  }
  function satelliteImageUrl(bounds) {
    const params = new URLSearchParams({
      bbox: [bounds.west,bounds.south,bounds.east,bounds.north].join(","),
      bboxSR: "4326", imageSR: "4326", size: "2048,2048",
      format: "jpg", f: "image"
    });
    return "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/export?" + params.toString();
  }
  async function preloadSatelliteImage(bounds) {
    const url = satelliteImageUrl(bounds);
    const response = await fetch(url, {mode:"cors", cache:"force-cache"});
    if (!response.ok) throw new Error("Satellite image HTTP " + response.status);
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    satelliteObjectUrls.push(objectUrl);
    return objectUrl;
  }
  function createSatelliteDrape(C, bounds, imageUrl) {
    return new C.CustomShader({
      mode: C.CustomShaderMode.MODIFY_MATERIAL,
      uniforms: {
        u_satellite: {
          type: C.UniformType.SAMPLER_2D,
          value: new C.TextureUniform({url:imageUrl,repeat:false,maximumAnisotropy:8})
        },
        u_geoBounds: {
          type: C.UniformType.VEC4,
          value: new C.Cartesian4(bounds.west,bounds.south,bounds.east,bounds.north)
        }
      },
      fragmentShaderText: `
        const float WGS84_A = 6378137.0;
        const float WGS84_E2 = 0.00669437999014;
        void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {
          vec3 p = fsInput.attributes.positionWC;
          float lon = atan(p.y, p.x);
          float horizontal = length(p.xy);
          float lat = atan(p.z, horizontal * (1.0 - WGS84_E2));
          for (int i = 0; i < 5; i++) {
            float s = sin(lat);
            float n = WGS84_A / sqrt(1.0 - WGS84_E2 * s * s);
            float h = horizontal / max(0.000001, cos(lat)) - n;
            lat = atan(p.z, horizontal * (1.0 - WGS84_E2 * n / (n + h)));
          }
          float lonDeg = degrees(lon);
          float latDeg = degrees(lat);
          vec2 uv = vec2(
            (lonDeg - u_geoBounds.x) / (u_geoBounds.z - u_geoBounds.x),
            (latDeg - u_geoBounds.y) / (u_geoBounds.w - u_geoBounds.y)
          );
          if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
            vec3 aerial = texture(u_satellite, vec2(uv.x, 1.0-uv.y)).rgb;
            vec3 aerialLinear = pow(max(aerial, vec3(0.0)), vec3(2.2));
            material.diffuse = mix(material.diffuse, aerialLinear, 0.96);
            material.roughness = max(material.roughness, 0.82);
          }
        }
      `
    });
  }
  async function refreshSatelliteProjection(C, buildings, context) {
    if (!viewer || !buildings) return;
    if (satelliteRefreshBusy) { satelliteRefreshPending = true; return; }
    satelliteRefreshBusy = true;
    const requestId = ++satelliteRequestId;
    const bounds = getVisibleSatelliteBounds(C, viewer, context);
    try {
      // Keep the last valid projection visible while the next camera-area image loads.
      const loadedUrl = await preloadSatelliteImage(bounds);
      if (!viewer || !buildings || requestId !== satelliteRequestId) return;
      buildings.customShader = createSatelliteDrape(C, bounds, loadedUrl);
      satelliteCurrentImageUrl = loadedUrl;
      satelliteLastBounds = bounds;
      viewer.scene.requestRender();
    } catch (error) {
      console.warn("Satellite projection refresh failed:", error);
    } finally {
      satelliteRefreshBusy = false;
      if (satelliteRefreshPending) {
        satelliteRefreshPending = false;
        scheduleSatelliteRefresh(C, buildings, context);
      }
    }
  }
  function satelliteBoundsChanged(previous, next) {
    if (!previous) return true;
    const oldW=Math.max(0.001,previous.east-previous.west), oldH=Math.max(0.001,previous.north-previous.south);
    const newW=Math.max(0.001,next.east-next.west), newH=Math.max(0.001,next.north-next.south);
    const oldLon=(previous.west+previous.east)/2, oldLat=(previous.south+previous.north)/2;
    const newLon=(next.west+next.east)/2, newLat=(next.south+next.north)/2;
    return Math.abs(newLon-oldLon)>oldW*0.06 ||
      Math.abs(newLat-oldLat)>oldH*0.06 ||
      Math.abs(newW-oldW)/oldW>0.06 ||
      Math.abs(newH-oldH)/oldH>0.06;
  }
  function trackSatelliteCamera(C, buildings, context) {
    if (!viewer || !buildings) return;
    const camera=viewer.camera, position=camera.positionWC;
    const height=camera.positionCartographic ? camera.positionCartographic.height : 0;
    const signature=[
      position.x.toFixed(1),position.y.toFixed(1),position.z.toFixed(1),
      camera.heading.toFixed(4),camera.pitch.toFixed(4),camera.roll.toFixed(4),
      height.toFixed(1),camera.frustum.fov ? camera.frustum.fov.toFixed(5) : "",
      camera.frustum.near.toFixed(2),camera.frustum.far.toFixed(1)
    ].join("|");
    if (signature===satelliteLastCamera) return;
    satelliteLastCamera=signature;
    const bounds=getVisibleSatelliteBounds(C,viewer,context);
    if (satelliteBoundsChanged(satelliteLastBounds,bounds)) scheduleSatelliteRefresh(C,buildings,context);
  }
  function scheduleSatelliteRefresh(C, buildings, context) {
    // Throttle instead of debounce: camera movement must not postpone updates forever.
    if (satelliteRefreshTimer) return;
    satelliteRefreshTimer = setTimeout(() => {
      satelliteRefreshTimer = 0;
      refreshSatelliteProjection(C, buildings, context);
    }, 250);
  }
  async function openScene(context, token) {
    const sceneEl = document.getElementById("tuman3d-scene");
    const status = document.getElementById("tuman3d-status");
    const tokenPanel = document.getElementById("tuman3d-token");
    tokenPanel.hidden = true;
    try {
      setStatus("Загружаем CesiumJS, спутниковые тайлы и рельеф…");
      const C = await loadCesium();
      C.Ion.defaultAccessToken = token;
      viewer = new C.Viewer(sceneEl,{
        animation:false,timeline:false,baseLayerPicker:false,geocoder:false,homeButton:false,
        sceneModePicker:false,navigationHelpButton:false,fullscreenButton:false,infoBox:false,
        selectionIndicator:false,scene3DOnly:true,baseLayer:false,
        terrainProvider:new C.EllipsoidTerrainProvider()
      });
      viewer.scene.globe.depthTestAgainstTerrain = true;
      viewer.scene.globe.enableLighting = true;
      viewer.scene.screenSpaceCameraController.enableCollisionDetection = true;
      const terrain = await C.createWorldTerrainAsync({requestVertexNormals:true,requestWaterMask:true});
      viewer.terrainProvider = terrain;
      let height=0;
      try {
        const sampled=await C.sampleTerrainMostDetailed(terrain,[C.Cartographic.fromDegrees(context.lon,context.lat)]);
        height=sampled[0].height||0;
      } catch (_) {}
      viewer.camera.setView({
        destination:C.Cartesian3.fromDegrees(context.lon,context.lat,height+1.8),
        orientation:{heading:0,pitch:0,roll:0}
      });
      // Match My Subscribers I: add Cesium Ion satellite imagery directly to OSM 3D Tiles.
      // The globe layer textures terrain; the separate tileset imagery layer textures building surfaces.
      setStatus("Загружаем спутниковые текстуры и 3D-здания…");
      const globeImagery = await C.IonImageryProvider.fromAssetId(2);
      if (!viewer || viewer.isDestroyed()) return;
      viewer.imageryLayers.removeAll();
      viewer.imageryLayers.addImageryProvider(globeImagery);
      let buildings = null;
      try {
        const buildingImagery = await C.IonImageryProvider.fromAssetId(2);
        if (!viewer || viewer.isDestroyed()) return;
        buildings = await C.createOsmBuildingsAsync({
          enableShowOutline: false,
          showOutline: false
        });
        if (!viewer || viewer.isDestroyed()) {
          buildings.destroy();
          return;
        }
        // This is the exact My Subscribers I technique:
        // imagery is attached to the OSM 3D Tileset, not projected by a CustomShader.
        buildings.imageryLayers.addImageryProvider(buildingImagery);
        viewer.scene.primitives.add(buildings);
        viewer.scene.globe.show = true;
        viewer.scene.requestRender();
        console.info("Tuman: satellite imagery attached to OSM 3D buildings.");
      } catch (buildingError) {
        console.error("OSM building satellite imagery failed:", buildingError);
        viewer.scene.globe.show = true;
        setStatus("Спутниковая карта загружена, но текстуры зданий не подключились: " + (buildingError.message || buildingError));
      }
      const lines=addFrontLine(C,context.view,context.grid,viewer);
      startControls(C,viewer,status);
      document.getElementById("tuman3d-lock").onclick=()=>sceneEl.requestPointerLock && sceneEl.requestPointerLock();
      setStatus("3D-осмотр готов. Спутниковые текстуры подключены к OSM 3D-зданиям. Линия фронта: "+lines+" сегм.");
      viewer.scene.requestRender();
    } catch (err) {
      console.error("Tuman 3D inspection:",err);
      tokenPanel.hidden=false;
      setStatus("Ошибка: "+(err && err.message ? err.message : String(err)));
    }
  }
  function showTokenForm(context) {
    const tokenPanel = document.getElementById("tuman3d-token");
    tokenPanel.hidden = false;
    const input = document.getElementById("tuman3d-token-input");
    input.value = localStorage.getItem(TOKEN_KEY) || "";
    document.getElementById("tuman3d-token-save").onclick = () => {
      const token=input.value.trim();
      if (!token) { input.focus(); return; }
      localStorage.setItem(TOKEN_KEY,token);
      openScene(context,token);
    };
    if (!input.value) setStatus("Добавь Cesium ion token, чтобы загрузить спутниковые тайлы и World Terrain.");
    else setStatus("Подключаем Cesium…");
  }
  function closePanel() {
    stopControls();
    if (viewer) { viewer.destroy(); viewer=null; }
    satelliteObjectUrls.forEach(url => URL.revokeObjectURL(url));
    satelliteObjectUrls=[];
    if (panel) { panel.remove(); panel=null; }
  }
  function showPanel(context) {
    closeMenu(); closePanel(); styles();
    panel=document.createElement("div"); panel.id="tuman3d-panel";
    panel.innerHTML = [
      '<div id="tuman3d-toolbar"><strong>TUMAN · 3D-ОСМОТР</strong><span class="hint">WASD — движение · мышь — обзор · Shift — ускорение</span><button id="tuman3d-lock">Захватить мышь</button><button id="tuman3d-close">Закрыть</button></div>',
      '<div id="tuman3d-scene"></div>',
      '<div id="tuman3d-token"><div id="tuman3d-token-card"><h2>Подключение Cesium ion</h2><p>Вставь свой Cesium ion access token. Он сохранится только в локальном хранилище этого устройства и не попадёт в репозиторий.</p><input id="tuman3d-token-input" type="password" autocomplete="off" placeholder="Cesium ion access token"><p>Для токена должны быть разрешены World Terrain и imagery asset 2. Используй токен с ограничениями по домену/приложению.</p><button id="tuman3d-token-save">Сохранить и открыть 3D-карту</button></div></div>',
      '<div id="tuman3d-status">Подготовка…</div>'
    ].join("");
    document.body.appendChild(panel);
    document.getElementById("tuman3d-close").onclick=closePanel;
    const token=localStorage.getItem(TOKEN_KEY);
    if(token) openScene(context,token); else showTokenForm(context);
  }
  window.__tuman3dOpen = payload => {
    const view=payload && payload.game && payload.game.view;
    const grid=view && view.g;
    if(!view||!grid) return;
    const [gx,gy]=view.toWorld(payload.x,payload.y);
    if(gx<0||gy<0||gx>=grid.W||gy>=grid.H) return;
    let lonlat;
    try { lonlat=inverseProject(grid,gx,gy); } catch(e) { console.error(e); return; }
    closeMenu(); styles();
    menu=document.createElement("div"); menu.id="tuman3d-menu";
    menu.style.left=Math.min(payload.clientX||0,window.innerWidth-190)+"px";
    menu.style.top=Math.min(payload.clientY||0,window.innerHeight-54)+"px";
    menu.innerHTML='<button type="button">3D-осмотр</button>';
    menu.querySelector("button").onclick=()=>showPanel({lon:lonlat[0],lat:lonlat[1],view,grid});
    document.body.appendChild(menu);
    setTimeout(()=>document.addEventListener("pointerdown",function outside(e){if(menu&&!menu.contains(e.target)){closeMenu();document.removeEventListener("pointerdown",outside)}},{once:true}),0);
  };
  window.addEventListener("keydown",e=>{if(e.key==="Escape"&&panel)closePanel();});
})();