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
.wrap{max-width:1240px;margin:0 auto;padding:18px 20px 40px}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.brand{display:flex;align-items:center;gap:10px}
.brand h1{font-size:17px;font-weight:700}
.subtabs{display:inline-flex;gap:4px;background:var(--muted);padding:4px;border-radius:10px;margin-bottom:16px}
.subtab{border:0;background:transparent;color:var(--sub);padding:6px 14px;border-radius:8px;cursor:pointer;font:inherit;font-size:13px;font-weight:500}
.subtab.active{background:var(--card);color:var(--fg);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.btn{display:inline-flex;align-items:center;gap:5px;padding:6px 13px;border-radius:99px;border:1px solid var(--border);background:var(--card);color:var(--fg);cursor:pointer;font:inherit;font-size:12.5px;font-weight:500}
.btn.pri{background:var(--pri);color:var(--on-pri);border-color:var(--pri)}
.btn.danger{border-color:var(--err);color:var(--err);background:var(--err-s)}
.btn.sm{padding:4px 10px;font-size:11.5px}
.toast{font-size:12px;color:var(--ok)}
.hidden{display:none!important}
.card{background:var(--card);border:1px solid var(--border);border-radius:var(--r);padding:15px 17px;margin-bottom:12px}
.card.pri{border-color:var(--pri)}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap}
.card-head h2,.card-head h3{font-size:14px;font-weight:600;display:flex;align-items:center;gap:8px}
.av{width:32px;height:32px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;font-size:16px;flex-shrink:0;overflow:hidden;border:1px solid var(--border)}
.av.lg{width:48px;height:48px;font-size:24px}
.av img{width:100%;height:100%;object-fit:cover}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px}
.kanban{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;align-items:start}
@media(max-width:1020px){.kanban{grid-template-columns:repeat(2,1fr)}.grid3{grid-template-columns:1fr}}
@media(max-width:640px){.kanban,.grid2{grid-template-columns:1fr}}
.lane{background:var(--surface2);border:1px solid var(--border);border-radius:var(--r);padding:10px;display:flex;flex-direction:column;gap:8px;min-height:130px}
.lane-head{display:flex;justify-content:space-between;font-size:12.5px;font-weight:600;color:var(--sub);padding:2px 4px}
.tcard{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:11px 12px;display:flex;flex-direction:column;gap:7px}
.pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:600}
.pill.muted{background:var(--muted);color:var(--sub)}
.pill.pri{background:var(--pri-s);color:var(--pri)}
.pill.ok{background:var(--ok-s);color:var(--ok)}
.pill.warn{background:var(--warn-s);color:var(--warn)}
.fchip{border:1px solid var(--border);background:var(--card);color:var(--sub);padding:4px 12px;border-radius:99px;font-size:12px;cursor:pointer}
.fchip.on{border-color:var(--pri);background:var(--pri-s);color:var(--pri);font-weight:600}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
label{display:block;font-size:11.5px;font-weight:500;color:var(--sub);margin-bottom:4px}
input,select,textarea{width:100%;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg);color:var(--fg);font:inherit;font-size:13px;margin-bottom:10px}
textarea{font-family:var(--mono);font-size:12px;resize:vertical}
.swatches{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0}
.swatch{width:24px;height:24px;border-radius:50%;cursor:pointer;border:2px solid transparent}
.swatch.on{border-color:var(--fg);transform:scale(1.1)}
.animals{display:flex;gap:5px;flex-wrap:wrap;margin:6px 0 10px}
.animal{padding:4px 8px;border-radius:8px;border:1px solid var(--border);background:var(--bg);cursor:pointer;font-size:15px}
.animal.on{border-color:var(--pri);background:var(--pri-s)}
pre.diff{padding:8px;border-radius:6px;background:var(--surface2);font:11px/1.45 var(--mono);overflow-x:auto;max-height:200px}
</style>
</head>
<body>
<div class="wrap">
  <div class="topbar">
    <div class="brand">
      <h1>Team Bot 智能体团队工作台</h1>
      <span id="toast" class="toast"></span>
    </div>
    <div class="row">
      <button class="btn sm" onclick="loadState(true)">刷新</button>
    </div>
  </div>
  <div class="subtabs">
    <button class="subtab active" data-tab="board" onclick="switchTab('board')">团队看板</button>
    <button class="subtab" data-tab="studio" onclick="switchTab('studio')">团队与角色</button>
    <button class="subtab" data-tab="projects" onclick="switchTab('projects')">项目</button>
  </div>
  <div id="view-board"></div>
  <div id="view-studio" class="hidden"></div>
  <div id="view-projects" class="hidden"></div>
