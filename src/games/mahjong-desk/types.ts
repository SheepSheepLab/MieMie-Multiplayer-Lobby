export type GameId = 'sichuan' | 'riichi';
export type Stage = 'exchange' | 'lack' | 'discard' | 'claim' | 'between' | 'finished';
export type ActionKind = 'exchange' | 'lack' | 'discard' | 'chi' | 'pon' | 'open' | 'closed' | 'upgrade'
  | 'pass' | 'hu' | 'ron' | 'tsumo' | 'riichi' | 'continue';
export type MahjongAction = { kind: ActionKind; tile?: number; suit?: number; tiles?: number[] };
export type Option = MahjongAction & { using?: number[] };
export type Meld = { kind: string; tiles: (number | null)[]; source?: number; claimed?: number };
export type Tag = { key: string; han?: number; fan?: number };
export type RiichiScore = { han: number; fu: number; value: number; limit: string | null; yakuman: number; tags: Tag[] };
export type HandResult = ({ kind: 'draw'; tenpai: boolean[] } | {
  kind: 'win'; seat: number; source: number; score: RiichiScore; ura: number[];
}) & { delta: number[] };

type ViewFields = {
  stage: Stage; turn: number; window: number; ply: number; dealer: number; tilesLeft: number;
  last: { kind: string; seat: number; tile: number | null } | null;
  points: number[]; melds: Meld[][]; rivers: number[][]; counts: number[];
  submitted: boolean[]; drawn: number | null;
  pending: { source: number; tile: number; kind: string; until: number | null; reach?: boolean } | null;
  hand: number[]; options: Option[];
};

export type SichuanView = ViewFields & {
  family: 'sichuan'; lack: (number | null)[]; choice: number | null; direction: number | null;
  wins: {seat: number; source: number; tile: number; score: { fan: number; tags: Tag[] }}[];
  retired: number[]; drawResults: { seat: number; pig: boolean; points: number }[];
};
export type RiichiView = ViewFields & {
  family: 'riichi'; kyoku: number; honba: number; sticks: number; wind: number[];
  reach: number[]; reachMarks: (number | null)[]; indicators: number[]; furiten: boolean;
  handResult: HandResult | null; revealed: { seat: number; tiles: number[]; winning?: number }[];
};

export type MahjongView = SichuanView | RiichiView;
export type TableResult = { winners: number[]; losers: number[]; points?: number[]; reason: string; nextDealer?: number };
export type RoundAction = 'leave' | 'replay';
export type MahjongSnapshot = {
  id: string; game: GameId; round: number; mySeat: number; players: (string | null)[];
  phase: 'seating' | 'playing' | 'finished'; match: MahjongView | null;
  result?: TableResult | null; canAct: boolean; message?: string; turnDeadline?: number | null;
  waitingFor?: string;
  canLeave: boolean;
  canReplay: boolean;
  replayReady: boolean;
  settlementNote?: string;
  exchange?: boolean;
};
