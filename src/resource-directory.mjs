// Format 3 has a single canonical ordering and page layout. A delta is just a
// way to reproduce those same pages, not a second resource or storage format.
export async function writeDirectory(rows,block,previous){
  let pages=[],page=[],size=0;
  async function flush(){
    pages.push(await block('{"rows":['+page.join(',')+']}'));
    page=[];size=0;
  }
  for(let i=0;i<rows.length;i++){
    const entry=rows[i];
    const row=JSON.stringify(entry);
    if(page.length&&size+row.length>64*1024)await flush();
    // A verified leaf can move as a whole. Its next row determines whether
    // the old boundary is still valid. Repack only where that might change.
    const leaf=!page.length&&previous?.leaves.get(entry);
    if(leaf&&rows[i+leaf.count]===previous.rows[leaf.end]){
      const prior=previous.values.get(leaf.ref.hash).rows;
      if(prior.every((item,j)=>item===rows[i+j])){
        pages.push(leaf.ref);
        i+=leaf.count-1;
        continue;
      }
    }
    page.push(row);size+=row.length;
  }
  if(page.length)await flush();
  while(pages.length>1){
    const parents=[];
    for(let i=0;i<pages.length;i+=128)
      parents.push(await block(JSON.stringify({pages:pages.slice(i,i+128)})));
    pages=parents;
  }
  return pages[0];
}

const sameRefs=(a,b)=>a.length===b.length&&a.every((ref,i)=>ref.hash===b[i].hash&&ref.bytes===b[i].bytes);
const samePath=(a,b)=>a.length===b.length&&a.every((k,i)=>k===b[i]);
const encoder=new TextEncoder();

// Index only directory metadata. In particular never inspect prompt names,
// extension IDs, or the resources referenced by a row.
function indexRows(rows){
  const stack=[];
  for(const row of rows){
    const path=row[0],node={row,children:new Map()};
    if(path.length)stack[path.length-1].children.set(path.at(-1),node);
    stack[path.length]=node;
  }
  return stack[0];
}
function equalTree(a,b){
  if(!a||!b||a.row[1]!==b.row[1]||!sameRefs(a.row[2],b.row[2])||a.children.size!==b.children.size)return false;
  for(const [key,child] of a.children)if(!equalTree(child,b.children.get(key)))return false;
  return true;
}
function dense(node){
  if(node.row[1]!=='array'||node.row[2].length)return false;
  for(let i=0;i<node.children.size;i++)if(!node.children.has(String(i)))return false;
  return true;
}

// Stop as soon as an ordinary page transfer is cheaper. Large changes always
// have the paged path available, with the same caching and resume semantics.
export function directoryDelta(before,after,budget){
  const ops=[];
  let remaining=budget-2;
  function add(op){
    const s=JSON.stringify(op);
    remaining-=s.length+1;
    if(remaining<=0)return false;
    ops.push(s);return true;
  }
  function visit(a,b){
    const [path,kind,refs]=b.row;
    if(!a||kind!==a.row[1]||!sameRefs(a.row[2],refs)){
      if(!add(b.row))return false;
    }
    if(a&&dense(a)&&dense(b)){
      // Insertions, removals and dragging one item renumber later rows,
      // including nested fields. Recognize moves by the full unchanged
      // subtrees, so duplicate names and absent IDs are harmless.
      const n=a.children.size,m=b.children.size,limit=Math.min(n,m);
      const left=i=>a.children.get(String(i)),right=i=>b.children.get(String(i));
      let first=0,tail=0;
      while(first<limit&&equalTree(left(first),right(first)))first++;
      if(first===n&&n===m)return true;
      while(first+tail<limit&&equalTree(left(n-tail-1),right(m-tail-1)))tail++;
      if(n===m){
        const last=n-tail-1;
        if(last>first){
          let forward=equalTree(left(first),right(last)),backward=equalTree(left(last),right(first));
          for(let i=first;i<last&&(forward||backward);i++){
            forward=forward&&equalTree(left(i+1),right(i));
            backward=backward&&equalTree(left(i),right(i+1));
          }
          if(forward||backward)return add([path,'move',forward?first:last,forward?last:first]);
        }
        for(let i=first;i<=last;i++)if(!visit(left(i),right(i)))return false;
        return true;
      }
      if(!add([path,first,n-tail-first,m-tail-first]))return false;
      for(let i=first;i<m-tail;i++)if(!visit(null,right(i)))return false;
      return true;
    }
    if(a)for(const [key,child] of a.children)if(!b.children.has(key)&&!add([child.row[0]]))return false;
    for(const [key,child] of b.children)if(!visit(a?.children.get(key),child))return false;
    return true;
  }
  // A single edited row needs no tree allocation or repeated path. More
  // changes may describe just one move, even in a list of identical shapes.
  let changed=-1;
  if(before.length===after.length&&before.every(([p,t,refs],i)=>{
    if(t!==after[i][1]||!samePath(p,after[i][0]))return false;
    if(sameRefs(refs,after[i][2]))return true;
    if(changed!==-1)return false;
    changed=i;return true;
  })){
    if(changed===-1||!add([changed,after[changed][2]]))return null;
  }else if(!visit(indexRows(before),indexRows(after)))return null;
  const text='['+ops.join(',')+']';
  return encoder.encode(text).length<budget?text:null;
}

