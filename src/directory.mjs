import {secret,parseInvite} from './transport.mjs';
export function directoryUrl(value){const url=new URL(value);if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))throw Error('房间目录地址需要 HTTPS（本机测试可用 HTTP）');if(url.username||url.password||url.search||url.hash)throw Error('房间目录地址不应含密码、参数或锚点');return url.href.replace(/\/$/,'');}
export class Directory{
 constructor(url){this.url=directoryUrl(url);}
 async request(path,body,ownerToken,method='POST',signal){
  const response=await fetch(this.url+path,{
   method,headers:{'Content-Type':'application/json',...(ownerToken?{Authorization:'Bearer '+ownerToken}:{})},
   credentials:'omit',cache:'no-store',redirect:'error',signal,...(body?{body:JSON.stringify(body)}:{})
  });
  const data=await response.json();
  if(!response.ok){const error=Error(data.error||'房间目录暂时不可用');error.status=response.status;throw error;}
  return data;
 }
 async create(invite,password='',signal){parseInvite(invite);const ownerToken=secret();const data=await this.request('/rooms',{invite,password,ownerToken},undefined,'POST',signal);if(!/^\d{6}$/.test(data.code))throw Error('房间目录返回了无效房间号');return {...data,ownerToken,url:this.url};}
 async resolve(code,password='',signal){if(!/^\d{6}$/.test(code))throw Error('请输入 6 位数字房间号');const data=await this.request(`/rooms/${code}/resolve`,{password},undefined,'POST',signal);parseInvite(data.invite);return data.invite;}
 heartbeat(lease,signal){return this.request(`/rooms/${lease.code}/heartbeat`,{},lease.ownerToken,'POST',signal);}
 remove(lease,signal){return this.request(`/rooms/${lease.code}`,null,lease.ownerToken,'DELETE',signal);}
}
