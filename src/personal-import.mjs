const regexPlacements={user_input:1,ai_output:2,slash_command:3,world_info:5,reasoning:6};

function nativeRegex(rule) {
  if(typeof rule.find_regex!=='string'||typeof rule.findRegex==='string')return rule;
  return {
    id:rule.id,scriptName:rule.script_name,findRegex:rule.find_regex,replaceString:rule.replace_string??'',
    trimStrings:rule.trim_strings??[],runOnEdit:!!rule.run_on_edit,
    placement:Object.keys(regexPlacements).filter(key=>rule.source?.[key]).map(key=>regexPlacements[key]),
    substituteRegex:0,minDepth:rule.min_depth??null,maxDepth:rule.max_depth??null,
    markdownOnly:!!rule.destination?.display,promptOnly:!!rule.destination?.prompt,
  };
}

// A bundle keeps the attachment scope of its parent. Standalone items remain independent.
export function personalImportPlan(roomId,bundle,map) {
  const item=bundle.root;
  const plan={roomId};
  if(item.kind==='角色卡'){
    const {card,avatar,links}=map;
    const primary=links.primary??null,additional=links.additional??[];
    const names=new Set([primary,...additional].filter(Boolean));
    plan.books=map.books.filter(book=>names.has(book.name));
    plan.links={primary,additional};
    const data={...card.data,extensions:{...card.data.extensions}};
    if(primary)delete data.character_book;
    if(data.extensions.regex_scripts)data.extensions.regex_scripts=data.extensions.regex_scripts.map(nativeRegex);
    plan.card={...card,data};
    plan.avatar=avatar;
  }else if(item.kind==='预设'){
    const {name,data}=map.preset;
    plan.preset={name,data:{...data,extensions:{...data.extensions,
      regex_scripts:(data.extensions?.regex_scripts??[]).map(nativeRegex),
    }}};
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
