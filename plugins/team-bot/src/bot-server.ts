// SPDX-License-Identifier: GPL-3.0-only

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type {
  BotInboundEvent,
  BotOutboundMessage,
  BotSender,
  BotSyncSpec,
  HostGroupSummary,
  TeamOrchestrator,
} from "./orchestrator.ts";
import { MAX_AVATAR_BYTES } from "./team-store.ts";

const MAX_EVENT_BODY_BYTES = 256 * 1024;
const MAX_UPLOAD_BODY_BYTES = 900 * 1024;

export class HttpBotSender implements BotSender {
  private readonly hostBaseUrl: string;
  private readonly pluginToken: string;

  constructor(hostBaseUrl: string, pluginToken = "") {
    this.hostBaseUrl = hostBaseUrl.replace(/\/+$/, "");
    this.pluginToken = pluginToken;
  }

  async send(message: BotOutboundMessage): Promise<void> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.pluginToken) headers.Authorization = `Bearer ${this.pluginToken}`;
    const response = await fetch(`${this.hostBaseUrl}/v1/bot/send`, {
      method: "POST",
      headers,
      body: JSON.stringify(message),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`POST /v1/bot/send failed (${response.status}): ${detail || response.statusText}`);
    }
  }

  async syncBots(bots: BotSyncSpec[]): Promise<void> {
    if (!this.pluginToken) return;
    const response = await fetch(`${this.hostBaseUrl}/v1/plugin/bots/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.pluginToken}`,
      },
      body: JSON.stringify({ bots }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`POST /v1/plugin/bots/sync failed (${response.status}): ${detail || response.statusText}`);
    }
  }

  async listGroups(): Promise<HostGroupSummary[]> {
    if (!this.pluginToken) return [];
    const response = await fetch(`${this.hostBaseUrl}/v1/plugin/groups`, {
      method: "GET",
      headers: { Authorization: `Bearer ${this.pluginToken}` },
    });
    if (!response.ok) return [];
    const data = (await response.json()) as { groups?: HostGroupSummary[] };
    return Array.isArray(data.groups) ? data.groups : [];
  }

  async seatBotsInGroup(groupId: string, botIds: string[], action: "add" | "remove" = "add"): Promise<{ ok: boolean; count: number }> {
    if (!this.pluginToken) return { ok: false, count: 0 };
    const response = await fetch(`${this.hostBaseUrl}/v1/plugin/groups/seat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.pluginToken}`,
      },
      body: JSON.stringify({ groupId, botIds, action }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`POST /v1/plugin/groups/seat failed (${response.status}): ${detail || response.statusText}`);
    }
    const data = (await response.json()) as { ok?: boolean; count?: number };
    return { ok: data.ok === true, count: Number(data.count ?? 0) };
  }

  async createGroupWithBots(name: string, description: string, botIds: string[]): Promise<HostGroupSummary | null> {
    if (!this.pluginToken) return null;
    const response = await fetch(`${this.hostBaseUrl}/v1/plugin/groups/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.pluginToken}`,
      },
      body: JSON.stringify({ name, description, botIds }),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`POST /v1/plugin/groups/create failed (${response.status}): ${detail || response.statusText}`);
    }
    const data = (await response.json()) as { group?: HostGroupSummary };
    return data.group ?? null;
  }
}

function readBoundedBody(req: IncomingMessage, maxBytes: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let exceeded = false;
    req.on("data", (c: Buffer) => {
      if (exceeded) return;
      total += c.length;
      if (total > maxBytes) {
        exceeded = true;
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!exceeded) resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", reject);
  });
}

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function writeHtml(res: ServerResponse, html: string): void {
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Length": Buffer.byteLength(html),
    "Cache-Control": "no-store",
  });
  res.end(html);
}

function renderTeamWebConsoleHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>Team Bot · 智能体团队工作台</title>
<style>
:root{
  --bg:#FAFAF8;--card:#FFFFFF;--muted:#EFEFED;--surface2:#F3F3F0;
  --fg:#181918;--sub:#5E635E;--border:rgba(24,25,24,.10);
  --pri:#2D6A4F;--on-pri:#FFFFFF;--pri-s:rgba(45,106,79,.12);
  --ok:#1E8E5A;--ok-s:rgba(30,142,90,.12);
  --warn:#D97706;--warn-s:rgba(217,119,6,.13);
  --err:#DC2626;--err-s:rgba(220,38,38,.11);
  --r:12px;--mono:ui-monospace,SFMono-Regular,Menlo,monospace;
}
@media(prefers-color-scheme:dark){
  :root{
    --bg:#121413;--card:#1C1F1D;--muted:#252927;--surface2:#171A18;
    --fg:#E8EAE8;--sub:#9AA09B;--border:rgba(255,255,255,.09);
    --pri:#74C69D;--on-pri:#003826;--pri-s:rgba(116,198,157,.16);
    --ok:#52B788;--ok-s:rgba(82,183,136,.16);
    --warn:#F59E0B;--warn-s:rgba(245,158,11,.16);
    --err:#FFB4AB;--err-s:rgba(255,180,171,.14);
  }
}
*{box-sizing:border-box;margin:0;padding:0}
body{font:13.5px/1.5 -apple-system,"PingFang SC",system-ui,sans-serif;background:var(--bg);color:var(--fg);min-height:100vh}
.wrap{max-width:1180px;margin:0 auto;padding:18px 20px 44px}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px}
.brand{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.brand h1{font-size:16px;font-weight:700}
.subtabs{display:inline-flex;gap:3px;background:var(--muted);padding:3px;border-radius:10px}
.subtab{border:0;background:transparent;color:var(--sub);padding:5px 13px;border-radius:7px;cursor:pointer;font:inherit;font-size:12.5px;font-weight:500}
.subtab.active{background:var(--card);color:var(--fg);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.btn{display:inline-flex;align-items:center;gap:5px;padding:6px 13px;border-radius:9px;border:1px solid var(--border);background:var(--card);color:var(--fg);cursor:pointer;font:inherit;font-size:12.5px;font-weight:500}
.btn.pri{background:var(--pri);color:var(--on-pri);border-color:transparent;font-weight:600}
.btn.danger{border-color:var(--err);color:var(--err);background:var(--err-s)}
.btn.sm{padding:4px 10px;font-size:12px}
.btn.full{width:100%;justify-content:center;padding:9px 14px}
.toast{font-size:12px;color:var(--ok);font-weight:500}
.hidden{display:none!important}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--r);padding:15px 17px;margin-bottom:12px}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.av{width:38px;height:38px;border-radius:11px;display:inline-flex;align-items:center;justify-content:center;font-size:20px;flex-shrink:0;overflow:hidden;position:relative}
.av.lg{width:54px;height:54px;border-radius:15px;font-size:29px}
.av.xl{width:76px;height:76px;border-radius:20px;font-size:42px}
.av img{width:100%;height:100%;object-fit:cover}
.grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.kanban{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;align-items:start}
@media(max-width:980px){.kanban{grid-template-columns:repeat(2,1fr)}}
@media(max-width:640px){.kanban,.grid2,.tpl-split{grid-template-columns:1fr}}
.pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:600}
.pill.muted{background:var(--muted);color:var(--sub)}
.pill.pri{background:var(--pri-s);color:var(--pri)}
.pill.warn{background:var(--warn-s);color:var(--warn)}
.fchip{border:1px solid var(--border);background:var(--card);color:var(--sub);padding:4px 11px;border-radius:8px;font-size:12px;cursor:pointer}
.fchip.on{border-color:var(--pri);background:var(--pri-s);color:var(--pri);font-weight:600}
.lane{background:var(--surface2);border:1px solid var(--border);border-radius:var(--r);padding:10px;display:flex;flex-direction:column;gap:8px;min-height:130px}
.tcard{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:11px 12px;display:flex;flex-direction:column;gap:7px}
label{display:block;font-size:11.5px;font-weight:500;color:var(--sub);margin-bottom:4px}
input,select,textarea{width:100%;padding:8px 11px;border-radius:9px;border:1px solid var(--border);background:var(--bg);color:var(--fg);font:inherit;font-size:13px;margin-bottom:10px;outline:none}
input:focus,textarea:focus,select:focus{border-color:var(--pri)}
/* Minimal Create Modal */
.modal-wrap{display:flex;justify-content:center;padding:12px 0}
.modal{width:100%;max-width:500px;background:var(--card);border:1px solid var(--border);border-radius:14px;padding:18px 20px;position:relative;box-shadow:0 12px 32px rgba(0,0,0,.14)}
.av-trigger{cursor:pointer}
.av-edit{position:absolute;right:-3px;bottom:-3px;width:20px;height:20px;border-radius:50%;background:var(--card);border:1px solid var(--border);font-size:10px;display:flex;align-items:center;justify-content:center}
.name-big{border:0!important;background:transparent!important;font-size:19px!important;font-weight:600;margin:0!important;padding:4px 0!important}
.av-pop{position:absolute;left:20px;top:126px;z-index:30;width:320px;background:var(--card);border:1px solid var(--border);border-radius:14px;padding:14px;box-shadow:0 18px 40px rgba(0,0,0,.28)}
.carousel{display:flex;align-items:center;justify-content:center;gap:14px;margin-bottom:12px}
.car-btn{width:28px;height:28px;border-radius:50%;border:1px solid var(--border);background:var(--surface2);color:var(--fg);cursor:pointer}
.dots{display:flex;justify-content:center;gap:6px;flex-wrap:wrap;margin-bottom:10px}
.dot{width:19px;height:19px;border-radius:50%;cursor:pointer;border:2px solid transparent}
.dot.on{border-color:var(--fg);transform:scale(1.15)}
/* Split-pane template gallery */
.tpl-split{display:grid;grid-template-columns:1.1fr .9fr;gap:0;background:var(--card);border:1px solid var(--border);border-radius:var(--r);overflow:hidden}
.tpl-left{border-right:1px solid var(--border);padding:14px;display:flex;flex-direction:column;gap:10px}
.tpl-list{display:flex;flex-direction:column;gap:4px;max-height:460px;overflow-y:auto}
.tpl-row{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:9px;cursor:pointer;border:1px solid transparent}
.tpl-row:hover,.tpl-row.on{background:var(--surface2);border-color:var(--border)}
.tpl-right{padding:18px;display:flex;flex-direction:column;gap:12px}
.chat-prev{background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:10px 12px;font-size:12.5px}
pre.diff{padding:8px;border-radius:6px;background:var(--surface2);font:11px/1.45 var(--mono);overflow-x:auto;max-height:200px}
</style>
</head>
<body>
<div class="wrap">
  <div class="topbar">
    <div class="brand">
      <h1>Team Bot</h1>
      <div class="subtabs">
        <button class="subtab active" data-tab="studio" onclick="switchTab('studio')">智能体与团队</button>
        <button class="subtab" data-tab="board" onclick="switchTab('board')">任务看板</button>
        <button class="subtab" data-tab="projects" onclick="switchTab('projects')">项目</button>
      </div>
      <span id="toast" class="toast"></span>
    </div>
    <div class="row">
      <button class="btn sm" onclick="openTemplates()">⊞ 模板库</button>
      <button class="btn pri sm" onclick="openCreate('role')">+ 新建</button>
    </div>
  </div>
  <div id="view-studio"></div>
  <div id="view-board" class="hidden"></div>
  <div id="view-projects" class="hidden"></div>
