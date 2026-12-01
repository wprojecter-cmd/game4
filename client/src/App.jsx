import React,{useEffect,useRef,useState} from "react";
import * as Cesium from "cesium";
import {MapPin,Play,LogOut,Settings,User,Eye,EyeOff,Compass,ChevronRight,LoaderCircle,Keyboard,ArrowLeft,Sun,Moon,Plus,Minus,RotateCcw} from "lucide-react";
import { startDroneFlight } from "./effects/DroneFlight.js";
import { addMoscowMetroPilot } from "./metro/MoscowMetro.js";
import Radar from "./Radar.jsx";
const API=import.meta.env.VITE_API_URL||"",TOKEN_KEY="my_subscribers_token";
async function api(path,options={}){const token=localStorage.getItem(TOKEN_KEY);const r=await fetch(API+path,{...options,headers:{"Content-Type":"application/json",...(token?{Authorization:"Bearer "+token}:{}),...(options.headers||{})}});const d=await r.json().catch(()=>({message:"Ошибка ответа сервера"}));if(!r.ok)throw new Error(d.message||"Ошибка запроса");return d;}
function getDeviceCredentials(){
  const key="my_subscribers_device_credentials";
  try{
    const saved=JSON.parse(localStorage.getItem(key)||"null");
    if(saved?.deviceId&&saved?.deviceSecret)return saved;
  }catch{}
  const bytes=new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const credentials={deviceId:crypto.randomUUID(),deviceSecret:Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("")};
  localStorage.setItem(key,JSON.stringify(credentials));
  return credentials;
}
function deviceHeaders(){
  const {deviceId,deviceSecret}=getDeviceCredentials();
  return {"X-Device-Id":deviceId,"X-Device-Secret":deviceSecret};
}