function requireValid(condition){
  if(!condition)throw Error('资源清单变更无效');
}
export function applyDirectoryDelta(rows,text,checkRow){
  const ops=JSON.parse(text);
  requireValid(Array.isArray(ops)&&ops.length);
  if(ops[0]?.length===2){
    const result=rows.slice();
    let last=-1;
    for(const op of ops){
      requireValid(Array.isArray(op)&&op.length===2);
      const [i,refs]=op;
      requireValid(Number.isSafeInteger(i)&&i>last&&i<rows.length);
      const [path,kind]=rows[i];
      checkRow(path,kind,refs);
      result[i]=[path,kind,refs];last=i;
    }
    return result;
  }
  // Private scratch tree. Never mutate an installed map or an earlier row.
  const root=indexRows(rows);
  for(const op of ops){
    requireValid(Array.isArray(op));
    const [path,kind,refs]=op;
    requireValid(Array.isArray(path));
    let node=root;
    for(let i=0;i<path.length-1;i++)node=node.children.get(path[i]);
    const key=path.at(-1);
    if(op.length===1){
      requireValid(path.length&&node.children.delete(key));
    }else if(op.length===3){
      checkRow(path,kind,refs);
      const child=path.length?node.children.get(key):root;
      if(child)child.row=op;
      else node.children.set(key,{row:op,children:new Map()});
    }else{
      requireValid(op.length===4);
      const array=path.length?node.children.get(key):root;
      requireValid(array&&dense(array));
      if(kind==='move'){
        const [,,from,to]=op,items=array.children;
        requireValid([from,to].every(i=>Number.isSafeInteger(i)&&i>=0&&i<items.size));
        const moved=items.get(String(from)),step=from<to?1:-1;
        for(let i=from;i!==to;i+=step)items.set(String(i),items.get(String(i+step)));
        items.set(String(to),moved);
        continue;
      }
      const [,start,drop,insert]=op,old=array.children;
      requireValid([start,drop,insert].every(n=>Number.isSafeInteger(n)&&n>=0)&&start+drop<=old.size&&insert<=ops.length);
      array.children=new Map();
      for(let i=0;i<old.size;i++){
        if(i>=start&&i<start+drop)continue;
        array.children.set(String(i<start?i:i-drop+insert),old.get(String(i)));
      }
    }
  }
  const result=[];
  function flatten(node,path){
    const [oldPath,kind,refs]=node.row;
    result.push(samePath(path,oldPath)?node.row:[path,kind,refs]);
    for(const k of [...node.children.keys()].sort())flatten(node.children.get(k),path.concat(k));
  }
  flatten(root,[]);
  return result;
}
