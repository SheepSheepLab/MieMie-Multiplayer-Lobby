import { promotePreparedShares } from './script-sync.mjs';
import { validatePlayers, splitReply } from './context.mjs';
import { maskActionSegments, migratePrivateAction, privateActionMode, validateActionSegments } from './action-segments.mjs';
import {captureMoneyBaseline,carryMoneyToBranch,commitMoneyStatus} from './games/rp-money.mjs';
export const uuid = () => crypto.randomUUID();
const actionModes=['public','hidden','mixed'];
function roomLabel(value,label) {
  if(typeof value!=='string'||!value.trim())throw Error(`${label}为空或无效`);
  return value.trim();
}
export function chatMessageText(value) {
  const content=typeof value==='string'?value.trim():'';
  if (!content) throw Error('聊天消息为空或无效');
  return content;
}
function publicActionText(value) {
  if(typeof value!=='string'||!value.trim())throw Error('行动为空或无效');
  return value;
}
export function persona(value) {
  const name = value?.name;
  const description = value?.description ?? '';
  if (typeof name !== 'string' || !name.trim()) throw Error('角色名为空或无效');
  if (typeof description !== 'string') throw Error('角色描述无效');
  return { name, description };
}
export const sceneFields = [
  ['intro', '场景简介'],
  ['rules', '公开规则'],
  ['opening', '开场白'],
];
export function publicScene(value) {
  return Object.fromEntries(sceneFields.flatMap(([key, label]) => {
    const input = value?.[key];
    return input == null || input === '' || (typeof input === 'string' && !input.trim())
      ? [] : [[key, roomLabel(input,label)]];
  }));
}

function finishRound(state,result,reroll=false){
  delete state.moneyBaseline;
  delete state.nativePrepared;
  if(reroll){state.results[state.results.length-1]=result;state.operation=null;}
  else{state.results.push(result);state.round++;}
  state.actions=[];state.frozen=null;state.generationKind=null;state.phase='host-action';state.error='';
  return result;
}

// Exceptions from the host, a model or a processor may quote a private input.
// Only the room-facing explanation travels with the state. Associate the
// detailed cause with the in-memory transaction, including on rollback.
const localFailures=new WeakMap();
function rememberFailure(state,detail,notice) {
  state.error=notice;
  if(detail&&detail!==notice)localFailures.set(state,{notice,detail:String(detail)});
  else localFailures.delete(state);
}
function carryFailure(from,to) {
  const failure=localFailures.get(from);
  if(failure&&failure.notice===to.error)localFailures.set(to,failure);
  return to;
}

