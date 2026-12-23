import {roomMapAssets} from './room-map.mjs';
// Guest sessions live in the lobby's store. Tavern's character, preset, and
// worldbook registries are never used as a destination for remote resources.
export function roomResources(map) {
  const rules = [...(map.globalRegexes ?? []), ...(map.card.data.extensions?.regex_scripts ?? []), ...(map.preset?.data.extensions?.regex_scripts ?? [])];
  const books = new Set(map.books.map(book => book.name));
  for (const name of [map.links.primary, ...map.links.additional,...(map.links.global??[]), map.links.chat]) {
    if (name && !books.has(name)) throw Error('房间缺少绑定的世界书「' + name + '」');
  }
  const displayScripts=[],hostScripts=[];
  function collect(items){
    for(const item of items??[]){
      if(!item||item.enabled===false)continue;
      if(Array.isArray(item.scripts)){collect(item.scripts);continue;}
      if(typeof item.content!=='string')continue;
      const name=String(item.name||'未命名脚本');
      if(/^\s*\/\/\s*@miemie-room-display\s+1(?:\r?\n|$)/.test(item.content))displayScripts.push({name,content:item.content});
      else hostScripts.push(name);
    }
  }
  const ext=map.card.data.extensions;
  collect(ext?.tavern_helper?.scripts??ext?.TavernHelper_scripts);
  collect(map.preset?.data.extensions?.tavern_helper?.scripts);
  collect(map.globalScripts);
  return {
    assets:roomMapAssets(map),displayScripts,hostScripts,isolated:true, binding:'room:'+map.roomId, roomId:map.roomId,
    character:map.card.data.name, ...(map.hasOpening===false?{hasOpening:false}:{}), opening:map.opening ?? map.card.data.first_mes ?? '',
    preset:map.preset?.name ?? '', books:[...books], links:map.links,
    rules:rules.filter(rule => rule && rule.enabled !== false && rule.disabled !== true),
  };
}
