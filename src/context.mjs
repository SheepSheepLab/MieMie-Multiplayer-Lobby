import {GenerationError,httpStatus,providerFailure,providerFields} from './generation-errors.mjs';
/** Multiplayer identity and output contracts. */
export function validatePlayers(players) {
  if (!Array.isArray(players) || players.length < 2 || players.length > 4) {
    throw new Error('联机需要 2～4 名玩家');
  }
  const ids = new Set();
  const seats = new Set();
  for (const player of players) {
    if (!player.id || ids.has(player.id) || !Number.isInteger(player.seat) ||
        player.seat < 0 || player.seat > 3 || seats.has(player.seat) ||
        typeof player.name !== 'string' || !player.name.trim() ||
        typeof player.description !== 'string') throw new Error('玩家身份无效或重复');
    ids.add(player.id);
    seats.add(player.seat);
  }
  if (!seats.has(0)) throw new Error('缺少房主席位');
  return [...players].sort((a, b) => a.seat - b.seat);
}

function escapeXml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function participantContext(players) {
  const ordered = validatePlayers(players);
  return {
    user: ordered.map(p => p.name).join('、'),
    persona: ordered.map(p => `<user${p.seat}>\n姓名：${escapeXml(p.name)}\n${escapeXml(p.description)}\n</user${p.seat}>`).join('\n'),
  };
}

export function generationReply(raw) {
  const text=typeof raw==='string'?raw.trim():'';
  let body=typeof raw==='object'?raw:null;
  if(text.startsWith('{')){
    try{body=JSON.parse(text);}catch{/* Ordinary text may start with a brace. */}
  }
  if(body && (body.error || httpStatus(body) || body.promptFeedback || Array.isArray(body.choices) || Array.isArray(body.candidates))){
    const failure=providerFailure(providerFields(body));
    if(failure)throw failure;
    const parts=body.candidates?.[0]?.content?.parts;
    const content=body.choices?.[0]?.message?.content??(Array.isArray(parts)
      ?parts.filter(part=>!part?.thought && typeof part?.text==='string').map(part=>part.text).join(''):null);
    if(typeof content==='string' && content.trim())return content;
    if(Array.isArray(content)){
      const parts=content.filter(part=>part?.type==='text' && typeof part.text==='string').map(part=>part.text).join('');
      if(parts.trim())return parts;
    }
    if(Array.isArray(body.choices)||Array.isArray(body.candidates)||body.promptFeedback)
      throw new GenerationError('没有正文','大厅没有收到可用的回复正文。');
  }
  // Only recognize a complete error line; a story can quote an error or a number.
  if(text && !/[<>\n]/.test(text) && text.length<300){
    const code=httpStatus(text);
    if(code)throw providerFailure({返回码:code});
  }
  if(raw!=null && typeof raw!=='string')throw new GenerationError('无法读取响应','酒馆助手返回了大厅无法读取的响应格式。');
  if(!text)throw new GenerationError('没有正文','酒馆助手没有返回正文。');
  return raw;
}

// Only reserve the actual seat/status tags and damaged variants, not other
// authors' distinct tags such as <status_format> or <user1_profile>.
const privateTag=/<\s*\/?\s*(?:status|user\d+)\b/i;
export function splitReply(reply, players, {requireStatus=true}={}) {
  const ordered = validatePlayers(players);
  // The output contract belongs to this request. Never publish a partial
  // private block as plain story, even when the template did not request it.
  if(!requireStatus && reply.trim() && !privateTag.test(reply)){
    return {story:reply,players:ordered.map(p=>({playerId:p.id,seat:p.seat,status:'',message:reply}))};
  }
  const expected = new Set(ordered.map(p => p.seat));
  const statuses = new Map();
  const pattern = /<user([0-3])>\s*(<status>[\s\S]*?<\/status>)\s*<\/user\1>/g;
  const story = reply.replace(pattern, (block, number, status) => {
    const seat = Number(number);
    if (!expected.has(seat) || statuses.has(seat)) throw new GenerationError('状态栏席位错误',expected.has(seat)?'回复里重复出现 user'+seat+' 的状态栏。':'回复里出现了本轮未参与的 user'+seat+' 状态栏。');
    if (privateTag.test(status.slice(8, -9))) throw new GenerationError('状态栏嵌套无效','回复中的状态栏标签嵌套无效。');
    statuses.set(seat, status);
    return '';
  });
  if (statuses.size !== ordered.length || privateTag.test(story)) {
    const missing = ordered.filter(p => !statuses.has(p.seat)).map(p => 'user' + p.seat);
    if(!/<\/?(?:status|user\d)/i.test(reply))
      throw new GenerationError('未识别到状态栏','本次生成未得到可分发的回合回复。大厅收到的文本中没有可识别的玩家状态栏，具体原因尚未确认。');
    throw new GenerationError('状态栏校验失败',missing.length?'大厅收到的文本缺少完整的 '+missing.join('、')+' 状态栏。':'回复中有多余或未配对的状态栏标签。');
  }
  return {
    story: story.trim(),
    players: ordered.map(p => ({ playerId: p.id, seat: p.seat, status: statuses.get(p.seat),
      message: `${story.trim()}\n\n${statuses.get(p.seat)}` })),
  };
}
