// Presentation adapted from the corresponding MieMie preset component.
// Standalone inside the room's isolated display. No Tavern, parent or script access.
export function affinity(scope, block) {
  const root = scope.getElementById("miemie-affinity-final");
  const map = root.querySelector(".ms-map"), world = root.querySelector(".ms-world");
  const edges = root.querySelector(".ms-edges"), detail = root.querySelector(".ms-detail");
  const spokes = edges.querySelector(".ms-spokes");
  const nodes = root.querySelector(".ms-nodes"), scaleLabel = root.querySelector(".ms-scale");
  const picker = root.querySelector(".ms-picker"), search = picker.querySelector("input");
  const pickerToggle = root.querySelector(".ms-picker-toggle"), pickerClose = root.querySelector(".ms-picker-close");
  const characterGrid = root.querySelector(".ms-character-grid");
  const fold = root.querySelector(".ms-affinity"), slider = root.querySelector(".ms-slider");
  const clear = root.querySelector('[data-action="clear"]');
  const changeLayer = root.querySelector(".ms-change-layer");
  const changeClose = root.querySelector(".ms-change-close");
  const changeScroll = root.querySelector(".ms-change-scroll");
  const raw = block.body.replace(/<!--[\s\S]*?-->/gu, "");
  const content = raw.match(/<affinity\b[^>]*>([\s\S]*?)<\/affinity\s*>/iu)?.[1] ?? raw;
  const [first, ...rest] = content.split(/^[\t \u3000]*\*{3}[\t \u3000]*$/mu);
  const names = [];
  const people = new Map();
  const player = "玩家";
  const getPlayerName = () => block.player?.trim() || player;
  const nameAtLoad = getPlayerName();
  const normalizeName = name => {
    const value=name.trim();
    return value===nameAtLoad || /^(?:<user>|\{\{user\}\}|玩家)$/iu.test(value) ? player : value;
  };
  const parseRoute = route => {
    const [from,to=player] = route.split(/\s*(?:→|->)\s*/u, 2);
    return [normalizeName(from),normalizeName(to)];
  };
  const icon = String.raw`(?:\p{Extended_Pictographic}[\uFE0E\uFE0F]?\s*)?`;
  const wall = String.raw`(?:A[.．\s·]*T[.．\s·]*(?:[立力][场場]|Field)|心之壁)`;
  const secondaryField = `(信任(?:度)?|${wall})`;
  const isWall = field => !field.startsWith("信任");
  const valueField = String.raw`([+＋\-−－]?[0-9０-９]+)\s*[%％]?`;
  const scorePattern = new RegExp(
    String.raw`^\s*(?:[-•]\s*)?(.+?)\s*${icon}好感(?:度)?\s*[:：]\s*${valueField}\s*[｜|]\s*${icon}${secondaryField}\s*[:：]\s*${valueField}\s*[｜|]\s*${icon}关系\s*[:：]\s*(.+?)\s*$`, "iu"
  );
  const changePattern = new RegExp(
    String.raw`^\s*(?:[-•]\s*)?(.+?)\s*[｜|]\s*${icon}好感(?:度)?\s*[:：=]?\s*${valueField}\s*[｜|]\s*${icon}${secondaryField}\s*[:：=]?\s*${valueField}(?:\s*[｜|]\s*${icon}关系\s*[:：=]\s*(.+?))?\s*$`, "iu"
  );
  const legacyChangePattern = new RegExp(
    String.raw`^\s*(?:[-•]\s*)?(.+?)\s*[（(]\s*好感(?:度)?\s*${valueField}\s*[/／｜|]\s*${secondaryField}\s*${valueField}\s*[）)]\s*$`, "iu"
  );
  const signedNumber = value => Number(value.normalize("NFKC").replace("−","-"));
  function personId(key) {
    if (!people.has(key)) {
      people.set(key,names.length);
      names.push(key);
    }
    return people.get(key);
  }
  const sample = [];
  const secondaryKinds = new Set();
  let playerOnly = true;
  const records = rest.length ? rest.join("\n") : first;
  for (const line of records.split(/\r?\n/u)) {
    const item = line.match(scorePattern);
    if (!item) continue;
    const [,route,affinity,field,secondary,relation] = item;
    const [from,to] = parseRoute(route);
    if (!from || !to || from === to) continue;
    const wall = isWall(field);
    secondaryKinds.add(wall);
    playerOnly &&= !/(?:→|->)/u.test(route);
    sample.push([personId(from),personId(to),signedNumber(affinity),signedNumber(secondary),relation,wall]);
  }
  if (!sample.length) {
    const empty = document.createElement("p");
    empty.className = "ms-no-records";
    empty.textContent = "暂无关系记录";
    root.querySelector(".ms-shell").replaceChildren(empty);
    return;
  }
  const playerId = people.get(player);
  const roster = playerOnly ? [playerId] : names.map((_,i)=>i);
  const secondaryName = wall => wall ? "AT立场" : "信任";
  const secondaryLegend = [...secondaryKinds].sort().map(secondaryName).join(" / ");
  const connections=names.map(()=>new Map());
  for (const [from,to,...record] of sample) {
    const outgoing=connections[from].get(to)??{};
    const incoming=connections[to].get(from)??{};
    outgoing.to=record;
    incoming.from=record;
    connections[from].set(to,outgoing);
    connections[to].set(from,incoming);
  }
  const roundChanges=[];
  if (rest.length) {
    for (const line of first.split(/\r?\n/u)) {
      const item = line.match(changePattern) ?? line.match(legacyChangePattern);
      if (!item) continue;
      const [,route,affinity,field,secondary,note=""] = item;
      const [from,to] = parseRoute(route);
      const fromId=people.get(from),toId=people.get(to);
      const relationNote=note.match(/^(.+?)\s*[（(]([^）)]*)[）)]$/u);
      roundChanges.push({
        from:fromId??from,to:toId??to,
        affinity:signedNumber(affinity),secondary:signedNumber(secondary),wall:isWall(field),
        relation:relationNote?.[1]??(note||connections[fromId]?.get(toId)?.to?.[2]||""),
        reason:relationNote?.[2],
      });
    }
  }
  const directedKey=(from,to)=>from+":"+to;
  const changesByDirection=new Map(roundChanges.map(change=>[directedKey(change.from,change.to),change]));
  const changeCount=roundChanges.filter(hasChange).length;
  function hasChange(change) {
    return Boolean(change&&(change.affinity||change.secondary||
      (change.previousRelation!==undefined&&change.previousRelation!==change.relation)));
  }
  const signed=number=>number<0?"−"+Math.abs(number):"+"+number;
  const label = number => String(number).replace("-","−");
  let center = playerOnly ? null : playerId ?? null, compact = false, width = 960, height = 635, fit = 1, scale = 1, x = 0, y = 0, fitted = true;
  const pointers = new Map();
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  let gesture = null, transition;
  function name(i) {
    const key=names[i]??i;
    return key===player ? getPlayerName() : String(key);
  }
  function svg(tag,attrs,parent=spokes) {
    const el = document.createElementNS("http://www.w3.org/2000/svg",tag);
    for (const [key,value] of Object.entries(attrs)) el.setAttribute(key,value);
    parent.append(el);
    return el;
  }
  function button(i,classes) {
    const el=document.createElement("button");
    el.type="button";el.className="ms-node "+classes;el.dataset.person=i;el.textContent=name(i);
    if(i===playerId && classes){
      const label=document.createElement("span");
      label.className="ms-player-label";
      label.textContent=el.textContent;
      el.title=label.textContent;
      el.replaceChildren(label);
    }
    return el;
  }
  function position(el,x,y) { el.style.left=x+"px";el.style.top=y+"px";nodes.append(el); }
  function polar(n,index,rx,ry,twist=0) {
    const angle=index*2*Math.PI/n-Math.PI/2+twist;
    return [Math.cos(angle)*rx,Math.sin(angle)*ry];
  }
  function scoreRow(record,direction,change) {
    const row=document.createElement("span");row.className="ms-line";
    const arrow=document.createElement("span");arrow.textContent=direction==="out"?"→":"←";
    const alternate=direction==="out"?"中心人物对对方":"对方对中心人物";
    const wall = record[3];
    const secondaryText = label(record[1])+(wall?"%":"");
    row.setAttribute("aria-label",alternate+"，好感 "+record[0]+"，"+secondaryName(wall)+" "+secondaryText);
    row.append(arrow);
    record.slice(0,2).forEach((value,i)=>{
      const span=document.createElement("span");span.className="ms-metric "+(i?"ms-blue":"ms-pink");
      const wallValue = i===1 && wall;
      span.textContent = wallValue ? secondaryText : label(value)+(value===100?" ϟ":"");
      if(i===1)span.title = secondaryName(wall);
      const delta = i ? (change?.wall===wall ? change.secondary : 0) : change?.affinity;
      if(delta){
        const badge=document.createElement("small");
        badge.className="ms-delta";
        const deltaText = signed(delta)+(wallValue?"%":"");
        badge.textContent = deltaText;
        badge.setAttribute("aria-label","本回合 "+deltaText);
        span.append(badge);
      }
      row.append(span);
    });
    return row;
  }
  function card(i,to,from) {
    const el=button(i,"");
    el.className="ms-card";
    const heading=document.createElement("span");
    heading.className="ms-card-head";
    const person=document.createElement("span");
    person.className="ms-person-name";
    person.textContent=name(i);
    const relationName=document.createElement("span");
    const outgoing=to?.[2].trim();
    const incoming=from?.[2].trim();
    const differs=outgoing&&incoming&&outgoing!==incoming;
    const full=differs?"→ "+outgoing+" · ← "+incoming:outgoing||incoming;
    relationName.className="ms-relation-badge";
    relationName.textContent=full;
    const longBadge=Array.from(full).length>5;
    if(longBadge)relationName.classList.add("ms-relation-badge-long");
    heading.append(person,relationName);
    el.replaceChildren(heading);
    const outboundChange=changesByDirection.get(directedKey(center,i));
    const inboundChange=changesByDirection.get(directedKey(i,center));
    if(hasChange(outboundChange)||hasChange(inboundChange))el.classList.add("ms-card-changed");
    if(to)el.append(scoreRow(to,"out",outboundChange));
    if(from)el.append(scoreRow(from,"in",inboundChange));
    position(el,0,0);
    if(longBadge){
      const widthForBadge=Math.ceil(relationName.offsetWidth/.78);
      el.style.width=Math.max(el.offsetWidth,widthForBadge)+"px";
    }
    return el;
  }
  function spoke(px,py,to,from) {
    const cx=width/2,cy=height/2,dx=px-cx,dy=py-cy,len=Math.hypot(dx,dy),nx=-dy/len,ny=dx/len;
    for(const [record,direction] of [[to,1],[from,-1]]) {
      if(!record)continue;
      for(let i=0;i<2;i++){
        const value=record[i];
        const offset=to&&from?direction*(3+i*4):(i===0?-3:3);
        const x1=cx+nx*offset,y1=cy+ny*offset,x2=px+nx*offset,y2=py+ny*offset;
        const color=i?"ms-blue-edge":"ms-pink-edge";
        const classes=color+(value<0?" ms-meter-negative":"");
        const full = value===100 && !(i===1 && record[3]);
        svg("line",{x1,y1,x2,y2,class:classes+(full?" ms-full-value-edge":"")});
        if(full)flow(x2,y2,x1,y1,len,i===0?"pink":"blue",direction);
      }
    }
  }
  function flow(fromX,fromY,toX,toY,len,color,direction) {
    const angle = Math.atan2(toY-fromY,toX-fromX)*180/Math.PI;
    const group = svg("g",{class:"ms-light-track",transform:`translate(${fromX} ${fromY}) rotate(${angle})`});
    const viewport = svg("svg",{x:0,y:-5,width:len,height:10,overflow:"hidden"},group);
    const glowWidth = len*.38;
    const glow = svg("rect",{width:glowWidth,height:5,y:2.5,rx:2.5,fill:`url(#ms-flow-${color})`,class:"ms-flow-light"},viewport);
    glow.style.setProperty("--ms-flow-start",`-${glowWidth}px`);
    glow.style.setProperty("--ms-flow-end",`${len}px`);
    glow.style.animationDelay = `-${((Math.abs(fromX+fromY)%143)*.016)+(color==="blue"?.28:0)+(direction===1?.32:0)}s`;
  }
  function related() {
    const people=Array.from(connections[center],([i,{to,from}])=>({i,to,from,rank:from??to}));
    const openness = record => record[3] ? 100-record[1] : record[1];
    return people.sort((a,b)=>b.rank[0]-a.rank[0]||openness(b.rank)-openness(a.rank)||a.i-b.i);
  }
  function footprint(el) {
    const box=el.getBoundingClientRect();
    const badge=el.querySelector(".ms-relation-badge")?.getBoundingClientRect()??box;
    const pixelScale=box.width/el.offsetWidth;
    const midX=(box.left+box.right)/2,midY=(box.top+box.bottom)/2;
    return {
      left:(Math.min(box.left,badge.left)-midX)/pixelScale-3,
      right:(Math.max(box.right,badge.right)-midX)/pixelScale+3,
      top:(Math.min(box.top,badge.top)-midY)/pixelScale-3,
      bottom:(Math.max(box.bottom,badge.bottom)-midY)/pixelScale+3
    };
  }
  const cardGap=19;
  function separationOnAxis(delta,fixedMin,fixedMax,movingMin,movingMax) {
    if(delta>0)return (fixedMax+cardGap-movingMin)/delta;
    if(delta<0)return (fixedMin-cardGap-movingMax)/delta;
    return fixedMax+cardGap<=movingMin||movingMax+cardGap<=fixedMin?0:Infinity;
  }
  // Once either axis clears, the padded rectangles cannot overlap.
  function separation(x,y,fixed,moving) {
    return Math.min(
      separationOnAxis(x,fixed.left,fixed.right,moving.left,moving.right),
      separationOnAxis(y,fixed.top,fixed.bottom,moving.top,moving.bottom)
    );
  }
  function firstRingPoint(count,index) {
    const halfWidth=width/2,halfHeight=height/2;
    if(count>4){
      const levels=[62,157,371,466];
      return [(index%2===0?79:275)-halfWidth,levels[Math.floor(index/2)]-halfHeight];
    }
    if(count>2){
      const layout=count===4?[[79,60],[275,60],[79,297],[275,297]]:[[177,56],[79,297],[275,297]];
      const [px,py]=layout[index];
      return [px-halfWidth,py-halfHeight];
    }
    return [0,(index===0?58:267)-halfHeight];
  }
  function layoutRings(cards,anchor) {
    const placed=[{x:0,y:0,box:footprint(anchor)}];
    let start=0, ringNumber=0, lastFactor=0;
    while(start<cards.length){
      const capacity=8*(ringNumber+1);
      const ring=cards.slice(start,start+capacity);
      ring.forEach((item,index)=>{
        [item.dx,item.dy]=compact&&cards.length<=8
          ? firstRingPoint(ring.length,index)
          : polar(ring.length,index,compact?250:343,235,ringNumber*.17+(ring.length===2?Math.PI/2:.11));
      });
      let factor=Math.max(1,lastFactor+.32);
      for(const [index,item] of ring.entries()){
        for(const inner of placed){
          const box={
            left:inner.x+inner.box.left,right:inner.x+inner.box.right,
            top:inner.y+inner.box.top,bottom:inner.y+inner.box.bottom
          };
          factor=Math.max(factor,separation(item.dx,item.dy,box,item.box));
        }
        for(const peer of ring.slice(0,index)){
          factor=Math.max(factor,separation(item.dx-peer.dx,item.dy-peer.dy,peer.box,item.box));
        }
      }
      for(const item of ring){
        item.x=item.dx*factor;
        item.y=item.dy*factor;
        item.el.dataset.ring=ringNumber+1;
        placed.push(item);
      }
      lastFactor=factor;
      start+=capacity;
      ringNumber++;
    }
    const halfWidth=Math.max(width/2,...placed.map(({x,box})=>Math.max(x+box.right,-x-box.left)+13));
    const halfHeight=Math.max(height/2,...placed.map(({y,box})=>Math.max(y+box.bottom,-y-box.top)+10));
    width=Math.ceil(halfWidth*2);
    height=Math.ceil(halfHeight*2);
    position(anchor,width/2,height/2);
    for(const item of cards){
      const px=width/2+item.x,py=height/2+item.y;
      item.el.style.left=px+"px";item.el.style.top=py+"px";
      spoke(px,py,item.to,item.from);
    }
  }
  function help(count) {
    detail.replaceChildren();
    const p=document.createElement("p");p.className="ms-muted";
    p.textContent=center===null?"点一个名字查看与 TA 直接相连的人。":
      name(center)+" · "+count+" 位关联角色";
    const status=document.createElement("div");
    status.className="ms-status-pill";
    const entry=document.createElement("button");
    entry.type="button";
    entry.className="ms-change-entry";
    entry.setAttribute("aria-controls","ma-turn-change");
    entry.setAttribute("aria-haspopup","dialog");
    entry.setAttribute("aria-expanded",String(!changeLayer.hidden));
    const dot=document.createElement("span");
    dot.className="ms-change-dot";
    dot.setAttribute("aria-hidden","true");
    const countLabel=document.createElement("b");
    countLabel.textContent=changeCount;
    entry.append(dot,"本回合变动",countLabel);
    entry.addEventListener("click",()=>showChanges(true));
    status.append(p,entry);
    detail.append(status);
    if(center===null)return;
    const legend=document.createElement("div");legend.className="ms-line";
    for(const [text,cls] of [["→ 中心对对方",""],["← 对方对中心",""],["粉 · 好感","ms-pink"],["蓝 · "+secondaryLegend,"ms-blue"]]){
      const span=document.createElement("span");span.className="ms-key "+cls;span.textContent=text;legend.append(span);
    }
    detail.append(legend);
  }
  function render() {
    const prior=scope.activeElement?.dataset?.person;
    spokes.replaceChildren();nodes.replaceChildren();
    compact=map.clientWidth<540;
    const people=center===null?[]:related();
    const count=people.length;
    [width,height]=compact?(count>4?[354,528]:count>2?[354,360]:[354,325]):[960,635];
    clear.disabled=center===null;
    if(center===null){
      const columns=roster.length>12?(compact?3:5):(compact?2:3);
      const rows=Math.ceil(roster.length/columns);
      const horizontal=compact?121:151;
      const vertical=compact?58:72;
      width=Math.max(width,horizontal*columns+14);
      height=Math.max(height,vertical*rows+35);
      roster.forEach((i,index)=>{
        const row=Math.floor(index/columns),column=index%columns;
        const items=Math.min(columns,roster.length-row*columns);
        const px=width/2+(column-(items-1)/2)*horizontal;
        const py=height/2+(row-(rows-1)/2)*vertical;
        const el=button(i,"ms-roster-node");
        if(compact){el.style.width="104px";el.style.fontSize="16px";}
        position(el,px,py);
      });
    } else {
      const anchor=button(center,"ms-anchor");
      position(anchor,0,0);
      const cards=people.map(item=>{
        const el=card(item.i,item.to,item.from);
        return {...item,el,box:footprint(el)};
      });
      layoutRings(cards,anchor);
    }
    world.style.width=width+"px";world.style.height=height+"px";
    edges.setAttribute("width",width);edges.setAttribute("height",height);
    help(count);
    if(prior!==undefined)nodes.querySelector('[data-person="'+prior+'"]')?.focus({preventScroll:true});
    reset();
  }
  function showCenter(next) {
    const returning=next===null;
    const restore=returning&&scope.activeElement===clear;
    const previous=center;
    center=next;
    transition?.cancel();
    render();
    if(restore)nodes.querySelector('[data-person="'+previous+'"]')?.focus({preventScroll:true});
    if(!reducedMotion.matches){
      transition=world.animate([
        {opacity:.35,translate:returning?"0 -6px":"0 7px"},
        {opacity:1,translate:"0 0"}
      ],{duration:180,easing:"ease-out"});
    }
  }
  function select(i) {
    showCenter(center===i?null:i);
  }
  function renderPicker() {
    characterGrid.replaceChildren();
    const query=search.value.trim().toLocaleLowerCase();
    names.forEach((_,i)=>{
      const text=name(i);
      if(!text.toLocaleLowerCase().includes(query))return;
      const el=document.createElement("button");
      el.type="button";el.textContent=text;el.dataset.pick=i;
      if(i===center)el.setAttribute("aria-current","true");
      characterGrid.append(el);
    });
    if(!characterGrid.children.length){
      const empty=document.createElement("p");empty.className="ms-empty";empty.textContent="没有符合的角色";characterGrid.append(empty);
    }
  }
  function showPicker(open,restoreFocus=false) {
    picker.hidden=!open;pickerToggle.setAttribute("aria-expanded",String(open));
    if(open){
      search.value="";renderPicker();
      if(!matchMedia("(pointer: coarse)").matches)search.focus({preventScroll:true});
    } else if(restoreFocus)pickerToggle.focus({preventScroll:true});
  }
  function changeEvent(change) {
    const entry=document.createElement("article");
    entry.className="ms-change-event";
    const header=document.createElement("header");
    const route=document.createElement("strong");
    route.textContent=name(change.from)+" → "+name(change.to);
    const values=document.createElement("div");
    values.className="ms-change-values";
    for(const text of ["好感 "+signed(change.affinity),secondaryName(change.wall)+" "+signed(change.secondary)+(change.wall?"%":"")]){
      const value=document.createElement("span");
      value.textContent=text;
      values.append(value);
    }
    header.append(route,values);
    entry.append(header);
    if(change.relation||change.reason){
      const note=document.createElement("p");
      const type=document.createElement("b");
      type.textContent=change.relation??"";
      note.append(type,change.reason??"");
      entry.append(note);
    }
    return entry;
  }
  function renderChanges() {
    changeScroll.replaceChildren();
    const unchanged=[];
    for(const change of roundChanges){
      if(hasChange(change))changeScroll.append(changeEvent(change));
      else unchanged.push(change);
    }
    if(!changeCount){
      const empty=document.createElement("p");
      empty.className="ms-change-empty";
      empty.textContent="本回合暂无变动";
      changeScroll.append(empty);
    }
    changeScroll.append(...unchanged.map(changeEvent));
    changeLayer.querySelector(".ms-change-count").textContent=roundChanges.length+" 条记录";
  }
  function showChanges(open,restoreFocus=true) {
    if(open)showPicker(false);
    changeLayer.hidden=!open;
    map.inert=open;
    const entry=detail.querySelector(".ms-change-entry");
    entry?.setAttribute("aria-expanded",String(open));
    if(open){
      renderChanges();
      changeScroll.scrollTop=0;
      changeClose.focus({preventScroll:true});
    } else if(restoreFocus)entry?.focus({preventScroll:true});
  }
  changeClose.addEventListener("click",()=>showChanges(false));
  changeLayer.querySelector(".ms-change-scrim").addEventListener("click",()=>showChanges(false));
  changeLayer.addEventListener("keydown",event=>{
    if(event.key==="Escape"){
      event.preventDefault();
      showChanges(false);
    } else if(event.key==="Tab"){
      const last=changeScroll;
      if(event.shiftKey&&scope.activeElement===changeClose){
        event.preventDefault();
        last.focus();
      } else if(!event.shiftKey&&scope.activeElement===last){
        event.preventDefault();
        changeClose.focus();
      }
    }
  });
  function paint() {
    world.style.transform=`translate(${x}px,${y}px) scale(${scale})`;
    const percent=Math.round(scale/fit*100);
    scaleLabel.value=percent+"%";
    slider.max=String(Math.round(maxZoom()/fit*100));
    slider.value=String(percent);
  }
  function reset() {
    const availableWidth=map.clientWidth-64;
    if(availableWidth<=0||map.clientHeight<=0)return;
    fit=Math.min(availableWidth/width,(map.clientHeight-100)/height);
    scale=fit;x=(availableWidth-width*scale)/2+5;y=47+(map.clientHeight-100-height*scale)/2;fitted=true;paint();
  }
  function maxZoom() { return Math.max(fit*5,1.45); }
  function zoom(next,cx,cy) {
    const z=Math.max(fit*.75,Math.min(maxZoom(),next));
    x=cx-(cx-x)*z/scale;y=cy-(cy-y)*z/scale;scale=z;fitted=false;paint();
  }
  function local(e) {
    const rect=map.getBoundingClientRect();return [e.clientX-rect.left,e.clientY-rect.top];
  }
  function geometry() {
    const [p,q]=pointers.values();
    return q?[(p[0]+q[0])/2,(p[1]+q[1])/2,Math.max(4,Math.hypot(p[0]-q[0],p[1]-q[1]))]:[...p,0];
  }
  function pick(target) {
    const button=target.closest?.("[data-person]");
    if(button) select(Number(button.dataset.person));
  }
  map.addEventListener("pointerdown",e=>{
    if(e.button!==0||pointers.size>=2||e.target.closest?.(".ms-zoom,.ms-return,.ms-picker-toggle,.ms-change-entry"))return;
    pointers.set(e.pointerId,local(e));map.setPointerCapture(e.pointerId);
    const point=geometry();gesture={previous:point,origin:point,target:e.target,moved:pointers.size===2};
  });
  map.addEventListener("pointermove",e=>{
    if(!pointers.has(e.pointerId))return;
    pointers.set(e.pointerId,local(e));
    const now=geometry();
    if(!gesture.moved&&Math.hypot(now[0]-gesture.origin[0],now[1]-gesture.origin[1])<5)return;
    gesture.moved=true;
    const [px,py,distance]=gesture.previous;
    x+=now[0]-px;y+=now[1]-py;
    if(distance&&now[2])zoom(scale*now[2]/distance,now[0],now[1]);
    else {fitted=false;paint();}
    map.classList.add("ms-drag");gesture.previous=now;
  });
  function end(e) {
    if(!pointers.delete(e.pointerId))return;
    if(pointers.size){gesture.previous=geometry();gesture.moved=true;return;}
    if(!gesture.moved&&e.type==="pointerup")pick(gesture.target);
    gesture=null;map.classList.remove("ms-drag");
  }
  for(const event of ["pointerup","pointercancel","lostpointercapture"])map.addEventListener(event,end);
  map.addEventListener("click",e=>{if(e.detail===0)pick(e.target);});
  map.addEventListener("wheel",e=>{
    if(e.target.closest?.(".ms-zoom,.ms-return,.ms-picker-toggle,.ms-change-entry"))return;
    e.preventDefault();const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?map.clientHeight:1);
    zoom(scale*Math.exp(-delta*.0015),...local(e));
  },{passive:false});
  map.addEventListener("click",e=>{
    const action=e.target.closest("[data-action]")?.dataset.action;
    if(action==="clear")showCenter(null);
    if(action==="fit")reset();
    if(action==="in"||action==="out")zoom(scale*(action==="in"?1.25:.8),map.clientWidth/2,map.clientHeight/2);
  });

  slider.addEventListener("input",()=>zoom(fit*Number(slider.value)/100,(map.clientWidth-54)/2,map.clientHeight/2));
  fold.addEventListener("toggle",()=>{
    if(!fold.open){showPicker(false);if(!changeLayer.hidden)showChanges(false,false);return;}
    if(fitted)render();
  });
  pickerToggle.addEventListener("click",()=>showPicker(picker.hidden));
  pickerClose.addEventListener("click",()=>showPicker(false,true));
  search.addEventListener("input",renderPicker);
  picker.addEventListener("keydown",e=>{if(e.key==="Escape"){e.preventDefault();showPicker(false,true);}});
  characterGrid.addEventListener("click",e=>{
    const pick=e.target.closest("button[data-pick]");
    if(!pick)return;
    select(Number(pick.dataset.pick));showPicker(false,true);
  });
  map.addEventListener("pointerdown",e=>{if(!picker.hidden&&!e.target.closest(".ms-picker-toggle"))showPicker(false);});
  new ResizeObserver(()=>{
    if(!fold.open||!map.clientWidth)return;
    if(compact!==(map.clientWidth<540))render();
    else if(fitted)reset();
  }).observe(map);
  if(fold.open){render();}
}
