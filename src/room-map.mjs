const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});
export const MAP_CHUNK_SIZE = 12000;
export const MAP_CHUNK_WINDOW = 8;
const sha256 = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
  byte => byte.toString(16).padStart(2, '0')).join('');
const keyPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const isRecord = value => value && typeof value === 'object' && !Array.isArray(value);
const stableJSON = value => JSON.stringify(value, (_key, item) => isRecord(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
export const resourceHash = value => sha256(encoder.encode(stableJSON(value)));

// Tavern Helper can open the parent window's IndexedDB from its script iframe.
// PeerJS only packs plain objects created in the script's own realm.
const localStoredValue=value=>value&&typeof value==='object'&&!(value instanceof Object)?structuredClone(value):value;

export function toBase64(bytes) {
  let raw = '';
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(raw);
}
export const fromBase64 = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));

export function validateMapDescriptor(map) {
  if (!isRecord(map) || !/^[a-f0-9]{64}$/.test(map.hash) || !Number.isSafeInteger(map.bytes)
      || map.bytes < 1) throw Error('房主提供的地图大小或校验值无效');
  return Math.ceil(4 * Math.ceil(map.bytes / 3) / MAP_CHUNK_SIZE);
}

function mapScripts(items, update) {
  return items.map(script => Array.isArray(script?.scripts)
    ? {...update(script),scripts:mapScripts(script.scripts,update)} : update(script));
}

function sharedScripts(items) {
  return Array.isArray(items) ? mapScripts(items, script => {
    if (!isRecord(script)) return script;
    const copy = {...script};
    if ('data' in copy) copy.data = {};
    if (!script.export_with?.button && script.button) copy.button = {...script.button,buttons:[]};
    return copy;
  }) : [];
}

export function activeRegexes(rules) {
  return Array.isArray(rules) ? rules.filter(rule => isRecord(rule) && rule.disabled !== true && rule.enabled !== false) : [];
}

export function sharePreset(preset) {
  const extensions = preset.extensions ?? {};
  return {settings:preset.settings,prompts:preset.prompts,prompts_unused:preset.prompts_unused,
    extensions:{
      regex_scripts:activeRegexes(extensions.regex_scripts),
      ...(extensions.tavern_helper?.scripts ? {tavern_helper:{scripts:sharedScripts(extensions.tavern_helper.scripts)}} : {}),
    }};
}

export function shareCard(card) {
  if (!card.data.extensions) return card;
  const extensions = {...card.data.extensions};
  delete extensions.TavernHelper_characterScriptVariables;
  if (extensions.regex_scripts) extensions.regex_scripts = activeRegexes(extensions.regex_scripts);
  if (extensions.tavern_helper) {
    const {variables,scripts,...definition} = extensions.tavern_helper;
    extensions.tavern_helper = {...definition,...(scripts ? {scripts:sharedScripts(scripts)} : {})};
  }
  if (extensions.TavernHelper_scripts) extensions.TavernHelper_scripts = sharedScripts(extensions.TavernHelper_scripts);
  return {...card,data:{...card.data,extensions}};
}

export function retainLocalScriptData(shared, local) {
  const localData = new Map();
  for (const items of [local?.tavern_helper?.scripts,local?.TavernHelper_scripts]) {
    if (!Array.isArray(items)) continue;
    mapScripts(items, script => {
      if (typeof script?.content === 'string' && typeof script.id === 'string' && script.data) localData.set(script.id, script.data);
      return script;
    });
  }
  const restore = items => mapScripts(items, script => localData.has(script?.id)
    ? {...script,data:localData.get(script.id)} : script);
  const result = {...shared};
  if (shared.tavern_helper || local?.tavern_helper?.variables) {
    const helper = result.tavern_helper = {...shared.tavern_helper};
    if (Array.isArray(helper.scripts)) helper.scripts = restore(helper.scripts);
    if (local?.tavern_helper?.variables) helper.variables = local.tavern_helper.variables;
  }
  if (Array.isArray(result.TavernHelper_scripts)) result.TavernHelper_scripts = restore(result.TavernHelper_scripts);
  if (local?.TavernHelper_characterScriptVariables)
    result.TavernHelper_characterScriptVariables = local.TavernHelper_characterScriptVariables;
  return result;
}

