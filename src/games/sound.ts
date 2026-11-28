const muteKey = 'mm-lobby-game-muted-v1';
export type SoundEvent = 'move'|'capture'|'check'|'reveal'|'end'|'start'|'cards'|'deal'|'pass'|'bid'|'straight'|'bomb'|'chips'|'dice';
type Material = {frequency:number;decay:number;noise:number;filter:number;gain:number};

const wood:Material={frequency:230,decay:.11,noise:.025,filter:1700,gain:.22};
const paper:Material={frequency:0,decay:.08,noise:.09,filter:3600,gain:.12};
const chip:Material={frequency:3200,decay:.085,noise:.012,filter:7200,gain:.08};

export function createGameSound(host: Window) {
  let context:AudioContext|undefined, muted=false;
  let lastPlayed=-1;
  const active=new Set<AudioScheduledSourceNode>();
  try { muted=host.localStorage.getItem(muteKey)==='1'; } catch { /* Local preference is optional. */ }
  function unlock() {
    if(muted) return;
    const audioHost=host as Window & {AudioContext?:typeof AudioContext;webkitAudioContext?:typeof AudioContext};
    const Audio=audioHost.AudioContext??audioHost.webkitAudioContext;
    if(!Audio) return;
    try {
      context??=new Audio();
      if(context.state!=='running'&&context.state!=='closed') void context.resume().catch(()=>{});
      return context;
    }catch { /* Browsers can withhold audio until a gesture. */ }
  }
  function route(source:AudioScheduledSourceNode, filter:AudioNode, level:number, at:number, duration:number) {
    const gain=context!.createGain();
    gain.gain.setValueAtTime(0,at);
    gain.gain.linearRampToValueAtTime(level,at+.003);
    gain.gain.exponentialRampToValueAtTime(.0001,at+duration);
    source.connect(filter).connect(gain).connect(context!.destination);
    active.add(source);
    source.onended=()=>{active.delete(source);source.disconnect();filter.disconnect();gain.disconnect();};
    source.start(at);source.stop(at+duration+.01);
  }
  function strike(material:Material, at:number, strength=1) {
    const audio=context!;
    if(material.frequency) {
      for(const [ratio,weight] of [[1,1],[2.76,.33],[5.4,.12]]) {
        const oscillator=audio.createOscillator(), filter=audio.createBiquadFilter();
        oscillator.type='sine';oscillator.frequency.setValueAtTime(material.frequency*ratio,at);
        filter.type='lowpass';filter.frequency.value=9000;
        route(oscillator,filter,material.gain*weight*strength,at,material.decay);
      }
    }
    const length=Math.ceil(audio.sampleRate*material.noise);
    const buffer=audio.createBuffer(1,length,audio.sampleRate), samples=buffer.getChannelData(0);
    for(let i=0;i<length;i++)samples[i]=(Math.random()*2-1)*(1-i/length);
    const noise=audio.createBufferSource(), filter=audio.createBiquadFilter();
    noise.buffer=buffer;filter.type='bandpass';filter.frequency.value=material.filter;filter.Q.value=.7;
    route(noise,filter,material.gain*strength*1.4,at,material.noise);
  }
  function chime(notes:number[], at:number, volume=.065) {
    notes.forEach((frequency,index)=>strike({frequency,decay:.32,noise:.006,filter:6000,gain:volume},at+index*.095));
  }
  function stop() {
    for(const node of active) {try{node.stop();}catch{/* Already stopped. */}}
    active.clear();
  }
  return {
    unlock,
    muted:()=>muted,
    toggle() {
      muted=!muted;
      try{host.localStorage.setItem(muteKey,muted?'1':'0');}catch{/* Keep in memory. */}
      if(muted)stop();else unlock();
    },
    play(event:SoundEvent, game:string, finished=false) {
      if(muted||host.document.hidden)return;
      if(!context||context.state!=='running')return;
      const at=context.currentTime;
      if(at-lastPlayed<.025)return;
      lastPlayed=at;
      switch(event) {
        case 'move':strike(wood,at);break;
        case 'capture':strike(wood,at,1.4);strike(wood,at+.065,.7);break;
        case 'reveal':strike(paper,at,.5);strike(wood,at+.075);chime([660,990],at+.09,.025);break;
        case 'check':strike(wood,at);chime([440,554],at+.04);break;
        case 'cards':strike(paper,at);strike(paper,at+.03,.6);break;
        case 'deal':[0,.065,.13,.195].forEach(delay=>strike(paper,at+delay,.7));break;
        case 'pass':strike({...paper,filter:1100,noise:.045},at,.45);break;
        case 'bid':strike(paper,at,.7);chime([392,587],at+.05,.04);break;
        case 'straight':[0,.035,.07].forEach(delay=>strike(paper,at+delay,.7));break;
        case 'bomb':strike({frequency:65,decay:.38,noise:.23,filter:480,gain:.2},at);chime([392,523,784],at+.07,.045);break;
        case 'chips':[0,.035,.08].forEach(delay=>strike(chip,at+delay));break;
        case 'dice':[0,.04,.09,.16,.25].forEach((delay,i)=>strike(wood,at+delay,.6-i*.08));break;
        case 'start':
          if(game==='xiangqi'||game==='jieqi')strike(wood,at);
          else [0,.055,.11,.165].forEach(delay=>strike(paper,at+delay,.7));
          chime([392,587],at+.2,.04);break;
        case 'end':chime([523,659,784,1046],at);break;
      }
      if(finished&&event!=='end')chime([523,659,784,1046],at+.42,.055);
    },
    dispose(){stop();if(context&&context.state!=='closed')void context.close().catch(()=>{});},
  };
}
