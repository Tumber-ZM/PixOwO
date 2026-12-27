import { runBrowserTest } from "./browser-test.mjs";

await runBrowserTest("library-session", `
import { initLibrarySession, call, localMediaSrc, switchSession } from "./src/lib/ipc";
import { switchLibrary, freezeForUpgrade } from "./src/lib/onlineDownload";
import { bindDownloadLibrary, useUi } from "./src/stores/ui";
const send = data => fetch("/result",{method:"POST",body:JSON.stringify(data)});
const check=(ok,why)=>{if(!ok)throw Error(why)};
async function blocked(job){
  try {await job();} catch {return;}
  throw Error("操作未被拒绝");
}
const first={id:"A",activation:null};
let switches=0,complete,finishRead;
window.__TAURI_INTERNALS__={
 convertFileSrc:(file,scheme)=>"http://"+scheme+".localhost/"+encodeURIComponent(file),
 invoke:async(cmd,args,options)=>{
   if(cmd==="library_session")return {token:"first",selection:first};
   check(options.headers["x-pixowo-session"]==="first","缺少会话标识");
   if(cmd==="get_stats")return new Promise(resolve=>finishRead=resolve);
   if(cmd==="pending")return new Promise(resolve=>complete=resolve);
   if(cmd==="library_switch"){
     check(args.target==="B"&&args.expected.id==="A"&&args.token==="first","切换参数错误");
     switches++;
     if(!args.stopSharing)throw {code:"SHARING_ACTIVE",message:"请停止共享"};
     return;
   }
   throw Error(cmd);
 }
};
(async()=>{
 const current=await initLibrarySession();
 check(current.id==="A","初始图库错误");
 check(localMediaSrc("D:/A/图.png").endsWith("?session=first"),"未绑定资源地址");
 bindDownloadLibrary("A");
 const row={illust_id:7,status:"done",title:"A"};
 for (const status of ["waiting","paused","running","encoding","importing"]){
   useUi.setState({onlineDownloads:[{...row,status}]});
   await blocked(()=>switchLibrary(first,"B"));
 }
 useUi.setState({onlineDownloads:[row]});
 const read=call("get_stats");
 const pending=call("pending");
 await blocked(()=>switchLibrary(first,"B"));
 check(switches===0,"队列或在途请求未阻止切换");
 complete(1); await pending;
 const timedOut=switchLibrary(first,"B");
 await blocked(()=>call("pending"));
 await blocked(()=>switchSession(first,"B",true));
 const timeoutError=await timedOut.then(()=>null,e=>e);
 check(timeoutError?.message.includes("仍在读取"),"未区分短暂读取和其他任务");
 check(switches===0,"读取超时后不应自动切换");
 finishRead(1); await read;
 check(switches===0,"迟到的读取重新触发了切换");
 const probe=call("pending");
 complete(1); await probe;
 await blocked(()=>switchLibrary(first,"B"));
 check(switches===1,"共享检查未执行");
 freezeForUpgrade()();
 useUi.setState({mode:"online"});
 bindDownloadLibrary("B");
 check(useUi.getState().onlineDownloads.length===0 && useUi.getState().mode==="local","下载记录串库");
 useUi.setState({onlineDownloads:[{...row,title:"B"}]});
 bindDownloadLibrary("A");
 check(useUi.getState().onlineDownloads[0].title==="A","原库记录丢失");
 bindDownloadLibrary("B");
 check(useUi.getState().onlineDownloads[0].title==="B","第二图库记录丢失");
 await switchSession(first,"B",true);
 await blocked(()=>call("pending"));
 check(switches===2,"共享确认未提交");
 send("会话标识、队列与在途请求拦截、共享确认、失败恢复及 A/B 记录隔离通过");
})().catch(e=>send({error:String(e)}));
`);