export function sharedRoomMap(map){return {...map,...(map.globalScripts?{globalScripts:sharedScripts(map.globalScripts)}:{}),...(map.globalRegexes ? {globalRegexes:activeRegexes(map.globalRegexes)} : {}),card:shareCard(map.card),
    ...(map.preset ? {preset:{...map.preset,data:sharePreset(map.preset.data)}} : {})};}

export async function encodeRoomMap(map) {
  const bytes = encoder.encode(stableJSON(sharedRoomMap(map)));
  const descriptor = {hash: await sha256(bytes), bytes: bytes.length};
  return {descriptor, data: toBase64(bytes)};
}
export function describeRoomMap(map) {
  return {
    card:map.card.data.name,
    links:{primary:map.links.primary,additional:[...map.links.additional],chat:map.links.chat},
    books:map.books.map(book=>book.name),
    preset:map.preset?.name ?? null,
  };
}

export async function decodeRoomMap(descriptor, data) {
  validateMapDescriptor(descriptor);
  if (data.length !== 4 * Math.ceil(descriptor.bytes / 3)) throw Error('地图下载长度不符');
  const bytes = fromBase64(data);
  if (bytes.length !== descriptor.bytes || await sha256(bytes) !== descriptor.hash) throw Error('地图校验失败，请重新同步');
  const map = JSON.parse(decoder.decode(bytes), (key, value) =>
    ['__proto__', 'constructor', 'prototype'].includes(key) ? undefined : value);
  return validateRoomMap(map);
}

export function validateRoomMap(map){
  if ((map?.hasOpening !== undefined && typeof map.hasOpening !== 'boolean') || (map?.globalRegexes !== undefined && !Array.isArray(map.globalRegexes)) || (map?.opening !== undefined && typeof map.opening !== 'string') || map?.schema !== 1 || !keyPattern.test(map.roomId) || !isRecord(map.card?.data)
      || typeof map.card.data.name !== 'string' || !map.card.data.name.trim()
      || typeof map.avatar !== 'string'
      || !Array.isArray(map.books)
      || !map.books.every(book => typeof book?.name === 'string' && book.name.trim()
        && !/[/\\\x00-\x1f]/.test(book.name) && (isRecord(book.data?.entries)||Array.isArray(book.data?.entries)))
      || !map.links || !Array.isArray(map.links.additional)) throw Error('同步的角色卡或世界书格式无效');
  if(map.globalScripts!==undefined&&!Array.isArray(map.globalScripts)
    ||map.links.global!==undefined&&!Array.isArray(map.links.global)
    ||map.sharedHistory!==undefined&&(!Array.isArray(map.sharedHistory)||!map.sharedHistory.every(m=>typeof m?.mes==='string'&&typeof m.name==='string'&&typeof m.is_user==='boolean')))throw Error('房间资源格式无效');
  const bookNames = new Set(map.books.map(book => book.name));
  if(bookNames.size!==map.books.length)throw Error('同一张地图有多份相同文件名的世界书，无法确定绑定目标');
  for (const name of [map.links.primary, map.links.chat, ...map.links.additional,...(map.links.global??[])]) {
    if (name !== null && !bookNames.has(name)) throw Error('地图缺少引用的世界书');
  }
  if (map.preset && (typeof map.preset.name !== 'string' || !map.preset.name.trim()
      || /[/\\\x00-\x1f]/.test(map.preset.name)
      || !isRecord(map.preset.data?.settings) || !Array.isArray(map.preset.data.prompts)
      || !Array.isArray(map.preset.data.prompts_unused))) throw Error('同步的预设格式无效');
  return map;
}

