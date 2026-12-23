// Keep number and status syntax separate from the name (including multi-word and symbolic units).
const unitWord=String.raw`[\p{L}\p{Sc}\p{So}][\p{L}\p{M}\p{Sc}\p{So}\p{Sk}\u200d]*`;
const unitPattern=unitWord+'(?:[ .·・’-]+'+unitWord+')*';
const unitTest=new RegExp('^'+unitPattern+'$','u');
const rateLine=new RegExp('^(?:1\\s*)?('+unitPattern+')\\s*=\\s*(\\d+)\\s*('+unitPattern+')$','u');
const amountToken=/^(?:\d{1,3}(?:,\d{3})+|\d+)/;
const moneyLine=/^([ \t]*(?:[-*•][ \t]+)?(?:💰[ \t]*)?(?:\*\*)?(?:持有金钱|当前金钱)(?:\*\*)?[ \t]*[:：][ \t]*)([^\r\n]*)/gmu;
const defaultLabel='💰持有金钱: ';
const safeMoney=value=>Number.isSafeInteger(value)&&value>=0;
const clean=value=>String(value??'').normalize('NFKC').trim();

export function defineCurrency(baseValue='',relations='') {
  if (typeof baseValue!=='string'||typeof relations!=='string') throw Error('币种配置必须是文本');
  let base=clean(baseValue);
  if (base&&!unitTest.test(base)) throw Error('币名可以用文字、空格或货币符号，请把金额和换算关系分开填写');
  const ratios=new Map();
  for (const line of clean(relations).split(/\n|;/).map(part=>part.trim()).filter(Boolean)) {
    const match=line.match(rateLine);
    if (!match) throw Error('换算请按「1 金币 = 10 银币」填写，每行一条');
    const [,higher,value,lower]=match, factor=Number(value);
    if (!Number.isSafeInteger(factor)) throw Error('换算倍率超出可精确表示的整数范围');
    if (ratios.has(higher)||higher===lower||factor<1) {
      throw Error('换算倍率要用正整数，币种不能重复定义或换算到自身');
    }
    ratios.set(higher,{lower,factor});
  }
  if (ratios.size&&!base) {
    const endpoints=new Set([...ratios.values()].map(entry=>entry.lower).filter(unit=>!ratios.has(unit)));
    if (endpoints.size!==1) throw Error('需要统一的最小币种');
    [base]=endpoints;
  }
  if (ratios.has(base)) throw Error('最小币种仍有下级换算');
  const units=[{name:base,rate:1}];
  for (const name of ratios.keys()) {
    let current=name, rate=1;
    const visited=new Set();
    while (current!==base) {
      const edge=ratios.get(current);
      if (!edge||visited.has(current)) throw Error('所有换算必须通向同一最小币种');
      visited.add(current);
      rate*=edge.factor;
      if (!Number.isSafeInteger(rate)) throw Error('累计币种倍率超出可精确表示的整数范围');
      current=edge.lower;
    }
    units.push({name,rate});
  }
  units.sort((a,b)=>b.rate-a.rate||(a.name<b.name?-1:1));
  return {base,units};
}

function readAmount(source,currency,prefix=false) {
  const units=currency.units.filter(unit=>unit.name).sort((a,b)=>b.name.length-a.name.length);
  let rest=clean(source), balance=0, named=false;
  for (;;) {
    const token=rest.match(amountToken)?.[0];
    if (!token) return null;
    const value=Number(token.replaceAll(',',''));
    const rawSuffix=rest.slice(token.length);
    rest=rawSuffix.trimStart();
    let label=rest.replace(/^(?:枚|个)[ \t]*/,'');
    let unit=units.find(unit=>label.startsWith(unit.name));
    if (!unit&&label!==rest) {
      label=rest;
      unit=units.find(unit=>label.startsWith(unit.name));
    }
    const quantity=value*(unit?.rate??1);
    balance+=quantity;
    if (!safeMoney(quantity)||!safeMoney(balance)) return null;
    if (!unit) {
      const ambiguous=/^[,.\d枚]/u.test(rest)||rest===rawSuffix&&/^[\p{L}]+币/u.test(rest);
      if (named||!prefix&&rest||prefix&&ambiguous) return null;
      return {balance,named:false,rest};
    }
    rest=label.slice(unit.name.length).trimStart();
    rest=rest.replace(/^[,、]\s*(?=\d)/,'');
    named=true;
    if (!/^\d/.test(rest)) return prefix||!rest?{balance,named,rest}:null;
  }
}

