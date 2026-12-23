// Use explicit transport fields and provider envelopes, never keywords in RP prose.
export class GenerationError extends Error {
  constructor(category,message,notice=message) { super(message); this.category=category; this.notice=notice; }
}

export function httpStatus(error) {
  for(const value of [error?.response?.status,error?.status,error?.statusCode,error?.error?.status,error?.error?.code,error?.code]){
    if(/^[45]\d{2}$/.test(String(value)))return Number(value);
  }
  const message=String(error?.error?.message??error?.message??error??'').trim();
  const match=/^(?:(?:internal error:\s*)?(?:[a-z][a-z0-9 ._-]{0,60} endpoint failed with status|got response status|HTTP(?:\/\d(?:\.\d)?)?|error code:)\s*|(?:failed to generate chat completion[^\n]{0,120}?\bstatus\s+))([45]\d{2})\b/i.exec(message)
    ??/^(408|504|524)\s+(?:timeout|a timeout occurred)$/i.exec(message);
  return match?Number(match[1]):null;
}

const filtered=new Set(['CONTENT_FILTER','SAFETY','PROHIBITED_CONTENT','BLOCKLIST','SPII','MODEL_ARMOR',
  'JAILBREAK','RECITATION','IMAGE_SAFETY','IMAGE_PROHIBITED_CONTENT','IMAGE_RECITATION']);
export function providerFailure(log) {
  if(!log || typeof log!=='object')return null;
  const stop=log.结束原因, block=log.拦截原因, code=log.返回码;
  if(filtered.has(stop)||filtered.has(block))
    return new GenerationError('内容过滤','本次生成被接口的内容过滤规则拦截（'+(filtered.has(stop)?stop:block)+'）。');
  if(block && block!=='BLOCK_REASON_UNSPECIFIED')
    return new GenerationError('请求被拦截','模型接口报告本次请求被拦截。');
  if(log.含拒绝字段)return new GenerationError('接口拒绝生成','模型接口返回了拒绝生成的说明。');
  if(/^[45]\d\d$/.test(String(code))){
    const description={401:'未通过身份验证',403:'拒绝访问',404:'未找到请求的资源',413:'报告请求过大',429:'限制了本次请求',
      408:'超时',504:'网关超时',524:'超时'}[code]??'返回错误';
    return new GenerationError(String(code),'房主的模型接口'+description+'（'+code+'）。');
  }
  if(stop==='MAX_TOKENS'||stop==='LENGTH')return new GenerationError('达到长度上限','模型接口报告生成已达到长度上限，本轮回复不完整。');
  if(['TOOL_CALLS','FUNCTION_CALL','MALFORMED_FUNCTION_CALL','UNEXPECTED_TOOL_CALL'].includes(stop))
    return new GenerationError('工具调用','模型接口以工具调用相关状态结束（'+stop+'），未得到可分发的回合回复。');
  if(log.接口错误)return new GenerationError('接口错误','房主的模型接口返回了错误。');
  if(log.记录成功===false)return new GenerationError('请求失败','TT 记录本次模型请求失败，具体原因未确认。');
  if(log.原始响应有内容===false)return new GenerationError('没有响应正文','TT 的本次接口日志没有记录响应正文。');
  return null;
}

export function classifyFailure(error,log,stage,reply) {
  if(stage==='回合处理与写入'){
    return new GenerationError(stage,'处理或写入回合失败：'+(error?.message??String(error)),
      '本轮回复处理或写入失败，请房主检查回合处理脚本和聊天存档。');
  }
  const reported=providerFailure(log);
  const genericReport=reported && ['接口错误','请求失败','没有响应正文'].includes(reported.category);
  if(reported && !genericReport)return reported;
  if(stage==='状态栏校验' && log?.接口正文?.完整席位?.some(seat=>!reply?.完整席位?.includes(seat))){
    return new GenerationError('接口与大厅收到的席位不同','TT 的接口记录中有完整席位标签，但大厅收到的文本中缺少对应标签。请房主复制失败诊断。');
  }
  if(error instanceof GenerationError){
    if(genericReport && (stage==='状态栏校验'||error.category==='没有正文'))return reported;
    return error;
  }
  if(error?.name==='AbortError')return new GenerationError('请求中止','本次生成请求已中止。');
  if(error?.name==='TimeoutError')return new GenerationError('请求超时','本次生成请求超时。');
  if(/^故事导演[：:]\s*缺少有效的本轮请求标记[，,]/.test(error?.message??error)){
    return new GenerationError('故事导演未识别联机请求','故事导演未能识别本轮联机请求。行动已保留，房主可关闭故事导演后重试。');
  }
  if(/^(?:failed to fetch|networkerror when attempting to fetch resource\.?|load failed)$/i.test(error?.message??error))
    return new GenerationError('网络请求失败','酒馆未能完成网络请求。请检查房主的模型连接。');
  return reported??new GenerationError('生成失败',error?.message || (typeof error==='string'&&error.trim()) || '本次生成失败，酒馆未提供具体原因。',
    stage==='原生回合存档确认'?'房主尚未确认本轮存档，请先核对保存结果。':'本次生成失败，请房主检查模型连接和本轮提示。');
}

const knownReasons=new Set([...filtered,'STOP','LENGTH','MAX_TOKENS','OTHER','TOOL_CALLS',
  'FUNCTION_CALL','MALFORMED_FUNCTION_CALL','UNEXPECTED_TOOL_CALL','BLOCK_REASON_UNSPECIFIED']);
const reason=value=>typeof value==='string'&&value.trim()?(knownReasons.has(value.toUpperCase())?value.toUpperCase():'其他'):null;

export function providerFields(body,error) {
  const choice=body?.choices?.[0], candidate=body?.candidates?.[0];
  const explicitBlock=[body?.error?.code,body?.error?.type].find(value=>
    typeof value==='string'&&filtered.has(value.toUpperCase()));
  return {返回码:httpStatus(body)??httpStatus(error),
    接口错误:!!body?.error,结束原因:reason(choice?.finish_reason??candidate?.finishReason),
    拦截原因:reason(body?.promptFeedback?.blockReason??explicitBlock),含拒绝字段:!!choice?.message?.refusal};
}