export function roomMapAssets(map) {
  const scripts = [];
  let enableScripts = false;
  const visit = (items, enabled = true) => {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      const active = enabled && item?.enabled !== false;
      if (typeof item?.content === 'string') {
        scripts.push(String(item.name || '未命名脚本'));
        if (active) enableScripts = true;
      }
      if (Array.isArray(item?.scripts)) visit(item.scripts,active);
    }
  };
  const extensions = map.card.data.extensions;
  visit(extensions?.tavern_helper?.scripts ?? extensions?.TavernHelper_scripts);
  const regexes = extensions?.regex_scripts;
  const regexCount = Array.isArray(regexes) ? regexes.length : 0;
  const enableRegexes = regexCount > 0 && regexes.some(regex => !regex?.disabled);
  const globalRegexCount = activeRegexes(map.globalRegexes).length;
  const scopedScripts = scripts.length;
  const enableCharacterScripts = scopedScripts>0&&enableScripts;
  enableScripts = false;
  visit(map.preset?.data.extensions?.tavern_helper?.scripts);
  const presetRules = map.preset?.data.extensions?.regex_scripts;
  const presetRegexes = Array.isArray(presetRules)?presetRules.length:0;
  const codePattern=/<\s*(?:script|iframe|object|embed)\b|\bon\w+\s*=|javascript\s*:/i;
  const hasCode=value=>typeof value==='string'?codePattern.test(value):
    !!value&&typeof value==='object'&&Object.entries(value).some(([key,child])=>codePattern.test(key)||hasCode(child));
  const embeddedCode=hasCode(map.card.data);
  return {scripts,regexCount,enableScripts:enableCharacterScripts,enableRegexes,
    ...(map.preset?{preset:map.preset.name,presetRegexes,enablePresetScripts:enableScripts,
      enablePresetRegexes:presetRegexes>0&&presetRules.some(regex=>regex?.enabled!==false&&regex?.disabled!==true)}:{}),
    ...(globalRegexCount?{globalRegexCount}:{}),
    requiresConsent: globalRegexCount > 0 || scripts.length > 0 || regexCount > 0 || presetRegexes > 0 || embeddedCode};
}