function fieldMatches(status) {
  if (!status?.startsWith('<status>')||!status.endsWith('</status>')) return null;
  const body=status.slice(8,-9);
  return {body,fields:[...body.matchAll(moneyLine)]};
}

export function readMoney(status,currency) {
  const record=fieldMatches(status);
  if (!record||record.fields.length!==1) return null;
  const value=clean(record.fields[0][2]);
  const bracket=value.indexOf('(');
  const parsed=readAmount(bracket<0?value:value.slice(0,bracket),currency);
  if (!parsed) return null;
  let delta=null, reason='';
  const change=bracket<0?'':value.slice(bracket).match(/^\(([+\-−])\s*(.+)\)$/u);
  if (change) {
    const movement=readAmount(change[2],currency,true);
    if (movement) {
      delta=movement.balance*(change[1]==='+'?1:-1);
      reason=movement.rest.replace(/^[\s、:：，,·]+/u,'').replace(/[<>\r\n]/g,'');
    }
  }
  return {balance:parsed.balance,named:parsed.named,delta,reason};
}

export function formatMoney(amount,currency,named=true) {
  if (!named||!currency.base) return String(amount);
  // Preserve e.g. “2个积分” as two 积分. Use an explicit classifier only for a colliding name.
  const label=name=>/^[枚个]/u.test(name)&&currency.units.some(unit=>name.slice(1).trimStart().startsWith(unit.name))
    ? '枚'+name : name;
  if (!amount) return '0'+label(currency.base);
  let left=amount;
  const parts=[];
  for (const {name,rate} of currency.units) {
    if (rate===1&&name!==currency.base) continue;
    const count=(left-left%rate)/rate;
    if (count) parts.push(count+label(name));
    left%=rate;
  }
  return parts.join(' ');
}

export function writeMoney(status,account,currency) {
  const record=fieldMatches(status);
  if (!record) return status;
  const format=value=>formatMoney(value,currency,account.named);
  const change=account.change;
  const note=change? ' ('+(change.delta<0?'-':'+')+format(Math.abs(change.delta))+' '+change.reason+')':'';
  const value=format(account.balance)+note;
  if (!record.fields.length) return '<status>'+record.body.trimEnd()+'\n'+defaultLabel+value+'\n</status>';
  let cursor=0,body='';
  for (const [index,line] of record.fields.entries()) {
    body+=record.body.slice(cursor,line.index)+(index===0?line[1]+value:'');
    cursor=line.index+line[0].length;
  }
  return '<status>'+body+record.body.slice(cursor)+'</status>';
}

const rules=Object.freeze({
  xiangqi:{scale:1,max:1}, jieqi:{scale:1,max:1}, sevens:{scale:13,max:2}, landlord:{scale:1,max:16},
  fast:{scale:8,max:4}, holdem:{scale:100,max:1}, blackjack:{scale:10,max:30},
  sichuan:{scale:4,max:12}, riichi:{scale:1000,max:8},
});
export function stakeLimit(game,amount) {
  const liability=rules[game].max*amount;
  if (!safeMoney(liability)) throw Error('本桌最高赔付超出可精确表示的整数范围，请降低本金');
  return liability;
}

export function stakeSettings(game,request,existing) {
  if (request.stake==null) return null;
  if (!request.stake||typeof request.stake!=='object'||!rules[game]) throw Error('押注设置无效');
  const {amount,base='',rates=''}=request.stake;
  if (typeof amount!=='number'||!Number.isInteger(amount)||amount<1) throw Error('请输入正整数本金');
  if (!Number.isSafeInteger(amount)) throw Error('本金超出可精确表示的整数范围');
  const currency=existing??defineCurrency(base,rates);
  const rule=rules[game];
  return {amount,currency,max:stakeLimit(game,amount),scale:rule.scale};
}

