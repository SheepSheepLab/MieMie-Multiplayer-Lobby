// Run only against the explicitly supplied lab WebView.
import assert from 'node:assert/strict';
export async function androidGuest(endpoint,script,network,code,password,host){
 const pages=await (await fetch(endpoint+'/json/list')).json();
 const tab=pages.find(p=>p.type==='page'&&/tauri/.test(p.url));
 const socket=new WebSocket(tab.webSocketDebuggerUrl);
 await new Promise((res,rej)=>{socket.onopen=res;socket.onerror=rej});
 const pending=new Map();let seq=0;
 socket.onmessage=({data})=>{const reply=JSON.parse(data);pending.get(reply.id)?.(reply);pending.delete(reply.id)};
 const rpc=(method,params={})=>new Promise((res,rej)=>{const id=++seq;pending.set(id,r=>r.error?rej(Error(r.error.message)):res(r.result));socket.send(JSON.stringify({id,method,params}))});
 const run=async(fn,...args)=>{const r=await rpc('Runtime.evaluate',{expression:'('+fn.toString()+')(...'+JSON.stringify(args)+')',returnByValue:true,awaitPromise:true,userGesture:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);return r.result.value};
 const wait=async(fn,...args)=>{for(let i=0;i<220;i++){const r=await run(fn,...args);if(r)return r;await new Promise(r=>setTimeout(r,250))}throw Error('Android timeout '+fn.toString().slice(0,150)+' '+await run(()=>document.querySelector('.mm-main')?.innerText.slice(-350)))};
 const click=async act=>wait(a=>{const b=[...document.querySelectorAll('[data-act]')].find(b=>b.dataset.act===a&&b.offsetWidth&&!b.disabled);if(!b)return false;b.click();return true},act);
 const snapshot=()=>{const c=SillyTavern.getContext();return {cards:c.characters.map(x=>x.avatar),books:TavernHelper.getWorldbookNames(),preset:TavernHelper.getLoadedPresetName(),regex:c.extensionSettings.regex}};
 try{
  await wait(()=>!!window.TavernHelper&&!!window.SillyTavern);
  await run(async s=>{const trees=TavernHelper.getScriptTrees({type:'global'});await TavernHelper.replaceScriptTrees([...trees.filter(x=>x.id!==s.id&&!x.name.startsWith('咩咩联机大厅 ')).map(x=>x.name.startsWith('咩咩Hub')?{...x,enabled:false}:x),s],{type:'global'});},script);
  await wait(()=>!!window.__miemieMultiplayerLobbyV1);
  await run(()=>{const c=SillyTavern.getContext();c.powerUserSettings.personas['miemie-iso-tt.png']='安卓测试成员';c.powerUserSettings.persona_descriptions['miemie-iso-tt.png']={description:'安卓测试'};});
  await run(()=>window.__miemieMultiplayerLobbyV1.open());
  await run(()=>document.querySelector('.mm-persona-picker').open=true);await click('select-persona:miemie-iso-tt.png');
  const before=await run(snapshot);
  await run((network,code,password)=>{const p=document.querySelector('.mm-main');for(const [f,v] of Object.entries({network:JSON.stringify(network),invite:code,password})){const e=p.querySelector('[data-field="'+f+'"]');e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}))}},network,code,password);
  await click('join');
  await wait(()=>{const p=document.querySelector('.mm-main');if(p.querySelector('[data-act="map-confirm"],[data-room-character]'))throw Error('Unexpected manual room step');
    if(p.querySelector('[data-act="map-retry"]'))throw Error(p.querySelector('.mm-session-pause')?.textContent);
    return !!SillyTavern.getContext().chatMetadata?.miemie_room_id && [...p.querySelectorAll('button,summary,span,strong')].some(el=>el.textContent.trim()==='房间资源');});await click('close');
  await wait(()=>/第三个开场.*FIXTURE_CARD_RENDERED.*FIXTURE_PRESET_RENDERED/.test(document.querySelector('#chat > .mes .mes_text')?.innerText));
  assert.ok(await run(()=>SillyTavern.getContext().chat[0].extra.miemie_room_opening));
  const roomCard=await run(()=>{
    const c=SillyTavern.getContext(),card=c.characters[c.characterId];
    if(card.data?.extensions?.miemie_guest_room?.id!==c.chatMetadata.miemie_room_id||card.description)throw Error('Missing room-only card');
    return card.avatar;
  });
  assert.ok(!before.cards.includes(roomCard));
  const withRoom={...before,cards:[...before.cards,roomCard].sort()};
  const readRoomState=async()=>{const state=await run(snapshot);state.cards.sort();return state;};
  assert.deepEqual(await readRoomState(),withRoom);
  await run(()=>window.__miemieMultiplayerLobbyV1.open());await click('leave');await wait(()=>{const b=document.querySelector('[data-confirm-accept]');if(!b)return false;b.click();return true});await wait(()=>!document.querySelector('.mm-seat.mine'));
  assert.deepEqual(await readRoomState(),withRoom);
  console.log('PASS Android TT: native WebView joined desktop room, opened isolated story, returned and left; native resources preserved. verified alternate opening and both rules.');
 }finally{socket.close()}
}
