import {attachmentHash,MAX_ATTACHMENT_BYTES} from './shared-attachments.mjs';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8',{fatal:true});
const headerLimit = 64 * 1024;
const fileLimit = 8;
const packetType = 'application/octet-stream';
const validFileName = name => typeof name==='string' && name.length<=180 && !/[\u0000-\u001f\u007f]/.test(name);
const validFileType = type => typeof type==='string' && type.length<=180 && /^[ -~]*$/.test(type);
export const validSyncId = id => typeof id==='string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
export const validSyncHash = hash => typeof hash==='string' && /^[a-f0-9]{64}$/.test(hash);

export function validScriptPacket(entry) {
  return !!entry && entry.type===packetType && validSyncHash(entry.hash)
    && Number.isSafeInteger(entry.bytes) && entry.bytes>4 && entry.bytes<=MAX_ATTACHMENT_BYTES;
}

export async function packScriptData({data,files=[]}={}) {
  if (!Array.isArray(files) || files.length>fileLimit || (data===undefined && !files.length))
    throw Error('请提交 JSON 或最多八个文件');
  const parts = [];
  const info = files.map(file=>{
    if (typeof file?.slice!=='function' || !Number.isSafeInteger(file.size) || file.size<0 || file.size>MAX_ATTACHMENT_BYTES)
      throw Error('同步文件无效或过大');
    const {size,type} = file;
    const name = typeof file.name==='string' ? file.name : '';
    if (!validFileName(name) || !validFileType(type)) throw Error('同步文件名称或类型无效');
    parts.push(file);
    return {name,type,size};
  });
  const meta = data===undefined ? {files:info} : {data,files:info};
  const header = encoder.encode(JSON.stringify(meta,(_key,value)=>{
    if (value===undefined || typeof value==='function' || typeof value==='symbol'
      || typeof value==='number'&&!Number.isFinite(value)) throw Error('同步数据需要是有效的 JSON');
    return value;
  }));
  if (header.length>headerLimit) throw Error('同步数据的 JSON 超过 64 KiB');
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0,header.length);
  if (4+header.length+info.reduce((sum,file)=>sum+file.size,0)>MAX_ATTACHMENT_BYTES)
    throw Error('单条同步数据与文件合计不能超过 16 MiB');
  const blob = new Blob([length,header,...parts],{type:packetType});
  return {blob,entry:{type:packetType,bytes:blob.size,hash:await attachmentHash(blob)}};
}

export async function unpackScriptData(blob) {
  if (blob.size<=4 || blob.size>MAX_ATTACHMENT_BYTES) throw Error('同步数据大小无效');
  const size = new DataView(await blob.slice(0,4).arrayBuffer()).getUint32(0);
  if (size<2 || size>headerLimit || size>blob.size-4) throw Error('同步数据头无效');
  const meta = JSON.parse(decoder.decode(await blob.slice(4,4+size).arrayBuffer()));
  if (!Array.isArray(meta?.files) || meta.files.length>fileLimit
      || (meta.data===undefined && !meta.files.length)) throw Error('同步文件清单无效');
  let offset=4+size;
  const files=meta.files.map(file=>{
    if (!validFileName(file?.name) || !validFileType(file?.type) || !Number.isSafeInteger(file?.size)
      || file.size<0 || offset+file.size>blob.size) throw Error('同步文件描述无效');
    const part=blob.slice(offset,offset+file.size,file.type);
    offset+=file.size;
    return file.name ? new File([part],file.name,{type:file.type}) : part;
  });
  if (offset!==blob.size) throw Error('同步数据存在未声明的内容');
  return {data:meta.data,files};
}
