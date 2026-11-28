export type CardPattern = { kind: string; rank?: number; span?: number; size?: number; ranks?: number[] };
export type CardMatch = {
  stage: 'bid' | 'cards'; turn: number; ply: number; counts: number[]; hand: number[];
  hint: number[]; canPass: boolean; eligible?: number[]; bids?: number[];
  lead?: { seat: number; cards: number[]; pattern: CardPattern; wildRanks?: WildRanks } | null;
  last: { seat: number; kind: string; cards?: number[]; value?: number; pattern?: string; roundEnded?: boolean; drew?: boolean } | null;
  bottom?: number[]; landlord?: number | null; bid?: number; multiplier?: number; banker?: number; deckCount?: number; hintWildRanks?: WildRanks;
  fastSequence?: boolean;
  lanes?: ({ low: number; high: number; sealed?: boolean } | null)[];
  canCover?: boolean; coveredCounts?: number[]; myPenalty?: number;
};
export type LandlordAction = { kind: 'bid'; points: number } | { kind: 'pass' } | { kind: 'cards'; cards: number[] };
export type LandlordResult = { winners: number[]; losers: number[]; points?: number[]; spring?: boolean; reason: string };
export type LandlordSnapshot = {
  id: string; round: number; mySeat: number; phase: 'seating' | 'playing' | 'finished';
  players: (string | null)[]; match: CardMatch | null; result?: LandlordResult | null;
  canAct: boolean; message?: string;
  turnDeadline?: number | null;
};

export type GameId = 'landlord' | 'sevens' | 'fast' | 'holdem' | 'blackjack';
export type RoundAction = 'leave' | 'replay';
export type WildRanks = Record<number, number>;
export type CardChoice = { cards: number[]; wildRanks?: WildRanks };
export type ChipAction =
  | { kind: 'fold' | 'check' | 'call' | 'all-in' }
  | { kind: 'raise'; amount: number }
  | { kind: 'hit' | 'stand' | 'double' | 'split' | 'challenge' | 'concede' };
export type CardTableAction = LandlordAction | { kind: 'cards'; cards: number[]; wildRanks?: WildRanks }
  | { kind: 'cover'; cards: number[] } | ChipAction;

type GameTurn = { turn: number; ply: number; last: { seat: number; kind: string; chips?: number } | null };
export type HoldemView = GameTurn & {
  family: 'holdem'; stage: 'preflop' | 'flop' | 'turn' | 'river';
  board: number[]; button: number; small: number; big: number;
  stacks: number[]; put: number[]; folded: boolean[]; pot: number; hand: number[];
  options: { call: number; check: boolean; canRaise: boolean; min: number; max: number; canAllIn: boolean } | null;
  revealed: { seat: number; cards: number[]; category: number }[];
};
export type BlackjackScore = { kind: string; total: number; multiplier: number; soft: boolean };
export type BlackjackView = GameTurn & {
  family: 'blackjack'; stage: 'cards'; dealer: number; dealerCards: number[];
  dice: { seat: number; value: number }[][]; dealerJack: boolean; handIndex: number;
  counts: number[][]; hands: { cards: number[]; wager: number; done: boolean; score: BlackjackScore }[];
  exposedHands?: { hidden: number; cards: number[] }[][];
  handSeat?: number;
  options: ChipAction['kind'][];
  breakdown: { kind: string; total: number; wager: number; delta: number }[][];
  dealerScore: BlackjackScore | null;
};
export type TableResult = LandlordResult & {
  pots?: { amount: number; winners: number[]; eligible: number[] }[];
  nextDealer?: number;
  penalties?: number[]; coveredCounts?: number[];
};
export type CardTableMatch = CardMatch | HoldemView | BlackjackView;
export type CardTableSnapshot = Omit<LandlordSnapshot, 'match' | 'result'> & {
  game?: GameId; replayReady?: boolean; canReplay?: boolean; settlementNote?: string;
  match: CardTableMatch | null;
  result?: TableResult | null;
};
