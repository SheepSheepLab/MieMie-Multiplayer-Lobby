import {modelActionText} from './action-segments.mjs';
import {replyWithMoney} from './games/rp-money.mjs';

export function hasHiddenAction(actions){
 return actions?.some(action=>action.segments?.some(part=>part.hidden));
}

export function actionText(actions){
 return actions.map(action=>'[user'+action.seat+' '+action.name+']\n'+modelActionText(action)).join('\n\n');
}

// Only the shared portions of the locked actions belong to pre-generation
// listeners. Do not forward the room objects, encoded segments or draft.
export function publicActionInput(actions){
 const lines=[];
 for(const action of actions){
  if(action.skip)continue;
  const text=action.segments
   ?action.segments.filter(part=>part.hidden===false).map(part=>part.text).join('\n')
   :action.content;
  if(text?.trim())lines.push(action.name+'：'+text);
 }
 return lines.join('\n\n');
}

// The chat contains only the host's own status. Restore the original model
// reply in a disposable copy, before the host applies any prompt regex.
function fullReply(row,result){
 const owner=result.players?.find(p=>p.seat===0);
 if(!owner?.status)return row.mes;
 if(row.mes===owner.message)return replyWithMoney(result);
 // Preserve local edits (including a removed status) and the edited slot.
 return row.mes.replace(/<status>[\s\S]*?<\/status>/,own=>result.players
  .map(p=>'<user'+p.seat+'>'+(p.seat===0?own:p.status)+'</user'+p.seat+'>').join('\n'));
}

export function roomHistory(state,chat,submitted){
 const reroll=state.generationKind==='reroll'?state.results.at(-1):null;
 const results=new Map(state.results.map(r=>[r.id,r]));
 const rows=[];
 for(const row of chat){
  if(row===submitted||row.is_system)continue;
  const action=row.is_user&&row.extra?.miemie_lobby_action;
  const id=action||row.extra?.miemie_lobby_result;
  const result=id&&results.get(id);
  if(result&&result===reroll)continue;
  if(!result){rows.push(row);continue;}
  const mes=action?(hasHiddenAction(result.actions)?actionText(result.actions):row.mes):fullReply(row,result);
  rows.push(mes===row.mes?row:{...row,mes});
 }
 return rows;
}

// Only older helper-only hosts that do not expose the loaded chat need this.
export function storedHistory(state){
 const results=state.generationKind==='reroll'?state.results.slice(0,-1):state.results;
 return [...state.baseHistory,...results.flatMap(r=>[
  {role:'user',content:actionText(r.actions)},{role:'assistant',content:replyWithMoney(r)},
 ])];
}