</div>
<script>
let S=null, activeTab='board', teamFilter='', projFilter='', selRole='guide', selTeam='';
const esc=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
function avHtml(role, lg){
  const cls = lg ? 'av lg' : 'av';
  if(role && role.avatarUrl) return '<span class="'+cls+'" style="background:'+esc(role.avatarColor||'#3D8B6B')+'"><img src="'+esc(role.avatarUrl)+'" alt=""/></span>';
  const color = role?.avatarColor || (S?.avatarColors?.[Math.floor((role?.avatar||17)/20)]?.hex) || '#3D8B6B';
  const emoji = role?.avatarEmoji || (S?.avatarAnimals?.[(role?.avatar||17)%20]) || '🦄';
  return '<span class="'+cls+'" style="background:'+esc(color)+'">'+esc(emoji)+'</span>';
}
function toast(msg){const el=document.getElementById('toast');el.textContent=msg||'';if(msg)setTimeout(()=>{if(el.textContent===msg)el.textContent='';},4000);}
function switchTab(t){
  activeTab=t;
  document.querySelectorAll('.subtab').forEach(b=>b.classList.toggle('active',b.dataset.tab===t));
  ['board','studio','projects'].forEach(k=>document.getElementById('view-'+k).classList.toggle('hidden',k!==t));
  render();
}
async function doAction(surfaceId, actionId, dataModel={}){
  const res = await fetch('/ui/action',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({surfaceId,actionId,dataModel})});
  const j = await res.json();
  toast(j.notice || (j.ok?'完成':'操作失败'));
  await loadState(true);
}
async function uploadAvatar(roleId, input){
  const f = input.files && input.files[0];
  if(!f) return;
  if(f.size > ${MAX_AVATAR_BYTES}){ toast('图片超过 512 KiB 上限'); return; }
  const reader = new FileReader();
  reader.onload = async () => {
    const res = await fetch('/ui/api/roles/'+encodeURIComponent(roleId)+'/avatar',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({dataUrl:reader.result})
    });
    const j = await res.json();
    toast(j.notice || (j.ok?'头像已更新并同步':'上传失败'));
    await loadState(true);
  };
  reader.readAsDataURL(f);
}
async function loadState(renderNow){
  const r = await fetch('/ui/api/state');
  S = await r.json();
  if(!S.roles.some(x=>x.roleId===selRole)) selRole = (S.roles.find(x=>!x.isBuiltinGuide)||S.roles[0])?.roleId || 'guide';
  if(!S.teams.some(x=>x.teamId===selTeam)) selTeam = S.teams[0]?.teamId || '';
  if(renderNow) render();
}
function render(){
  if(!S) return;
  if(activeTab==='board') renderBoard();
  else if(activeTab==='studio') renderStudio();
  else renderProjects();
}
function renderProposalBanner(surfaceId){
  const p = (S.pendingProposals||[])[0];
  if(!p) return '';
  return '<div class="card pri"><div class="card-head"><h3>✨ AI 草案待确认</h3><span class="pill pri">确认后立即注册上线</span></div>'+
    '<p style="margin-bottom:10px">'+esc(p.summary)+'</p>'+
    '<div class="row"><button class="btn pri sm" onclick="doAction(\\''+surfaceId+'\\',\\'confirm_proposal:'+esc(p.proposalId)+'\\')">确认创建并上线</button>'+
    '<button class="btn sm" onclick="doAction(\\''+surfaceId+'\\',\\'dismiss_proposal:'+esc(p.proposalId)+'\\')">放弃</button></div></div>';
}
function renderBoard(){
  const el = document.getElementById('view-board');
  const guide = S.roles.find(r=>r.isBuiltinGuide);
  let html = renderProposalBanner('team-bot-board');
  if(S.isZeroRoleMode){
    html += '<div class="card pri"><div class="card-head"><h2>'+avHtml(guide)+' 欢迎来到 Team Bot · 零角色冷启动引导</h2><span class="pill pri">@guide 在线</span></div>'+
      '<p style="color:var(--sub);margin-bottom:12px">一句话让 AI 生成完整团队（含 Leader、成员、头像与 Prompt），或一键套用下方模板，也可以在聊天里直接 <code>@guide</code> 边聊边建角色。</p>'+
      '<textarea id="ob-brief" rows="2" placeholder="例如：帮我组建一个全栈独立开发团队，包含架构师 Leader、前端、后端和 QA"></textarea>'+
      '<div class="row" style="margin-bottom:8px"><button class="btn pri" onclick="doAction(\\'team-bot-board\\',\\'ai_generate_team\\',{aiTeamBrief:document.getElementById(\\'ob-brief\\').value})">AI 一句话生成团队</button>'+
      '<button class="btn" onclick="doAction(\\'team-bot-board\\',\\'ai_generate_role\\',{aiTeamBrief:document.getElementById(\\'ob-brief\\').value})">仅生成单个角色</button></div>'+
      '<div class="row">'+(S.starterBriefs||[]).map(p=>'<button class="fchip" onclick="doAction(\\'team-bot-board\\',\\'ai_starter_team:'+esc(p.id)+'\\')">✨ '+esc(p.label)+'</button>').join('')+'</div></div>';
    html += '<div class="grid3">'+S.templates.map(t=>'<div class="card"><div class="card-head"><h3>'+avHtml({avatar:t.avatar})+' '+esc(t.name)+'</h3><span class="pill muted">'+t.roleCount+' 角色</span></div>'+
      '<p style="font-size:12px;color:var(--sub);margin-bottom:12px">'+esc(t.tagline)+'</p>'+
      '<button class="btn pri sm" onclick="doAction(\\'team-bot-board\\',\\'apply_template:'+esc(t.templateId)+'\\')">一键启用</button></div>').join('')+'</div>';
    el.innerHTML = html;
    return;
  }
  const roleMap = Object.fromEntries(S.roles.map(r=>[r.roleId,r]));
  html += '<div class="row" style="margin-bottom:10px"><button class="fchip '+(teamFilter===''?'on':'')+'" onclick="teamFilter=\\'\\';renderBoard()">全部团队 ('+S.teams.length+')</button>'+
    S.teams.map(t=>'<button class="fchip '+(teamFilter===t.teamId?'on':'')+'" onclick="teamFilter=\\''+esc(t.teamId)+'\\';renderBoard()">'+esc(t.name)+'</button>').join('')+'</div>';
  const activeRoles = teamFilter ? (()=>{const t=S.teams.find(x=>x.teamId===teamFilter);return t?[t.leaderRoleId,...t.memberRoleIds].map(id=>roleMap[id]).filter(Boolean):[];})() : S.roles.filter(r=>!r.isBuiltinGuide);
  html += '<div class="grid3" style="margin-bottom:12px">'+activeRoles.map(r=>'<div class="card" style="margin-bottom:0"><div class="card-head"><h3>'+avHtml(r)+' @'+esc(r.roleId)+' · '+esc(r.displayName)+'</h3>'+
    '<span class="pill '+(r.activeJob?'pri':r.isLeader?'ok':'muted')+'">'+(r.activeJob?'执行中':r.isLeader?'Leader':'空闲')+'</span></div>'+
    '<div style="font-size:12px;color:var(--sub)">'+esc(r.title)+' · '+esc(r.displayLabel)+'</div></div>').join('')+'</div>';
  const tasks = (S.tasks||[]).filter(t=>(!teamFilter||t.teamId===teamFilter)&&(!projFilter||(projFilter==='__scratch__'?!t.projectPath:t.projectId===projFilter)));
  const lanes = [['backlog','待规划'],['developing','执行中'],['review','审查 / 待确认'],['done','已完成 / 异常']];
  html += '<div class="kanban">'+lanes.map(([k,lbl])=>{
    const items = tasks.filter(t=>t.lane===k);
    return '<div class="lane"><div class="lane-head"><span>'+lbl+'</span><span>'+items.length+'</span></div>'+
      (items.length===0?'<div style="font-size:12px;color:var(--sub);padding:12px;text-align:center">暂无任务</div>':items.map(t=>{
        const r = roleMap[t.roleId];
        return '<div class="tcard"><div class="row">'+avHtml(r)+'<strong style="font-size:13px">'+esc(t.title)+'</strong></div>'+
          '<div class="row"><span class="pill '+(t.verdict==='READY_TO_MERGE'?'warn':'muted')+'">'+esc(t.verdict||'@'+t.roleId)+'</span>'+(t.projectName?'<span class="pill pri">'+esc(t.projectName)+'</span>':'')+'</div>'+
          '<div style="font-size:12px;color:var(--sub)">'+esc(t.summary)+'</div>'+
          (t.diffSummary&&t.verdict==='READY_TO_MERGE'?'<pre class="diff">'+esc(t.diffSummary)+'</pre>':'')+
          '<div class="row">'+(t.verdict==='READY_TO_MERGE'?'<button class="btn pri sm" onclick="doAction(\\'team-bot-board\\',\\'merge_task:'+esc(t.runId)+'\\')">合并到基线</button><button class="btn sm" onclick="doAction(\\'team-bot-board\\',\\'retry_task:'+esc(t.runId)+'\\')">退回返工</button>':'')+
          (k==='backlog'?'<button class="btn pri sm" onclick="doAction(\\'team-bot-board\\',\\'dispatch_task:'+esc(t.runId)+'\\')">派单执行</button>':'')+'</div></div>';
      }).join(''))+'</div>';
  }).join('')+'</div>';
  el.innerHTML = html;
}
function renderStudio(){
  const el = document.getElementById('view-studio');
  const r = S.roles.find(x=>x.roleId===selRole) || S.roles[0];
  const cIdx = Math.floor((r.avatar||0)/20)%10, aIdx = (r.avatar||0)%20;
  let html = renderProposalBanner('team-bot-studio');
  html += '<div class="card"><div class="card-head"><h2>✨ AI 智能生成角色 / 团队</h2><span class="pill ok">预览确认后上线</span></div>'+
    '<textarea id="st-ai-brief" rows="2" placeholder="一句话描述：例如「招一个 Android UI 专家（狐狸头像）」或「组建内容运营团队」"></textarea>'+
    '<div class="row"><button class="btn pri sm" onclick="doAction(\\'team-bot-studio\\',\\'ai_generate_role\\',{aiBrief:document.getElementById(\\'st-ai-brief\\').value,aiTargetTeamId:selTeam})">AI 生成新角色</button>'+
    '<button class="btn pri sm" onclick="doAction(\\'team-bot-studio\\',\\'ai_generate_team\\',{aiBrief:document.getElementById(\\'st-ai-brief\\').value})">AI 组建新团队</button>'+
    S.templates.map(t=>'<button class="btn sm" onclick="doAction(\\'team-bot-studio\\',\\'apply_template:'+esc(t.templateId)+'\\')">+ '+esc(t.name)+'</button>').join('')+
    '</div></div>';

  const curTeam = (S.teams||[]).find(t=>t.teamId===selTeam) || (S.teams||[])[0];
  if(curTeam){
    const groups = S.groups||[];
    html += '<div class="card"><div class="card-head"><h2>团队编组与一键入群</h2><div class="row">'+
      S.teams.map(t=>'<button class="fchip '+(t.teamId===curTeam.teamId?'on':'')+'" onclick="selTeam=\\''+esc(t.teamId)+'\\';renderStudio()">'+esc(t.name)+'</button>').join('')+
      '</div></div><div style="font-size:12.5px;color:var(--sub);margin-bottom:10px">Leader: <code>@'+esc(curTeam.leaderRoleId)+'</code> · 成员: '+curTeam.memberRoleIds.map(id=>'<code>@'+esc(id)+'</code>').join(' ')+' · 自治上限 '+esc(curTeam.maxSteps||6)+' 步</div>'+
      '<div class="row"><button class="btn pri sm" onclick="doAction(\\'team-bot-studio\\',\\'create_team_group:'+esc(curTeam.teamId)+'\\')">一键建团队专属群</button>'+
      (groups.length>0?'<select id="st-grp-sel" style="width:auto;margin:0;padding:5px 8px">'+groups.map(g=>'<option value="'+esc(g.groupId)+'">'+esc(g.name)+'</option>').join('')+'</select><button class="btn sm" onclick="doAction(\\'team-bot-studio\\',\\'seat_team_in_group:'+esc(curTeam.teamId)+'\\',{editTeamTargetGroupId:document.getElementById(\\'st-grp-sel\\').value})">拉整队进该群</button>':'')+
      '</div></div>';
  }

  html += '<div class="card"><div class="card-head"><h2>角色档案与头像编辑</h2><div class="row">'+
    S.roles.map(x=>'<button class="fchip '+(x.roleId===selRole?'on':'')+'" onclick="selRole=\\''+esc(x.roleId)+'\\';renderStudio()">@'+esc(x.roleId)+'</button>').join('')+'</div></div>'+
    '<div class="row" style="margin-bottom:10px">'+avHtml(r,true)+
      '<div><strong>@'+esc(r.roleId)+' · '+esc(r.displayName)+'</strong><div style="font-size:12px;color:var(--sub)">支持动物+底色头像，或上传本地 PNG/JPG/WebP（≤512 KiB）</div>'+
      '<div class="row" style="margin-top:6px"><input type="file" accept="image/png,image/jpeg,image/webp,image/gif" style="width:auto;margin:0;padding:4px" onchange="uploadAvatar(\\''+esc(r.roleId)+'\\',this)"/>'+
      (r.avatarUrl?'<button class="btn sm" onclick="doAction(\\'team-bot-studio\\',\\'save_role_profile:'+esc(r.roleId)+'\\',{roleAvatarImage:\\'\\'})">清除自定义图片</button>':'')+'</div></div></div>'+
    '<div class="swatches">'+S.avatarColors.map((c,i)=>'<span class="swatch '+(i===cIdx?'on':'')+'" style="background:'+c.hex+'" title="'+c.name+'" onclick="doAction(\\'team-bot-studio\\',\\'save_role_profile:'+esc(r.roleId)+'\\',{roleAvatar:'+(i*20+aIdx)+'})"></span>').join('')+'</div>'+
    '<div class="animals">'+S.avatarAnimals.map((a,i)=>'<span class="animal '+(i===aIdx?'on':'')+'" onclick="doAction(\\'team-bot-studio\\',\\'save_role_profile:'+esc(r.roleId)+'\\',{roleAvatar:'+(cIdx*20+i)+'})">'+a+'</span>').join('')+'</div>'+
    '<div class="grid2"><div><label>显示名称</label><input id="ed-name" value="'+esc(r.displayName)+'"/></div><div><label>角色定位</label><input id="ed-title" value="'+esc(r.title)+'"/></div></div>'+
    '<label>职责描述</label><input id="ed-desc" value="'+esc(r.description)+'"/>'+
    '<label>System Prompt</label><textarea id="ed-prompt" rows="5">'+esc(r.prompt)+'</textarea>'+
    '<div class="row"><button class="btn pri" onclick="doAction(\\'team-bot-studio\\',\\'save_role_profile:'+esc(r.roleId)+'\\',{roleDisplayName:document.getElementById(\\'ed-name\\').value,roleTitle:document.getElementById(\\'ed-title\\').value,roleDesc:document.getElementById(\\'ed-desc\\').value,rolePrompt:document.getElementById(\\'ed-prompt\\').value})">保存角色档案</button>'+
    (!r.isBuiltinGuide?'<button class="btn danger" onclick="if(confirm(\\'确认删除 @'+esc(r.roleId)+'？\\'))doAction(\\'team-bot-studio\\',\\'delete_role:'+esc(r.roleId)+'\\')">删除角色</button>':'')+
    '</div></div>';
  el.innerHTML = html;
}
function renderProjects(){
  const el = document.getElementById('view-projects');
  el.innerHTML = '<div class="card"><div class="card-head"><h2>已关联项目 ('+S.projects.length+')</h2><button class="btn sm" onclick="doAction(\\'team-bot-projects\\',\\'sync_projects\\')">同步 T3 Code 项目</button></div>'+
    S.projects.map(p=>'<div class="tcard" style="margin-bottom:8px"><strong>'+esc(p.name)+'</strong><div style="font-size:12px;color:var(--sub)">'+esc(p.path)+' · 基线 '+esc(p.baseBranch)+(p.aliases.length?' · 别名：'+esc(p.aliases.join(', ')):'')+'</div></div>').join('')+'</div>';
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
