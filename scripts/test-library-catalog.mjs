import { runBrowserTest } from "./browser-test.mjs";

await runBrowserTest("library-catalog", `
import {createUiRoot} from "./src/uiRoot";
import {GeneralSection} from "./src/components/settings/sections/GeneralSection";
import {initLibrarySession} from "./src/lib/ipc";
import {StorageSection} from "./src/components/settings/sections/StorageSection";
import {LibrarySection} from "./src/components/settings/sections/LibrarySection";
import "./src/styles/ui-two.css";
const send=data=>fetch("/result",{method:"POST",body:JSON.stringify(data)});
const check=(ok,why)=>{if(!ok)throw Error(why+" "+document.body.innerText)};
const until=async fn=>{for(let n=0;n<180;n++){if(fn())return;await new Promise(r=>setTimeout(r,20))}check(false,String(fn))};
const button=t=>[...document.querySelectorAll("button")].find(b=>b.textContent===t);
const find=s=>document.querySelector(s);
const text=t=>document.body.innerText.includes(t);
const rows=[{id:"a",name:"主图库",root:"D:/A",active:true,counts:{works:94,images:145,authors:74}},
  {id:"x",root:"E:/archive/"+"long".repeat(45),active:false,error:"目录未连接或已移动"}];
let opened;
const attempts=[],selection={id:"a",activation:"first"};
let chosen="D:/B", writes=0, duplicate=true;
window.__TAURI_INTERNALS__={invoke:async(cmd,args)=>{
  if(cmd==="library_session")return {token:"session",selection};
  if(cmd==="library_list")return rows.map(row=>({...row,selection}));
  if(cmd==="library_switch"){
    attempts.push(args);
    if(!args.stopSharing)throw {code:"SHARING_ACTIVE",message:"正在共享"};
    throw {code:"BUSY",message:"图库忙碌"};
  }
  if(cmd==="pick_directory")return chosen;
  if(cmd==="open_in_folder"){opened=args.path;return;}
  if(cmd==="library_rename"){rows.find(r=>r.id===args.id).name=args.name;return;}
  if(cmd==="library_relocate"){rows.find(r=>r.id===args.id).root=args.root;return;}
  if(cmd==="library_detach"){rows.splice(rows.findIndex(r=>r.id===args.id),1);return;}
  if(cmd==="library_create"){
    check(args.name==="第二图库"&&args.root==="D:/B","创建参数错误");
    rows.push({id:"b",root:args.root,name:args.name,active:false});
    writes++;return "b";
  }
  if(cmd==="library_add"){
    if(duplicate)throw Error("重复图库");
    check(args.root==="D:/C","已有图库目录错误");
    rows.push({id:"c",root:args.root,name:"已有图库 C",active:false});
    writes++;return "c";
  }
  throw Error(cmd);
}};
(async()=>{
 await initLibrarySession();
 const view=createUiRoot(find(".view-scroll"));
 view.render(<div className="ui-two" style={{width:540}}><div className="settings-body"><LibrarySection/></div></div>);
 await until(()=>text("94 件作品")&&text("目录未连接"));
 check(find(".settings-body").scrollWidth<=find(".settings-body").clientWidth+1,"路径溢出");
 check(button("创建新图库").dataset.tone==="outline" && button("添加已有图库").dataset.tone==="outline","图库入口样式不一致");
 button("创建新图库").click();
 await until(()=>button("确认创建"));
 button("选择目录").click();
 await until(()=>text("D:/B"));
 check(button("确认创建").disabled,"无名称可创建");
 const input=find("input");
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input," 第二图库 ");
 input.dispatchEvent(new Event("input",{bubbles:true}));
 await until(()=>!button("确认创建").disabled);
 button("确认创建").click();
 await until(()=>text("已登记图库 · 3"));
 button("添加已有图库").click();
 await until(()=>button("确认添加"));
 check(button("确认添加").disabled,"沿用了上次选中的目录");
 button("选择目录").click();
 await until(()=>!button("确认添加").disabled);
 button("确认添加").click();
 await until(()=>text("重复图库"));
 check(writes===1,"重复登记");
 chosen="D:/C";duplicate=false;
 button("选择目录").click();
 await until(()=>text("D:/C"));
 button("确认添加").click();
 await until(()=>text("已登记图库 · 4"));
 check(writes===2&&text("已有图库 C")&&text("主图库")&&document.body.innerText.split("已启用").length===2,"启用状态不符");
 const switches=()=>[...document.querySelectorAll('[role="switch"]')];
 const target=()=>switches()[2];
 check(switches()[0].disabled && switches()[0].getAttribute("aria-checked")==="true" && switches()[1].disabled,"允许关闭当前库或启用离线库");
 const render=dirty=>view.render(<LibrarySection dirty={dirty}/>);
 render(true);
 await until(()=>target()?.disabled && text("请先保存"));
 render(false);
 await until(()=>target() && !target().disabled);
 target().click();
 await until(()=>button("停止共享并切换"));
 button("取消").click();
 await until(()=>!button("停止共享并切换") && !target().disabled);
 check(attempts.length===1 && !attempts[0].stopSharing,"取消时停止了共享");
 target().click();
 await until(()=>button("停止共享并切换"));
 button("停止共享并切换").click();
 await until(()=>text("图库忙碌"));
 check(attempts.length===3 && attempts[2].stopSharing && attempts.every(a=>a.target==="b" && a.expected.activation==="first"),"共享确认参数错误");
 check(switches()[0].getAttribute("aria-checked")==="true" && !target().disabled,"切换失败未保留当前库");
 const menu=name=>find('button[aria-label="管理图库 '+name+'"]');
 const action=(name,label)=>{
   menu(name).click();
   const item=[...document.getElementById(menu(name).getAttribute("popovertarget")).querySelectorAll("button")].find(b=>b.textContent===label);
   check(!item.disabled,"不应禁用 "+label);
   item.click();
 };
 menu("主图库").click();
 check(document.querySelector(".action-menu:popover-open [data-danger=true]").disabled,"允许移除当前图库");
 menu("主图库").click();
 action("第二图库","打开图库目录");
 await until(()=>opened==="D:/B" && !text("图库忙碌") && !target().disabled);
 action("第二图库","重命名");
 await until(()=>button("保存名称"));
 const field=find('input[aria-label="图库显示名称"]');
 check(button("保存名称").disabled,"未修改名称时允许提交");
 Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(field," 新名称 ");
 field.dispatchEvent(new Event("input",{bubbles:true}));
 await until(()=>!button("保存名称").disabled);
 button("保存名称").click();
 await until(()=>menu("新名称") && !target().disabled);
 chosen="F:/Moved";
 action("新名称","重新定位");
 await until(()=>button("确认定位"));
 check(text("D:/B") && text(chosen),"没有同时显示新旧位置");
 button("确认定位").click();
 await until(()=>!button("确认定位") && text(chosen) && !target().disabled);
 action("新名称","移除图库");
 await until(()=>button("确认移除"));
 button("取消").click();
 await until(()=>!button("确认移除"));
 check(rows.length===4,"取消后仍移除了图库");
 action("新名称","移除图库");
 await until(()=>button("确认移除"));
 button("确认移除").click();
 await until(()=>text("已登记图库 · 3") && !menu("新名称"));
 check(rows[0].active && !rows.some(row=>row.id==="b"),"移除目标错误");
 const general=legacy=><GeneralSection legacyDirectory={legacy} dir="D:/A" onDirChange={()=>{}} ugoiraWebm={false} ffmpegDir=""/>;
 view.render(general(true));
 await until(()=>find('[aria-label="本地图片位置"]'));
 view.render(general(false));
 await until(()=>text("动图设置"));
 check(!find('[aria-label="本地图片位置"]')&&text("动图保存格式"),"独立图库仍可修改目录或动图设置缺失");
 const storage=legacy=><StorageSection legacyDirectory={legacy} sizes={null} cacheStats={null} cacheLimit="512"/>;
 view.render(storage(true));
 await until(()=>text("重新关联图片路径") && text("导入旧项目数据"));
 view.render(storage(false));
 await until(()=>text("重新定位"));
 check(!text("重新关联图片路径") && !text("导入旧项目数据"),"独立图库迁移入口错误");
 find('[aria-label="导入数据包说明"]').focus();
 await until(()=>text("仅可恢复当前图库的备份"));
 find('[aria-label="导出数据包说明"]').focus();
 await until(()=>text("另行备份原图"));
 send("图库管理、新旧图库目录与备份迁移入口测试通过");
})().catch(e=>send({error:String(e)}));
`);
