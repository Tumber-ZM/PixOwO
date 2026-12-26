import { runBrowserTest } from "./browser-test.mjs";

await runBrowserTest("library-upgrade", `
import {createUiRoot} from "./src/uiRoot";
import {UpgradeWizard} from "./src/components/upgrade/UpgradeWizard";
import {useUi} from "./src/stores/ui";
import "./src/styles/ui-two.css";
const send = data => fetch("/result",{method:"POST",body:JSON.stringify(data)});
const wait = ms => new Promise(r=>setTimeout(r,ms));
const check=(ok,why)=>{if(!ok) throw Error(why+" "+document.body.innerText)};
const until=async fn=>{for(let n=0;n<180;n++){if(fn())return;await wait(20)}check(false,String(fn))};
const button=t=>[...document.querySelectorAll("button")].find(b=>b.textContent===t);
const find=s=>document.querySelector(s);
const base={works:94,images:145,authors:74,root:"D:/图库",name:"我的图库",pending:[],available:true,phase:null,id:null};
let value=base, reviews=0,writes=0,assigned=0;
window.__TAURI_INTERNALS__={
 transformCallback:()=>1,
 invoke:async(cmd,args)=>{
   if(cmd==="library_upgrade_status")return value;
   if(cmd==="library_upgrade_review"){
     reviews++;
     return {...base,token:"confirmed",missing:["图.jpg"],unassigned:["other.json"],subscriptions:1,downloads:0};
   }
   if(cmd==="library_upgrade_apply"){
     check(args.token==="confirmed","缺少预检凭据");
     writes++;await wait(120);
     value={...base,phase:"Active",id:"a",pending:[{kind:"Subscription",id:88}]};
     return value;
   }
   if(cmd==="list_accounts")return [{id:"a1",name:"Test",pixiv_user_id:7,has_token:true}];
   if(cmd==="library_upgrade_assign"){
     check(args.task.id===88 && args.account==="a1" && args.userId===7,"账号归属错误");
     assigned++;return {...value,pending:[]};
   }
   throw Error(cmd);
 }
};
(async()=>{
 createUiRoot(find(".view-scroll")).render(<UpgradeWizard noticeOpen={false}/>);
 await until(()=>button("稍后升级"));
 check(!reviews && !writes,"启动时执行了迁移");
 check(find(".upgrade-stats").scrollWidth<=find(".upgrade-body").clientWidth+1,"统计区域溢出");
 button("稍后升级").click();
 await until(()=>!find('[role="dialog"]'));
 window.dispatchEvent(new Event("pixowo:library-upgrade"));
 await until(()=>button("检查图库"));
 useUi.setState({onlineDownloads:[{status:"paused",illust_id:5}]});
 button("检查图库").click();
 await until(()=>find('[role="alert"]'));
 check(!reviews,"暂停中的下载未拦截");
 useUi.setState({onlineDownloads:[]});
 button("检查图库").click();
 await until(()=>button("开始升级"));
 check(button("开始升级").disabled,"未确认异常即放行");
 find('[role="switch"]').click();
 await until(()=>!button("开始升级").disabled);
 button("开始升级").click();
 await until(()=>find("progress"));
 check(find('[aria-label="关闭对话框"]').disabled,"升级期间允许关闭");
 await until(()=>button("进入图库")&&find("option[value=a1]"));
 check(writes===1 && !assigned && button("分配").disabled,"任务默认认领");
 const sel=find("select");sel.value="a1";sel.dispatchEvent(new Event("change",{bubbles:true}));
 await until(()=>!button("分配").disabled);
 button("分配").click();
 await until(()=>assigned===1&&!button("分配")&&!find("progress"));
 send("升级向导的稍后升级、入口、暂停下载保护、异常确认、进度和任务分配通过");
})().catch(e=>send({error:String(e)+" "+document.body.innerText}));
`);