const lastResult=state=>state.results.at(-1);
const accountFor=(state,id,settings)=>state.rpMoney?.accounts[id]??readMoney(
  lastResult(state)?.players.find(player=>player.playerId===id)?.status,settings.currency);

// Leave room for the other occupied seats' payouts before committing the stake.
function canReceiveWinnings(balance,liability,seats) {
  return safeMoney(balance+liability*Math.max(0,seats-1));
}

export function stakeQuote(state,id,settings,seatCount=state.gameTable?.seats.filter(Boolean).length??0) {
  const balance=accountFor(state,id,settings)?.balance??null;
  let reason='';
  if (balance===null) reason='最新状态栏缺少可识别的金钱或币种，或金额超过安全整数范围';
  else if (balance<settings.max) reason='余额不足以锁定本桌最高赔付';
  else if (!canReceiveWinnings(balance,settings.max,seatCount)) reason='本桌可能赢得的金额会使余额超出安全整数范围，请降低本金';
  return {balance,reason};
}

export function lockStake(state,table) {
  const settings=table.stake;
  const ids=table.participants.map(player=>player.id);
  const accounts=ids.map(id=>accountFor(state,id,settings));
  for (const id of ids) {
    const {reason}=stakeQuote(state,id,settings,ids.length);
    if (reason) throw Error(reason);
  }
  const wallet=state.rpMoney??={currency:settings.currency,accounts:{},revision:1,transactions:[]};
  if (JSON.stringify(wallet.currency)!==JSON.stringify(settings.currency)) throw Error('本对话已有固定币制，请重新开桌');
  for (const [index,id] of ids.entries()) {
    const account=accounts[index];
    wallet.accounts[id]??={balance:account.balance,named:account.named};
    if (state.phase==='generating'&&state.moneyBaseline) {
      state.moneyBaseline[id]??={balance:account.balance,reserve:0};
    }
  }
  table.stakeLock={
    id:[state.id,state.branch?.id??'root',table.id,table.round].join('/'),players:ids,max:settings.max,
  };
}

function splitReserve(pot,winners) {
  const denom=winners.reduce((total,entry)=>total+BigInt(entry.weight),0n);
  if (!denom) return [];
  const shares=winners.map(({seat,weight})=>{
    const exact=BigInt(weight)*pot;
    return {seat,amount:exact/denom,remainder:exact%denom};
  });
  let extra=pot-shares.reduce((total,row)=>total+row.amount,0n);
  shares.sort((a,b)=>a.remainder===b.remainder?a.seat-b.seat:a.remainder>b.remainder?-1:1);
  for (const share of shares) if (extra>0) {share.amount++;extra--;}
  return shares;
}

export function stakeDeltas(settings,result,count) {
  const d=Array(count).fill(0);
  if (['abandoned','cancelled','agreed'].includes(result.reason)) return d;
  const points=result.points??d.map((_,seat)=>result.losers.includes(seat)?-settings.scale:result.winners.includes(seat)?1:0);
  if (points.length!==count||!points.every(Number.isSafeInteger)) throw Error('桌局积分无效');
  const winners=points.flatMap((weight,seat)=>weight>0?[{weight,seat}]:[]);
  if (!winners.length) return d;
  const cap=BigInt(settings.max);
  const scale=BigInt(settings.scale);
  for (const [seat,pointsLost] of points.entries()) if (pointsLost<0) {
    const debt=(BigInt(-pointsLost)*BigInt(settings.amount)+scale-1n)/scale;
    d[seat]=-Number(debt>cap?cap:debt);
  }
  const pot=d.reduce((total,value)=>total-BigInt(value),0n);
  for (const {seat,amount} of splitReserve(pot,winners)) {
    const share=Number(amount);
    if (!safeMoney(share)) throw Error('分账金额超出可精确表示的整数范围');
    d[seat]=share;
  }
  return d;
}

