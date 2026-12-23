"use strict";
const el = id => document.getElementById(id);
const dialog = document.querySelector("dialog");
const hint = message => { el("hint").textContent = message; };
let query = "", revision = 0;
const ticket = location.hash.slice(1);
if (ticket) history.replaceState(null, "", location.pathname);

function nav(id, index, more, go) {
  const row = el(id);
  row.hidden = !index && !more;
  row.firstElementChild.disabled = !index;
  row.firstElementChild.onclick = () => go(index - 1);
  row.children[1].textContent = index + 1;
  row.lastElementChild.disabled = !more;
  row.lastElementChild.onclick = () => go(index + 1);
}

async function api(path) {
  const response = await fetch("/api/works" + path);
  if (response.status === 401) {
    dialog.close();
    el("grid").replaceChildren();
    el("gallery").hidden = el("pages").hidden = true;
    el("login").hidden = false;
    throw Error("请输入访问密码");
  }
  if (!response.ok) throw Error("无法读取图库，请刷新重试。");
  return response.json();
}

async function list(page) {
  const ticket = ++revision;
  hint("正在载入…");
  try {
    const data = await api("?" + new URLSearchParams({q:query,page}));
    if (ticket !== revision) return;
    el("login").hidden = true;
    el("gallery").hidden = false;
    el("grid").replaceChildren(...data.items.map(card));
    nav("pages", page, data.more, list);
    hint(data.items.length ? "" : "没有找到作品");
    window.scrollTo(0,0);
  } catch (e) { hint(e instanceof TypeError ? "连接中断，请检查电脑端共享并刷新。" : e.message); }
}

function card(work) {
  const button = document.createElement("button");
  button.className = "card";
  const image = new Image();
  image.loading = "lazy";
  image.alt = "暂无缩略图";
  image.src = "/media/" + work.key + "/cover";
  const title = document.createElement("b"), info = document.createElement("small");
  title.textContent = work.title || String(work.pixiv);
  info.textContent = work.count + " 张 · " + (work.author || "未知画师");
  button.append(image,title,info);
  button.onclick = async () => {
    const ticket = ++revision;
    try {
      const detail = await api("/" + work.key);
      if (ticket !== revision) return;
      el("name").textContent = title.textContent;
      el("tags").textContent = detail.tags;
      function show(i) {
        const media = document.createElement(detail.types[i] === "video/webm" ? "video" : "img");
        if (media.tagName === "VIDEO") media.controls = media.loop = true;
        media.onerror = () => { if (media.isConnected) el("stage").textContent = "无法读取原图，请检查文件和连接。"; };
        media.src = "/media/" + work.key + "/" + i;
        el("stage").replaceChildren(media);
        nav("slides",i,i+1 < detail.types.length,show);
      }
      show(0);
      dialog.showModal();
    } catch { hint("无法打开作品，请检查连接。"); }
  };
  return button;
}
el("close").onclick = () => dialog.close();
dialog.onclose = () => el("stage").replaceChildren();
el("search").onsubmit = e => {
  e.preventDefault();
  query = e.target.elements[0].value;
  list(0);
};
el("loginForm").onsubmit = async e => {
  e.preventDefault();
  const [input,button] = e.target.elements;
  button.disabled = true;
  try {
    const res = await fetch("/login",{method:"POST",headers:{"X-Password":encodeURIComponent(input.value)}});
    if (res.ok) { input.value=""; await list(0); }
    else hint("密码错误。多次输错后请稍等一分钟再试。");
  } catch { hint("无法连接电脑。"); }
  finally { button.disabled = false; }
};
setInterval(async () => {
  if (el("gallery").hidden || document.hidden) return;
  try {
    const r = await fetch("/api/heartbeat");
    if (r.status === 401) { await list(0); return; }
    if (!r.ok) throw Error();
    if (el("hint").dataset.offline) { delete el("hint").dataset.offline; await list(0); }
  } catch {
    el("hint").dataset.offline = "1";
    hint("共享已中断，请在电脑上确认访问地址。");
  }
}, 20000);
async function connect() {
  if (/^[a-f0-9]{32}$/.test(ticket)) {
    try {
      const result = await fetch("/login", {method:"POST", headers:{"X-Ticket":ticket}});
      await list(0);
      if (!result.ok && !el("login").hidden) hint("二维码已失效，请重新扫码或输入密码。");
    } catch { hint("无法连接电脑，请重新扫码。"); }
  } else await list(0);
}
connect();
