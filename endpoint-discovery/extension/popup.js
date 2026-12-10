const $=id=>document.getElementById(id);
async function state(){const c=await chrome.storage.local.get(["enabled","targetHost"]);$("toggle").textContent=c.enabled?"Stop":"Start";$("toggle").classList.toggle("stop",!!c.enabled);$("status").textContent=c.enabled?"Сбор включён для "+c.targetHost:"Открой Endpoint Discovery, войди и нажми Start."}
$("toggle").onclick=async()=>{
 $("toggle").disabled=true;
 try{
  const c=await chrome.storage.local.get(["enabled"]);
  if(c.enabled){const r=await chrome.runtime.sendMessage({type:"ED_STOP"});if(!r?.ok)throw Error("Не удалось остановить сбор");$("status").textContent="Сбор остановлен.";await state();return}
  const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
  if(!tab?.id||!/^https:\/\//.test(tab.url||""))throw Error("Сначала открой HTTPS-вкладку Endpoint Discovery и войди как владелец.");
  const results=await chrome.scripting.executeScript({target:{tabId:tab.id},func:async()=>{
    const base=location.origin;
    const session=await fetch(base+"/api/session",{credentials:"include"}).then(r=>r.json());
    if(!session.authenticated)throw new Error("В этой вкладке не выполнен вход в Endpoint Discovery.");
    const response=await fetch(base+"/api/bridge/config",{credentials:"include"});
    const cfg=await response.json();if(!response.ok)throw new Error(cfg.error||"Не удалось получить настройки");
    return {serverUrl:base,targetHost:cfg.targetHost,token:cfg.token};
  }});
  const config=results?.[0]?.result;if(!config?.token)throw Error("Не удалось получить настройки из активной вкладки.");
  const started=await chrome.runtime.sendMessage({type:"ED_START_CONFIG",...config});
  if(!started?.ok)throw Error(started?.error||"Не удалось запустить Bridge");
  $("status").textContent="Сбор включён для "+started.targetHost;await state();
 }catch(e){$("status").textContent=e.message||"Ошибка запуска"}
 finally{$("toggle").disabled=false}
};
state();