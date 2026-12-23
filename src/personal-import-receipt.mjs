import {resourceHash} from './room-map.mjs';

const unavailable=message=>Error('酒馆尚未确认保存'+message);

export function createPersonalImportReceipt(host,context) {
  const writes=new Map(), pending=new Map();

  async function readJson(path,body,signal) {
    const headers=context().getRequestHeaders();
    let response;
    try {
      response=await host.fetch(path,{method:'POST',headers,body:JSON.stringify(body),cache:'no-store',signal});
    } catch {
      signal.throwIfAborted();
      return null;
    }
    if(!response.ok){
      if(response.status===408||response.status===429||response.status>=500)return null;
      throw unavailable('（酒馆读取 HTTP '+response.status+'），请重试');
    }
    try {
      return {value:await response.json()};
    } catch(error) {
      signal.throwIfAborted();
      if(error?.name!=='SyntaxError')return null;
      throw unavailable('（酒馆读取格式异常），请重试');
    }
  }

  async function readMatches(receipts,bookNames,signal) {
    if(!receipts.length&&!bookNames.length)return [];
    const result=await readJson('/api/settings/get',{},signal);
    signal.throwIfAborted();
    if(!result)return null;
    const {settings,world_names}=result.value??{};
    // The native worldbook endpoint can return an empty template for a missing file.
    if(bookNames.some(name=>!Array.isArray(world_names)||!world_names.includes(name)))
      throw unavailable('（未能读回本次导入的世界书），请重试');
    if(!receipts.length)return [];
    let data;
    try {if(typeof settings==='string')data=JSON.parse(settings);} catch { /* Report a safe error below. */ }
    if(!data||typeof data!=='object'||Array.isArray(data))throw unavailable('（设置读取格式异常），请重试');
    return Promise.all(receipts.map(async({hash,saved})=>{
      const value=saved(data);
      return value!==undefined&&await resourceHash(value)===hash;
    }));
  }

  async function awaitReceipt({checks,files,bookNames,scheduled=false},signal) {
    const receipts=await Promise.all(checks.map(async({value,saved,local})=>({hash:await resourceHash(value),saved,local})));
    const {eventSource,eventTypes}=context(), event=eventTypes?.SETTINGS_UPDATED;
    let settingsConfirmed=false;
    let wake, updated=false, readDelay=250, saveDelay=4000, retrySaveAt=Date.now()+saveDelay;
    const onSave=()=>{updated=true;wake?.();};
    const subscribe=event&&eventSource?.on&&eventSource?.removeListener;
    const wait=(delay=readDelay)=>new Promise(resolve=>{
      const done=()=>{
        clearTimeout(timer);
        wake=undefined;
        signal.removeEventListener('abort',done);
        resolve();
      };
      const timer=setTimeout(done,delay);
      wake=done;
      signal.addEventListener('abort',done,{once:true});
      if(signal.aborted||updated)done();
    });
    if(subscribe)eventSource.on(event,onSave);
    try {
      // On a new native binding the old settings cannot contain the write yet.
      // Wake on actual save; a missed event only delays verification, never rejects it.
      if(subscribe&&scheduled&&!signal.aborted)await wait(saveDelay);
      while(true){
        signal.throwIfAborted();
        updated=false;
        const [matched,confirmed]=await Promise.all([
          settingsConfirmed ? [] : readMatches(receipts,bookNames,signal),
          Promise.all(files.map(async({path,body,verify,label})=>{
            const result=await readJson(path,body,signal);
            if(!result)return false;
            if(!await verify(result.value))throw unavailable('（'+label+'读回内容与导入不符），请重试');
            return true;
          })),
        ]);
        signal.throwIfAborted();
        files=files.filter((_,index)=>!confirmed[index]);
        if(matched){
          settingsConfirmed=matched.every(Boolean);
          if(settingsConfirmed&&!files.length)return;
          // Give the native debounce and other settings edits time to settle.
          // A failed native save may have no completion event. Reschedule only
          // while the missing resources still match their local import.
          if(matched.includes(false)&&Date.now()>=retrySaveAt&&!updated){
            const unchanged=await Promise.all(receipts.map(async({hash,local},i)=>{
              if(matched[i]||!local)return true;
              const value=local();
              return value!==undefined&&await resourceHash(value)===hash;
            }));
            signal.throwIfAborted();
            if(!unchanged.every(Boolean))throw unavailable('（导入的本地资源已更改），请重试');
            if(!updated){
              context().saveSettingsDebounced();
              saveDelay=Math.min(saveDelay*2,30000);
              retrySaveAt=Date.now()+saveDelay;
            }
          }
        }
        await wait();
        readDelay=Math.min(readDelay*2,1500);
      }
    } finally {
      if(subscribe)eventSource.removeListener(event,onSave);
    }
  }

  return function confirm(key,signal,write){
    signal?.throwIfAborted();
    let task=pending.get(key);
    if(!task){
      // Returning from the detail cancels the read, but a new click can join
      // the same native import if that write stage is still in progress.
      let changes=writes.get(key);
      if(!changes){
        changes=Promise.resolve().then(write).finally(()=>writes.delete(key));
        writes.set(key,changes);
      }
      const controller=new AbortController();
      task={controller,users:0,promise:changes.then(receipt=>{
        controller.signal.throwIfAborted();
        return awaitReceipt(receipt,controller.signal);
      }).finally(()=>{
        controller.abort();
        if(pending.get(key)===task)pending.delete(key);
      })};
      pending.set(key,task);
    }
    task.users++;
    return new Promise((resolve,reject)=>{
      const release=()=>{
        signal?.removeEventListener('abort',abort);
        if(--task.users===0&&pending.get(key)===task){
          pending.delete(key);
          task.controller.abort();
        }
      };
      const abort=()=>{release();reject(signal.reason);};
      signal?.addEventListener('abort',abort,{once:true});
      task.promise.then(()=>{
        if(!signal?.aborted){release();resolve();}
      },error=>{
        if(!signal?.aborted){release();reject(error);}
      });
    });
  };
}
