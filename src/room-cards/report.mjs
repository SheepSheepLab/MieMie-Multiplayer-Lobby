// Presentation adapted from the corresponding MieMie preset component.
// Standalone inside the room's isolated display. No Tavern, parent or script access.
export function report(scope, block) {
  function readMiemieBullet(line) {
    return /^[\t \u3000]*(?:\\?[-*–—][\t \u3000]+|[•·●][\t \u3000]*)(\S.*)$/u.exec(line)?.[1].trimEnd();
  }

  function appendMiemieBullet(parent, text) {
    const document = parent.ownerDocument;
    let list = parent.lastElementChild;
    if (!list?.classList.contains('mafx-bullets')) {
      list = document.createElement('span');
      list.className = 'mafx-bullets';
      list.setAttribute('role', 'list');
      parent.append(list);
    }
    const item = document.createElement('span');
    item.className = 'mafx-bullet';
    item.setAttribute('role', 'listitem');
    const copy = document.createElement('span');
    copy.className = 'mafx-bullet-copy';
    if (text !== undefined) copy.textContent = text;
    item.append(copy);
    list.append(item);
    return copy;
  }

  const root=scope.getElementById("miemie-wlog-dossier");
  if(!root)return;
  const source=block.full;
  const wrapper=source.match(/<wlog\b([^>]*)>([\s\S]*?)<\/wlog\s*>/iu);
  const time=wrapper?.[1].match(/\btime\s*=\s*["']([^"']*)["']/iu)?.[1]??"";
  const text=wrapper?.[2]??source;
  const titlePattern=/(?:^[\t ]*|\*{3}[\t ]*)【([^】\r\n]+)】/gmu;
  const matches=[...text.matchAll(titlePattern)];
  const sections=[];
  const stripDividers=value=>value.replace(/(?:^|\r?\n)[\t ]*\*{3}[\t ]*(?=\r?\n|$)/gu,"").trim();
  const preface=stripDividers(text.slice(0,matches[0]?.index??text.length));
  if(preface)sections.push({title:matches.length?"正文":"世界运行报告",body:preface});
  matches.forEach((match,i)=>{
    sections.push({title:match[1].trim(),body:stripDividers(text.slice(match.index+match[0].length,matches[i+1]?.index))});
  });
  if(!sections.length)sections.push({title:"世界运行报告",body:""});
  const index=root.querySelector(".wl-index"), page=root.querySelector(".wl-page");
  const heading=page.querySelector("h2"), body=page.querySelector(".wl-body");
  const stamp = root.querySelector(".wl-time");
  const clock = stamp.querySelector(".wl-time-icon");
  const timestamp = time.trim();
  const leadingIcon = timestamp.match(/^([\p{Extended_Pictographic}][\uFE0E\uFE0F]?)\s*/u);
  stamp.hidden = !timestamp;
  stamp.title = timestamp;
  clock.hidden = !leadingIcon;
  clock.textContent = leadingIcon?.[1] ?? "";
  stamp.querySelector(".wl-time-text").textContent = leadingIcon ? timestamp.slice(leadingIcon[0].length) : timestamp;
  const add=(parent,tag,value,className)=>{
    const node=document.createElement(tag);
    if(className)node.className=className;
    if(value!==undefined)node.textContent=value;
    parent.append(node);
    return node;
  };
  function record(line,bullet){
    const parts=line.split("｜").map(part=>part.trim());
    if(parts.length<2||parts.some(part=>!part))return false;
    const tagged=parts.findIndex(part=>/^\[[^\]]+\]\s*\S/u.test(part));
    const fieldPattern=/^([^:：\n]{1,18})\s*[:：]\s*(.+)$/u;
    if(bullet && tagged===-1 && !(parts.length>2 && parts.slice(1).every(part=>fieldPattern.test(part))))return false;
    const card=add(body,"article",undefined,"wl-record");
    let title=parts[0];
    if(tagged!==-1){
      const [,kind,name]=parts[tagged].match(/^\[([^\]]+)\]\s*(.+)$/u);
      add(card,"span",kind,"wl-kind");
      title=name;
    }
    add(card,"h3",title);
    const rest=parts.filter((_,i)=>i!==(tagged===-1?0:tagged));
    const fields=[],meta=[];
    for(const part of rest){
      const field=part.match(fieldPattern);
      if(field)fields.push([field[1].trim(),field[2]]);
      else meta.push(part);
    }
    if(meta.length){
      const row=add(card,"div",undefined,"wl-meta");
      for(const label of meta)add(row,"span",label);
    }
    if(fields.length){
      const list=add(card,"dl",undefined,"wl-fields");
      for(const [key,value] of fields){
        const item=add(list,"div",undefined,value.length>44?"wl-field wl-long":"wl-field");
        add(item,"dt",key);
        add(item,"dd",value);
      }
    }
    return true;
  }
  function render(text,title){
    body.replaceChildren();
    if(!text){
      add(body,"p","暂无记录","wl-empty");
      return;
    }
    if(title==="死亡角色"){
      const names=text.split(/[、｜|\r\n]+/u)
        .map(name=>name.trim().replace(/^[-•]\s+/u,""))
        .filter(Boolean);
      if(names.length===1 && /^(?:无|（无）|\(无\))$/u.test(names[0])){
        add(body,"p",names[0],"wl-empty");
      } else if(names.length){
        const list=add(body,"ul",undefined,"wl-death-list");
        list.setAttribute("role","list");
        for(const name of names)add(list,"li",name,"wl-death-person");
      }
      return;
    }
    let paragraph=[];
    const flush=()=>{
      if(paragraph.length){add(body,"p",paragraph.join("\n"),"wl-prose");paragraph=[];}
    };
    for(const line of text.split(/\r\n?|\n/u)){
      const bullet=readMiemieBullet(line);
      const value=(bullet??line).trim();
      if(value.includes("｜")){
        flush();
        if(record(value,bullet!==undefined))continue;
      }
      if(bullet!==undefined){
        flush();
        appendMiemieBullet(body,bullet);
      } else if(value)paragraph.push(line);
      else flush();
    }
    flush();
  }
  const buttons=sections.map(({title},i)=>{
    const button=add(index,"button",title,"wl-tab");
    button.type="button";
    button.id="wl-dossier-tab-"+i;
    button.setAttribute("role","tab");
    button.setAttribute("aria-controls",page.id);
    button.addEventListener("click",()=>select(i));
    return button;
  });
  let active=0;
  function select(next,focus=false){
    active=next;
    buttons.forEach((button,i)=>{
      button.tabIndex=i===active?0:-1;
      button.setAttribute("aria-selected",String(i===active));
    });
    const section=sections[active], tab=buttons[active];
    page.setAttribute("aria-labelledby",tab.id);
    heading.textContent=section.title;
    render(section.body,section.title);
    body.scrollTop=0;
    if(focus)tab.focus();
  }
  index.addEventListener("keydown",event=>{
    const forward=event.key==="ArrowRight"||event.key==="ArrowDown";
    const backward=event.key==="ArrowLeft"||event.key==="ArrowUp";
    const last=buttons.length-1;
    let next=active;
    if(event.key==="Home")next=0;
    else if(event.key==="End")next=last;
    else if(forward||backward)next=(active+(forward?1:last))%buttons.length;
    else return;
    event.preventDefault();
    select(next,true);
  });
  const initial=Number(root.dataset.previewSection??0);
  select(buttons[initial]?initial:0);
}
