// Presentation adapted from the corresponding MieMie preset component.
// Standalone inside the room's isolated display. No Tavern, parent or script access.
export function reading(scope, block) {
  function add(parent,tag,className,text){
    const element=document.createElement(tag);
    if(className)element.className=className;
    if(text!==undefined)element.textContent=text;
    parent.append(element);
    return element;
  }
  function button(parent,className,text){
    const element=add(parent,"button",className,text);
    element.type="button";
    return element;
  }
  function tabset(nav,entries,id,onShow){
    const buttons=entries.map(({title,pane},index)=>{
      const tab=button(nav,id+"-tab",title);
      tab.id=id+"-tab-"+index;
      tab.setAttribute("role","tab");
      tab.setAttribute("aria-controls",pane.id);
      pane.setAttribute("role","tabpanel");
      pane.setAttribute("aria-labelledby",tab.id);
      if(!pane.hasAttribute("tabindex"))pane.tabIndex=0;
      tab.addEventListener("click",()=>select(index));
      return tab;
    });
    let active=0;
    function select(index,focus=false){
      active=index;
      entries.forEach(({pane},i)=>{
        pane.hidden=i!==index;
        buttons[i].setAttribute("aria-selected",String(i===index));
        buttons[i].tabIndex=i===index?0:-1;
      });
      onShow?.(index);
      if(focus)buttons[index].focus();
    }
    nav.addEventListener("keydown",event=>{
      const last=buttons.length-1;
      let index;
      if(event.key==="Home")index=0;
      else if(event.key==="End")index=last;
      else if(["ArrowRight","ArrowDown"].includes(event.key))index=(active+1)%buttons.length;
      else if(["ArrowLeft","ArrowUp"].includes(event.key))index=(active+last)%buttons.length;
      else return;
      event.preventDefault();
      select(index,true);
    });
    select(0);
    return buttons;
  }
  const lines=text=>text.replace(/\r\n?/g,"\n").split("\n");
  function field(line){
    const input=line.trim();
    const marked=input.match(/^(?:【([^】]+)】|\[([^\]]+)\])\s*[:：]\s*(.*)$/u);
    if(marked)return {key:(marked[1]??marked[2]).trim(),value:marked[3]};
    const plain=input.match(/^([^<>:：。！？「」]{1,80})[:：]\s*(.+)$/u);
    return plain?{key:plain[1].trim(),value:plain[2]}:null;
  }
  const bracketHeading=line=>line.trim().match(/^【([^】]+)】$/u)?.[1];
  const dateHeading=text=>/\d{1,6}\s*年\s*\d{1,2}\s*月|^\d{2,6}[-/]\d{1,2}[-/]\d{1,2}/u.test(text);
  function prose(parent,text){
    if(text.trim())add(parent,"p","mv-prose",text);
  }
  function entryField(parent,parts,indented=false){
    const row=add(parent,"div",indented?"mv-field mv-indented":"mv-field");
    add(row,"b","",parts.key);
    if(parts.value)add(row,"span","",parts.value);
  }
  function collectMemory(text){
    const records=[];
    const hasBody=items=>items.some(item=>typeof item!=="string"||item.trim());
    let headers=[], rows=[], side;
    const flush=()=>{
      if(headers.length||hasBody(rows)){
        const firstSide=rows.find(item=>typeof item!=="string");
        const sharedDate=headers.find(dateHeading)??firstSide?.headers.find(dateHeading);
        if(sharedDate&&!headers.some(dateHeading))headers.unshift(sharedDate);
        const body=rows.map(item=>{
          if(typeof item==="string")return item;
          const context=item.headers.filter(title=>title!==sharedDate).map(title=>"【"+title+"】").join("");
          const copy=item.lines.join("\n").trim();
          return {key:item.key,value:context+(context&&copy?" ":"")+copy};
        });
        records.push({headers,body});
      }
      headers=[];
      rows=[];
      side=null;
    };
    for(const line of lines(text)){
      const label=line.trim().match(/^\[(玩家侧|世界侧|平行线)\][\t ]*[:：]?$/u);
      if(label){
        const key=label[1];
        if(rows.some(item=>typeof item!=="string"&&item.key===key))flush();
        side={key,headers:[],lines:[]};
        rows.push(side);
        continue;
      }
      const heading=bracketHeading(line);
      if(heading){
        if(side&&!side.lines.some(item=>item.trim())){
          side.headers.push(heading);
          continue;
        }
        if(hasBody(rows))flush();
        headers.push(heading);
        continue;
      }
      if(/^\s*\[[^\]]+\]\s*[:：]/u.test(line))side=null;
      (side?.lines??rows).push(line);
    }
    flush();
    return records;
  }
  function drawMemory(parent,text){
    const records=collectMemory(text);
    const timeline=add(parent,"div","mv-chronicle");
    for(const record of records){
      const article=add(timeline,"article","mv-card mv-memory-entry");
      if(record.headers.length){
        const head=add(article,"header","mv-memory-headers");
        for(const title of record.headers)add(head,dateHeading(title)?"time":"h3","",title);
      }
      const reading=add(article,"div","mv-reading");
      for(const line of record.body){
        const parts=typeof line==="string"?field(line):line;
        if(parts)entryField(reading,parts);
        else prose(reading,line);
      }
    }
  }

  function splitTraits(text){
    const normalized=text.replace(/\(\s*[+＋]\s*([^()]*)\)|（\s*[+＋]\s*([^（）]*)）/gu,
      (_,ascii,chinese)=>"+"+(ascii??chinese));
    const closers={"(":")","（":"）","[":"]","【":"】"};
    const stack=[],parts=[];
    let start=0;
    for(let i=0;i<normalized.length;i++){
      const character=normalized[i];
      if(closers[character])stack.push(closers[character]);
      else if(character===stack.at(-1))stack.pop();
      else if((character==="+"||character==="＋")&&!stack.length){
        parts.push(normalized.slice(start,i).trim());
        start=i+1;
      }
    }
    parts.push(normalized.slice(start).trim());
    return stack.length||parts.some(part=>!part)?[text]:parts;
  }
  function drawTraits(parent,text){
    const grid=add(parent,"div","mv-profiles");
    for(const line of lines(text)){
      if(!line.trim())continue;
      const parts=field(line);
      if(!parts||!parts.value){
        add(grid,"p","mv-card mv-prose",line);
        continue;
      }
      const card=add(grid,"article","mv-card mv-person");
      add(card,"h3","",parts.key);
      for(const trait of splitTraits(parts.value))add(card,"span","mv-trait",trait);
    }
  }
  const protocolNames={
    anti_protagonist_halo_protocol:"身份与行为隔离",
    butterfly_effect_protocol:"蝴蝶效应",
    npc_emotion_engine:"NPC 情绪推演"
  };
  const openingTag=line=>line.trim().match(/^<([a-z_][\w.-]*)(?:\s+[^<>]*)?>$/iu)?.[1];
  function closingLine(input,start,tag){
    let depth=0;
    const closing="</"+tag.toLowerCase()+">";
    for(let i=start+1;i<input.length;i++){
      if(openingTag(input[i])?.toLowerCase()===tag.toLowerCase())depth++;
      if(input[i].trim().toLowerCase()!==closing)continue;
      if(depth===0)return i;
      depth--;
    }
    return -1;
  }
  const stripStorySeparator=line=>line.replace(/^\s*\*{3}(?=[\t ]*(?:$|[<\[【]))[\t ]*/u,"");
  const cleanHeading=text=>text.replace(/<!--[\s\S]*?-->/gu,"").trim();
  function storySections(text){
    const source=lines(text), input=source.map(stripStorySeparator);
    const sections=[];
    let current={title:"正文",body:[]},banner="",squareGroup=false;
    const flush=()=>{
      if(current.body.some(line=>line.trim())||current.title!=="正文")sections.push(current);
      current={title:"正文",body:[]};
      squareGroup=false;
    };
    for(let i=0;i<input.length;i++){
      const line=input[i], explicitBoundary=line!==source[i];
      if(explicitBoundary&&!line.trim())squareGroup=false;
      const bannerLine=line.trim().match(/^━+\s*(.+?)\s*━+$/u);
      if(bannerLine&&!banner&&!sections.length&&!current.body.some(item=>item.trim())){
        banner=bannerLine[1];
        continue;
      }
      const tag=openingTag(line);
      const end=tag?closingLine(input,i,tag):-1;
      if(end!==-1){
        flush();
        sections.push({title:protocolNames[tag]??tag,body:input.slice(i+1,end)});
        i=end;
        continue;
      }
      const heading=line.trim().match(/^(?:【([^】]+)】|\[([^\]]+)\])\s*(?:[:：]\s*(.*))?$/u);
      const groupField=squareGroup&&!explicitBoundary&&heading?.[1]!==undefined&&heading[3]!==undefined;
      if(heading&&!groupField){
        flush();
        const name=heading[1]??heading[2];
        current.title=cleanHeading(name)||name;
        squareGroup=heading[2]!==undefined;
        if(heading[3])current.body.push(heading[3]);
      } else current.body.push(line);
    }
    flush();
    return {banner,sections};
  }
  function storyReading(parent,input){
    for(let i=0;i<input.length;i++){
      const line=input[i];
      const tag=openingTag(line);
      const end=tag?closingLine(input,i,tag):-1;
      if(end!==-1){
        const details=add(parent,"details","mv-story-protocol");
        details.open=true;
        add(details,"summary","",protocolNames[tag]??tag);
        storyReading(details,input.slice(i+1,end));
        i=end;
        continue;
      }
      const bullet=line.match(/^([\t \u3000]*)\\?[-•](?:[\t \u3000]+|(?=[【\[]))(.+)$/u);
      const parts=field(bullet?bullet[2]:line);
      if(parts)entryField(parent,{key:cleanHeading(parts.key)||parts.key,value:parts.value},Boolean(bullet?.[1]));
      else prose(parent,line);
    }
  }
  function drawStory(parent,text){
    const {banner,sections}=storySections(text);
    if(!sections.length){prose(parent,text);return;}
    const area=add(parent,"div","mv-story");
    if(banner)add(area,"h2","mv-story-title",banner);
    const index=add(area,"nav","mv-story-index");
    index.setAttribute("role","tablist");
    index.setAttribute("aria-label","推演章节");
    const content=add(area,"div","mv-story-pages");
    const tabs=sections.map(({title,body},i)=>{
      const pane=add(content,"section","mv-story-page");
      pane.id="mv-story-page-"+i;
      add(pane,"h3","",title);
      storyReading(pane,body);
      return {title,pane};
    });
    tabset(index,tabs,"mv-story",i=>{tabs[i].pane.scrollTop=0;});
  }
  function drawTheatre(parent,text){
    const scene=add(parent,"article","mv-scenes");
    const paragraphs=lines(text).filter(line=>line.trim());
    const heading=bracketHeading(paragraphs[0]??"");
    if(heading){add(scene,"h3","",heading);paragraphs.shift();}
    for(const [i,line] of paragraphs.entries()){
      const dialogue=line.match(/^(.*?[:：])\s*([「“].+)$/u);
      if(dialogue){
        const beat=add(scene,"section","mv-scene-line");
        prose(beat,dialogue[1]);
        add(beat,"blockquote","mv-scene-quote",dialogue[2]);
      } else add(scene,"p","mv-prose "+(i===0?"mv-scene-lead":"mv-scene-line"),line);
    }
  }


  const root = scope.getElementById('miemie-output-preview');
  const body = root.querySelector('.mv-surface,.mv-formatted');
  const text = block.body.trim();
  if (!text) return prose(body,'暂无内容');
  switch(root.dataset.tag) {
    case 'memory_log': return drawMemory(body,text);
    case 'acg_think': return drawTraits(body,text);
    case 'story_driver': return drawStory(body,text);
    case 'npc_log': return drawTheatre(body,text);
    default: for(const line of lines(text)) prose(body,line);
  }
}
