import {legalTargets} from './xiangqi.mjs';
import {jieqiTargets} from './jieqi.mjs';
import {rankOf} from './cards.mjs';
import {sevensTimeoutAction} from './sevens.mjs';

export const cardTables = new Set(['landlord','sevens','fast','holdem','blackjack']);

export function computerMove(game, view, seat, computer) {
  if (game==='xiangqi'||game==='jieqi') {
    if (view.turn!==['r','b'][seat]) return null;
    const moves=view.board.flatMap((piece,from)=>{
      if(piece?.[0]!==view.turn)return [];
      const targets=game==='jieqi'?jieqiTargets(view,view.turn,from):legalTargets(view.board,view.turn,from);
      return targets.map(to=>({from,to}));
    });
    const captures=moves.filter(move=>view.board[move.to]);
    const options=captures.length?captures:moves;
    return options[Math.floor(Math.random()*options.length)];
  }
  if(game==='sichuan'||game==='riichi') {
    for(const kind of ['hu','ron','tsumo','continue','pass','discard','lack','exchange']) {
      const option=view.options.find(option=>option.kind===kind);
      if(!option)continue;
      if(kind==='discard')return {kind,tile:option.tiles.at(-1)};
      if(kind==='lack'||kind==='exchange') {
        const suits=[0,1,2].map(suit=>view.hand.filter(tile=>Math.floor(tile/9)===suit));
        if(kind==='lack')return {kind,suit:suits.indexOf([...suits].sort((a,b)=>a.length-b.length)[0])};
        return {kind,tiles:suits.find(tiles=>tiles.length>=3).slice(0,3)};
      }
      return {kind};
    }
    return null;
  }
  if(view.turn!==seat)return null;
  if(game==='sevens'&&view.coveredCounts)return sevensTimeoutAction(view);
  if(game==='holdem')return {kind:view.options.check?'check':computer?'call':'fold'};
  if(game==='blackjack')return {kind:view.options.includes('concede')?'concede':
    computer&&view.options.includes('hit')&&view.hands[view.handIndex].score.total<17?'hit':'stand'};
  if(view.stage==='bid')return {kind:'bid',points:computer?Math.max(...view.bids):0};
  if(!computer&&view.canPass)return {kind:'pass'};
  if(!computer&&game!=='sevens'&&view.deckCount==null&&view.firstCard==null)return {kind:'cards',cards:[[...view.hand].sort((a,b)=>rankOf(a)-rankOf(b)||a-b)[0]]};
  return view.hint.length?{kind:'cards',cards:view.hint}:{kind:'pass'};
}
