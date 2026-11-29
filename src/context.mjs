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
    user: ordered.map(p => `${p.name}（user${p.seat}）`).join('、'),
    persona: ordered.map(p => `<user${p.seat}>\n姓名：${escapeXml(p.name)}\n${escapeXml(p.description)}\n</user${p.seat}>`).join('\n'),
    statusInstruction: '共享剧情只输出一次。为每个参与席位分别输出完整状态栏，使用以下包裹格式，每个席位恰好一次：\n' +
      ordered.map(p => `<user${p.seat}><status>该角色的完整状态栏</status></user${p.seat}>`).join('\n'),
  };
}

export function generationReply(raw) {
  const timeout = () => new Error('房主的模型接口超时（524），本轮行动已保留。请检查房主的模型连接后重试本轮。');
  if (typeof raw !== 'string' || !raw.trim()) {
    if (raw?.status === 524 || raw?.error?.code === 524) throw timeout();
    throw Error('房主的模型接口没有返回正文，本轮行动已保留。请查看酒馆的后端提示并重试本轮。');
  }
  const text = raw.trim();
  if (text.startsWith('{')) {
    let parsed;
    try { parsed = JSON.parse(text); } catch { /* A regular reply can start with JSON. */ }
    if (parsed?.error) {
      if (Number(parsed.error.code??parsed.status)===524 || /\b524\b/.test(String(parsed.error.message??parsed.error))) throw timeout();
      throw Error('房主的模型接口返回错误，本轮行动已保留。请查看酒馆的后端提示。');
    }
  }
  if (/^(?:error code:\s*524|524(?:\s+(?:timeout|a timeout occurred))?)$/i.test(text)
      || /^(?:failed to generate chat completion|internal error: custom openai endpoint|custom openai endpoint failed)[^<>]{0,500}\b524\b/i.test(text)) throw timeout();
  return raw;
}

export function splitReply(reply, players) {
  const ordered = validatePlayers(players);
  const expected = new Set(ordered.map(p => p.seat));
  const statuses = new Map();
  const pattern = /<user([0-3])>\s*(<status>[\s\S]*?<\/status>)\s*<\/user\1>/g;
  const story = reply.replace(pattern, (block, number, status) => {
    const seat = Number(number);
    if (!expected.has(seat) || statuses.has(seat)) throw new Error('状态栏席位错误或重复');
    if (/<\/?user\d|<status>/i.test(status.slice(8, -9))) throw new Error('状态栏嵌套无效');
    statuses.set(seat, status);
    return '';
  });
  if (statuses.size !== ordered.length || /<\/?(?:status|user\d)(?:\s|>)/i.test(story)) {
    const missing = ordered.filter(p => !statuses.has(p.seat)).map(p => 'user' + p.seat);
    throw new Error('模型已返回文本，' + (missing.length ? '缺少完整的 ' + missing.join('、') + ' 状态栏' : '状态栏标签未正确闭合') + '。本轮行动已保留，请房主重试');
  }
  return {
    story: story.trim(),
    players: ordered.map(p => ({ playerId: p.id, seat: p.seat, status: statuses.get(p.seat),
      message: `${story.trim()}\n\n${statuses.get(p.seat)}` })),
  };
}
