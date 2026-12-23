import {attachmentHash} from './shared-attachments.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8',{fatal:true});
const maxHeaderLength = 0xffffffff;
const packetType = 'application/octet-stream';
const validFileName = name => typeof name==='string' && !/[\u0000-\u001f\u007f]/.test(name);
const validFileType = type => typeof type==='string' && /^[ -~]*$/.test(type);
export const validSyncId = id => typeof id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
export const validSyncHash = hash => typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash);

export const validSyncKey = key => key===null || typeof key==='string' && key.length>0;

// Omission is the only public wire form. Canonical sets give the same key
// and packet digest regardless of the order supplied by a script.
export function validRecipients(row) {
  if(!Object.hasOwn(row,'recipients'))return true;
  const ids=row.recipients;
  if(!Array.isArray(ids)||!ids.length)return false;
  for(let i=0;i<ids.length;i++)if(!validSyncId(ids[i])||i>0&&ids[i-1]>=ids[i])return false;
  return true;
}

export function sameRecipients(a,b) {
  return a===b || !!a&&!!b&&a.length===b.length&&a.every((id,i)=>id===b[i]);
}

export function validScriptPacket(entry) {
  return !!entry && entry.type===packetType && validSyncHash(entry.hash)
    && Number.isSafeInteger(entry.bytes) && entry.bytes>4;
}

export async function packScriptData({data,files=[]}={},key,recipients) {
  if (!Array.isArray(files) || (data===undefined && !files.length)) throw Error('请提交 JSON 或文件');
  if (key!==undefined && !validSyncKey(key)) throw Error('共享状态名称无效');
  const parts = [];
  const info = files.map(file=>{
    if (typeof file?.slice!=='function' || !Number.isSafeInteger(file.size) || file.size<0)
      throw Error('同步文件无效');
    const {size,type} = file;
    const name = typeof file.name==='string' ? file.name : '';
    if (!validFileName(name) || !validFileType(type)) throw Error('同步文件名称或类型无效');
    parts.push(file);
    return {name,type,size};
  });
  const meta = data===undefined ? {files:info} : {data,files:info};
  if (key!==undefined) meta.key=key;
  if (recipients!==undefined) {
    if(!validRecipients({recipients}))throw Error('同步接收者无效');
    meta.recipients=recipients;
  }
  const header = encoder.encode(JSON.stringify(meta,(_key,value)=>{
    if (value===undefined || typeof value==='function' || typeof value==='symbol'
      || typeof value==='number'&&!Number.isFinite(value)) throw Error('同步数据需要是有效的 JSON');
    return value;
  }));
  if (header.length>maxHeaderLength) throw Error('同步数据头无法用四字节长度表示');
  const total=4+header.length+info.reduce((sum,file)=>sum+file.size,0);
  if (!Number.isSafeInteger(total)) throw Error('同步数据的实际字节数无法表示');
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0,header.length);
  const blob = new Blob([length,header,...parts],{type:packetType});
  if (blob.size!==total) throw Error('同步数据与声明字节数不符');
  return {blob,entry:{type:packetType,bytes:blob.size,hash:await attachmentHash(blob)}};
}

export async function unpackScriptData(blob) {
  if (!Number.isSafeInteger(blob.size) || blob.size<=4) throw Error('同步数据大小无效');
  const size = new DataView(await blob.slice(0,4).arrayBuffer()).getUint32(0);
  if (size<2 || size>blob.size-4) throw Error('同步数据头无效');
  const meta = JSON.parse(decoder.decode(await blob.slice(4,4+size).arrayBuffer()));
  if (!Array.isArray(meta?.files) || !validRecipients(meta) || (meta.data===undefined && !meta.files.length)
      || (Object.hasOwn(meta,'key') && !validSyncKey(meta.key))) throw Error('同步文件清单无效');
  let offset=4+size;
  const files=meta.files.map(file=>{
    if (!validFileName(file?.name) || !validFileType(file?.type) || !Number.isSafeInteger(file?.size)
      || file.size<0 || file.size>blob.size-offset) throw Error('同步文件描述无效');
    const part=blob.slice(offset,offset+file.size,file.type);
    offset+=file.size;
    return file.name ? new File([part],file.name,{type:file.type}) : part;
  });
  if (offset!==blob.size) throw Error('同步数据存在未声明的内容');
  return {data:meta.data,files,...(Object.hasOwn(meta,'key')?{key:meta.key}:{}),
    ...(meta.recipients?{recipients:meta.recipients}:{})};
}
