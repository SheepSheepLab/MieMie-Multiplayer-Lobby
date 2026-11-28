import {rankOf, sortHand} from './cards.mjs';

const template = (kind, body, span=1, wing='', count=0) => ({
  kind, body, span, wing, count, size:body*span+count*(wing==='pairs'?2:1),
});
const opening = [template('single',1),template('pair',2),template('triple',3),template('triple-one',3,1,'different',1)];

function templates(isLandlord) {
  const rules = [
    ...opening,
    isLandlord ? template('triple-pair',3,1,'pairs',1) : template('triple-two',3,1,'loose',2),
    ...(isLandlord
      ? [template('quad-two',4,1,'different',2),template('quad-pairs',4,1,'pairs',2)]
      : [1,2,3].map(count=>template('quad-'+count,4,1,'loose',count))),
  ];
  for (let span=2;span<=12;span++) {
    if (span>=5) rules.push(template('straight',1,span));
    if (span>=(isLandlord?3:2)) rules.push(template('pairs',2,span));
    if (span>6) continue;
    rules.push(template('plane',3,span),template('plane-ones',3,span,isLandlord?'landlord-wings':'loose',span));
    rules.push(isLandlord ? template('plane-pairs',3,span,'pairs',span) : template('plane-twos',3,span,'loose',span*2));
  }
  return rules;
}

const variants = {landlord:templates(true), fast:templates(false)};
const isBody = (rank,high,span) => rank<=high&&rank>high-span;
const bomb = rank => ({kind:'bomb',rank,span:1,size:4});
const rocket = {kind:'rocket',rank:14,span:1,size:2};

function groups(cards) {
  const byRank = Array.from({length:15},()=>[]);
  for (const card of cards) byRank[rankOf(card)].push(card);
  return byRank;
}

function checkWings(groups, wing, count) {
  const nonempty = groups.filter(group=>group.length);
  if (!wing) return nonempty.length === 0;
  if (wing === 'pairs') return nonempty.length===count && nonempty.every(group=>group.length===2);
  if (wing === 'different') return nonempty.length===count && nonempty.every(group=>group.length===1);
  if (wing === 'landlord-wings' && (groups[13].length&&groups[14].length || nonempty.some(group=>group.length>2))) return false;
  return nonempty.reduce((sum,group)=>sum+group.length,0) === count;
}

function* patternRanks(pattern, byRank) {
  const max = pattern.span > 1 ? 11 : 14;
  for (let high=pattern.span-1;high<=max;high++) {
    const core = byRank.slice(high-pattern.span+1,high+1);
    if (core.every(group=>group.length>=pattern.body)) yield high;
  }
}

export function beats(play, lead) {
  if (!lead) return true;
  if (play.kind === 'rocket') return lead.kind !== 'rocket';
  if (lead.kind === 'rocket') return false;
  if (play.kind === 'bomb') return lead.kind !== 'bomb' || play.rank > lead.rank;
  return play.kind===lead.kind && play.span===lead.span && play.size===lead.size && play.rank>lead.rank;
}

export function identify(cards, variant, lead) {
  const byRank = groups(cards);
  if (variant === 'landlord' && cards.length===2 && byRank[13].length && byRank[14].length) {
    return beats(rocket,lead) ? rocket : null;
  }
  if (cards.length===4) {
    const rank = byRank.findIndex(group=>group.length===4);
    if (rank !== -1) return beats(bomb(rank),lead) ? bomb(rank) : null;
  }
  for (const pattern of variants[variant]) {
    if (pattern.size !== cards.length) continue;
    for (const rank of patternRanks(pattern,byRank)) {
      const play = {kind:pattern.kind,rank,span:pattern.span,size:pattern.size};
      if (beats(play,lead) && checkWings(byRank.map((group,r)=>isBody(r,rank,pattern.span)?group.slice(pattern.body):group),pattern.wing,pattern.count)
        && !byRank.some((group,r)=>isBody(r,rank,pattern.span)&&group.length!==pattern.body)) return play;
    }
  }
  return null;
}

function makeCards(pattern, high, byRank) {
  const core = byRank.slice(high-pattern.span+1,high+1).flatMap(group=>group.slice(0,pattern.body));
  if (!pattern.wing) return core;
  const maxPerRank = pattern.wing==='different'?1:pattern.wing==='landlord-wings'?2:4;
  let jokerUsed = false;
  const wings = [];
  for (const [rank,group] of byRank.entries()) {
    if (isBody(rank,high,pattern.span)) continue;
    if (pattern.wing === 'pairs') {
      if (group.length>=2) wings.push(group[0],group[1]);
    } else {
      if (rank>=13 && pattern.wing==='landlord-wings') {
        if (jokerUsed) continue;
        jokerUsed = group.length > 0;
      }
      wings.push(...group.slice(0,maxPerRank));
    }
  }
  const needed = pattern.size-core.length;
  return wings.length>=needed ? [...core,...wings.slice(0,needed)] : null;
}

export function suggestPlay(hand, variant, lead, firstCard, topSingle) {
  if (firstCard != null) return [firstCard];
  if (!lead) return [topSingle ?? sortHand(hand)[0]];
  const byRank = groups(hand);
  if (lead.kind==='single' && topSingle != null && rankOf(topSingle)>lead.rank) return [topSingle];
  for (const pattern of variants[variant]) {
    if (pattern.kind !== lead.kind || pattern.span !== lead.span || pattern.size !== lead.size) continue;
    for (const rank of patternRanks(pattern,byRank)) {
      if (rank<=lead.rank || pattern.kind==='single' && topSingle!=null) continue;
      const cards = makeCards(pattern,rank,byRank);
      if (cards && identify(cards,variant,lead)) return cards;
    }
  }
  const high = byRank.findIndex((group,rank)=>group.length===4 && beats(bomb(rank),lead));
  if (high!==-1) return byRank[high];
  if (variant==='landlord' && byRank[13].length && byRank[14].length && beats(rocket,lead)) return [52,53];
  return [];
}

