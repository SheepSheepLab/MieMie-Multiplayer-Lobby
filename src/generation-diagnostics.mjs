import {providerFields} from './generation-errors.mjs';
// Only derived diagnostics leave this module. Never copy arbitrary provider strings.
function tags(text) {
  const result=[];
  for(const match of text.matchAll(/<\/?(?:status_format|status|user\d{1,2})>/gi)){
    result.push(match[0]);
  }
  return result;
}

export function requestSummary(messages,section) {
  const templates=[], summary=[];
  for(const message of messages){
    if(message.role!=='system'||typeof message.content!=='string')continue;
    const text=message.content;
    for(const match of text.matchAll(/<status_format>[\s\S]*?<\/status_format>/g)){
      templates.push(tags(match[0]));
    }
    if(!section)continue;
    const start=text.indexOf(section.heading);
    if(start<0)continue;
    const end=section.end?text.indexOf(section.end,start+section.heading.length):-1;
    for(const tag of tags(text.slice(start,end<0?undefined:end)))summary.push(tag);
  }
  return {模板标签:templates,咩咩格式条目:!!section,格式顺序标签:summary};
}

export function replySummary(raw) {
  if(typeof raw!=='string')return {字符数:0,标签:[]};
  const complete=Array.from(raw.matchAll(/<user([0-3])>\s*<status>[\s\S]*?<\/status>\s*<\/user\1>/g),m=>'user'+m[1]);
  const blockedNotice=/blocked by (?:google|safety)|content[_ ]filter|因安全原因|被谷歌拦截|被安全策略拦截/i.test(raw);
  return {字符数:raw.length,标签:tags(raw),完整席位:complete,出现拦截提示字样:blockedNotice};
}

// TT pretty-prints provider requests. Compare the actual message bodies
// locally, only on failure. Never select a neighboring call by time alone.
function requestMatches(marker) {
  if(typeof marker!=='function')return raw=>raw?.includes(marker);
  const texts=marker().flatMap(m=>Array.isArray(m.content)?m.content.map(part=>part?.text):[m.content])
    .filter(text=>typeof text==='string'&&text.trim()).map(text=>JSON.stringify(text).slice(1,-1));
  return raw=>{
    if(typeof raw!=='string'||!texts.length)return false;
    let offset=0;
    for(const text of texts){
      const start=raw.indexOf(text,offset);
      if(start<0)return false;
      offset=start+text.length;
    }
    return true;
  };
}

export async function ttSummary(api, marker, start, end) {
  if(!api || !marker)return '无可用日志接口';
  try{
    const matches=requestMatches(marker);
    let keep;
    try{keep=await api.getKeep?.();}catch{/* Older TT builds may expose only the index. */}
    const entries=await api.index(Number.isInteger(keep)&&keep>0?{limit:keep}:{});
    for(const entry of entries.slice().reverse()){
      if(entry.timestampMs<start || entry.timestampMs>end)continue;
      const log=await api.getRaw(entry.id);
      if(!matches(log.requestRaw))continue;
      const preview=entry.ok?null:await api.getPreview(entry.id);
      let body;
      try{body=JSON.parse(log.responseRaw);}catch{/* Empty or non-JSON response. */}
      const choice=body?.choices?.[0], candidate=body?.candidates?.[0];
      const parts=candidate?.content?.parts;
      const output=choice?.message?.content??(Array.isArray(parts)?parts.filter(p=>!p?.thought).map(p=>p?.text??'').join(''):null);

      return {耗时毫秒:Number.isFinite(entry.durationMs)?entry.durationMs:null,记录成功:entry.ok===true,原始响应有内容:!!log.responseRaw?.trim(),
        ...providerFields(body,preview?.errorMessage),
        接口正文:typeof output==='string'?replySummary(output):null};
    }
    return '未找到本次调用的日志';
  }catch{return '日志不可读取';}
}

// Custom aliases may contain private names or credentials. Keep only public families and versions.
export function modelFamily(model) {
  if(typeof model!=='string')return '其他或未知';
  return /gemini/i.test(model)?'Gemini':/claude/i.test(model)?'Claude':/gpt/i.test(model)?'GPT':'其他或未知';
}

export function presetVersion(name) {
  return typeof name==='string'?name.match(/咩咩预设\s*[-·]?\s*(?:ver\s*)?(\d{1,3}\.\d{1,3}\.\d{1,3})/i)?.[1]??null:null;
}

export function environmentSummary(host,model,presetName) {
  let version='',tavernVersion;
  try{
    version=(host.document?.querySelector?.('#tauritavern_version_number')?.textContent??'').trim();
    tavernVersion=host.document?.querySelector?.('#version_display')?.textContent?.match(/\b(\d{1,3}\.\d{1,3}\.\d{1,3})\b/)?.[1];
  }catch{/* A missing version label must not affect the request or its original error. */}
  return {酒馆界面版本:tavernVersion??null,预设名中的版本:presetVersion(presetName),客户端:host.__TAURITAVERN__?'TT':'酒馆',TT版本:/^v?\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)?version:null,
    模型系列:modelFamily(model)};
}
