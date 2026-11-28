import {games} from '../src/games/table.mjs';

export function seedArchivedMahjongTable(room,game,settings) {
  const players=room.state.players.filter(Boolean);
  room.state.gameTable={
    id:crypto.randomUUID(),revision:1,game,arena:false,phase:'playing',round:1,
    seats:players.map(({id,actionOwner})=>({id,owner:actionOwner??id,ready:true,offlineSince:null})),
    participants:players.map(({id,name})=>({id,name})),queue:[],result:null,settings,
    match:games[game].start(4,1,{settings}),withdrawn:[],
  };
}
