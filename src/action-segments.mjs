import {fromBase64,toBase64} from './room-map.mjs';

const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;

export function parseActionSegments(content) {
  const parts = content.split('~~');
  if (parts.length % 2 === 0) throw Error('请用成对的 ~~ 标记隐藏段落');
  return parts.flatMap((text, index) => text ? [{text, hidden:index % 2 === 1}] : []);
}

const characterCount=text=>graphemes?Array.from(graphemes.segment(text)).length:Array.from(text).length;
const encoder = new TextEncoder();
const encodePart = text => ({hidden:true,encoded:toBase64(encoder.encode(text)),length:characterCount(text)});

export const privateActionMode = mode => mode==='hidden'||mode==='mixed';

export function prepareActionSegments(content, mode) {
  if (typeof content!=='string'||!content.trim()||content.length>12000) throw Error('行动为空或过长');
  const draft=content.trim();
  if (mode==='hidden') return [encodePart(draft)];
  const parts=parseActionSegments(draft);
  if (!parts.some(part=>part.text.trim())) throw Error('行动为空或过长');
  return parts.map(part=>part.hidden ? encodePart(part.text) : part);
}

export function validateActionSegments(parts, mode) {
  if (!Array.isArray(parts) || !parts.length || parts.length>12000) throw Error('混合行动段落无效');
  if (mode==='hidden'&&(parts.length!==1||parts[0]?.hidden!==true))throw Error('暗行动必须整段编码');
  let size=0;
  const validated=parts.map(part=>{
    if (part?.hidden===true) {
      const {encoded,length}=part;
      if (typeof encoded!=='string'||encoded.length>48000||encoded.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)
        || !Number.isSafeInteger(length)||length<1||length>12000||length>encoded.length*3/4||part.text!==undefined)
        throw Error('隐藏段落必须由提交端编码');
      size+=encoded.length;
      return {hidden:true,encoded,length};
    }
    if (typeof part?.text!=='string'||!part.text.length||part.text.length>12000||typeof part.hidden!=='boolean')throw Error('混合行动段落无效');
    size+=part.text.length;
    return {text:part.text,hidden:part.hidden};
  });
  if (size>48000||!validated.some(part=>part.encoded||part.text.trim()))throw Error('行动为空或过长');
  return validated;
}

export function migratePrivateAction(action) {
  if (action.skip) return action;
  const {content,segments,actionOwner,...summary}=action;
  return {...summary,actionOwner:actionOwner??action.playerId,
    segments:segments ? segments.map(part=>part.hidden&&!part.encoded?encodePart(part.text):part) : [encodePart(content)]};
}

export function maskActionSegments(segments) {
  return segments.map(part=>part.hidden
    ? {length:part.length??characterCount(part.text)}
    : {text:part.text});
}

export function ownHiddenActionText(part) {
  if (part.encoded) {
    try{return new TextDecoder('utf-8',{fatal:true}).decode(fromBase64(part.encoded));}
    catch{return '无法读取隐藏段落';}
  }
  return part.text;
}

export function visibleActionText(action) {
  return action.segments?.map(part => part.text ?? '█'.repeat(part.length)).join('') ?? action.content ?? '';
}

export function modelActionText(action) {
  return action.segments?.map(({text,hidden,encoded}) => {
    if (!hidden) return text;
    if (!encoded) throw Error('隐藏行动尚未编码');
    return '【仅裁判可见·UTF-8 Base64】'+encoded+'【隐藏段结束】';
  }).join('') ?? action.content;
}
