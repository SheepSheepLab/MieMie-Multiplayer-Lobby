import {initialBoard, inCheck, legalTargets, moveBoard, isLegalMove, pieceReaches, otherSide} from './xiangqi.mjs';
import {shuffle} from './cards.mjs';

const rulesFor = match => ({crossRiver:true,covered:match.covered});
const seatSide = index => index===0?'r':'b';
const suffix = piece => piece.slice(2);

export function startJieqi(randomize = shuffle) {
  const board=initialBoard().map((piece,index)=>piece?piece.slice(0,2)+index:null), covered={}, secrets={};
  for (const side of ['r','b']) {
    const hidden=board.filter(piece=>piece?.[0]===side&&piece[1]!=='k');
    const identities=randomize(hidden.map(piece=>piece[1]));
    hidden.forEach((piece,index)=>{
      covered[piece]=true;
      secrets[piece]=side+identities[index]+suffix(piece);
    });
  }
  return {board,covered,secrets,captures:[],turn:'r',ply:0,quietPlies:0,check:false,last:null,
    drawOffer:null,outcome:null,threats:{r:{},b:{}}};
}

function nextThreats(match, board, covered, from, to, side) {
  const piece=board[to], previous=match.threats?.[side]??{}, threats={};
  for (const [target, enemy] of board.entries()) {
    if (!enemy||enemy[0]===side) continue;
    const reachable=enemy[1]==='k'
      ? pieceReaches(board,to,target,{crossRiver:true,covered})
      : isLegalMove(board,to,target,{crossRiver:true,covered});
    if (!reachable) continue;
    // Stable identities use side plus the original square identity, surviving reveal.
    const key=enemy[0]+suffix(enemy);
    const attacker=piece[0]+suffix(piece);
    const old=previous[key];
    threats[key]={attacker,count:old?.attacker===attacker?old.count+1:1};
  }
  return threats;
}

export function jieqiTargets(match, side, from) {
  if (match.outcome||match.turn!==side) return [];
  return legalTargets(match.board,side,from,rulesFor(match)).filter(to=>{
    // A covered identity cannot influence legal-move hints before it is revealed.
    const board=moveBoard(match.board,from,to);
    const threats=nextThreats(match,board,match.covered,from,to,side);
    return Object.values(threats).every(entry=>entry.count<=6);
  });
}

function capturedJieqiPieces(match) {
  if(match.captures)return match.captures;
  // The latest capture is recorded in older saves. The earlier types are unknown.
  const last=match.last?.captured?.slice(0,2);
  return ['r','b'].flatMap(side=>{
    const known=last?.[0]===side?[last]:[];
    const remaining=match.board.filter(piece=>piece?.[0]===side).length;
    return [...known,...Array(Math.max(0,16-remaining-known.length)).fill(side+'?')];
  });
}

export function playJieqi(match, side, from, to) {
  if (match.outcome||match.turn!==side) throw Error('还没轮到你走棋');
  if (!jieqiTargets(match,side,from).includes(to)) throw Error('这步棋不能走，或已达到六回合长将长捉限制');
  const moving=match.board[from], victim=match.board[to];
  const board=moveBoard(match.board,from,to), covered={...match.covered}, secrets={...match.secrets};
  const revealed=!!covered[moving];
  if (revealed) {
    board[to]=secrets[moving];
    delete covered[moving];
    delete secrets[moving];
  }
  const captured=victim?(covered[victim]?secrets[victim]??victim[0]+'?'+suffix(victim):victim):null;
  const captures=capturedJieqiPieces(match);
  if (victim) {delete covered[victim];delete secrets[victim];}
  const turn=otherSide(side), quietPlies=victim?0:match.quietPlies+1;
  const check=inCheck(board,turn,{crossRiver:true,covered});
  const threats={...match.threats,[side]:nextThreats(match,board,covered,from,to,side)};
  const next={...match,board,covered,secrets,turn,quietPlies,check,threats,ply:match.ply+1,
    captures:captured?[...captures,captured.slice(0,2)]:captures,
    last:{from,to,captured,revealed},drawOffer:match.drawOffer===side?side:null};
  if (!board.some((piece,position)=>piece?.[0]===turn&&jieqiTargets(next,turn,position).length))
    next.outcome={winner:side,reason:check?'mate':'stalemate'};
  else if (quietPlies>=80) next.outcome={winner:null,reason:'jieqi-no-capture'};
  return next;
}

export const jieqi = Object.freeze({
  id:'jieqi',title:'揭棋',minPlayers:2,maxPlayers:2,
  start:()=>startJieqi(),
  play:(match,index,move)=>playJieqi(match,seatSide(index),move.from,move.to),
  view(match) {
    const {secrets,outcome,pausedTime,turnDeadline,...visible}=match;
    return structuredClone({...visible,captures:capturedJieqiPieces(match)});
  },
  outcome:match=>match.outcome&&{
    winners:match.outcome.winner?[match.outcome.winner==='r'?0:1]:[],
    losers:match.outcome.winner?[match.outcome.winner==='r'?1:0]:[],reason:match.outcome.reason,
  },
});
