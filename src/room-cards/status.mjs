// Presentation adapted from the corresponding MieMie preset component.
// Standalone inside the room's isolated display. No Tavern, parent or script access.
export function status(scope, block) {
  const root=scope.getElementById("miemie-status-adaptive");
  if(!root)return;
  const source=block.body;
  const report=source.match(/<status\b[^>]*>([\s\S]*?)<\/status\s*>/iu)?.[1]??source;
  const rows=root.querySelector(".ps-rows"), groups=root.querySelector(".ps-groups");
  const add=(parent,tag,className,text)=>{
    const node=document.createElement(tag);
    if(className)node.className=className;
    if(text!==undefined)node.textContent=text;
    parent.append(node);
    return node;
  };
  function field(line){
    const branch=line.match(/^\s*[┣┗├└┌┬─│]+[\t ]*/u);
    const clean=branch?line.slice(branch[0].length):line;
    const pair=clean.match(/^\s*([^:：，。！？]{1,36})[:：][\t ]*(.*)$/u);
    if(!pair)return {raw:line,branch:!!branch};
    return {label:pair[1].trim(),value:pair[2].trim(),branch:!!branch};
  }
  function label(parent,value){
    const emoji=value.match(/^([\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F\u200D]+)\s*(.+)$/u);
    if(emoji){
      const glyph=add(parent,"span","ps-symbol",emoji[1]);
      glyph.setAttribute("aria-hidden","true");
      add(parent,"span","",emoji[2]);
    } else parent.textContent=value;
  }
  function split(value,separators){
    const bracketed=value.startsWith("【")&&value.indexOf("】")===value.length-1;
    const content=bracketed?value.slice(1,-1):value;
    const closers={"(":")","（":"）","[":"]","【":"】"};
    const stack=[], parts=[];
    let start=0;
    for(let i=0;i<content.length;i++){
      const char=content[i];
      if(closers[char])stack.push(closers[char]);
      else if(char===stack.at(-1))stack.pop();
      else if(separators.includes(char)&&!stack.length){
        parts.push(content.slice(start,i).trim());
        start=i+1;
      }
    }
    parts.push(content.slice(start).trim());
    return stack.length||parts.some(part=>!part)?[value]:parts;
  }
  function meterToken(token,single){
    const colon=token.match(/^([^:：]{1,20})[:：]\s*(.+)$/u);
    const bracket=token.match(/^【([^】]{1,20})】\s*(.+)$/u);
    const attached=token.match(/^([\p{L}][\p{L}\p{M} ()（）·_-]{0,15}?)\s*(\d+(?:\.\d+)?\s*[%％])$/u);
    const named=colon??bracket??attached;
    const raw=named?named[2]:token;
    const share=raw.match(/^(\d+(?:\.\d+)?)\s*[%％]$/u);
    const ratio=named||single?raw.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/u):null;
    const percent=share?Number(share[1]):ratio&&Number(ratio[2])>0?Number(ratio[1])/Number(ratio[2])*100:NaN;
    return Number.isFinite(percent)&&percent>=0&&percent<=100?{label:named?.[1].trim(),raw,percent}:null;
  }
  function metric(parent,item,fallback){
    const block=add(parent,"div","ps-meter");
    const top=add(block,"div","ps-meter-copy");
    if(item.label)add(top,"span","",item.label);
    add(top,"b","",item.raw);
    const track=add(block,"div","ps-meter-track");
    track.setAttribute("role","meter");
    track.setAttribute("aria-label",item.label??fallback);
    track.setAttribute("aria-valuemin","0");
    track.setAttribute("aria-valuemax","100");
    track.setAttribute("aria-valuenow",String(item.percent));
    track.setAttribute("aria-valuetext",item.raw);
    add(track,"span","ps-meter-fill").style.width=item.percent+"%";
  }
  function showParts(parent,parts){
    if(parts.length===1){parent.textContent=parts[0];return;}
    const group=add(parent,"div","ps-parts");
    for(const part of parts)add(group,"span","ps-part",part);
  }
  function skillTokens({label,value}){
    const tokens=[...value.matchAll(/【([^【】\r\n]+)】/gu)];
    if(!tokens.length)return [];
    const separator=/^[\s、，,｜|+＋]*$/u;
    const skillField=/(?:技能|战技|忍术|体术|幻术|法术|魔法|招式|能力|技艺|绝技|功法|武学|特技|术式|武技|专长|熟练度)/u.test(label);
    const proficiency=/^(?:初学|初窥门径|入门|初级|中级|高级|熟练|精通|娴熟|纯熟|小成|大成|圆满|宗师|大师|专家|未习得|[\d一二三四五六七八九十]+[级階阶段]|Lv\.?\s*\d+)$/iu;
    let end=0;
    const skills=[];
    for(const token of tokens){
      if(!separator.test(value.slice(end,token.index)))return [];
      const fields=token[1].trim().match(/^(.+?)\s*(?:（([^（）()]+)）|\(([^（）()]+)\))$/u);
      const name=fields?.[1].trim();
      const rank=(fields?.[2]??fields?.[3])?.trim();
      if(!name || !rank || (!skillField && !proficiency.test(rank)))return [];
      skills.push({name,rank});
      end=token.index+token[0].length;
    }
    return separator.test(value.slice(end))?skills:[];
  }
  function showSkills(parent,skills){
    const list=add(parent,"ul","ps-skills");
    list.setAttribute("role","list");
    for(const {name,rank} of skills){
      const token=add(list,"li","ps-skill");
      add(token,"span","ps-skill-name",name);
      add(token,"span","ps-skill-rank",rank);
    }
  }
  function renderRow(parent,entry){
    if(!entry.label){add(parent,"p","ps-text",entry.raw);return;}
    const row=add(parent,"dl","ps-row");
    label(add(row,"dt","ps-label"),entry.label);
    const value=add(row,"dd","ps-value");
    value.style.margin="0";
    const skills=skillTokens(entry);
    if(skills.length){showSkills(value,skills);return;}
    const parts=split(entry.value,entry.label.endsWith("行囊")?"｜、":"｜");
    const meters=parts.map(part=>meterToken(part,parts.length===1));
    if(!meters.some(Boolean)){showParts(value,parts);return;}
    row.classList.add("ps-meter-row");
    const bar=add(value,"div","ps-meter-grid");
    const visibleMeters=meters.filter(Boolean);
    visibleMeters.forEach((item,index)=>{
      const fallback=visibleMeters.length===1?entry.label:entry.label+" · 数值 "+(index+1);
      metric(bar,item,fallback);
    });
    const remainder=parts.filter((_,i)=>!meters[i]);
    if(remainder.length)showParts(add(value,"div","ps-after-meters"),remainder);
  }
  const entries=report.replace(/<!--[\s\S]*?-->/gu,"").trim().split(/\r?\n/u).filter(line=>line.trim()).map(field);
  const startsGroup=(entry,i)=>Boolean(entry.label&&!entry.branch&&entries[i+1]?.branch);
  const firstGroup=entries.findIndex(startsGroup);
  const groupsAreLast=firstGroup>=0&&entries.slice(firstGroup).every((entry,i)=>
    entry.branch||startsGroup(entry,firstGroup+i));
  for(let i=0;i<entries.length;i++){
    const entry=entries[i];
    if(startsGroup(entry,i)){
      const box=add(groupsAreLast?groups:rows,"section","ps-group");
      label(add(box,"h2","ps-group-title"),entry.label);
      if(entry.value)add(box,"p","ps-text",entry.value);
      while(entries[i+1]?.branch)renderRow(box,entries[++i]);
    } else renderRow(rows,entry);
  }
  groups.hidden=!groups.childElementCount;
  if(!rows.childElementCount&&groups.childElementCount)rows.hidden=true;
  if(!entries.length)add(rows,"p","ps-text","暂无状态记录");
}
