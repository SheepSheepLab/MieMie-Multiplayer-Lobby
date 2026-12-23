// Signature convention shared with MieMie Preset Manager (SheepSheepLab).
const signature = /^[\t ]*(?:(?:作者[：:]|——)[\t ]*)?SheepSheep[\t ]*$/mu;
const summaryMacro = /\{\{\s*getvar::status_format_f\s*\}\}/i;

export function findFormatSection(preset) {
  const active = preset?.prompts ?? [];
  const signed = [...active, ...(preset?.prompts_unused ?? [])].some(prompt =>
    prompt?.name?.trim() === '📜说明' && signature.test(prompt.content ?? ''));
  if (!signed) return null;
  const format = active.find(prompt => prompt && prompt.enabled !== false &&
    (prompt.id === '72ffe882-e589-4382-933e-fd6c30fc77ec' || /^(?:⚙️?)?格式$/u.test(prompt.name?.trim())) &&
    summaryMacro.test(prompt.content));
  if (!format) return null;
  // Identify the rendered format section even when Tavern merges system messages.
  const [before, after] = format.content.split(summaryMacro);
  const heading = before.trimStart().split(/\r?\n/)[0].trim();
  const end = after.split(/\r?\n/).map(line => line.trim()).find(line =>
    line && !line.startsWith('→') && !line.includes('{{'));
  const arrows = before.match(/^[\t ]*→/gm) ?? [];
  if (!heading || heading.includes('{{') || !arrows.length || !/→[\t ]*$/.test(before)) return null;
  return {heading, end, slot:arrows.length - 1};
}

export function expandStatusPrompts(text, seats, section) {
  const wrap = (seat, body) => `<user${seat}>${body}</user${seat}>`;
  const expanded = text.replace(/<status_format>([\s\S]*?)<\/status_format>/g, (template, contents) => {
    if (/<\/?user\d+>|<status_format>/.test(contents)) return template;
    const blocks = contents.match(/<status>[\s\S]*?<\/status>/g);
    if (blocks?.length !== 1) return template;
    return seats.map(seat => template.replace(blocks[0], () => wrap(seat, blocks[0]))).join('\n');
  });
  if (!section) return expanded;
  const start = expanded.indexOf(section.heading);
  if (start < 0) return expanded;
  const boundary = section.end ? expanded.indexOf(section.end, start + section.heading.length) : expanded.length;
  if (boundary < 0) return expanded;
  const summary = expanded.slice(start, boundary);
  const arrows = [...summary.matchAll(/^[\t ]*→[\t ]*/gm)];
  const arrow = arrows[section.slot];
  if (!arrow) return expanded;
  const slotStart = start + arrow.index;
  const slotEnd = arrows[section.slot + 1] ? start + arrows[section.slot + 1].index : boundary;
  const slot = expanded.slice(slotStart + arrow[0].length, slotEnd);
  const match = /^(\s*)(<status>(?:(?!<\/?status>)[\s\S])*<\/status>)(\s*)$/.exec(slot);
  if (!match) return expanded;
  const rows = seats.map(seat => arrow[0] + match[1] + wrap(seat, match[2]));
  return expanded.slice(0, slotStart) + rows.join('\n') + match[3] + expanded.slice(slotEnd);
}

// Expand only actual template content. A chat message containing an older
// status, a player's bio, and disabled preset entries are not templates.
const pairedStatus=/<status>(?:(?!<\/?status>)[\s\S])*<\/status>/;
const alreadySeated=/<user\d+>\s*<status>/;
export function roomPrompts({seats,section,persona,position,money='',live}){
 const instruction='共享剧情只输出一次。按以下格式为每个参与席位分别输出一次完整状态栏，私有信息只写入对应席位的状态栏。'+money;
 let instructionSlot;
 function expand(text,key=text){
  if(!pairedStatus.test(text))return text;
  let value=expandStatusPrompts(text,seats,section);
  if(!alreadySeated.test(value)){
   value=value.replace(new RegExp(pairedStatus.source,'g'),block=>
    seats.map(seat=>'<user'+seat+'>'+block+'</user'+seat+'>').join('\n'));
  }
  // A preview and the actual build can prepare the same slot independently.
  // Keep its instruction on the real pass without adding it to every template.
  instructionSlot??=key;
  if(instructionSlot===key&&!value.includes(instruction)){
   value=instruction+'\n'+value;
  }
  return value;
 }
 function install(manager){
  if(typeof manager?.preparePrompt!=='function')return;
  const original=manager.preparePrompt,descriptor=Object.getOwnPropertyDescriptor(manager,'preparePrompt');
  // Work on the fresh Prompt returned after native macro substitution, before
  // counting, depth insertion and message merging. Never edit the saved entry.
  const prepare=function(prompt,...args){
   const id=prompt?.identifier;
   if(typeof id!=='string'||/^chatHistory(?:-|$)|^dialogueExamples/.test(id))
    return original.call(this,prompt,...args);
   if(id==='personaDescription'&&position===0&&live()){
    return original.call(this,{...prompt,content:persona},...args);
   }
   const prepared=original.call(this,prompt,...args);
   if(typeof prepared?.content==='string'&&!prompt.extension&&
      !['personaDescription','charDescription','charPersonality','scenario'].includes(id)&&
      pairedStatus.test(prepared.content)&&live()){
    prepared.content=expand(prepared.content,id);
   }
   return prepared;
  };
  manager.preparePrompt=prepare;
  return ()=>{
   if(manager.preparePrompt!==prepare)return;
   if(descriptor)Object.defineProperty(manager,'preparePrompt',descriptor);
   else delete manager.preparePrompt;
  };
 }
 function required(messages){
  const active=text=>typeof text==='string'&&text.includes(instruction)&&pairedStatus.test(text);
  return instructionSlot!==undefined&&messages.some(m=>Array.isArray(m?.content)?
   m.content.some(part=>active(part?.text)):active(m?.content));
 }
 return {expand,install,required};
}