</div>
<script>
let S=null, activeTab='studio', subView='home', createKind='role', popOpen=false, crColor=1, crAnimal=4, tplCat='all', tplQuery='', selTpl='dev-delivery', editRoleId='';
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function avHtml(role, cls){
  const c = cls ? 'av '+cls : 'av';
  if(role && role.avatarUrl) return '<span class="'+c+'" style="background:'+esc(role.avatarColor||'#3D8B6B')+'"><img src="'+esc(role.avatarUrl)+'" alt=""/></span>';
  const color = role?.avatarColor || (S?.avatarColors?.[Math.floor((role?.avatar||17)/20)]?.hex) || '#3D8B6B';
  const emoji = role?.avatarEmoji || (S?.avatarAnimals?.[(role?.avatar||17)%20]) || '🦄';
  return '<span class="'+c+'" style="background:'+esc(color)+'">'+esc(emoji)+'</span>';
}
function toast(msg){const el=document.getElementById('toast');el.textContent=msg||'';if(msg)setTimeout(()=>{if(el.textContent===msg)el.textContent='';},4000);}
function switchTab(t){
  activeTab=t; if(t==='studio') subView='home';
  document.querySelectorAll('.subtab').forEach(b=>b.classList.toggle('active',b.dataset.tab===t));
  ['studio','board','projects'].forEach(k=>document.getElementById('view-'+k).classList.toggle('hidden',k!==t));
  render();
}
function openCreate(kind){activeTab='studio';subView='create';createKind=kind||'role';crColor=kind==='team'?0:1;crAnimal=kind==='team'?6:4;popOpen=false;switchTabUi('studio');render();}
function openTemplates(){activeTab='studio';subView='templates';switchTabUi('studio');render();}
function openEditRole(id){activeTab='studio';subView='edit_role';editRoleId=id;switchTabUi('studio');render();}
function switchTabUi(t){
  document.querySelectorAll('.subtab').forEach(b=>b.classList.toggle('active',b.dataset.tab===t));
  ['studio','board','projects'].forEach(k=>document.getElementById('view-'+k).classList.toggle('hidden',k!==t));
}
async function doAction(surfaceId, actionId, dataModel={}){
  const res = await fetch('/ui/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({surfaceId,actionId,dataModel})});
  const j = await res.json();
  toast(j.notice || (j.ok?'完成':'操作失败'));
  if(j.ok && (actionId==='quick_create_instant'||actionId.startsWith('apply_'))) subView='home';
  await loadState(true);
}
async function uploadAvatar(roleId, input){
  const f = input.files && input.files[0]; if(!f) return;
  if(f.size > ${MAX_AVATAR_BYTES}){ toast('图片超过 512 KiB 上限'); return; }
  const reader = new FileReader();
  reader.onload = async () => {
    const res = await fetch('/ui/api/roles/'+encodeURIComponent(roleId)+'/avatar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dataUrl:reader.result})});
    const j = await res.json(); toast(j.notice || '头像已更新'); await loadState(true);
  };
  reader.readAsDataURL(f);
}
async function loadState(renderNow){const r=await fetch('/ui/api/state'); S=await r.json(); if(renderNow) render();}
function unifiedModelsHtml(selVal){
  let opts = '<option value="">默认 · '+esc(S.effectiveDefaultSummary)+'</option>';
  for(const a of (S.agentCatalog||[])){
    for(const m of (a.models||[])){
      const v = a.runner+'::'+m.value;
      opts += '<option value="'+esc(v)+'" '+(selVal===v?'selected':'')+'>'+esc(a.label.replace(/\\s*\\([^)]*\\)$/,'')+' · '+m.label)+'</option>';
    }
  }
  return opts;
}
function render(){
  if(!S) return;
  if(activeTab==='studio') renderStudio();
  else if(activeTab==='board') renderBoard();
  else renderProjects();
}
function renderStudio(){
  const el=document.getElementById('view-studio');
  if(subView==='create'){
    const isTeam=createKind==='team';
    const col=(S.avatarColors[crColor]||S.avatarColors[0]).hex;
    const em=S.avatarAnimals[crAnimal]||'🐼';
    const prevEm=S.avatarAnimals[(crAnimal-1+20)%20], nextEm=S.avatarAnimals[(crAnimal+1)%20];
    el.innerHTML='<div class="modal-wrap"><div class="modal">'+
      '<div class="row" style="justify-content:space-between;margin-bottom:14px"><strong>'+(isTeam?'新建协作团队':'新建智能体')+'</strong>'+
        '<div class="subtabs"><button class="subtab '+(!isTeam?'active':'')+'" onclick="openCreate(\\'role\\')">单个角色</button><button class="subtab '+(isTeam?'active':'')+'" onclick="openCreate(\\'team\\')">协作团队</button></div></div>'+
      '<div class="row" style="gap:14px;margin-bottom:14px"><div class="av lg av-trigger" style="background:'+col+'" onclick="popOpen=!popOpen;renderStudio()">'+em+'<span class="av-edit">✎</span></div>'+
        '<input id="cr-name" class="name-big" placeholder="名称（留空自动生成）"/></div>'+
      (popOpen?'<div class="av-pop"><div class="carousel"><button class="car-btn" onclick="crAnimal=(crAnimal+19)%20;renderStudio()">‹</button>'+
        '<div class="av" style="opacity:.45;background:'+col+'" onclick="crAnimal=(crAnimal+19)%20;renderStudio()">'+prevEm+'</div>'+
        '<div class="av xl" style="background:'+col+'">'+em+'</div>'+
        '<div class="av" style="opacity:.45;background:'+col+'" onclick="crAnimal=(crAnimal+1)%20;renderStudio()">'+nextEm+'</div>'+
        '<button class="car-btn" onclick="crAnimal=(crAnimal+1)%20;renderStudio()">›</button></div>'+
        '<div class="dots">'+S.avatarColors.map((c,i)=>'<span class="dot '+(i===crColor?'on':'')+'" style="background:'+c.hex+'" onclick="crColor='+i+';renderStudio()"></span>').join('')+'</div></div>':'')+
      '<textarea id="cr-brief" rows="3" placeholder="'+(isTeam?'一句话描述这支团队负责什么（自动配 Leader、成员与自治调度协议）':'它是谁，负责做什么（一句话即可）')+'"></textarea>'+
      '<div class="grid2"><div><label>'+(isTeam?'创建后自动建群':'加入团队')+'</label>'+
        (isTeam?'<select id="cr-left"><option value="true">立即创建团队专属群</option><option value="false">仅创建团队，稍后拉群</option></select>':
          '<select id="cr-left"><option value="">独立角色</option>'+S.teams.map(t=>'<option value="'+esc(t.teamId)+'">'+esc(t.name)+'</option>').join('')+'</select>')+
      '</div><div><label>智能体与模型</label><select id="cr-model">'+unifiedModelsHtml('')+'</select></div></div>'+
      '<div class="row" style="justify-content:space-between;margin-top:8px"><button class="btn sm" onclick="subView=\\'home\\';renderStudio()">← 返回</button>'+
        '<div class="row"><button class="btn sm" onclick="openTemplates()">⊞ 模板</button>'+
        '<button class="btn pri" onclick="doAction(\\'team-bot-studio\\',\\'quick_create_instant\\',{createKind:\\''+createKind+'\\',quickAvatar:'+(crColor*20+crAnimal)+',quickName:document.getElementById(\\'cr-name\\').value,quickBrief:document.getElementById(\\'cr-brief\\').value,quickModelKey:document.getElementById(\\'cr-model\\').value,quickTargetTeamId:document.getElementById(\\'cr-left\\').value,quickAutoGroup:document.getElementById(\\'cr-left\\').value!==\\'false\\'})">立即创建并上线</button></div></div></div></div>';
    return;
  }
  if(subView==='templates'){
    const all=[...(S.templates||[]),...(S.roleTemplates||[])];
    const q=tplQuery.trim().toLowerCase();
    const filtered=all.filter(t=>(tplCat==='all'||t.category===tplCat)&&(!q||t.name.toLowerCase().includes(q)||t.tagline.toLowerCase().includes(q)));
    if(!filtered.some(t=>t.templateId===selTpl)&&filtered[0]) selTpl=filtered[0].templateId;
    const cur=filtered.find(t=>t.templateId===selTpl)||filtered[0];
    el.innerHTML='<div class="row" style="justify-content:space-between;margin-bottom:10px"><button class="btn sm" onclick="subView=\\'home\\';renderStudio()">← 返回列表</button><button class="btn pri sm" onclick="openCreate(\\'role\\')">+ 空白新建</button></div>'+
      '<div class="tpl-split"><div class="tpl-left"><input value="'+esc(tplQuery)+'" placeholder="🔍 搜索模板…" oninput="tplQuery=this.value;renderStudio()"/>'+
        '<div class="row">'+(S.templateCategories||[]).map(c=>'<button class="fchip '+(tplCat===c.id?'on':'')+'" onclick="tplCat=\\''+c.id+'\\';renderStudio()">'+esc(c.label)+'</button>').join('')+'</div>'+
        '<div class="tpl-list">'+filtered.map(t=>'<div class="tpl-row '+(t.templateId===selTpl?'on':'')+'" onclick="selTpl=\\''+esc(t.templateId)+'\\';renderStudio()">'+avHtml({avatar:t.avatar})+
          '<div style="flex:1;min-width:0"><div style="font-weight:600">'+esc(t.name)+'</div><div style="font-size:11.5px;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+esc(t.tagline)+'</div></div>'+
          '<button class="btn sm" onclick="event.stopPropagation();doAction(\\'team-bot-studio\\',\\''+(t.kind==='team'?'apply_template:':'apply_role_template:')+esc(t.templateId)+'\\')">使用</button></div>').join('')+'</div></div>'+
        '<div class="tpl-right">'+(cur?'<div class="row">'+avHtml({avatar:cur.avatar},'lg')+'<div><strong style="font-size:16px">'+esc(cur.name)+'</strong><div style="font-size:12px;color:var(--sub)">'+(cur.kind==='team'?'协作团队模板':'单角色模板')+'</div></div></div>'+
          '<div style="color:var(--sub)">'+esc(cur.tagline)+'</div>'+
          '<button class="btn pri full" onclick="doAction(\\'team-bot-studio\\',\\''+(cur.kind==='team'?'apply_template:':'apply_role_template:')+esc(cur.templateId)+'\\')">使用模板并上线</button>'+
          '<div class="chat-prev"><strong>'+esc(cur.preview?.previewBot||'')+'</strong> <span style="color:var(--sub)">在群聊中</span><div style="margin-top:4px">'+esc(cur.preview?.previewText||'')+'</div></div>'+
          '<div><div style="font-size:11.5px;color:var(--sub);font-weight:600;margin-bottom:4px">它首先会做什么</div><div>'+esc(cur.preview?.firstDo||'')+'</div></div>'+
          '<div><div style="font-size:11.5px;color:var(--sub);font-weight:600;margin-bottom:4px">包含内容</div>'+(cur.preview?.includes||[]).map(x=>'<div style="margin:5px 0"><strong>'+esc(x.icon+' '+x.title)+'</strong><div style="font-size:11.5px;color:var(--sub)">'+esc(x.subtitle)+'</div></div>').join('')+'</div>':'')+'</div></div>';
    return;
  }
  if(subView==='edit_role'){
    const r=S.roles.find(x=>x.roleId===editRoleId)||S.roles[0];
    const curKey=r.runner?(r.provider&&r.model?r.runner+'::'+r.provider+'::'+r.model:r.model?r.runner+'::'+r.model:r.runner):'';
    el.innerHTML='<div class="modal-wrap"><div class="modal"><div class="row" style="justify-content:space-between;margin-bottom:12px"><strong>编辑 @'+esc(r.roleId)+'</strong><button class="btn sm" onclick="subView=\\'home\\';renderStudio()">← 返回</button></div>'+
      '<div class="row" style="margin-bottom:12px">'+avHtml(r,'lg')+'<div style="flex:1"><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" style="margin:0;padding:4px" onchange="uploadAvatar(\\''+esc(r.roleId)+'\\',this)"/></div></div>'+
      '<div class="grid2"><div><label>名称</label><input id="er-n" value="'+esc(r.displayName)+'"/></div><div><label>智能体与模型</label><select id="er-m">'+unifiedModelsHtml(curKey)+'</select></div></div>'+
      '<label>职责描述</label><input id="er-d" value="'+esc(r.description)+'"/>'+
      '<label>System Prompt</label><textarea id="er-p" rows="4">'+esc(r.prompt)+'</textarea>'+
      '<div class="row" style="justify-content:space-between">'+(!r.isBuiltinGuide?'<button class="btn danger sm" onclick="if(confirm(\\'确认删除 @'+esc(r.roleId)+'？\\')){doAction(\\'team-bot-studio\\',\\'delete_role:'+esc(r.roleId)+'\\');subView=\\'home\\';}">删除</button>':'<span></span>')+
      '<button class="btn pri" onclick="doAction(\\'team-bot-studio\\',\\'save_role_profile:'+esc(r.roleId)+'\\',{roleDisplayName:document.getElementById(\\'er-n\\').value,roleUnifiedModel:document.getElementById(\\'er-m\\').value,roleDesc:document.getElementById(\\'er-d\\').value,rolePrompt:document.getElementById(\\'er-p\\').value});subView=\\'home\\';">保存并同步</button></div></div></div>';
    return;
  }
  // Clean Home List
  const customRoles=S.roles.filter(r=>!r.isBuiltinGuide);
  if(customRoles.length===0){
    el.innerHTML='<div class="card" style="text-align:center;padding:32px 20px"><div style="margin-bottom:10px">'+avHtml(S.roles[0],'lg')+'</div><h2>开始组建你的智能体团队</h2><p style="color:var(--sub);margin:8px 0 18px">选个卡通头像写一句话立即创建，或从 14 套开箱模板一键启用。</p>'+
      '<div class="row" style="justify-content:center"><button class="btn pri" onclick="openCreate(\\'role\\')">+ 新建智能体</button><button class="btn" onclick="openCreate(\\'team\\')">+ 新建协作团队</button><button class="btn" onclick="openTemplates()">⊞ 浏览模板库</button></div></div>';
    return;
  }
  const roleMap=Object.fromEntries(S.roles.map(r=>[r.roleId,r]));
  let html='';
  if(S.teams.length>0){
    html+='<div style="font-size:12px;font-weight:600;color:var(--sub);margin-bottom:8px">我的团队 ('+S.teams.length+')</div><div class="grid2" style="margin-bottom:18px">'+
      S.teams.map(t=>'<div class="card" style="margin:0"><div class="row" style="margin-bottom:8px">'+avHtml({avatar:t.avatar})+'<div style="flex:1"><strong>'+esc(t.name)+'</strong><div style="font-size:12px;color:var(--sub)">Leader @'+esc(t.leaderRoleId)+' · 自治上限 '+esc(t.maxSteps||6)+' 步</div></div></div>'+
        '<div class="row" style="margin-bottom:10px">'+[t.leaderRoleId,...t.memberRoleIds].map(id=>'<span class="pill '+(id===t.leaderRoleId?'pri':'muted')+'">'+esc((roleMap[id]?.avatarEmoji||'')+' @'+id)+'</span>').join('')+'</div>'+
        '<div class="row"><button class="btn pri sm" onclick="doAction(\\'team-bot-studio\\',\\'create_team_group:'+esc(t.teamId)+'\\')">一键建专属群</button></div></div>').join('')+'</div>';
  }
  html+='<div style="font-size:12px;font-weight:600;color:var(--sub);margin-bottom:8px">所有角色 ('+customRoles.length+')</div><div class="grid2">'+
    customRoles.map(r=>'<div class="card" style="margin:0"><div class="row" style="margin-bottom:8px">'+avHtml(r)+'<div style="flex:1;min-width:0"><strong>@'+esc(r.roleId)+' · '+esc(r.displayName)+'</strong><div style="font-size:12px;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">'+esc(r.description||r.title)+'</div></div><button class="btn sm" onclick="openEditRole(\\''+esc(r.roleId)+'\\')">编辑</button></div>'+
      '<div class="row"><span class="pill pri">'+esc(r.displayLabel)+'</span>'+(r.isolation==='worktree'?'<span class="pill muted">Worktree</span>':'')+(r.reviewGate?'<span class="pill muted">审查关卡</span>':'')+'</div></div>').join('')+'</div>';
  el.innerHTML=html;
}
function renderBoard(){
  const el=document.getElementById('view-board');
  const roleMap=Object.fromEntries(S.roles.map(r=>[r.roleId,r]));
  const lanes=[['backlog','待规划'],['developing','执行中'],['review','审查 / 待合并'],['done','已完成 / 异常']];
  el.innerHTML='<div class="kanban">'+lanes.map(([k,lbl])=>{
    const items=(S.tasks||[]).filter(t=>t.lane===k);
    return '<div class="lane"><div class="row" style="justify-content:space-between;font-size:12px;font-weight:600;color:var(--sub)"><span>'+lbl+'</span><span>'+items.length+'</span></div>'+
      (items.length===0?'<div style="font-size:12px;color:var(--sub);padding:14px;text-align:center">暂无任务</div>':items.map(t=>'<div class="tcard"><div class="row">'+avHtml(roleMap[t.roleId])+'<strong>'+esc(t.title)+'</strong></div><div style="font-size:12px;color:var(--sub)">'+esc(t.summary)+'</div>'+(t.diffSummary&&t.verdict==='READY_TO_MERGE'?'<pre class="diff">'+esc(t.diffSummary)+'</pre><div class="row"><button class="btn pri sm" onclick="doAction(\\'team-bot-board\\',\\'merge_task:'+esc(t.runId)+'\\')">合并到基线</button><button class="btn sm" onclick="doAction(\\'team-bot-board\\',\\'retry_task:'+esc(t.runId)+'\\')">退回返工</button></div>':'')+'</div>').join(''))+'</div>';
  }).join('')+'</div>';
}
function renderProjects(){
  const el=document.getElementById('view-projects');
  el.innerHTML='<div class="card"><div class="row" style="justify-content:space-between;margin-bottom:10px"><strong>已关联项目 ('+S.projects.length+')</strong><button class="btn sm" onclick="doAction(\\'team-bot-projects\\',\\'sync_projects\\')">同步 T3 Code 项目</button></div>'+
    S.projects.map(p=>'<div class="tcard" style="margin-bottom:8px"><strong>'+esc(p.name)+'</strong><div style="font-size:12px;color:var(--sub)">'+esc(p.path)+' · 基线 '+esc(p.baseBranch)+'</div></div>').join('')+'</div>';
}
loadState(true);
setInterval(()=>{if(activeTab==='board')loadState(true).catch(()=>{});},4000);
</script>
</body>
</html>`;
}

export function createTeamBotServer(orchestrator: TeamOrchestrator): Server {
  return createServer(async (req, res) => {
    const url = req.url ?? "/";
    const method = req.method ?? "GET";

    if (url === "/healthz" && method === "GET") {
      writeJson(res, 200, { ok: true, pluginId: "team-bot" });
      return;
    }

    if ((url === "/ui" || url === "/ui/" || url.startsWith("/ui?")) && method === "GET") {
      writeHtml(res, renderTeamWebConsoleHtml());
      return;
    }

    if (url === "/ui/api/state" && method === "GET") {
      writeJson(res, 200, await orchestrator.getConsoleSnapshotAsync());
      return;
    }

    if (url.startsWith("/avatars/") && method === "GET") {
      const parsedUrl = new URL(url, "http://127.0.0.1");
      const roleId = decodeURIComponent(parsedUrl.pathname.slice("/avatars/".length));
      const img = orchestrator.getRosterStore().readRoleAvatarImage(roleId);
      if (!img) {
        writeJson(res, 404, { ok: false, error: "avatar_not_found" });
        return;
      }
      res.writeHead(200, {
        "Content-Type": img.contentType,
        "Content-Length": img.bytes.length,
        "Cache-Control": "no-store",
      });
      res.end(img.bytes);
      return;
    }

    if (url.startsWith("/ui/api/roles/") && url.endsWith("/avatar") && method === "POST") {
      const roleId = decodeURIComponent(url.slice("/ui/api/roles/".length, -"/avatar".length));
      const raw = await readBoundedBody(req, MAX_UPLOAD_BODY_BYTES);
      if (raw === null) {
        writeJson(res, 413, { ok: false, error: "payload_too_large" });
        return;
      }
      try {
        const parsed = JSON.parse(raw) as { dataUrl?: string };
        const dataUrl = typeof parsed.dataUrl === "string" ? parsed.dataUrl.trim() : "";
        const comma = dataUrl.indexOf(",");
        if (!dataUrl.startsWith("data:image/") || comma < 0) {
          writeJson(res, 400, { ok: false, notice: "仅支持 image/* base64 上传" });
          return;
        }
        const bytes = Buffer.from(dataUrl.slice(comma + 1), "base64");
        if (bytes.length > MAX_AVATAR_BYTES) {
          writeJson(res, 413, { ok: false, notice: "头像超过 512 KiB 上限" });
          return;
        }
        await orchestrator.uploadRoleAvatarBytes(roleId, bytes);
        writeJson(res, 200, { ok: true, notice: `已更新 @${roleId} 自定义头像并实时同步` });
      } catch (err) {
        writeJson(res, 400, { ok: false, notice: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (url.startsWith("/ui/surface") && method === "GET") {
      const parsedUrl = new URL(url, "http://127.0.0.1");
      const page = parsedUrl.searchParams.get("page") ?? "board";
      const a2ui = await orchestrator.getUiSurfaceAsync(page);
      writeJson(res, 200, a2ui);
      return;
    }

    if (url === "/ui/action" && method === "POST") {
      const raw = await readBoundedBody(req, MAX_EVENT_BODY_BYTES);
      if (raw === null) {
        writeJson(res, 413, { ok: false, error: "payload_too_large" });
        return;
      }
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        writeJson(res, 400, { ok: false, error: "invalid_json" });
        return;
      }
      const outcome = await orchestrator.handleUiAction({
        surfaceId: typeof payload.surfaceId === "string" ? payload.surfaceId : undefined,
        actionId: typeof payload.actionId === "string" ? payload.actionId : undefined,
        dataModel:
          payload.dataModel && typeof payload.dataModel === "object"
            ? (payload.dataModel as Record<string, unknown>)
            : undefined,
      });
      writeJson(res, 200, outcome);
      return;
    }

    if (url === "/bot/event" && method === "POST") {
      const raw = await readBoundedBody(req, MAX_EVENT_BODY_BYTES);
      if (raw === null) {
        writeJson(res, 413, { ok: false, error: "payload_too_large" });
        return;
      }
      let event: BotInboundEvent;
      try {
        event = JSON.parse(raw) as BotInboundEvent;
      } catch {
        writeJson(res, 400, { ok: false, error: "invalid_json" });
        return;
      }
      if (!event.eventId || !event.conversationId || !event.botId || !event.type) {
        writeJson(res, 400, { ok: false, error: "missing_required_event_fields" });
        return;
      }
      writeJson(res, 202, { ok: true, accepted: true, eventId: event.eventId });
      void orchestrator.handleEvent(event).catch((err) => {
        console.error("[team-bot] unhandled error processing event", event.eventId, err);
      });
      return;
    }

    writeJson(res, 404, { ok: false, error: "not_found" });
  });
}