function applyWalletStatus(state,result,{branch=false,changed=null}={}) {
  const {rpMoney:wallet}=state;
  if (!wallet||!result?.players.some(row=>row.status)) return;
  result.moneyRevision=++wallet.revision;
  if (branch) result.moneyBranch=state.branch.id;
  for (const row of result.players) {
    const account=wallet.accounts[row.playerId];
    if (!account||!row.status||changed&&!changed.includes(row.playerId)) continue;
    if (branch) row.moneyOrigin=row.status;
    row.moneyRevision=result.moneyRevision;
    row.status=writeMoney(row.status,account,wallet.currency);
    row.message=result.story+'\n\n'+row.status;
  }
}

export function finishStake(state,table,title) {
  if (!table.stakeLock) return;
  const {rpMoney:wallet}=state;
  const {id,players}=table.stakeLock;
  const prior=wallet.transactions.find(row=>row.id===id);
  if (prior) {
    table.stakeSettlement=prior;
    return;
  }
  const deltas=stakeDeltas(table.stake,table.result,players.length);
  const entries=players.map((id,index)=>({id,delta:deltas[index]}));
  const changed=[];
  const balances=entries.map(({id,delta})=>{
    const balance=wallet.accounts[id].balance+delta;
    if (!safeMoney(balance)) throw Error('金钱余额无法精确结算');
    return balance;
  });
  for (const [index,{id,delta}] of entries.entries()) {
    if (!delta) continue;
    const account=wallet.accounts[id];
    account.balance=balances[index];
    account.change={delta,reason:title+'牌桌结算'};
    changed.push(id);
  }
  if (changed.length) applyWalletStatus(state,lastResult(state),{changed});
  const transaction={id,entries};
  wallet.transactions.push(transaction);
  table.stakeSettlement=transaction;
}

const activeReserve=(state,id)=>state.gameTable?.phase==='playing'&&state.gameTable.stakeLock?.players.includes(id)
  ?state.gameTable.stakeLock.max:0;

export function captureMoneyBaseline(state) {
  return Object.fromEntries(Object.entries(state.rpMoney?.accounts??{}).map(([id,account])=>
    [id,{balance:account.balance,reserve:activeReserve(state,id)}]));
}

export function commitMoneyStatus(state,result,reroll) {
  const wallet=state.rpMoney;
  if (!wallet) return;
  for (const row of result.players) {
    const account=wallet.accounts[row.playerId],baseline=state.moneyBaseline?.[row.playerId];
    if (!account||reroll||!baseline) continue;
    const report=readMoney(row.status,wallet.currency);
    const delta=report?.delta;
    if (!delta||baseline.balance+delta!==report.balance) continue;
    const reserve=activeReserve(state,row.playerId);
    const balance=account.balance+delta;
    const seats=state.gameTable?.stakeLock?.players.length??0;
    if (balance<reserve||!canReceiveWinnings(balance,reserve,seats)) continue;
    account.balance=balance;
    account.change={delta,reason:report.reason||'剧情收支'};
  }
  applyWalletStatus(state,result);
}

export function carryMoneyToBranch(state) {
  applyWalletStatus(state,lastResult(state),{branch:true});
}

export function replyWithMoney(result) {
  if (!result.moneyRevision) return result.raw;
  return result.raw.replace(/(<user([0-3])>\s*)<status>[\s\S]*?<\/status>(\s*<\/user\2>)/g,
    (block,open,seat,close)=>{
      const player=result.players.find(row=>row.seat===Number(seat));
      return player?open+player.status+close:block;
    });
}

export function moneyPrompt(state) {
  if (!state.rpMoney) return '';
  const {currency}=state.rpMoney;
  const report=state.frozen.players.flatMap(player=>{
    const row=state.moneyBaseline?.[player.id], account=state.rpMoney.accounts[player.id];
    if (!row||!account) return [];
    const format=amount=>formatMoney(amount,currency,account.named);
    return ['user'+player.seat+' 余额 '+format(row.balance)+(row.reserve?'，其中已锁定 '+format(row.reserve):'')];
  });
  if (!report.length) return '';
  return '\n以下是本轮剧情开始时的私有角色金钱。使用这些金额作为起点，赌局由程序独立结算。剧情有实际收支时，请在状态栏金钱字段的总额后用括号写明「+金额 原因」或「-金额 原因」。无变化时保留余额。不得花掉已锁定的金额，不要在共享正文公布他人余额。\n'+report.join('\n');
}
