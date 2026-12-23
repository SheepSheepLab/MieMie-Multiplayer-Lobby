// A resource keeps its source scope even if another scope uses the same name.
export function resourceGroups(map){
  if(!map)return [];
  const groups=[];
  function group(title,items){groups.push({title,items});}
  const card=map.card.data, preset=map.preset?.data, books=new Map(map.books.map(b=>[b.name,b.data]));
  const book=(kind,name)=>({kind,name,data:books.get(name)});
  const regex=rules=>(rules??[]).map(r=>({kind:'正则',name:r.scriptName??r.script_name,data:r,active:r.disabled!==true&&r.enabled!==false}));
  function scripts(tree,enabled=true){
    return (tree??[]).flatMap(s=>{
      const active=enabled&&s.enabled!==false;
      return s.scripts?scripts(s.scripts,active):[{kind:'脚本',name:s.name,data:s,active}];
    });
  }
  group('角色卡',[{kind:'角色卡',name:card.name,data:card},
    ...(map.links.primary?[book('主世界书',map.links.primary)]:[]),
    ...map.links.additional.map(n=>book('附加世界书',n)),...regex(card.extensions?.regex_scripts),
    ...scripts(card.extensions?.tavern_helper?.scripts??card.extensions?.TavernHelper_scripts)]);
  group('对话绑定',[...(map.links.chat?[book('聊天世界书',map.links.chat)]:[]),
    ...(map.links.global??[]).map(n=>book('全局世界书',n))]);
  group('预设',preset?[{kind:'预设',name:map.preset.name,data:preset},...regex(preset.extensions?.regex_scripts),...scripts(preset.extensions?.tavern_helper?.scripts)]:[]);
  group('全局正则',regex(map.globalRegexes));
  group('全局脚本',scripts(map.globalScripts));
  return groups;
}

export function roomInventory(map,previous=[]){
  return resourceGroups(map).map(({title,items})=>{
    const key=i=>JSON.stringify([i.kind,i.data?.id??i.name]);
    const current=new Set(items.map(key));
    const old=previous.find(g=>g.title===title)?.items??[];
    const group={title,items:[...items,...old.filter(i=>!current.has(key(i))).map(i=>({...i,active:false,retained:true}))]};
    if(title==='角色卡'){
      // Only keep the envelope missing from the displayed rows. The room's
      // content-addressed store reuses avatar blocks already in the map.
      const {data,...envelope}=map.card;
      group.cardSource={roomId:map.roomId,avatar:map.avatar,envelope,
        primary:map.links.primary??null,additional:map.links.additional??[]};
    }
    return group;
  });
}


// The parent and its current bindings always open the same resource bundle.
export function bundleForResource(group,item) {
  if(!item)return null;
  const parent=['角色卡','预设'].includes(group.title)&&group.items.find(row=>row.kind===group.title&&row.data!=null);
  if(!parent||item.retained||(item.active===false&&item.retained===undefined)){
    return {root:item,items:[item],bound:false};
  }
  const items=group.items.filter(row=>!row.retained&&row.data!=null&&row.active!==false);
  const bundle={root:parent,items,bound:true};
  if(group.title==='角色卡'&&group.cardSource){
    const {roomId,avatar,envelope,primary,additional}=group.cardSource;
    bundle.cardMap={roomId,avatar,card:{...envelope,data:parent.data},links:{primary,additional},
      books:items.filter(row=>row.kind==='主世界书'||row.kind==='附加世界书').map(({name,data})=>({name,data}))};
  }
  return bundle;
}
