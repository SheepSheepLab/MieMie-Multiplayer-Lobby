import shuffle from '../assets/table/shuffle.wav';
import knock from '../assets/table/knock.wav';
import mjDraw from '../assets/table/draw.wav';
import mjTile from '../assets/table/tile.wav';
import mjMeld from '../assets/table/meld.wav';
import mjKan from '../assets/table/kan.wav';
import mjReach from '../assets/table/reach.wav';
import mjHu from '../assets/table/hu.wav';
import mjSelf from '../assets/table/self-draw.wav';
import deal from './assets/deal.wav';
import select from '../assets/table/flip.wav';
import card from '../assets/table/card.wav';
import stack from '../assets/table/stack.wav';
import pass from './assets/pass.wav';
import bid from './assets/bid.wav';
import landlord from './assets/landlord.wav';
import bomb from './assets/bomb.wav';
import rocket from './assets/rocket.wav';
import plane from './assets/plane.wav';
import win from './assets/win.wav';
import loss from './assets/loss.wav';

const tracks = { shuffle, knock, mjDraw, mjTile, mjMeld, mjKan, mjReach, mjHu, mjSelf, deal, select, card, stack, pass, bid, landlord, bomb, rocket, plane, win, loss };
export type Cue = keyof typeof tracks;

export function createSound(view: Window & typeof globalThis, enabled: boolean, sharedContext?: () => AudioContext | undefined, report?: (status:string, failed:boolean)=>void) {
  let context: AudioContext | undefined;
  let volume: GainNode | undefined;
  let alive = true;
  let generation = 0;
  const buffers = new Map<Cue, Promise<AudioBuffer>>();
  const playing = new Set<AudioBufferSourceNode>();
  function unlock() {
    if (!alive || !enabled) return;
    try {
      if (!context) {
        const Context = view.AudioContext ?? (view as typeof view & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Context) return;
        context = sharedContext ? sharedContext() : new Context();
        if (!context) return;
        volume = context.createGain();
        volume.gain.value = .65;
        volume.connect(context.destination);
      }
      if (context.state !== 'running') void context.resume().catch(() => {});
    } catch { /* The table remains playable when the browser blocks audio. */ }
  }
  let media:HTMLAudioElement|undefined;
  const canPlay = (ticket: number) => alive && enabled && ticket === generation;
  async function nativePlay(cue:Cue, ticket:number) {
    if(!canPlay(ticket))return;
    media??=view.document.createElement('audio');
    media.volume=.65;
    media.src=tracks[cue];
    try {
      await media.play();
      if(canPlay(ticket))report?.('浏览器正在播放牌桌音效',false);
    } catch(error) {
      if(canPlay(ticket)&&(error as Error).name!=='AbortError')report?.('网页声音受限，请点击音效按钮重试',true);
    }
  }
  async function play(cue: Cue) {
    if (!alive || !enabled) return;
    const ticket = generation;
    if (!context && sharedContext) unlock();
    if (!context || !volume || context.state !== 'running')return nativePlay(cue,ticket);
    try {
      let task = buffers.get(cue);
      if (!task) {
        const encoded = tracks[cue].split(',')[1];
        const samples = view.Uint8Array.from(view.atob(encoded), char => char.charCodeAt(0));
        task = context.decodeAudioData(samples.buffer);
        buffers.set(cue, task);
      }
      const buffer = await task;
      if (!canPlay(ticket)) return;
      if(context.state!=='running')return nativePlay(cue,ticket);
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(volume);
      source.start();
      playing.add(source);
      source.onended=()=>{playing.delete(source);source.disconnect();if(canPlay(ticket))report?.('网页已播放牌桌音效',false);};
    } catch {
      buffers.delete(cue);
      return nativePlay(cue,ticket);
    }
  }
  function stop() {
    generation++;
    media?.pause();
    for (const source of playing) source.stop();
    playing.clear();
  }
  return {
    unlock, play,
    setEnabled(value: boolean) {
      enabled = value;
      if (volume) volume.gain.value = value ? .65 : 0;
      if (value) unlock();
      else stop();
    },
    destroy() {
      alive = false;
      stop();
      volume?.disconnect();
      if (!sharedContext && context && context.state !== 'closed') void context.close().catch(() => {});
      buffers.clear();
    },
  };
}