export function createRoomMapStore(indexedDB) {
  let opened;
  function database() {
    if (!indexedDB) throw Error('当前酒馆不提供地图存储');
    if (!opened) opened = new Promise((resolve, reject) => {
      const request = indexedDB.open('miemie-multiplayer-lobby-maps', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('maps');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { opened = null; reject(request.error); };
    });
    return opened;
  }
  async function access(mode, run) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('maps', mode);
      const request = run(transaction.objectStore('maps'));
      transaction.oncomplete = () => {
        try { resolve(localStoredValue(request.result)); }
        catch(error) { reject(error); }
      };
      transaction.onabort = () => reject(transaction.error?.name==='QuotaExceededError' ? Error('本机存储空间不足。请释放空间后重新同步，已下载的资源会保留。') : transaction.error || Error('地图存储失败'));
    });
  }
  const hostIndex='host-state-index';
  const hostKey=id=>'host-state:'+id;
  async function writeHost(id,expected,saved,signal,inventory,attachment){
    const db=await database();
    signal?.throwIfAborted();
    return new Promise((resolve,reject)=>{
      const transaction=db.transaction('maps','readwrite'),store=transaction.objectStore('maps');
      let failure,index;
      const abort=()=>{
        try{transaction.abort();}catch{/* The transaction has already finished. */}
      };
      signal?.addEventListener('abort',abort,{once:true});
      const previous=store.get(hostKey(id));
      previous.onsuccess=()=>{
        if((previous.result?.state?.revision??null)!==expected){
          failure=Error('房间存档已在其他窗口更新，请重新打开房间');
          abort();
          return;
        }
        const request=store.get(hostIndex);
        request.onsuccess=()=>{
          try{
            const prior=localStoredValue(request.result)??{current:null,rooms:[]};
            const rooms=prior.rooms.filter(row=>row.id!==id);
            if(saved){
              const {title,phase,round}=saved.state;
              rooms.unshift({id,title,round,role:'host',ended:phase==='ended'});
              store.put(saved,hostKey(id));
              if(inventory!==undefined)store.put(inventory,'inventory:'+id);
              // The host-only outbox and its bytes must survive a reload together.
              if(attachment)store.put(attachment.bytes,'attachment:script-v2:'+id+':'+attachment.hash);
            }else store.delete(hostKey(id));
            const old=previous.result?.state?.nativePrepared?.shares;
            if(old?.length){
              const discarded=new Set(old.map(row=>row.hash));
              for(const row of saved?.state.nativePrepared?.shares??[])discarded.delete(row.hash);
              if(discarded.size){
                // A promoted, public or directed record can still share these bytes.
                const sync=saved?.state.scriptSync;
                for(const row of sync?.messages??[])discarded.delete(row.hash);
                for(const row of sync?.directed??[])discarded.delete(row.hash);
                for(const hash of discarded)store.delete('attachment:script-v2:'+id+':'+hash);
              }
            }
            index={current:saved?id:prior.current===id?null:prior.current,rooms};
            store.put(index,hostIndex);
          }catch(error){
            failure=error;
            abort();
          }
        };
      };
      transaction.oncomplete=()=>{signal?.removeEventListener('abort',abort);resolve(index);};
      transaction.onabort=()=>{
        signal?.removeEventListener('abort',abort);
        reject(failure??signal?.reason??transaction.error??Error('房间存档保存已中止'));
      };
    });
  }
  return {
    readHostIndex: async()=>await access('readonly',store=>store.get(hostIndex))??{current:null,rooms:[]},
    readHost: id=>access('readonly',store=>store.get(hostKey(id))),
    writeHost,
    async roomAssetHashes(room){
      const prefix='room-asset:'+room+':';
      const keys=await access('readonly',store=>store.getAllKeys(IDBKeyRange.bound(prefix,prefix+'\uffff')));
      return new Set(keys.map(k=>k.slice(prefix.length)));
    },
    has: async key => (await access('readonly', store => store.getKey(key))) !== undefined,
    get: key => access('readonly', store => store.get(key)),
    put: (key, value) => access('readwrite', store => store.put(value, key)),
    remove: key => access('readwrite', store => store.delete(key)),
    forgetGuestRoom(roomId) {
      return access('readwrite', store => {
        const prefix='room-asset:'+roomId+':';
        store.delete(IDBKeyRange.bound(prefix,prefix+'\uffff'));
        store.delete('isolated:'+roomId);
        store.delete('carrier:'+roomId);
        store.delete('guest-branch:'+roomId);
        for(const prefix of ['attachment:script-v2:'+roomId+':','attachment:'+roomId+':','host:'+roomId+':']){
          store.delete(IDBKeyRange.bound(prefix,prefix+'\uffff'));
        }
        store.delete('host:'+roomId);
        const indexKey='attachment-index:'+roomId, index=store.get(indexKey);
        index.onsuccess=()=>{
          for(const hash of Object.keys(index.result??{}))store.delete('attachment:'+roomId+':'+hash);
          store.delete(indexKey);
        };
        return index;
      });
    },
    async saveAttachment(roomId,hash,bytes) {
      const db=await database();
      return new Promise((resolve,reject)=>{
        const transaction=db.transaction('maps','readwrite'),store=transaction.objectStore('maps');
        const key='attachment-index:'+roomId, request=store.get(key);
        request.onsuccess=()=>{
          const entries=request.result??{};
          entries[hash]=bytes.byteLength;
          store.put(entries,key);
          store.put(bytes,'attachment:'+roomId+':'+hash);
        };
        transaction.oncomplete=()=>resolve();
        transaction.onabort=()=>reject(transaction.error||Error('无法保存联机附件'));
      });
    },
  };
}
