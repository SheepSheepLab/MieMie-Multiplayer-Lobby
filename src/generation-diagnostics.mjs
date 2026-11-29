// Only derived diagnostics leave this module. Never copy arbitrary provider strings.
function tags(text) {
  const result=[];
  for(const match of text.matchAll(/<\/?(?:status_format|status|user\d{1,2})>/gi)){
    result.push(match[0]);
    if(result.length===120)break;
  }
  return result;
}

export function requestSummary(messages,section) {
  const templates=[], summary=[];
  for(const message of messages){
    if(message.role!=='system'||typeof message.content!=='string')continue;
    const text=message.content;
    for(const match of text.matchAll(/<status_format>[\s\S]*?<\/status_format>/g)){
      if(templates.length<12)templates.push(tags(match[0]));
    }
    if(!section)continue;
    const start=text.indexOf(section.heading);
    if(start<0)continue;
    const end=section.end?text.indexOf(section.end,start+section.heading.length):-1;
    summary.push(...tags(text.slice(start,end<0?undefined:end)));
  }
  return {模板标签:templates,咩咩格式条目:!!section,格式顺序标签:summary.slice(0,120)};
}

export function replySummary(raw) {
  if(typeof raw!=='string')return {字符数:0,标签:[]};
  const complete=Array.from(raw.matchAll(/<user([0-3])>\s*<status>[\s\S]*?<\/status>\s*<\/user\1>/g),m=>'user'+m[1]);
  const blockedNotice=/blocked by (?:google|safety)|content[_ ]filter|因安全原因|被谷歌拦截|被安全策略拦截/i.test(raw);
  return {字符数:raw.length,标签:tags(raw),完整席位:complete.slice(0,16),出现拦截提示字样:blockedNotice};
}

const reasons=new Set(['STOP','LENGTH','MAX_TOKENS','SAFETY','CONTENT_FILTER','RECITATION',
  'PROHIBITED_CONTENT','BLOCKLIST','SPII','OTHER','TOOL_CALLS','MODEL_ARMOR','JAILBREAK']);
function reason(value){
  return typeof value==='string'?(reasons.has(value.toUpperCase())?value.toUpperCase():'其他'):null;
}
export function failureKind(error) {
  const message=String(error?.message??error);
  if(/\b524\b/.test(message))return '524';
  if(message.includes('缺少完整的'))return '缺少席位状态栏';
  if(/状态栏/.test(message))return '状态栏校验失败';
  if(message.includes('没有返回正文'))return '没有正文';
  return '其他生成错误';
}

export async function ttSummary(api, marker, start, end) {
  if(!api || !marker)return '无可用日志接口';
  try{
    const entries=await api.index({limit:12});
    for(const entry of entries.slice().reverse()){
      if(entry.timestampMs<start || entry.timestampMs>end)continue;
      const log=await api.getRaw(entry.id);
      if(!log.requestRaw?.includes(marker))continue;
      const preview=entry.ok?null:await api.getPreview(entry.id);
      let body;
      try{body=JSON.parse(log.responseRaw);}catch{/* Empty or non-JSON response. */}
      const choice=body?.choices?.[0], candidate=body?.candidates?.[0];
      const output=choice?.message?.content??candidate?.content?.parts?.filter(p=>!p.thought).map(p=>p.text??'').join('');
      const code=String(body?.error?.code??'');
      return {耗时毫秒:Number.isFinite(entry.durationMs)?entry.durationMs:null,记录成功:entry.ok===true,原始响应有内容:!!log.responseRaw?.trim(),
        返回码:/^[45]\d\d$/.test(code)?Number(code):/\b524\b/.test(preview?.errorMessage??'')?524:null,
        结束原因:reason(choice?.finish_reason??candidate?.finishReason),
        拦截原因:reason(body?.promptFeedback?.blockReason),含拒绝字段:!!choice?.message?.refusal,
        接口正文:typeof output==='string'?replySummary(output):null};
    }
    return '未找到本次调用的日志';
  }catch{return '日志不可读取';}
}

export function environmentSummary(host,model,presetName) {
  const version=(host.document?.querySelector('#tauritavern_version_number')?.textContent??'').trim();
  const tavernVersion=host.document?.querySelector('#version_display')?.textContent?.match(/\b(\d{1,3}\.\d{1,3}\.\d{1,3})\b/)?.[1];
  const presetVersion=typeof presetName==='string'?presetName.match(/咩咩预设\s*[-·]?\s*(?:ver\s*)?(\d{1,3}\.\d{1,3}\.\d{1,3})/i)?.[1]:null;
  // Custom model aliases can contain names or credentials. Keep only public model families.
  return {酒馆界面版本:tavernVersion??null,预设名中的版本:presetVersion??null,客户端:host.__TAURITAVERN__?'TT':'酒馆',TT版本:/^v?\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)?version:null,
    模型系列:/gemini/i.test(model)?'Gemini':/claude/i.test(model)?'Claude':/gpt/i.test(model)?'GPT':'其他或未知'};
}