export class Room {
  constructor(state, save = () => {}) { this.state = state; this.save = save; }
  static restore(state, savedGuests=[]) {
    const room = new Room(state);
    state.players[0].online = true;
    if (state.phase === 'lobby') {
      // A restored lobby has no live guest connections. Reclaim an old seat
      // only when its guest actually returns and the seat is still available.
      const guests=[...savedGuests,...state.players.slice(1).filter(Boolean)];
      room.restoredGuests = [...new Map(guests.map(player=>[player.token,player])).values()];
      state.players.fill(null, 1);
    } else {
      for (const player of state.players.slice(1)) if (player) player.online = false;
    }
    if (state.phase === 'generating') {
      const reroll = state.generationKind==='reroll';
      state.phase = reroll?'host-action':'error';
      if(reroll)state.frozen=null;
      state.error = state.nativePrepared?'酒馆尚未确认上次联机楼层已保存，可以重试确认':
       reroll?'房主刷新中断了重 Roll，已保留原回复':'房主刷新中断了生成，可重试本轮';
    }
    if (privateActionMode(state.actionVisibility)) {
      state.actions=state.actions.map(migratePrivateAction);
      if (state.frozen) state.frozen.actions=state.frozen.actions.map(migratePrivateAction);
      for (const result of state.results) result.actions=result.actions.map(migratePrivateAction);
    }
    delete state.encodeHiddenActions;
    delete state.moneyBaseline;
    state.vote=null;state.operation=null;state.generationKind=null;
    state.revision++;
    return room;
  }
  static create(profile, token, title, actionVisibility = 'public', scene) {
    if(!actionModes.includes(actionVisibility)) throw new Error('行动模式无效');
    return new Room({ actionVisibility, scene: publicScene(scene), id: uuid(), title: roomLabel(title,'房间名称'), revision: 0, phase: 'lobby', round: 1,
      players: [{...persona(profile), id: uuid(), seat: 0, token, online: true, ready: true}, null, null, null],
      lockedSeats:[false,false,false,false],revokedTokens:[],chat: [], chatEpoch: 0, actions: [], results: [], members: [], frozen: null, error: '', binding: null, baseHistory: [] });
  }
  stage(change) {
    const state=this.state,restoredGuests=this.restoredGuests;
    this.state=carryFailure(state,structuredClone(state));
    this.restoredGuests=structuredClone(restoredGuests);
    this.staging=true;
    try {
      const value=change();
      return {value,state:this.state,restoredGuests:this.restoredGuests};
    } finally {
      this.state=state;
      this.restoredGuests=restoredGuests;
      this.staging=false;
    }
  }
  change(fn) {
    const apply=()=>{
      const result=fn(this.state);
      if(!this.state.error)localFailures.delete(this.state);
      this.state.revision++;
      return result;
    };
    if(this.staging)return apply();
    const before = carryFailure(this.state,structuredClone(this.state));
    try { const result=apply();this.save(this.state);return result; }
    catch (error) { this.state = before; throw error; }
  }
  replaceGameTable(table) {
    const before = this.state;
    this.state = carryFailure(before,{...before, gameTable: table, revision: before.revision + 1});
    if(this.staging)return;
    try { this.save(this.state); }
    catch (error) { this.state = before; throw error; }
  }
  player(id) { const p = this.state.players.find(p => p?.id === id); if (!p) throw new Error('角色不在房间中'); return p; }
  isOpenSeat(seat) {
    return [1,2,3].includes(seat) && !this.state.players[seat] && !this.state.lockedSeats?.[seat];
  }
  join(profile, token) {
    if (this.state.phase === 'ended') throw new Error('房间已经结束');
    if(this.state.revokedTokens?.includes(token))throw new Error('该入房凭据已被房主移除');
    const found = this.state.players.find(p => p?.token === token);
    if (found && this.state.lockedSeats?.[found.seat]) throw Error('原席位已由房主锁定');
    if (found) return this.change(() => {
      if (this.state.phase === 'lobby' && !found.online) found.ready = false;
      found.online = true;
      return found.id;
    });
    if (this.state.phase !== 'lobby') throw new Error('剧情已经开始，请向房主申请接管离线角色');
    const restored = this.restoredGuests?.find(player => player.token === token);
    const seat = restored && this.isOpenSeat(restored.seat)
      ? restored.seat : [1,2,3].find(index => this.isOpenSeat(index));
    if (seat === undefined) throw Error('房间没有可用席位');
    const id = this.change(s => {
      const player = {...(restored ?? {...persona(profile), id: uuid(), token}), seat, online:true, ready:false};
      s.players[seat] = player;
      return player.id;
    });
    if (restored) this.restoredGuests = this.restoredGuests.filter(player => player !== restored);
    return id;
  }
  move(id, seat) {
    const player = this.player(id);
    if (player.seat === 0) throw Error('房主席位固定');
    if (player.seat === seat) return;
    if (this.state.phase !== 'lobby') throw Error('开局后席位固定，不能换位');
    if (!this.isOpenSeat(seat)) throw Error('这个席位已被占用或锁定');
    this.change(state => {
      state.players[player.seat] = null;
      state.players[seat] = {...player, seat, ready:false};
    });
  }
  takeover(seat, token) {
    if(this.state.revokedTokens?.includes(token))throw new Error('该入房凭据已被房主移除');
    const old=this.state.players[seat];
    if (!old || seat===0 || old.online || this.state.lockedSeats?.[seat] || this.state.phase==='lobby' || this.state.phase==='generating' || this.state.phase==='ended') throw new Error('当前不能接管这个角色');
    // Role data follows the character. Team chat starts at approval, even
    // after reconnecting or restoring the host save. No wall-clock comparison.
    return this.change(s => {
      old.chatFrom={epoch:s.chatEpoch,index:s.chat.length};
      old.token=token;old.actionOwner=uuid();old.online=true;
      return old.id;
    });
  }
  lock(seat, locked) {
    if(this.state.phase==='ended')throw Error('房间已经结束');
    const player=this.state.players[seat];
    if(![1,2,3].includes(seat)||player&&(this.state.phase==='lobby'||player.online))
      throw Error('只能锁定空位或开局后的离线席位');
    const seats=[...(this.state.lockedSeats||[false,false,false,false])];seats[seat]=!!locked;
    if(this.state.phase==='lobby'&&seats.filter(x=>!x).length<2)throw new Error('至少保留两个可用席位');
    this.change(s=>{s.lockedSeats=seats;});
  }
  kick(seat) {
    if(![1,2,3].includes(seat)||!this.state.players[seat]||this.state.phase==='ended')throw new Error('不能移除这个席位');
    const p=this.state.players[seat];
    return this.change(s=>{s.revokedTokens??=[];s.revokedTokens.push(p.token);if(s.phase==='lobby')s.players[seat]=null;else{p.token=uuid();p.online=false;}this.cancelVoteFor(p.id);return p.id;});
  }
  leave(id) {
    const player = this.player(id);
    if (player.seat === 0) throw Error('房主可结束联机');
    this.change(s => {
      if (s.phase === 'lobby') s.players[player.seat] = null;
      else player.online = false;
      this.cancelVoteFor(id);
    });
  }
  disconnect(id) { this.change(() => { this.player(id).online=false;this.cancelVoteFor(id); }); }
  ready(id, ready) {
    if (this.state.phase!=='lobby') throw new Error('已开始的角色不能修改准备状态');
    this.change(() => { this.player(id).ready=ready===true; });
  }
  changePersona(id, profile) {
    if(this.state.phase!=='lobby')throw Error('开局后本局身份已锁定');
    const player=this.player(id), next=persona(profile);
    if(player.name===next.name&&player.description===next.description)return;
    this.change(()=>Object.assign(player,next,{ready:false}));
  }
  setActionMode(visibility) {
    if(this.state.phase!=='lobby')throw Error('开局后行动可见性已锁定');
    if(!actionModes.includes(visibility))throw Error('行动模式无效');
    if(this.state.actionVisibility===visibility)return;
    this.change(state=>{state.actionVisibility=visibility;});
  }
  canStart() {
    const players=this.state.players.filter(Boolean);
    return this.state.phase==='lobby'&&players.length>=2&&players.every(player=>player.online&&player.ready);
  }
  start(binding, baseHistory, chatRef) {
    if (this.state.phase!=='lobby') throw new Error('房间已经开始');
    const players=this.state.players.filter(Boolean);
    validatePlayers(players);
    if(players.some(p=>!p.online||!p.ready)) throw new Error('请等待所有玩家上线并准备');
    this.change(s=>{s.binding=binding;if(chatRef)s.chatRef=chatRef;s.baseHistory=structuredClone(baseHistory);s.members=players.map(p=>p.id);s.phase='host-action';});
  }
  action(id, command, skip=false) {
    const s=this.state, p=this.player(id);
    if(s.vote||s.operation)throw Error('请等当前投票处理结束');
    if(command.round!==s.round || !s.members.includes(id)) throw new Error('回合已经改变，请重新同步');
    const prior=s.actions.find(a=>a.playerId===id);
    if(prior) {
      if(prior.id===command.id) return prior;
      throw new Error('本轮行动已锁定');
    }
    if(!['host-action','actions'].includes(s.phase)) throw new Error('当前不能提交行动');
    if(p.seat!==0 && s.phase==='host-action') throw new Error('请等待房主先公布行动');
    const segments=!skip&&privateActionMode(s.actionVisibility)?validateActionSegments(command.segments,s.actionVisibility):null;
    const content=skip?'本轮跳过':segments?undefined:publicActionText(command.content);
    return this.change(state=>{
      const action={id:roomLabel(command.id,'行动编号'),round:s.round,playerId:id,seat:p.seat,name:p.name,
        skip,order:s.actions.length,
        ...(segments?{segments,actionOwner:p.actionOwner??p.id}:{content})};
      state.actions.push(action);state.phase='actions';
      if(state.members.every(id=>state.actions.some(a=>a.playerId===id))) {
        state.phase='ready';
        state.frozen={round:state.round,players:state.members.map(id=>{const {token,...p}=this.player(id);return structuredClone(p);}),
          actions:structuredClone(state.actions).sort((a,b)=>a.seat-b.seat)};
      }
      return action;
    });
  }
  beginGeneration() {
    if(!['ready','error'].includes(this.state.phase)||!this.state.frozen)throw new Error('本轮尚未收齐行动');
    if(this.state.nativePrepared)throw Error('请先确认上次原生回合的存档');
    return this.change(s=>{s.phase='generating';s.generationKind=null;s.error='';s.attemptId=uuid();s.moneyBaseline=captureMoneyBaseline(s);return s.attemptId;});
  }
  failBeforeGeneration(error) {
    if(this.state.phase!=='ready')return;
    this.change(s=>{s.phase='error';rememberFailure(s,error,'本轮准备失败，行动已保留，请房主检查房间后重试。');});
  }
  fail(attemptId, error, {preserveNative=false,notice}={}) {
    if(this.state.attemptId!==attemptId||
       (this.state.phase!=='generating'&&!(this.state.phase==='error'&&this.state.nativePrepared)))return;
    this.change(s=>{
      const reroll=s.generationKind==='reroll';
      if(reroll){s.phase='host-action';s.frozen=null;s.operation=null;}
      else s.phase='error';
      s.generationKind=null;
      rememberFailure(s,error,notice || (reroll?'重 Roll 失败，原回复已保留。':'本轮生成失败，行动已保留，请房主查看提示后重试。'));
      if(!preserveNative){delete s.moneyBaseline;delete s.nativePrepared;}
    });
  }
  // A late diagnostic belongs to the host's current error only. It is
  // never a second room transaction or a message to the other seats.
  explainFailure(attemptId,notice,detail) {
    const state=this.state;
    if(state.attemptId!==attemptId||!['error','host-action'].includes(state.phase)||state.error!==notice)return false;
    localFailures.set(state,{notice,detail});
    return true;
  }
  commit(attemptId, raw, output) {
    if(this.state.phase!=='generating'||this.state.attemptId!==attemptId) throw new Error('生成已取消或过期');
    if(typeof raw!=='string'||!raw.trim())throw new Error('模型回复为空或无效');
    const parsed=splitReply(raw,this.state.frozen.players,output);
    return this.change(s=>{
      const prior=s.generationKind==='reroll'?s.results.at(-1):null;
      const result={id:prior?.id??attemptId,round:prior?.round??s.round,variant:(prior?.variant??-1)+1,raw,
        story:parsed.story,players:parsed.players,actions:structuredClone(s.frozen.actions)};
      commitMoneyStatus(s,result,!!prior);
      return finishRound(s,result,!!prior);
    });
  }
  prepareNative(attempt,raw,integrity,output,pendingAction) {
    if(this.state.nativePrepared||this.state.generationKind==='reroll'||!integrity)throw Error('无法准备原生回合存档');
    // Wagers and their independently changing balances retain the existing
    // settlement and transcript sequence in this experiment.
    if(this.state.rpMoney||this.state.gameTable?.stake)return null;
    const preview=new Room(this.state);
    const result=preview.stage(()=>preview.commit(attempt,raw,output)).value;
    const prepared={attempt,integrity,result};
    if(pendingAction!==undefined)prepared.pendingAction=pendingAction;
    return this.change(s=>{s.nativePrepared=prepared;return prepared;});
  }
  confirmNative(attempt) {
    if(!['generating','error'].includes(this.state.phase)||this.state.attemptId!==attempt||
       this.state.nativePrepared?.attempt!==attempt)throw Error('原生回合已取消或过期');
    return this.change(s=>{
      const prepared=s.nativePrepared;
      const result=finishRound(s,prepared.result);
      promotePreparedShares(s,prepared);
      return result;
    });
  }
  proposeVote(id,kind,resultId,now=Date.now()) {
    const s=this.state;
    if(s.phase!=='host-action'||s.vote||s.operation||!s.results.length)throw Error('请在下一轮行动开始前发起投票');
    if(!['reroll','branch'].includes(kind))throw Error('不支持的投票');
    const result=s.results.find(entry=>entry.id===resultId);
    if(!result||(kind==='reroll'&&result!==s.results.at(-1)))throw Error('请选择有效的剧情楼层');
    const voters=s.players.filter(p=>p?.online&&s.members.includes(p.id)).map(p=>p.id);
    if(voters.length<2||!voters.includes(id))throw Error('至少需要两名在线玩家参与投票');
    return this.change(state=>state.vote={id:uuid(),kind,resultId,round:result.round,voters,yes:[id],expires:now+60000});
  }
  castVote(id, voteId, yes, now=Date.now()) {
    const vote=this.state.vote;
    if(vote?.id!==voteId||!vote.voters.includes(id)||now>=vote.expires)throw Error('投票已经结束或失效');
    if(typeof yes!=='boolean')throw Error('无效的投票选项');
    if(vote.yes.includes(id))return null;
    return this.change(s=>{
      if(!yes){s.vote=null;s.error='投票未通过，当前剧情保留';return null;}
      vote.yes.push(id);
      if(vote.yes.length!==vote.voters.length)return null;
      s.vote=null;s.error='';
      return s.operation={id:vote.id,kind:vote.kind,resultId:vote.resultId};
    });
  }
  cancelVoteFor(id) {
    if(this.state.vote?.voters.includes(id)){
      this.state.vote=null;
      this.state.error='投票期间有玩家离线，当前剧情保留';
    }
  }
  expireVote(voteId) {
    if(this.state.vote?.id===voteId)this.change(s=>{s.vote=null;s.error='投票超时，当前剧情保留';});
  }
  beginReroll(operation) {
    const s=this.state,prior=s.results.at(-1);
    if(s.operation!==operation||operation.kind!=='reroll'||prior?.id!==operation.resultId)throw Error('重 Roll 请求已过期');
    return this.change(state=>{
      state.frozen={actions:structuredClone(prior.actions),players:state.members.map(id=>{
        const {token,...player}=this.player(id);
        return structuredClone(player);
      })};
      state.phase='generating';state.generationKind='reroll';state.attemptId=uuid();state.moneyBaseline=captureMoneyBaseline(state);return state.attemptId;
    });
  }
  commitBranch(operation, binding) {
    const s=this.state,index=s.results.findIndex(result=>result.id===operation.resultId);
    if(s.operation!==operation||operation.kind!=='branch'||index<0)throw Error('分支请求已过期');
    this.change(state=>{
      state.results=state.results.slice(0,index+1);
      state.round=state.results.at(-1).round+1;
      state.branch={id:operation.id,resultId:operation.resultId,round:state.round-1};
      carryMoneyToBranch(state);
      Object.assign(state,binding);
      state.operation=null;state.error='';
    });
  }
  failOperation(operation,error) {
    if(this.state.operation?.id===operation.id)this.change(s=>{
      s.operation=null;
      rememberFailure(s,error,operation.kind==='branch'?'未能完成分支，请房主检查聊天存档。':'重 Roll 未能开始，请房主检查当前聊天。');
    });
  }
  chat(id, command) {
    if(this.state.phase==='ended') throw new Error('房间已经结束');
    const p=this.player(id);
    if(this.state.chat.some(m=>m.id===command.id&&m.playerId===id)) return;
    return this.change(s=>{
      const message = {id:roomLabel(command.id,'消息编号'),playerId:id,name:p.name,seat:p.seat,
        content:chatMessageText(command.content),time:Date.now()};
      s.chat.push(message);
      return message;
    });
  }
  clearChat() { this.change(s=>{s.chat=[];s.chatEpoch++;}); }
  end() { this.change(s=>{delete s.nativePrepared;s.phase='ended';s.chat=[];s.chatEpoch++;s.error='';s.vote=null;s.operation=null;s.gameTable=null;}); }
  visibleActions(id, actions) {
    const s=this.state;
    const viewer=s.players.find(player=>player?.id===id);
    return structuredClone(actions.map(({actionOwner,content,segments,...summary})=>{
      const own=summary.playerId===id&&(!segments||actionOwner===(viewer?.actionOwner??viewer?.id??id));
      if(segments&&own)return {...summary,segments};
      if(s.actionVisibility==='mixed'&&segments)return {...summary,segments:maskActionSegments(segments)};
      if(s.actionVisibility==='hidden'&&!own){
        const {id,round,playerId,seat,name}=summary;
        return {id,round,playerId,seat,name,submitted:true};
      }
      return {...summary,content};
    }));
  }
  resultViews(id) {
    return this.state.results.map(r=>{
      const player=r.players.find(p=>p.playerId===id),status=player?.status||'';
      const story=r.displayStory??r.story;
      return {id:r.id,round:r.round,variant:r.variant??0,displayRevision:r.displayRevision??0,story,
        actions:this.visibleActions(id,r.actions),status,message:status?story+'\n\n'+status:story,
        ...(player?.moneyRevision?{moneyRevision:player.moneyRevision,moneyBranch:r.moneyBranch,moneyOrigin:player.moneyOrigin}:{})};
    });
  }
  view(id,{chat=true,results=true}={}) {
    const s=this.state;
    const from=chat&&s.players.find(p=>p?.id===id)?.chatFrom;
    const local=id===s.players[0].id?localFailures.get(s):undefined;
    const error=local&&local.notice===s.error?local.detail:s.error;
    return {lockedSeats:[...(s.lockedSeats||[false,false,false,false])],capacity:(s.lockedSeats||[false,false,false,false]).filter(x=>!x).length,actionVisibility:s.actionVisibility||'public',encodeHiddenActions:privateActionMode(s.actionVisibility),id:s.id,title:s.title,revision:s.revision,phase:s.phase,round:s.round,error,chatEpoch:s.chatEpoch,
      players:s.players.map(p=>p?{id:p.id,seat:p.seat,name:p.name,description:p.description,online:p.online,ready:p.ready}:null),
      scene:publicScene(s.scene),map:s.mapDescriptor,actions:this.visibleActions(id,s.actions),members:[...s.members],
      vote:s.vote&&structuredClone(s.vote),operation:s.operation?.kind??null,branch:s.branch&&structuredClone(s.branch),
      moneyRevision:s.rpMoney?.revision??0,rpCurrency:s.rpMoney?.currency??null,
      ...(chat?{chat:structuredClone(from&&from.epoch===s.chatEpoch?s.chat.slice(from.index):s.chat)}:{}),
      ...(results?{results:this.resultViews(id)}:{})};
  }
  seats() { return this.state.players.map((p,i)=>p?{seat:p.seat,name:p.name,online:p.online,locked:!!this.state.lockedSeats?.[i]}:this.state.lockedSeats?.[i]?{seat:i,locked:true}:null); }
}
