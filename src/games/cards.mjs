export const rankLabels = ['3','4','5','6','7','8','9','10','J','Q','K','A','2','小王','大王'];
export const suits = ['♠','♥','♣','♦'];
export const rankOf = card => card < 52 ? card % 13 : card - 39;
export const suitOf = card => card < 52 ? Math.floor(card / 13) : -1;
export const cardAt = (suit, rank) => suit * 13 + rank;
export const deck52 = () => Array.from({length:52}, (_, index)=>index);
export const pokerSeatCounts = Object.freeze([3,4]);

export function checkPokerTableSize(count) {
  if (!pokerSeatCounts.includes(count)) throw Error('本桌需要 3 至 4 人开局');
}

export function randomBelow(size) {
  const word = new Uint32Array(1);
  const limit = 0x100000000 - 0x100000000 % size;
  do { crypto.getRandomValues(word); } while (word[0] >= limit);
  return word[0] % size;
}

export function shuffle(cards) {
  const deck = [...cards];
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomBelow(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export const sortHand = cards => [...cards].sort((a,b)=>rankOf(a)-rankOf(b)||a-b);

export function deal(deck, count, rounds = Math.ceil(deck.length / count)) {
  const hands = Array.from({length:count},()=>[]);
  deck.slice(0, rounds * count).forEach((card,i)=>hands[i % count].push(card));
  return hands.map(sortHand);
}

export function checkSelection(hand, cards) {
  if (!Array.isArray(cards) || !cards.length || cards.length > hand.length
    || new Set(cards).size !== cards.length || !cards.every(card=>hand.includes(card))) {
    throw Error('请选择你手里的牌');
  }
}

export const remaining = (hand, cards) => hand.filter(card=>!cards.includes(card));