const AIRCRAFT_REQUEST_BASE="000000005b0a140d0000b442150000b4c21d000034c32500003443121d0a0b000102030405060708090a120c000102030405060708090a0b1803300138ac0240c0704800521a0a06666c696768740a037265670a05726f7574650a0474797065";
function floatHex(value){const b=new ArrayBuffer(4);new DataView(b).setFloat32(0,value,true);return Array.from(new Uint8Array(b),x=>x.toString(16).padStart(2,"0")).join("");}
function nearbyAircraftPayload(latitude,longitude,radiusKm=35){
 const latDelta=radiusKm/111.32,lonDelta=radiusKm/(111.32*Math.max(.15,Math.cos(latitude*Math.PI/180)));
 const north=Math.min(90,latitude+latDelta),south=Math.max(-90,latitude-latDelta),west=Math.max(-180,longitude-lonDelta),east=Math.min(180,longitude+lonDelta),h=AIRCRAFT_REQUEST_BASE;
 if(h.slice(10,16)!=="0a140d"||h.slice(24,26)!=="15"||h.slice(34,36)!=="1d"||h.slice(44,46)!=="25")throw new Error("Базовая структура LiveFeed payload не распознана");
 return h.slice(0,16)+floatHex(north)+h.slice(24,26)+floatHex(south)+h.slice(34,36)+floatHex(west)+h.slice(44,46)+floatHex(east)+h.slice(54);
}
function flightDistanceKm(a,b){const r=x=>x*Math.PI/180,dLat=r(b.latitude-a.latitude),dLon=r(b.longitude-a.longitude),q=Math.sin(dLat/2)**2+Math.cos(r(a.latitude))*Math.cos(r(b.latitude))*Math.sin(dLon/2)**2;return 6371.0088*2*Math.atan2(Math.sqrt(q),Math.sqrt(1-q));}
const spawnPoints=[{name:"Красная площадь",lat:55.7539,lon:37.6208,description:"Исторический центр Москвы"},{name:"Москва-Сити",lat:55.7495,lon:37.5372,description:"Деловой район и небоскрёбы"},{name:"Парк Горького",lat:55.7299,lon:37.6011,description:"Набережная и городской парк"},{name:"ВДНХ",lat:55.8298,lon:37.6331,description:"Выставочный комплекс"},{name:"МГУ",lat:55.7033,lon:37.5301,description:"Воробьёвы горы"}];
function createWindowShader(){return new Cesium.CustomShader({mode:Cesium.CustomShaderMode.MODIFY_MATERIAL,lightingModel:Cesium.LightingModel.PBR,uniforms:{u_nightFactor:{type:Cesium.UniformType.FLOAT,value:0}},varyings:{v_windowPosition:Cesium.VaryingType.VEC3,v_windowNormal:Cesium.VaryingType.VEC3},vertexShaderText:`void vertexMain(VertexInput vsInput,inout czm_modelVertexOutput vsOutput){v_windowPosition=vsInput.attributes.positionMC;v_windowNormal=vsInput.attributes.normalMC;}`,fragmentShaderText:`float windowHash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453123);} void fragmentMain(FragmentInput fsInput,inout czm_modelMaterial material){vec3 n=normalize(v_windowNormal);if(abs(n.z)>0.62)return;float horizontal=abs(n.x)>abs(n.y)?v_windowPosition.y:v_windowPosition.x;vec2 cell=vec2(horizontal/4.4,v_windowPosition.z/3.25);vec2 local=fract(cell);vec2 id=floor(cell);float frame=step(0.16,local.x)*step(local.x,0.84)*step(0.17,local.y)*step(local.y,0.82);float occupied=step(0.38,windowHash(id));float variation=0.78+0.22*windowHash(id+vec2(19.0,7.0));float glow=frame*occupied*variation*u_nightFactor;vec3 warm=vec3(1.0,0.58,0.23);material.diffuse=mix(material.diffuse,warm,glow*0.52);material.emissive+=warm*glow*1.35;}`});}
function smoothWindowStep(a,b,x){const t=Math.max(0,Math.min(1,(x-a)/(b-a)));return t*t*(3-2*t);}
function Auth({onLogin}){const[mode,setMode]=useState("login"),[nickname,setNickname]=useState(""),[password,setPassword]=useState(""),[email,setEmail]=useState(""),[robloxUsername,setRoblox]=useState(""),[show,setShow]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState("");async function submit(e){e.preventDefault();setBusy(true);setError("");try{const d=await api("/api/auth/"+(mode==="login"?"login":"register"),{method:"POST",body:JSON.stringify({nickname,password,email,robloxUsername})});localStorage.setItem(TOKEN_KEY,d.token);onLogin(d.user);}catch(e){setError(e.message);}finally{setBusy(false);}}
return <main className="auth-shell"><div className="auth-art"><div className="brand-mark">MS<span>✦</span></div><div className="art-copy"><p className="eyebrow">A WORLD MADE FOR YOU</p><h1>Твоя Москва.<br/><em>Твои правила.</em></h1><p>Исследуй настоящий город в 3D — от первого лица.</p></div><div className="art-coordinates">55°45' N&nbsp;&nbsp; 37°37' E <span>МОСКВА · 001</span></div></div><section className="auth-panel"><div className="mobile-brand">MY SUBSCRIBERS <span>VERSION I</span></div><div className="auth-card"><p className="eyebrow">MY SUBSCRIBERS / ACCOUNT</p><h2>{mode==="login"?"С возвращением":"Создать аккаунт"}</h2><p className="muted">{mode==="login"?"Войди, чтобы продолжить путешествие.":"Зарегистрируйся и отправляйся исследовать Москву."}</p><form onSubmit={submit}><label>НИКНЕЙМ<input value={nickname} onChange={e=>setNickname(e.target.value)} placeholder="Твой никнейм" autoComplete="username" required minLength={3}/></label><label>ПАРОЛЬ<div className="password-wrap"><input type={show?"text":"password"} value={password} onChange={e=>setPassword(e.target.value)} placeholder="Минимум 8 символов" autoComplete={mode==="login"?"current-password":"new-password"} required minLength={8}/><button type="button" className="icon-btn" onClick={()=>setShow(!show)}>{show?<EyeOff size={17}/>:<Eye size={17}/>}</button></div></label>{mode==="register"&&<><label>EMAIL <span className="optional">НЕОБЯЗАТЕЛЬНО</span><input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="name@example.com"/></label><label>ROBLOX USERNAME <span className="optional">НЕОБЯЗАТЕЛЬНО</span><input value={robloxUsername} onChange={e=>setRoblox(e.target.value)} placeholder="Твой Roblox никнейм"/></label></>}{error&&<div className="error-msg">{error}</div>}<button className="primary-btn" disabled={busy}>{busy?<LoaderCircle className="spin" size={18}/>:mode==="login"?"ВОЙТИ В ИГРУ":"СОЗДАТЬ АККАУНТ"}<ChevronRight size={18}/></button></form><p className="switch-auth">{mode==="login"?"Ещё нет аккаунта?":"Уже зарегистрирован?"} <button onClick={()=>{setMode(mode==="login"?"register":"login");setError("");}}>{mode==="login"?"Регистрация":"Войти"}</button></p><p className="fine-print">Продолжая, ты соглашаешься с правилами использования проекта.</p></div></section></main>}
function Game({user,onLogout,onUserUpdate,onOpenRadar}){const[deviceEnabled,setDeviceEnabled]=useState(false),[airplaneMode,setAirplaneMode]=useState(false),[nearbyFlights,setNearbyFlights]=useState([]),[aircraftLogs,setAircraftLogs]=useState([]),[aircraftRequestStatus,setAircraftRequestStatus]=useState("Ожидание"),[activationCode,setActivationCode]=useState(""),[activationBusy,setActivationBusy]=useState(false),[activationError,setActivationError]=useState(""),[activationMessage,setActivationMessage]=useState("");const host=useRef(null),viewer=useRef(null),aircraftModels=useRef(new Map()),nearbyFlightsRef=useRef([]),keys=useRef({}),droneFlight=useRef(null),metroExit=useRef(null),[insideTrain,setInsideTrain]=useState(false),[flightMode,setFlightMode]=useState("firstPerson"),[droneCameraMode,setDroneCameraMode]=useState("orbit"),[selected,setSelected]=useState(null),[inGame,setInGame]=useState(false),[loading,setLoading]=useState(false),[message,setMessage]=useState("Выбери точку появления на карте"),[settings,setSettings]=useState(false),[email,setEmail]=useState(user.email||""),[roblox,setRoblox]=useState(user.robloxUsername||""),[avatar,setAvatar]=useState(null),[saving,setSaving]=useState(false),[error,setError]=useState(""),[autoTime,setAutoTime]=useState(true),[dayHour,setDayHour]=useState(()=>{const d=new Date();return d.getUTCHours()+d.getUTCMinutes()/60;});
useEffect(()=>{nearbyFlightsRef.current=nearbyFlights;},[nearbyFlights]);
useEffect(()=>{if(!user.robloxUsername)return;let alive=true;api("/api/roblox/resolve/"+encodeURIComponent(user.robloxUsername)).then(d=>{if(alive)setAvatar(d.thumbnail);}).catch(()=>{});return()=>{alive=false;};},[user.robloxUsername]);
useEffect(()=>{let alive=true;api("/api/device-activation/status",{headers:deviceHeaders()}).then(d=>{if(alive)setDeviceEnabled(Boolean(d.enabled));}).catch(()=>{if(alive)setDeviceEnabled(false);});return()=>{alive=false;};},[user.id]);
async function activateDevice(e){e.preventDefault();setActivationBusy(true);setActivationError("");setActivationMessage("");try{const credentials=getDeviceCredentials();const d=await api("/api/device-activation/claim",{method:"POST",body:JSON.stringify({...credentials,code:activationCode.trim().toUpperCase()})});setDeviceEnabled(Boolean(d.enabled));setActivationCode("");setActivationMessage("Это устройство успешно активировано. Кнопка режима самолётов появится после загрузки игрового модуля.");}catch(error){setActivationError(error.message);}finally{setActivationBusy(false);}}

useEffect(()=>{
 if(!airplaneMode||!deviceEnabled)return;
 let alive=true,busy=false;
 const log=(level,message,details={})=>setAircraftLogs(prev=>[{id:Date.now()+Math.random(),time:new Date().toLocaleTimeString(),level,message,details},...prev].slice(0,40));
 const poll=async()=>{
  if(busy||!alive)return;const v=viewer.current;
  if(!v||v.isDestroyed()){setAircraftRequestStatus("Карта ещё загружается");return;}
  busy=true;const started=Date.now();
  try{
   const centerPoint=new Cesium.Cartesian2(v.scene.canvas.clientWidth/2,v.scene.canvas.clientHeight/2);
   const hit=v.camera.pickEllipsoid(centerPoint,v.scene.globe.ellipsoid);
   const carto=inGame?v.camera.positionCartographic:(hit?Cesium.Cartographic.fromCartesian(hit):v.camera.positionCartographic);
   if(!carto)throw new Error("Не удалось определить положение игрока/камеры");
   const latitude=Cesium.Math.toDegrees(carto.latitude),longitude=Cesium.Math.toDegrees(carto.longitude);
   const payloadHex=nearbyAircraftPayload(latitude,longitude,35);
   setAircraftRequestStatus("Запрос отправляется");
   log("info","Подготовлен запрос /radar",{latitude:Number(latitude.toFixed(5)),longitude:Number(longitude.toFixed(5)),radiusKm:35,payloadBytes:payloadHex.length/2});
   const response=await api("/api/radar/livefeed-probe",{method:"POST",headers:deviceHeaders(),body:JSON.stringify({payloadHex,deviceMode:true})});
   if(!alive)return;
   const decoded=response?.response?.decoded,rows=Array.isArray(decoded?.aircraft)?decoded.aircraft:[];
   const validRows=rows.filter(a=>Number.isFinite(Number(a.latitude))&&Number.isFinite(Number(a.longitude))&&Number(a.latitude)>=-90&&Number(a.latitude)<=90&&Number(a.longitude)>=-180&&Number(a.longitude)<=180);
   const malformed=rows.length-validRows.length;
   setNearbyFlights(validRows.map(a=>{const distanceKm=flightDistanceKm({latitude,longitude},{latitude:Number(a.latitude),longitude:Number(a.longitude)});const carto=Cesium.Cartographic.fromDegrees(Number(a.longitude),Number(a.latitude));const ground=v.scene.globe.getHeight(carto)??0;const altitudeFeet=Number(a.altitudeRaw);const speedKnots=Number(a.speedRaw);const aglFeet=Number.isFinite(altitudeFeet)?(altitudeFeet*0.3048-ground)/0.3048:null;const previous=nearbyFlightsRef.current.find(x=>String(x.id??x.callsign)===String(a.id??a.callsign));const landed=aglFeet!==null&&aglFeet<100&&Number.isFinite(speedKnots)&&speedKnots<45;const approaching=previous&&distanceKm<previous.distanceKm-0.25;return {...a,distanceKm,aglFeet,flightStatus:landed?"ПРИЗЕМЛИЛСЯ":approaching?"ПРИБЛИЖАЕТСЯ":"ОБНАРУЖЕН"};}).sort((a,b)=>a.distanceKm-b.distanceKm));
   const valid=Boolean(response.ok&&response.upstreamOk&&response.payloadValidation?.valid&&decoded?.validFrames&&decoded?.grpcStatus==="0");
   setAircraftRequestStatus(valid?"Данные проверены · "+validRows.length+" самолётов":"Ответ получен, требуется проверка");
   log(valid?"success":"warning",valid?"Ответ /radar прошёл проверки":"Ответ /radar получен с замечаниями",{httpStatus:response?.response?.httpStatus,grpcStatus:decoded?.grpcStatus,frameValid:decoded?.validFrames,payloadValid:response?.payloadValidation?.valid,aircraft:rows.length,validCoordinates:validRows.length,invalidCoordinates:malformed,elapsedMs:Date.now()-started});
  }catch(error){if(!alive)return;setAircraftRequestStatus("Ошибка получения данных");log("error","Обмен с /radar завершился ошибкой",{message:error.message});}
  finally{busy=false;}
 };
 poll();const timer=setInterval(poll,15000);return()=>{alive=false;clearInterval(timer);};
},[airplaneMode,deviceEnabled,inGame]);

useEffect(()=>{
 const v=viewer.current;
 if(!airplaneMode||!deviceEnabled||!v||v.isDestroyed())return;
 let disposed=false;
 const models=aircraftModels.current;
 const now=()=>Date.now();
 const log=(level,message,details={})=>setAircraftLogs(prev=>[{id:Date.now()+Math.random(),time:new Date().toLocaleTimeString(),level,message,details},...prev].slice(0,40));
 const modelUrl=(API||"").replace(/\/$/,"")+"/models/airbus_a320_s7_airlines.glb";
 const toHeading=(degrees)=>Cesium.Math.toRadians(Number.isFinite(degrees)?degrees:0);
 const AIRCRAFT_MATRIX_SCALE=0.05;
 const AIRCRAFT_HEADING_OFFSET_DEG=270;
 const buildMatrix=(flight,lon,lat,height,heading)=>{
  const position=Cesium.Cartesian3.fromDegrees(lon,lat,height);
  const correctedHeading=Number(heading||0)+AIRCRAFT_HEADING_OFFSET_DEG;
  const hpr=new Cesium.HeadingPitchRoll(toHeading(correctedHeading),0,0);
  const matrix=Cesium.Transforms.headingPitchRollToFixedFrame(position,hpr);
  return Cesium.Matrix4.multiplyByUniformScale(matrix,AIRCRAFT_MATRIX_SCALE,matrix);
 };
 const updateFlight=(flight)=>{
  const id=String(flight.id??flight.callsign??"");
  if(!id)return;
  const altitudeFeet=Number(flight.altitudeRaw);
  if(!Number.isFinite(altitudeFeet)||altitudeFeet<0)return;
  const altitudeMeters=altitudeFeet*0.3048;
  const carto=Cesium.Cartographic.fromDegrees(Number(flight.longitude),Number(flight.latitude));
  const ground=v.scene.globe.getHeight(carto)??0;
  const agl=altitudeMeters-ground;
  if(agl>609.6)return;
  const speedRaw=Number(flight.speedRaw);
  const speedKnots=Number.isFinite(speedRaw)?speedRaw:null;
  const landed=agl<30&&speedKnots!==null&&speedKnots<45;
  const previous=models.get(id);
  const target={longitude:Number(flight.longitude),latitude:Number(flight.latitude),height:landed?ground+0.5:Math.max(ground+1,altitudeMeters),heading:Number(flight.heading)||0,agl,speedKnots,flight,landed,lastSeen:now(),removeAt:null};
  if(previous){
   previous.from={longitude:previous.current.longitude,latitude:previous.current.latitude,height:previous.current.height,heading:previous.current.heading};
   previous.target=target;previous.started=now();previous.duration=12000;previous.lastSeen=now();
   if(landed){previous.landedAt=previous.landedAt||now();previous.removeAt=previous.landedAt+5*60*1000;}
   else{previous.landedAt=null;previous.removeAt=null;}
   return;
  }
  const entry={id,from:target,target,current:{longitude:target.longitude,latitude:target.latitude,height:target.height,heading:target.heading},started:now(),duration:12000,lastSeen:now(),landedAt:landed?now():null,removeAt:landed?now()+5*60*1000:null,model:null,loading:true};
  models.set(id,entry);
  Cesium.Model.fromGltfAsync({url:modelUrl,modelMatrix:buildMatrix(target,target.longitude,target.latitude,target.height,target.heading),scale:1,minimumPixelSize:0,allowPicking:true}).then(model=>{
   if(disposed||v.isDestroyed()||!models.has(id)){model.destroy();return;}
   entry.model=model;entry.loading=false;model.id={type:"tracked-aircraft",aircraftId:id,flightNumber:flight.flightNumber||flight.callsign||id};v.scene.primitives.add(model);
   const initialRadius=Number(model.boundingSphere?.radius);
   if(Number.isFinite(initialRadius)&&initialRadius>0){const scale=2.5/initialRadius;model.scale=scale;entry.appliedScale=scale;log("info","Масштаб GLB уменьшен в 10 раз относительно предыдущей калибровки",{aircraftId:id,originalBoundingRadiusMeters:Number(initialRadius.toFixed(2)),targetBoundingRadiusMeters:2.5,scale:Number(scale.toFixed(7)),calibration:"matrix-level-0.05x",matrixScale:AIRCRAFT_MATRIX_SCALE,headingOffsetDegrees:AIRCRAFT_HEADING_OFFSET_DEG});}
   else{model.scale=0.001;entry.appliedScale=0.001;log("warning","Габариты GLB пока недоступны; применён уменьшенный резервный масштаб 0.001",{aircraftId:id});}
   log("success","3D-модель самолёта загружена",{aircraftId:id,flight:flight.flightNumber||flight.callsign||null,aglFeet:Math.round(agl/0.3048)});
  }).catch(error=>{entry.loading=false;entry.loadError=error.message;log("error","Не удалось загрузить GLB самолёта",{aircraftId:id,message:error.message,url:modelUrl});});
 };
 const processed=new Map();
 const signature=flight=>[flight.lastUpdate,flight.timestampMs,flight.latitude,flight.longitude,flight.altitudeRaw,flight.heading].join("|");
 const tick=()=>{
  if(disposed||v.isDestroyed())return;
  const time=now();
  for(const flight of nearbyFlightsRef.current){const id=String(flight.id??flight.callsign??"");if(!id)continue;const sig=signature(flight);if(processed.get(id)!==sig){processed.set(id,sig);updateFlight(flight);}}
  for(const [id,entry] of models){
   if(entry.removeAt&&time>=entry.removeAt){if(entry.model)v.scene.primitives.remove(entry.model);models.delete(id);log("info","Модель приземлившегося самолёта удалена после хранения",{aircraftId:id});continue;}
   if(!entry.model)continue;
   const t=Math.max(0,Math.min(1,(time-entry.started)/Math.max(1,entry.duration)));
   const eased=t*t*(3-2*t);
   const lerp=(a,b)=>a+(b-a)*eased;
   const from=entry.from,target=entry.target;
   entry.current={longitude:lerp(from.longitude,target.longitude),latitude:lerp(from.latitude,target.latitude),height:lerp(from.height,target.height),heading:lerp(from.heading,target.heading)};
   entry.model.modelMatrix=buildMatrix(target,entry.current.longitude,entry.current.latitude,entry.current.height,entry.current.heading);
  }
 };
 v.scene.preUpdate.addEventListener(tick);
 const timer=setInterval(()=>{
  const currentIds=new Set(nearbyFlightsRef.current.map(f=>String(f.id??f.callsign??"")).filter(Boolean));
  for(const [id,entry] of models){
   if(currentIds.has(id)||entry.landedAt)continue;
   if(now()-entry.lastSeen>45000){if(entry.model)v.scene.primitives.remove(entry.model);models.delete(id);log("info","Модель удалена: рейс больше не поступает в LiveFeed",{aircraftId:id});}
  }
 },5000);
 for(const flight of nearbyFlightsRef.current)updateFlight(flight);
 return()=>{
  disposed=true;clearInterval(timer);v.scene.preUpdate.removeEventListener(tick);
  for(const [id,entry] of models){if(entry.model)v.scene.primitives.remove(entry.model);models.delete(id);}
 };
},[airplaneMode,deviceEnabled]);
useEffect(()=>{if(!host.current)return;Cesium.Ion.defaultAccessToken=import.meta.env.VITE_CESIUM_ION_TOKEN||"";const v=new Cesium.Viewer(host.current,{animation:false,timeline:false,geocoder:false,homeButton:false,sceneModePicker:false,baseLayerPicker:false,navigationHelpButton:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,shouldAnimate:true,terrainProvider:new Cesium.EllipsoidTerrainProvider(),baseLayer:false});viewer.current=v;const windowShader=createWindowShader();const updateWindowLighting=()=>{if(v.isDestroyed()||windowShader.isDestroyed())return;const date=Cesium.JulianDate.toDate(v.clock.currentTime);const hour=(date.getUTCHours()+3+date.getUTCMinutes()/60+date.getUTCSeconds()/3600)%24;const evening=smoothWindowStep(17.5,20.5,hour);const morning=1-smoothWindowStep(4.0,7.0,hour);windowShader.setUniform("u_nightFactor",Math.max(evening,morning));};v.clock.onTick.addEventListener(updateWindowLighting);updateWindowLighting();v.scene.globe.depthTestAgainstTerrain=true;v.scene.globe.enableLighting=true;v.scene.globe.showWaterEffect=true;v.scene.globe.showGroundAtmosphere=true;v.scene.skyAtmosphere.show=true;v.scene.sun.show=true;v.scene.moon.show=true;v.scene.screenSpaceCameraController.enableRotate=true;v.scene.screenSpaceCameraController.enableZoom=true;v.scene.screenSpaceCameraController.enableTilt=true;v.scene.screenSpaceCameraController.enableLook=true;v.scene.screenSpaceCameraController.enableTranslate=true;v.scene.screenSpaceCameraController.minimumZoomDistance=15;v.scene.screenSpaceCameraController.maximumZoomDistance=30000000;v.clock.currentTime=Cesium.JulianDate.fromDate(new Date());v.clock.clockStep=Cesium.ClockStep.TICK_DEPENDENT;v.clock.multiplier=120;v.clock.shouldAnimate=true;v.camera.setView({destination:Cesium.Cartesian3.fromDegrees(37.6173,55.7558,18000)});
let lakhtaModel=null;
Cesium.Model.fromGltfAsync({
url:"/models/lakhta/Lakhta_Center.gltf",
modelMatrix:Cesium.Transforms.headingPitchRollToFixedFrame(
  Cesium.Cartesian3.fromDegrees(30.176,59.987,0),
  new Cesium.HeadingPitchRoll(Cesium.Math.toRadians(90),0,0)
),
scale:1,
minimumPixelSize:0
}).then(model=>{
if(v.isDestroyed()){model.destroy();return;}
lakhtaModel=model;
model.customShader=windowShader;
v.scene.primitives.add(model);
console.info("Lakhta Center original glTF loaded.");
setMessage("Оригинальная 3D-модель Лахта Центра загружена.");
}).catch(error=>{
console.error("Lakhta Center glTF failed to load:",error);
setMessage("Не удалось загрузить Лахта Центр. Проверь файлы модели в /models/lakhta/.");
});if(import.meta.env.VITE_CESIUM_ION_TOKEN){
Cesium.IonImageryProvider.fromAssetId(2).then(async imagery=>{
if(v.isDestroyed())return;
v.imageryLayers.removeAll();
v.imageryLayers.addImageryProvider(imagery);
let buildings=null;
const replacementPolygons=[];
replacementPolygons.push(new Cesium.ClippingPolygon({positions:Cesium.Cartesian3.fromDegreesArray([30.1728,59.9848,30.1792,59.9848,30.1792,59.9892,30.1728,59.9892])}));
try{
const buildingImagery=await Cesium.IonImageryProvider.fromAssetId(2);
if(v.isDestroyed())return;
buildings=await Cesium.createOsmBuildingsAsync({enableShowOutline:false,showOutline:false});
if(v.isDestroyed())return;
buildings.imageryLayers.addImageryProvider(buildingImagery);
buildings.customShader=windowShader;
v.scene.primitives.add(buildings);
const cityAssetId=Number(import.meta.env.VITE_MOSCOW_CITY_ION_ASSET_ID);
if(Number.isInteger(cityAssetId)&&cityAssetId>0){
try{
const cityTileset=await Cesium.Cesium3DTileset.fromIonAssetId(cityAssetId);
if(v.isDestroyed())return;
cityTileset.maximumScreenSpaceError=2;
cityTileset.customShader=windowShader;
v.scene.primitives.add(cityTileset);
replacementPolygons.push(new Cesium.ClippingPolygon({positions:Cesium.Cartesian3.fromDegreesArray([37.526,55.745,37.531,55.740,37.543,55.741,37.548,55.747,37.545,55.755,37.532,55.756,37.526,55.751])}));
setMessage("Фотореалистичная модель Москва-Сити загружена; здания OSM скрыты в зоне замены.");
}catch(cityError){
console.error("Moscow-City tileset failed:",cityError);
setMessage("Не удалось загрузить модель Москва-Сити. Стандартные здания оставлены без изменений.");
}
}else{
setMessage("Спутниковые текстуры и освещение окон подключены. Для замены всего Москва-Сити добавь VITE_MOSCOW_CITY_ION_ASSET_ID после загрузки геопривязанной модели в Cesium ion.");
}
}catch(e){
console.error("Building imagery draping failed:",e);
setMessage("Здания загружены, но наложение спутниковых текстур не удалось. Проверь Cesium Ion.");
}
const landmarkAssets=[
{name:"МГУ",assetId:Number(import.meta.env.VITE_CESIUM_MSU_ASSET_ID)},
{name:"Останкинская башня",assetId:Number(import.meta.env.VITE_CESIUM_OSTANKINO_ASSET_ID)}
].filter(item=>Number.isInteger(item.assetId)&&item.assetId>0);
const landmarkResults=await Promise.allSettled(landmarkAssets.map(async item=>{
const tileset=await Cesium.Cesium3DTileset.fromIonAssetId(item.assetId);
if(v.isDestroyed())return null;
tileset.maximumScreenSpaceError=1.5;
tileset.customShader=windowShader;
v.scene.primitives.add(tileset);
if(item.name==="МГУ"){
replacementPolygons.push(new Cesium.ClippingPolygon({positions:Cesium.Cartesian3.fromDegreesArray([37.5260,55.7018,37.5340,55.7018,37.5340,55.7048,37.5260,55.7048])}));
}else if(item.name==="Останкинская башня"){
replacementPolygons.push(new Cesium.ClippingPolygon({positions:Cesium.Cartesian3.fromDegreesArray([37.6100,55.8190,37.6134,55.8190,37.6134,55.8208,37.6100,55.8208])}));
}
console.info(item.name+" loaded from Cesium ion:",item.assetId);
return item.name;
}));
if(!v.isDestroyed()){
const loadedLandmarks=landmarkResults.filter(result=>result.status==="fulfilled"&&result.value).map(result=>result.value);
const failedLandmarks=landmarkResults.filter(result=>result.status==="rejected");
failedLandmarks.forEach(result=>console.error("Landmark tileset failed:",result.reason));
if(buildings&&replacementPolygons.length){
buildings.clippingPolygons=new Cesium.ClippingPolygonCollection({polygons:replacementPolygons});
console.info("OSM duplicate buildings clipped in replacement zones:",replacementPolygons.length);
}
if(loadedLandmarks.length)setMessage("3D-модели загружены: "+loadedLandmarks.join(", ")+".");
if(failedLandmarks.length)setMessage("Не удалось загрузить одну или несколько моделей. Проверь Asset ID и доступ Cesium ion.");
}
}).catch(e=>{
console.error("Satellite imagery failed:",e);
setMessage("Не удалось загрузить спутниковые снимки Cesium Ion — проверь доступ к imagery asset 2.");
});
Cesium.createWorldTerrainAsync({requestWaterMask:true,requestVertexNormals:true}).then(t=>{
if(!v.isDestroyed())v.terrainProvider=t;
}).catch(()=>setMessage("Не удалось загрузить terrain — проверь Cesium Ion token."));
}else{
setMessage("Добавь Cesium Ion token в настройки frontend, чтобы включить спутниковые снимки, реальный рельеф и текстуры зданий.");
}
let spawnMarker=null;const h=new Cesium.ScreenSpaceEventHandler(v.scene.canvas);h.setInputAction(evt=>{if(v.__moscowMetroHandleClick?.(evt.position))return;const pickedObjects=v.scene.drillPick(evt.position,12)||[];const isMetroTrain=pickedObjects.some(picked=>[picked?.id,picked?.primitive,picked?.tileset,picked?.content?.tileset,picked?.content?.primitive].some(item=>item?.__moscowMetroTrain));if(isMetroTrain)return;const picked=v.scene.pick(evt.position);if(picked&&[picked.id,picked.primitive,picked.tileset,picked.content?.tileset,picked.content?.primitive].some(item=>item?.__moscowMetroTrain))return;const p=v.camera.pickEllipsoid(evt.position,v.scene.globe.ellipsoid);if(!p)return;const c=Cesium.Cartographic.fromCartesian(p);setSelected({name:"Выбранная точка",lat:Cesium.Math.toDegrees(c.latitude),lon:Cesium.Math.toDegrees(c.longitude)});if(spawnMarker)v.entities.remove(spawnMarker);spawnMarker=v.entities.add({position:p,point:{pixelSize:13,color:Cesium.Color.fromCssColorString("#c9ff55"),outlineColor:Cesium.Color.BLACK,outlineWidth:2},label:{text:"ТОЧКА ПОЯВЛЕНИЯ",font:"12px sans-serif",fillColor:Cesium.Color.WHITE,style:Cesium.LabelStyle.FILL_AND_OUTLINE,outlineWidth:3,verticalOrigin:Cesium.VerticalOrigin.BOTTOM,pixelOffset:new Cesium.Cartesian2(0,-18)}});},Cesium.ScreenSpaceEventType.LEFT_CLICK);return()=>{h.destroy();v.clock.onTick.removeEventListener(updateWindowLighting);v.destroy();if(!windowShader.isDestroyed())windowShader.destroy();viewer.current=null;};},[]);
useEffect(()=>{const v=viewer.current;if(!v||v.isDestroyed())return;let cancelled=false,cleanup=null;addMoscowMetroPilot(v,({exit})=>{metroExit.current=exit;setFlightMode("firstPerson");setInGame(true);setInsideTrain(true);setMessage("Ты внутри поезда метро. WASD — перемещение, мышь — осмотр, Esc — выйти.");},setMessage).then(stop=>{if(cancelled)stop();else cleanup=stop;}).catch(error=>{console.error("Moscow Metro pilot failed:",error);setMessage("Метро: "+(error?.message||"не удалось загрузить тестовый поезд"));});return()=>{cancelled=true;cleanup?.();metroExit.current=null;setInsideTrain(false);};},[]);
useEffect(()=>{if(!insideTrain)return;const onKey=e=>{if(e.code==="Escape"){metroExit.current?.();metroExit.current=null;setInsideTrain(false);setMessage("Ты вышел из поезда.");}};window.addEventListener("keydown",onKey);return()=>window.removeEventListener("keydown",onKey);},[insideTrain]);
useEffect(()=>{const v=viewer.current;if(!v||v.isDestroyed())return;if(autoTime){v.clock.clockStep=Cesium.ClockStep.TICK_DEPENDENT;v.clock.multiplier=120;v.clock.shouldAnimate=true;}else{const d=new Date();d.setUTCHours(Math.floor(dayHour),Math.floor((dayHour%1)*60),0,0);v.clock.currentTime=Cesium.JulianDate.fromDate(d);v.clock.multiplier=0;v.clock.shouldAnimate=false;}},[autoTime,dayHour]);
useEffect(()=>{if(!inGame||flightMode==="drone")return;const down=e=>{keys.current[e.code]=true;if(["KeyW","KeyA","KeyS","KeyD","Space","ArrowUp","ArrowDown","ArrowLeft","ArrowRight"].includes(e.code))e.preventDefault();},up=e=>{keys.current[e.code]=false;};window.addEventListener("keydown",down);window.addEventListener("keyup",up);let frame,last=performance.now();const loop=now=>{const v=viewer.current;if(v&&!v.isDestroyed()){const dt=Math.min((now-last)/1000,.05);last=now;const k=keys.current,speed=(k.ShiftLeft?24:9)*dt;if(k.KeyW||k.ArrowUp)v.camera.moveForward(speed);if(k.KeyS||k.ArrowDown)v.camera.moveBackward(speed);if(k.KeyA||k.ArrowLeft)v.camera.moveLeft(speed);if(k.KeyD||k.ArrowRight)v.camera.moveRight(speed);if(k.Space)v.camera.moveUp(speed);if(k.ControlLeft)v.camera.moveDown(speed);}frame=requestAnimationFrame(loop);};frame=requestAnimationFrame(loop);return()=>{cancelAnimationFrame(frame);window.removeEventListener("keydown",down);window.removeEventListener("keyup",up);};},[inGame,flightMode]);
useEffect(()=>{if(!inGame||flightMode!=="drone")return;const v=viewer.current;if(!v||v.isDestroyed())return;const cleanup=startDroneFlight(v,v.camera.positionWC,()=>{setMessage("Дрон столкнулся с препятствием! Произошёл взрыв.");setInGame(false);},mode=>setDroneCameraMode(mode));droneFlight.current=cleanup;return()=>{droneFlight.current=null;cleanup();};},[inGame,flightMode]);
useEffect(()=>{if(inGame&&flightMode==="drone")droneFlight.current?.setCameraMode?.(droneCameraMode);},[droneCameraMode,inGame,flightMode]);
async function start(){if(!selected||!viewer.current)return;setFlightMode("firstPerson");setLoading(true);const v=viewer.current;try{let height=150;if(v.terrainProvider&&!v.isDestroyed()){const sample=await Cesium.sampleTerrainMostDetailed(v.terrainProvider,[Cesium.Cartographic.fromDegrees(selected.lon,selected.lat)]);height=(sample[0]?.height||150)+1.8;}if(v.isDestroyed())return;v.camera.setView({destination:Cesium.Cartesian3.fromDegrees(selected.lon,selected.lat,height),orientation:{heading:0,pitch:Cesium.Math.toRadians(-2),roll:0}});setInGame(true);setMessage("Исследуй Москву");}catch{setMessage("Не удалось определить высоту рельефа; используется приблизительная высота.");v.camera.setView({destination:Cesium.Cartesian3.fromDegrees(selected.lon,selected.lat,152),orientation:{heading:0,pitch:0,roll:0}});setInGame(true);}finally{setLoading(false);}}
async function save(e){e.preventDefault();setSaving(true);setError("");try{const d=await api("/api/auth/profile",{method:"PATCH",body:JSON.stringify({email,robloxUsername:roblox})});onUserUpdate(d.user);setSettings(false);}catch(e){setError(e.message);}finally{setSaving(false);}}
return <div className="game-shell"><div className="map-host" ref={host}/><header className="game-top"><div className="game-brand"><span className="brand-icon">MS</span><div>MY SUBSCRIBERS<small>VERSION I / MOSCOW</small></div></div><div className="world-status"><span className="live-dot"/> WORLD ONLINE <span className="status-sep"/> 3D MAP</div><div className="user-menu"><div className="user-avatar">{avatar?<img src={avatar}/>:<User size={18}/>}</div><span>{user.nickname}</span>{deviceEnabled&&<button className="icon-btn" title="Режим самолётов" onClick={()=>{setAirplaneMode(v=>!v);setMessage(airplaneMode?"Режим самолётов выключен":"Режим самолётов включён: поиск рейсов рядом с игроком.");}}>{airplaneMode?"САМОЛЁТЫ: ВКЛ":"САМОЛЁТЫ"}</button>}<button className="icon-btn" title="Открыть RADAR" onClick={onOpenRadar}>RADAR</button><button className="icon-btn" title="Настройки" onClick={()=>setSettings(true)}><Settings size={18}/></button><button className="icon-btn" title="Выйти" onClick={onLogout}><LogOut size={18}/></button></div></header>
<div className="world-controls"><div className="time-control"><div className="time-heading">{autoTime?<Sun size={15}/>:dayHour<6||dayHour>=19?<Moon size={15}/>:<Sun size={15}/>}<span>{autoTime?"АВТОЦИКЛ ДНЯ И НОЧИ":`ВРЕМЯ UTC ${String(Math.floor(dayHour)).padStart(2,"0")}:${String(Math.floor((dayHour%1)*60)).padStart(2,"0")}`}</span></div><input aria-label="Время суток" type="range" min="0" max="23.75" step="0.25" value={dayHour} onChange={e=>{setDayHour(Number(e.target.value));setAutoTime(false);}}/><button className="time-auto" onClick={()=>setAutoTime(v=>!v)}>{autoTime?"ПАУЗА ВРЕМЕНИ":"ЗАПУСТИТЬ ЦИКЛ"}</button></div><div className="camera-control"><button title="Отдалить" onClick={()=>viewer.current?.camera.zoomOut(500)}><Minus size={17}/></button><button title="Приблизить" onClick={()=>viewer.current?.camera.zoomIn(500)}><Plus size={17}/></button><button title="Сбросить вид" onClick={()=>viewer.current?.camera.flyTo({destination:Cesium.Cartesian3.fromDegrees(37.6173,55.7558,18000),duration:1.2})}><RotateCcw size={16}/></button></div><div className="camera-hint">ЛКМ — вращение · ПКМ — наклон · Колесо — масштаб</div></div>
{!inGame&&<><aside className="spawn-panel"><p className="eyebrow">WORLD SELECT / 001</p><h1>Москва<span className="green-dot">.</span></h1><p className="muted">Выбери место, с которого начнётся твоё путешествие.</p><div className="spawn-list">{spawnPoints.map(p=><button key={p.name} className={"spawn-option "+(selected?.name===p.name?"active":"")} onClick={()=>{setSelected(p);const v=viewer.current;v?.camera.flyTo({destination:Cesium.Cartesian3.fromDegrees(p.lon,p.lat,1700),duration:1.2});v?.entities.removeAll();v?.entities.add({position:Cesium.Cartesian3.fromDegrees(p.lon,p.lat),point:{pixelSize:12,color:Cesium.Color.fromCssColorString("#c9ff55"),outlineColor:Cesium.Color.BLACK,outlineWidth:2}});}}><MapPin size={17}/><span><b>{p.name}</b><small>{p.description}</small></span><ChevronRight size={16}/></button>)}</div>{selected&&<div className="selected-info"><span>ВЫБРАННАЯ ТОЧКА</span><b>{selected.name}</b><small>{selected.lat.toFixed(4)}° N · {selected.lon.toFixed(4)}° E</small></div>}<button className="primary-btn start-btn" disabled={!selected||loading} onClick={start}>{loading?"ЗАГРУЗКА...":"НАЧАТЬ ИГРУ"}<Play size={17} fill="currentColor"/></button><div className="panel-foot"><Compass size={15}/> OPEN WORLD · MOSCOW, RUSSIA</div></aside><div className="map-hint"><MapPin size={15}/> Нажми на карту, чтобы выбрать любую точку появления</div></>}
{inGame&&<><div className="game-crosshair">+</div><div className="game-hud"><div><span className="live-dot"/> {insideTrain?"MOSCOW METRO / INTERIOR":flightMode==="drone"?"DRONE FLIGHT":"FIRST PERSON"}</div><div>{selected?.lat.toFixed(4)}° N / {selected?.lon.toFixed(4)}° E</div></div><div className="controls-hint"><button className="flight-toggle" onClick={()=>setFlightMode(v=>v==="drone"?"firstPerson":"drone")}>{flightMode==="drone"?"ОТ ПЕРВОГО ЛИЦА":"РЕЖИМ ДРОНА"}</button>{insideTrain?<><Keyboard size={16}/><span>WASD — движение по салону</span><span>Мышь — осмотр</span><span>ESC — выйти из поезда</span></>:flightMode==="drone"?<><Keyboard size={16}/><span>W/S — вперёд/назад</span><span>A/D — поворот</span><span>SPACE / CTRL — высота</span><span>SHIFT — ускорение</span><span>V — смена камеры</span><button className="flight-toggle" onClick={()=>setDroneCameraMode(m=>m==="orbit"?"fpv":"orbit")}>{droneCameraMode==="orbit"?"КАМЕРА FPV":"КАМЕРА ВОКРУГ"}</button></>:<><Keyboard size={16}/><span>WASD — движение</span><span>SHIFT — бег</span><span>SPACE — вверх</span></>}<button onClick={()=>{metroExit.current?.();metroExit.current=null;setInsideTrain(false);setInGame(false);}}><ArrowLeft size={14}/> МЕНЮ</button></div></>}
<div className="bottom-message">{message}</div>{airplaneMode&&deviceEnabled&&<aside style={{position:"absolute",right:16,top:86,width:"min(390px,calc(100vw - 32px))",maxHeight:"min(68vh,680px)",overflow:"auto",zIndex:20,padding:14,border:"1px solid rgba(201,255,85,.35)",borderRadius:12,background:"rgba(7,16,19,.94)",color:"#edf3eb",backdropFilter:"blur(12px)",boxShadow:"0 12px 40px rgba(0,0,0,.35)"}}>
<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8}}><b>АВИАЦИОННОЕ ТАБЛО</b><span style={{fontSize:11,color:"#c9ff55"}}>{aircraftRequestStatus}</span></div>
<div style={{fontSize:11,opacity:.7,margin:"7px 0 10px"}}>Рядом с игроком · радиус 35 км · обновление 15 сек.</div>
<div style={{fontSize:12,fontWeight:700,marginBottom:6}}>ПРИБЛИЖАЮЩИЕСЯ / ОБНАРУЖЕННЫЕ ({nearbyFlights.length})</div>
{nearbyFlights.length===0?<div style={{fontSize:12,opacity:.7,padding:"10px 0"}}>Пока нет обнаруженных самолётов. Проверь журнал обмена ниже.</div>:nearbyFlights.slice(0,12).map((flight,index)=><div key={String(flight.id??flight.callsign??index)} style={{padding:"8px 0",borderTop:"1px solid rgba(255,255,255,.1)",fontSize:12}}><div style={{display:"flex",justifyContent:"space-between",gap:8}}><b>{flight.flightNumber||flight.callsign||("Рейс "+(flight.id??index+1))}</b><span>{flight.distanceKm.toFixed(1)} км</span></div><div style={{opacity:.8,marginTop:3}}>{flight.origin||"Вылет неизвестен"} → {flight.destination||"Прилёт неизвестен"}</div><div style={{color:flight.flightStatus==="ПРИЗЕМЛИЛСЯ"?"#9be36a":flight.flightStatus==="ПРИБЛИЖАЕТСЯ"?"#ffd27a":"#9bb4c4",marginTop:3,fontSize:10}}>{flight.flightStatus||"ОБНАРУЖЕН"} · AGL {flight.aglFeet===null?"—":Math.round(flight.aglFeet)+" ft"}</div><div style={{opacity:.65,marginTop:3}}>Высота raw: {flight.altitudeRaw??"—"} · Скорость raw: {flight.speedRaw??"—"} · Курс: {flight.heading??"—"}°</div></div>)}
<div style={{display:"flex",justifyContent:"space-between",alignItems:"center",margin:"12px 0 6px"}}><b style={{fontSize:12}}>ЖУРНАЛ ОБМЕНА / ПРОВЕРКИ</b><button onClick={()=>setAircraftLogs([])} style={{fontSize:11,background:"transparent",color:"#c9ff55",border:0,cursor:"pointer"}}>ОЧИСТИТЬ</button></div>
{aircraftLogs.length===0?<div style={{fontSize:11,opacity:.65}}>Ожидаем первый запрос…</div>:aircraftLogs.slice(0,10).map(item=><div key={item.id} style={{borderTop:"1px solid rgba(255,255,255,.08)",padding:"6px 0",fontSize:11}}><div style={{display:"flex",gap:7,alignItems:"center"}}><span style={{color:item.level==="success"?"#9be36a":item.level==="error"?"#ff7777":"#ffd27a"}}>●</span><b>{item.time}</b><span>{item.message}</span></div><div style={{opacity:.6,margin:"3px 0 0 15px",wordBreak:"break-word"}}>{Object.entries(item.details||{}).map(([k,v])=>k+": "+v).join(" · ")}</div></div>)}
</aside>}
{settings&&<div className="modal-backdrop"><section className="settings-modal"><button className="modal-close" onClick={()=>setSettings(false)}>×</button><p className="eyebrow">ACCOUNT / SETTINGS</p><h2>Настройки профиля</h2><div className="profile-line"><div className="user-avatar large">{avatar?<img src={avatar}/>:<User/>}</div><div><b>{user.nickname}</b><small>My Subscribers player</small></div></div><div className="device-activation" style={{margin:"18px 0",padding:14,border:"1px solid rgba(201,255,85,.22)",borderRadius:10,background:"rgba(201,255,85,.045)"}}><p className="eyebrow">DEVICE ACCESS</p><h3 style={{margin:"4px 0 8px",color:"#edf3eb"}}>Режим самолётов</h3>{deviceEnabled?<p className="muted">Устройство активировано. Доступ подтверждён сервером.</p>:<form onSubmit={activateDevice}><label>ОДНОРАЗОВЫЙ КОД<input value={activationCode} onChange={e=>setActivationCode(e.target.value.toUpperCase().replace(/[^A-HJ-NP-Z2-9]/g,"").slice(0,10))} placeholder="10 символов" maxLength={10} autoComplete="off"/></label><button className="primary-btn" disabled={activationBusy||activationCode.length!==10}>{activationBusy?"АКТИВАЦИЯ...":"АКТИВИРОВАТЬ УСТРОЙСТВО"}</button></form>}{activationError&&<div className="error-msg">{activationError}</div>}{activationMessage&&<p className="muted">{activationMessage}</p>}<p className="fine-print">Код действует 15 минут и может быть использован только один раз на одном устройстве.</p></div><form onSubmit={save}><label>EMAIL<input type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="name@example.com"/></label><label>ROBLOX USERNAME<input value={roblox} onChange={e=>setRoblox(e.target.value)} placeholder="Roblox username"/></label>{error&&<div className="error-msg">{error}</div>}<button className="primary-btn" disabled={saving}>{saving?"СОХРАНЕНИЕ...":"СОХРАНИТЬ ИЗМЕНЕНИЯ"}</button></form><p className="fine-print">Никнейм аккаунта и пароль в этой версии не редактируются.</p></section></div>}</div>}
export default function App(){const[user,setUser]=useState(null),[checking,setChecking]=useState(true),[path,setPath]=useState(window.location.pathname);useEffect(()=>{const onPop=()=>setPath(window.location.pathname);window.addEventListener("popstate",onPop);return()=>window.removeEventListener("popstate",onPop);},[]);function navigate(to){window.history.pushState({}, "", to);setPath(to);}useEffect(()=>{if(localStorage.getItem(TOKEN_KEY))api("/api/auth/me").then(d=>setUser(d.user)).catch(()=>localStorage.removeItem(TOKEN_KEY)).finally(()=>setChecking(false));else setChecking(false);},[]);function logout(){localStorage.removeItem(TOKEN_KEY);setUser(null);navigate("/");}if(checking)return <div className="loading-screen"><div className="brand-mark">MS<span>✦</span></div><LoaderCircle className="spin"/></div>;if(!user)return <Auth onLogin={setUser}/>;return path==="/radar"?<Radar onBack={()=>navigate("/")}/>:<Game user={user} onLogout={logout} onUserUpdate={setUser} onOpenRadar={()=>navigate("/radar")}/>;}
