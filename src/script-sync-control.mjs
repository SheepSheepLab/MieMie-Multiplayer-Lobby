// A batching hint only. A single row can span multiple peer transport frames.
const snapshotBatchTarget=70000;

export function sendSyncSnapshot(send,{type,roomId,sequence},field,rows) {
  let part=0, batch=[];
  const envelope=(done,entries)=>({type,roomId,sequence,part,done,[field]:entries});
  let size=JSON.stringify(envelope(false,[])).length;
  for(const row of rows){
    const length=JSON.stringify(row).length;
    if(batch.length&&size+length+1>snapshotBatchTarget){
      if(!send(envelope(false,batch)))return false;
      part++;
      batch=[];
      size=JSON.stringify(envelope(false,[])).length;
    }
    size+=length+(batch.length?1:0);
    batch.push(row);
  }
  return send(envelope(true,batch));
}

export function receiveSyncSnapshot(snapshots,conn,message,field,validRow) {
  const {type,sequence,part,done,[field]:batch}=message;
  if(!Number.isSafeInteger(sequence)||sequence<1||!Number.isSafeInteger(part)||part<0
     ||typeof done!=='boolean'||!Array.isArray(batch)||!batch.every(validRow))return;
  let progress=snapshots.get(conn);
  if(!progress)snapshots.set(conn,progress=new Map());
  let snapshot=progress.get(type);
  if(part===0&&(!snapshot||snapshot.sequence<sequence)){
    snapshot={sequence,next:0,rows:[]};
    progress.set(type,snapshot);
  }
  if(snapshot?.sequence!==sequence||snapshot.next!==part||!snapshot.rows)return;
  snapshot.next++;
  for(const row of batch)snapshot.rows.push(row);
  if(!done)return;
  const rows=snapshot.rows;
  snapshot.rows=null;
  return rows;
}
