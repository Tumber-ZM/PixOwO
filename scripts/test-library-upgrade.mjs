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
let value=base, reviews=0,writes=0,assigned=0,rollbacks=0;
window.__TAURI_INTERNALS__={
 transformCallback:()=>1,
 invoke:async(cmd,args)=>{
   if(cmd==="library_upgrade_status")return value;
   if(cmd==="library_upgrade_review"){
     reviews++;
     return {...base,token:"confirmed",missing:["图.jpg"],unassigned:["other.json"],subscriptions:1,downloads:0};
   }
   if(cmd==="library_upgrade_apply"){
     if(value.published){
       check(args.token===null,"恢复已发布副本不应提交新清单");
       value={...base,phase:"Active",id:"b",published:true};
       return value;
     }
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
   if(cmd==="stop_remote"){value={...value,sharing:false};return;}
   if(cmd==="library_upgrade_rollback"){
     check(args.id==="b"&&!value.sharing,"回退对象错误或共享未停止");
     rollbacks++;throw Error("图库已修改，不能回退");
   }
   throw Error(cmd);
 }
};
(async()=>{
 const root=createUiRoot(find(".view-scroll"));
 root.render(<UpgradeWizard noticeOpen={false}/>);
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
 check(document.body.innerText.includes("无法自动回退"),"缺少单向升级提示");
 check(button("开始升级").disabled,"未确认异常即放行");
 const box=find(".upgrade-approval .checkbox-box");
 const input=find('.upgrade-approval input[type="checkbox"]');
 check(input && !input.checked && box.offsetWidth>=16 && box.offsetHeight>=16,"缺少可见确认框");
 check(document.body.innerText.includes("请勾选确认后再开始升级"),"没有解释如何启用升级");
 check(document.body.innerText.includes("缺失原图的作品") && document.body.innerText.includes("未归属资源会留在原处"),"异常处理说明不全");
 box.click();
 await until(()=>input.checked && !button("开始升级").disabled && box.querySelector("svg"));
 find(".upgrade-approval strong").click();
 await until(()=>!input.checked && button("开始升级").disabled);
 check(!writes,"勾选操作触发了升级");
 find(".upgrade-approval .checkbox-label span").click();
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
 value={...base,id:"b",phase:"Verified",published:true};
 root.render(<UpgradeWizard key="restart" noticeOpen={false}/>);
 await until(()=>button("继续登记"));
 button("继续登记").click();
 await until(()=>button("进入图库"));
 check(reviews===1 && writes===1,"恢复时重复转换");
 check(!button("恢复旧库")&&!button("放弃本次升级"),"已完成升级仍可撤销");
 value={...value,recovery:"backup/library.db"};
 root.render(<UpgradeWizard key="active" noticeOpen={false}/>);
 await until(()=>!find('[role="dialog"]'));
 window.dispatchEvent(new Event("pixowo:library-upgrade"));
 await until(()=>button("完成"));
 check(!button("恢复旧库")&&!button("放弃本次升级")&&document.body.innerText.includes("backup/library.db"),"升级完成后的备份或操作错误");
 value={...base,id:"b",phase:"Verified",published:true,sharing:true};
 root.render(<UpgradeWizard key="unfinished" noticeOpen={false}/>);
 await until(()=>button("放弃本次升级"));
 button("放弃本次升级").click();
 await until(()=>button("确认放弃升级"));
 check(button("确认放弃升级").disabled && !rollbacks,"共享期间允许回退");
 button("停止共享").click();
 await until(()=>button("确认放弃升级")&&!button("确认放弃升级").disabled);
 button("确认放弃升级").click();
 await until(()=>rollbacks===1 && find('[role="alert"]'));
 check(document.body.innerText.includes("图库已修改"),"丢失回退失败原因");
 button("返回").click();
 await until(()=>button("继续登记"));
 send("升级向导预检、任务分配、中断续登、升级完成保护和中断放弃处理通过");
})().catch(e=>send({error:String(e)+" "+document.body.innerText}));
`);