/**
 * Pick a legal combination from a swiped range using the play-validation templates.
 * @param {number[]} cards
 * @param {{kind:string, rank:number, span:number, size:number} | undefined} lead
 * @returns {number[]}
 */
export function pickLandlordRange(cards, lead) {
  if (identify(cards, 'landlord', lead)) return cards;
  const byRank = groups(cards);
  const candidates = [];
  const add = (picked, pattern) => {
    if (beats(pattern, lead)) candidates.push({ picked, pattern });
  };
  for (const rule of variants.landlord) {
    if (rule.size > cards.length || (rule.size < 2 && lead?.kind !== 'single')) continue;
    if (lead && rule.kind !== lead.kind) continue;
    for (const rank of patternRanks(rule, byRank)) {
      const pattern = { kind: rule.kind, rank, span: rule.span, size: rule.size };
      if (!beats(pattern, lead)) continue;
      const picked = makeCards(rule, rank, byRank);
      if (picked && identify(picked, 'landlord', lead)) add(picked, pattern);
    }
  }
  byRank.forEach((group, rank) => { if (group.length === 4) add(group, bomb(rank)); });
  if (byRank[13].length && byRank[14].length) add([52, 53], rocket);
  const sameType = pattern => Number(lead?.kind === pattern.kind);
  const splitBombs = picked => byRank.filter(group => group.length === 4
    && group.some(card => picked.includes(card)) && group.some(card => !picked.includes(card))).length;
  candidates.sort((a, b) => sameType(b.pattern) - sameType(a.pattern)
    || b.picked.length - a.picked.length
    || b.pattern.span - a.pattern.span
    || splitBombs(a.picked) - splitBombs(b.picked)
    || a.pattern.rank - b.pattern.rank);
  return candidates[0]?.picked ?? [];
}

/** @param {number[]} hand @param {{kind:string, rank:number, span:number, size:number} | undefined} [lead] */
export function landlordHints(hand, lead) {
  const byRank = groups(sortHand(hand));
  const options = [];
  function add(cards, pattern) {
    if (!beats(pattern, lead)) return;
    const used = groups(cards);
    const splits = used.reduce((cost, group, rank) => {
      const available = byRank[rank].length;
      return group.length && group.length < available ? cost + available - 1 : cost;
    }, 0);
    if (used.some((group, rank) => group.length && group.length < 4 && byRank[rank].length === 4)) return;
    options.push({ cards, pattern, splits });
  }
  for (const rule of variants.landlord) {
    if (rule.size > hand.length || (lead && (rule.kind !== lead.kind || rule.size !== lead.size))) continue;
    for (const rank of patternRanks(rule, byRank)) {
      const pattern = { kind: rule.kind, rank, span: rule.span, size: rule.size };
      if (!beats(pattern, lead)) continue;
      const core = byRank.slice(rank - rule.span + 1, rank + 1).flatMap(group => group.slice(0, rule.body));
      if (!rule.wing) { add(core, pattern); continue; }
      const candidates = byRank.map((group, index) => ({ group, index })).filter(({ group, index }) =>
        group.length && group.length !== 4 && !isBody(index, rank, rule.span));
      const pairs = rule.wing === 'pairs';
      const max = rule.wing === 'landlord-wings' ? 2 : 1;
      function attach(start, left, wings, joker) {
        if (!left) { add([...core, ...wings], pattern); return; }
        for (let i = start; i < candidates.length; i++) {
          const { group, index } = candidates[i];
          if (joker && index >= 13 && max === 2) continue;
          if (pairs) {
            if (group.length >= 2) attach(i + 1, left - 1, [...wings, ...group.slice(0, 2)], joker);
          } else {
            for (let count = 1; count <= Math.min(max, group.length, left); count++) {
              attach(i + 1, left - count, [...wings, ...group.slice(0, count)], joker || index >= 13);
            }
          }
        }
      }
      attach(0, rule.count, [], false);
    }
  }
  byRank.forEach((group, rank) => { if (group.length === 4) add(group, bomb(rank)); });
  if (byRank[13].length && byRank[14].length) add([52, 53], rocket);

  const special = kind => kind === 'rocket' ? 2 : kind === 'bomb' ? 1 : 0;
  const finish = cards => cards.length === hand.length;
  const seen = new Set();
  return options.sort((a, b) => Number(finish(b.cards)) - Number(finish(a.cards))
    || special(a.pattern.kind) - special(b.pattern.kind)
    || a.splits - b.splits
    || b.cards.length - a.cards.length
    || a.pattern.rank - b.pattern.rank).flatMap(({ cards }) => {
    const key = sortHand(cards).join(',');
    if (seen.has(key) || !identify(cards, 'landlord', lead)) return [];
    seen.add(key);
    return [cards];
  });
}

export const patternLabels = {
  single:'单张',pair:'对子',triple:'三张','triple-one':'三带一','triple-pair':'三带一对','triple-two':'三带二',
  straight:'顺子',pairs:'连对',plane:'飞机','plane-ones':'飞机带单','plane-pairs':'飞机带对','plane-twos':'飞机带牌',
  'quad-one':'四带一','quad-two':'四带二','quad-three':'四带三','quad-pairs':'四带两对',
  'quad-1':'四带一','quad-2':'四带二','quad-3':'四带三',bomb:'炸弹',rocket:'火箭',
};
