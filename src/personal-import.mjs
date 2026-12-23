const regexPlacements={user_input:1,ai_output:2,slash_command:3,world_info:5,reasoning:6};

function nativeRegex(rule) {
  if(!rule||typeof rule!=='object'||typeof rule.find_regex!=='string'||typeof rule.findRegex==='string')return rule;
  // Preserve native and third-party fields outside the helper conversion.
  const {source,destination,script_name,find_regex,replace_string,trim_strings,run_on_edit,min_depth,max_depth,...other}=rule;
  return {
    ...other,id:rule.id,scriptName:rule.script_name,findRegex:rule.find_regex,replaceString:rule.replace_string??'',
    trimStrings:rule.trim_strings??[],runOnEdit:!!rule.run_on_edit,
    placement:Object.keys(regexPlacements).filter(key=>rule.source?.[key]).map(key=>regexPlacements[key]),
    substituteRegex:rule.substituteRegex??0,minDepth:rule.min_depth??null,maxDepth:rule.max_depth??null,
    markdownOnly:!!rule.destination?.display,promptOnly:!!rule.destination?.prompt,
  };
}

export function personalPresetData(data) {
  if(!Array.isArray(data?.extensions?.regex_scripts))return data;
  return {...data,extensions:{...data.extensions,regex_scripts:data.extensions.regex_scripts.map(nativeRegex)}};
}

// A bundle keeps the attachment scope of its parent. Standalone items remain independent.
export function personalImportPlan(roomId,bundle,map=bundle.cardMap) {
  const item=bundle.root;
  const plan={roomId};
  if(item.kind==='角色卡'){
    if(!map?.card||map.roomId!==roomId||!bundle.bound)throw Error('这份角色卡缺少同一版本的头像或绑定资料，未导入。');
    const {card,avatar,links}=map;
    const primary=links.primary??null,additional=links.additional??[];
    const names=new Set([primary,...additional].filter(Boolean));
    plan.books=map.books.filter(book=>names.has(book.name));
    for(const name of names){
      if(!plan.books.some(book=>book.name===name))throw Error('缺少角色绑定的世界书「'+name+'」，未导入这组资源。');
    }
    // Older local inventories may need the map from disk. A same-name
    // replacement must never supply a different card or different bound book.
    if(!bundle.cardMap||map!==bundle.cardMap){
      const offered=bundle.items.filter(row=>row.kind==='主世界书'||row.kind==='附加世界书');
      const same=(a,b)=>a===b||JSON.stringify(a)===JSON.stringify(b);
      const additionalNames=offered.filter(row=>row.kind==='附加世界书').map(row=>row.name);
      if(!same(item.data,card.data)||!same(additional,additionalNames)||
        primary!==(offered.find(row=>row.kind==='主世界书')?.name??null)||
        offered.some(row=>!same(row.data,plan.books.find(book=>book.name===row.name)?.data))||
        (bundle.cardMap&&bundle.cardMap.avatar!==avatar))
        throw Error('角色卡或绑定资料已经更新。请打开最新详情确认后再导入。');
    }
    plan.links={primary,additional};
    const data={...card.data,extensions:{...card.data.extensions}};
    if(primary)delete data.character_book;
    if(Array.isArray(data.extensions.regex_scripts))data.extensions.regex_scripts=data.extensions.regex_scripts.map(nativeRegex);
    plan.card={...card,data};
    plan.avatar=avatar;
  }else if(item.kind==='预设'){
    // The stored preset already includes its own scoped scripts and regexes.
    // Never substitute a newer map when a historical bundle was opened.
    const {name,data}=item;
    if(!data?.settings||!Array.isArray(data.prompts))throw Error('此预设缺少提示词或设置，未导入。');
    plan.preset={name,data:personalPresetData(data)};
  }else if(item.kind.endsWith('世界书')){
    plan.books=[{name:item.name,data:item.data}];
  }else if(item.kind==='正则'){
    plan.globalRegexes=[nativeRegex(item.data)];
  }else if(item.kind==='脚本'){
    plan.globalScripts=[item.data];
  }else{
    throw Error('这种资源暂不能导入个人酒馆');
  }
  return plan;
}
