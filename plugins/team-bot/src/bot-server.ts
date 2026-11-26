// SPDX-License-Identifier: GPL-3.0-only

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { BotInboundEvent, BotOutboundMessage, BotSender, TeamOrchestrator } from "./orchestrator.ts";

const MAX_EVENT_BODY_BYTES = 256 * 1024;

export class HttpBotSender implements BotSender {
  private readonly hostBaseUrl: string;
  private readonly pluginToken: string;

  constructor(hostBaseUrl: string, pluginToken = "") {
    this.hostBaseUrl = hostBaseUrl.replace(/\/+$/, "");
    this.pluginToken = pluginToken;
  }

  async send(message: BotOutboundMessage): Promise<void> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.pluginToken) {
      headers.Authorization = `Bearer ${this.pluginToken}`;
    }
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
<title>Team Bot · 研发团队控制台</title>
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
.wrap{max-width:1240px;margin:0 auto;padding:18px 20px 36px}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px}
.brand{display:flex;align-items:center;gap:10px}
.brand h1{font-size:17px;font-weight:700;letter-spacing:-.01em}
.live-pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:99px;font-size:11.5px;font-weight:500;background:var(--pri-s);color:var(--pri);cursor:pointer;border:0}
.live-pill.paused{background:var(--muted);color:var(--sub)}
.dot{width:7px;height:7px;border-radius:99px;background:var(--ok)}
.live-pill.paused .dot{background:var(--sub)}
.subtabs{display:inline-flex;gap:4px;background:var(--muted);padding:4px;border-radius:10px;margin-bottom:14px;flex-wrap:wrap}
.subtab{border:0;background:transparent;color:var(--sub);padding:6px 14px;border-radius:8px;cursor:pointer;font:inherit;font-size:13px;font-weight:500}
.subtab.active{background:var(--card);color:var(--fg);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.08)}
.bar-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.btn{display:inline-flex;align-items:center;gap:5px;padding:6px 13px;border-radius:99px;border:1px solid var(--border);background:var(--card);color:var(--fg);cursor:pointer;font:inherit;font-size:12.5px;font-weight:500}
.btn:hover{filter:brightness(1.04)}
.btn.pri{background:var(--pri);color:var(--on-pri);border-color:var(--pri)}
.btn.danger{border-color:var(--err);color:var(--err);background:var(--err-s)}
.btn.sm{padding:4px 10px;font-size:11.5px}
.btn:disabled{opacity:.45;cursor:not-allowed}
.toast{font-size:12px;color:var(--ok);margin-right:4px}
.hidden{display:none!important}
.filterbar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:14px}
.fchip{border:1px solid var(--border);background:var(--card);color:var(--sub);padding:4px 12px;border-radius:99px;font-size:12px;cursor:pointer}
.fchip.on{border-color:var(--pri);background:var(--pri-s);color:var(--pri);font-weight:600}

.stations{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-bottom:14px}
@media(max-width:760px){.stations{grid-template-columns:1fr}}
.station{background:var(--card);border:1px solid var(--border);border-radius:var(--r);padding:12px 14px;display:flex;flex-direction:column;gap:6px}
.station.working{border-color:var(--pri)}
.station.reviewing{border-color:var(--warn)}
.st-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
.st-name{font-weight:600;font-size:13.5px}
.st-meta{font-family:var(--mono);font-size:11.5px;color:var(--sub);word-break:break-word}
.pill{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:99px;font-size:11px;font-weight:600;width:fit-content}
.pill.muted{background:var(--muted);color:var(--sub)}
.pill.pri{background:var(--pri-s);color:var(--pri)}
.pill.ok{background:var(--ok-s);color:var(--ok)}
.pill.warn{background:var(--warn-s);color:var(--warn)}
.pill.err{background:var(--err-s);color:var(--err)}

.composer{background:var(--card);border:1px solid var(--pri);border-radius:var(--r);padding:14px 16px;margin-bottom:16px}
.composer h3{font-size:13.5px;font-weight:600;margin-bottom:10px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.grid3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px}
@media(max-width:680px){.grid2,.grid3{grid-template-columns:1fr}}
label{display:block;font-size:11.5px;font-weight:500;color:var(--sub);margin-bottom:4px}
input,select,textarea{width:100%;padding:8px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg);color:var(--fg);font:inherit;font-size:13px;margin-bottom:10px}
textarea{font-family:var(--mono);font-size:12.5px;line-height:1.55;resize:vertical}

.kanban{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;align-items:start}
@media(max-width:1060px){.kanban{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:640px){.kanban{grid-template-columns:1fr}}
.lane{background:var(--surface2);border:1px solid var(--border);border-radius:var(--r);padding:10px;display:flex;flex-direction:column;gap:8px;min-height:140px}
.lane-head{display:flex;align-items:center;justify-content:space-between;padding:2px 4px 4px;font-size:12.5px;font-weight:600;color:var(--sub)}
.lane-count{font-size:11px;padding:1px 7px;border-radius:99px;background:var(--muted);color:var(--sub)}
.tcard{background:var(--card);border:1px solid var(--border);border-radius:10px;padding:11px 12px;display:flex;flex-direction:column;gap:7px}
.tcard-title{font-weight:600;font-size:13px;line-height:1.35}
.tcard-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11.5px;color:var(--sub)}
.tcard-sum{font-size:12px;color:var(--sub);line-height:1.45;word-break:break-word}
.prog-track{height:4px;border-radius:99px;background:var(--muted);overflow:hidden}
.prog-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,var(--pri),var(--ok))}
details.tl{background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:6px 9px}
details.tl summary{cursor:pointer;font-size:11.5px;color:var(--sub);list-style:none;display:flex;justify-content:space-between}
.tl-list{margin-top:6px;padding-top:6px;border-top:1px solid var(--border);display:flex;flex-direction:column;gap:4px;font-size:11.5px;color:var(--sub)}
pre.diff{margin-top:6px;padding:8px;border-radius:6px;background:var(--surface2);font:11px/1.45 var(--mono);overflow-x:auto;white-space:pre;max-height:220px}
.tcard-foot{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;padding-top:4px;border-top:1px solid var(--border)}
.empty-lane{font-size:12px;color:var(--sub);padding:14px 6px;text-align:center}

.card{background:var(--card);border:1px solid var(--border);border-radius:var(--r);padding:15px 17px;margin-bottom:12px}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap}
.card-head h2{font-size:14px;font-weight:600}
.skill-grid{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 12px}
.skill-chip{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:8px;border:1px solid var(--border);background:var(--bg);font-size:12px;cursor:pointer;user-select:none}
.skill-chip.on{border-color:var(--pri);background:var(--pri-s);color:var(--pri);font-weight:500}
.skill-chip input{width:auto;margin:0}
.switch-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:4px 0}
.adv{border:1px solid var(--border);border-radius:8px;padding:8px 12px;background:var(--bg);margin-top:6px}
.adv summary{cursor:pointer;font-size:12px;font-weight:500;color:var(--sub)}
.adv-body{margin-top:10px}
.footbar{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin-top:10px}
a.tlink{color:var(--pri);text-decoration:none;font-size:11.5px;font-weight:500}
a.tlink:hover{text-decoration:underline}
</style>
</head>
<body>
<div class="wrap">
  <div class="topbar">
    <div class="brand">
      <h1>Team Bot 研发团队</h1>
      <button class="live-pill" id="live-pill" onclick="toggleLive()"><span class="dot"></span><span id="live-label">自动刷新 3s</span></button>
    </div>
    <div class="bar-actions">
      <span class="toast" id="global-toast"></span>
      <button class="btn pri" onclick="toggleComposer()">+ 新建任务</button>
      <button class="btn" onclick="loadState(true)">刷新</button>
      <button class="btn danger hidden" id="btn-stop-all" onclick="doAction('team-bot-board','stop_all_jobs',{})">停止全部</button>
    </div>
  </div>

  <div class="subtabs">
    <button class="subtab active" id="tab-board" onclick="switchTab('board')">团队看板</button>
    <button class="subtab" id="tab-projects" onclick="switchTab('projects')">项目</button>
    <button class="subtab" id="tab-prompts" onclick="switchTab('prompts')">角色与 Prompt</button>
    <button class="subtab" id="tab-settings" onclick="switchTab('settings')">智能体与模型</button>
  </div>

  <!-- VIEW 1: 4-Stage Kanban -->
  <section id="view-board">
    <div id="composer-box" class="composer hidden">
      <h3>新建研发任务（可选所属项目，同步群聊并写入看板）</h3>
      <label>任务标题</label>
      <input id="nt-title" placeholder="例如：新增导出 Markdown 报表功能并补齐单元测试"/>
      <label>需求说明 / 验收标准</label>
      <textarea id="nt-prompt" rows="3" placeholder="描述目标文件、约束条件或测试要求…"></textarea>
      <div class="grid3">
        <div>
          <label>所属项目（可选）</label>
          <select id="nt-proj"></select>
        </div>
        <div>
          <label>首棒负责人</label>
          <select id="nt-role"></select>
        </div>
        <div>
          <label>同步通知会话</label>
          <select id="nt-conv"></select>
        </div>
      </div>
      <div class="footbar">
        <button class="btn" onclick="toggleComposer(false)">取消</button>
        <button class="btn" onclick="submitNewTask(false)">加入待规划</button>
        <button class="btn pri" onclick="submitNewTask(true)">立即派单执行</button>
      </div>
    </div>

    <div class="stations" id="stations-grid"></div>
    <div class="filterbar" id="project-filterbar"></div>
    <div class="kanban" id="kanban-grid"></div>
    <div class="footbar">
      <button class="btn sm hidden" id="btn-clear-done" onclick="doAction('team-bot-board','clear_done_tasks',{})">清理已完成</button>
    </div>
  </section>

  <!-- VIEW 2: Projects (First-class) -->
  <section id="view-projects" class="hidden">
    <div class="card" style="background:var(--surface2)">
      <div style="font-size:12.5px;color:var(--sub)">项目一等公民：不绑死任何角色或群聊。在任意 1:1 或群聊里使用 <code>#项目名</code> / <code>#别名</code> 或自然语言提及项目，<code>@chief</code> 自动识别并隔离线程。</div>
    </div>
    <div id="projects-list"></div>
    <div class="card">
      <details id="add-proj-details">
        <summary style="cursor:pointer;font-weight:600;font-size:13.5px">+ 添加本地仓库项目（自动注册到 T3 Code）</summary>
        <div style="margin-top:12px">
          <label>本地仓库绝对路径</label>
          <input id="np-path" placeholder="/Users/yourname/code/my-project"/>
          <div class="grid3">
            <div><label>项目名称（留空取目录名）</label><input id="np-name" placeholder="my-project"/></div>
            <div><label>聊天别名（逗号分隔）</label><input id="np-aliases" placeholder="例如：榫卯, tenon"/></div>
            <div><label>默认基线分支</label><input id="np-branch" value="main"/></div>
          </div>
          <label>项目专属规则（可选）</label>
          <textarea id="np-inst" rows="2" placeholder="测试命令、禁止修改的目录等…"></textarea>
          <div class="footbar"><button class="btn pri" onclick="addProject()">添加项目</button></div>
        </div>
      </details>
    </div>
    <div class="footbar">
      <button class="btn" onclick="doAction('team-bot-projects','sync_projects',{})">同步 T3 Code 项目</button>
    </div>
  </section>

  <!-- VIEW 3: Role Prompts & Skills -->
  <section id="view-prompts" class="hidden">
    <div class="card">
      <div class="switch-row">
        <div>
          <div style="font-weight:600;font-size:13.5px">自动读取仓库 AGENTS.md / CLAUDE.md</div>
          <div style="font-size:12px;color:var(--sub)">任务关联项目时，默认将根目录规范注入各角色上下文</div>
        </div>
        <input type="checkbox" id="chk-agents-md" style="width:18px;height:18px;margin:0"/>
      </div>
    </div>
    <div id="prompts-roles"></div>
    <div class="card">
      <details>
        <summary style="cursor:pointer;font-weight:600;font-size:13.5px">+ 新建自定义 Skill（可复用到任意角色）</summary>
        <div style="margin-top:12px">
          <div class="grid2">
            <div><label>Skill 名称</label><input id="sk-name" placeholder="例如：禁止改动数据库迁移"/></div>
            <div><label>创建后默认挂载给</label><select id="sk-role"></select></div>
          </div>
          <label>规则说明</label>
          <textarea id="sk-content" rows="3" placeholder="输入具体约束说明…"></textarea>
          <div class="footbar"><button class="btn pri" onclick="createCustomSkill()">创建 Skill</button></div>
        </div>
      </details>
    </div>
    <div class="footbar">
      <button class="btn pri" onclick="savePrompts()">保存 Prompt 与 Skill</button>
    </div>
  </section>

  <!-- VIEW 4: 2-Level Cascaded Agent -> Model -->
  <section id="view-settings" class="hidden">
    <div class="card" style="background:var(--surface2)">
      <div style="font-size:12.5px;color:var(--sub)" id="def-hint">未单独覆盖时，角色自动继承全局/插件默认智能体与模型。</div>
    </div>
    <div id="settings-roles"></div>
    <div class="card">
      <details class="adv" style="border:0;padding:0;background:transparent">
        <summary>全局编排高级设置（最大交接棒数）</summary>
        <div class="adv-body">
          <label>单次流水线最大交接轮数</label>
          <select id="inp-hops">
            <option value="2">2 轮（轻量单次审查）</option>
            <option value="4">4 轮（标准开发 + 审查，推荐）</option>
            <option value="6">6 轮（复杂需求多轮返工）</option>
            <option value="8">8 轮（深度迭代）</option>
            <option value="12">12 轮（上限）</option>
          </select>
        </div>
      </details>
    </div>
    <div class="footbar">
      <button class="btn" onclick="doAction('team-bot-settings','refresh_models',{})">同步真实模型</button>
      <button class="btn pri" onclick="saveSettings()">保存角色配置</button>
    </div>
  </section>
</div>
<script>
let state = null;
let activeTab = 'board';
let projectFilter = '';
let activeProjectId = '';
let activePromptRole = '';
let promptDrafts = {};
let skillDrafts = {};
let autoRefresh = true;
let dirtyProjects = false;
let dirtyPrompts = false;
let dirtySettings = false;

function esc(s){return String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]))}
function fmtClock(ts){
  if(!ts)return '';
  const d=new Date(ts);
  return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0')+':'+String(d.getSeconds()).padStart(2,'0');
}
function toast(msg){
  const el=document.getElementById('global-toast');
  el.textContent=msg||'';
  if(msg)setTimeout(()=>{if(el.textContent===msg)el.textContent='';},4000);
}
function switchTab(t){
  activeTab=t;
  for(const k of ['board','projects','prompts','settings']){
    document.getElementById('view-'+k).classList.toggle('hidden',k!==t);
    document.getElementById('tab-'+k).classList.toggle('active',k===t);
  }
  if(state){
    if(t==='projects'&&!dirtyProjects)renderProjects();
    if(t==='prompts'&&!dirtyPrompts)renderPrompts();
    if(t==='settings'&&!dirtySettings)renderSettings();
  }
}
function toggleLive(){
  autoRefresh=!autoRefresh;
  document.getElementById('live-pill').classList.toggle('paused',!autoRefresh);
  document.getElementById('live-label').textContent=autoRefresh?'自动刷新 3s':'已暂停刷新';
}
function toggleComposer(force){
  const box=document.getElementById('composer-box');
  const show=typeof force==='boolean'?force:box.classList.contains('hidden');
  box.classList.toggle('hidden',!show);
}

async function doAction(surfaceId,actionId,dataModel){
  const res=await fetch('/ui/action',{
    method:'POST',
    headers:{'Content-Type':'application/json'},
    body:JSON.stringify({surfaceId,actionId,dataModel})
  });
  const out=await res.json();
  toast(out.notice||'已更新');
  dirtyProjects=false;
  dirtyPrompts=false;
  dirtySettings=false;
  await loadState(true);
}

async function loadState(forceRerender=false){
  const res=await fetch('/ui/api/state');
  state=await res.json();
  renderBoard();
  if(forceRerender||(!dirtyProjects&&activeTab==='projects'))renderProjects();
  if(forceRerender||(!dirtyPrompts&&activeTab==='prompts'))renderPrompts();
  if(forceRerender||(!dirtySettings&&activeTab==='settings'))renderSettings();
}

function setProjectFilter(f){
  projectFilter=f;
  renderBoard();
}

function renderBoard(){
  if(!state)return;
  const jobs=state.activeJobs||[];
  document.getElementById('btn-stop-all').classList.toggle('hidden',jobs.length===0);

  const projects=state.projects||[];
  const ntProj=document.getElementById('nt-proj');
  const prevProj=ntProj.value;
  ntProj.innerHTML='<option value="">不指定（无项目 / 由 @chief 自动识别）</option>'+
    projects.map(p=>'<option value="'+esc(p.id)+'">'+esc(p.name+(p.aliases&&p.aliases.length?'（'+p.aliases.join('/')+'）':''))+'</option>').join('');
  if(prevProj&&Array.from(ntProj.options).some(o=>o.value===prevProj))ntProj.value=prevProj;

  const convs=state.conversations||[];
  const ntConv=document.getElementById('nt-conv');
  const prevConv=ntConv.value;
  ntConv.innerHTML=(convs.length?convs:['group:team-board']).map(c=>'<option value="'+esc(c)+'">'+esc(c)+'</option>').join('');
  if(prevConv&&Array.from(ntConv.options).some(o=>o.value===prevConv))ntConv.value=prevConv;

  const roles=state.roles||[];
  const ntRole=document.getElementById('nt-role');
  const prevRole=ntRole.value;
  ntRole.innerHTML=roles.map(r=>'<option value="'+esc(r.roleId)+'">@'+esc(r.roleId)+' · '+esc(r.displayName)+'</option>').join('');
  if(prevRole&&Array.from(ntRole.options).some(o=>o.value===prevRole))ntRole.value=prevRole;

  document.getElementById('stations-grid').innerHTML=roles.map(r=>{
    const active=r.activeJob;
    const isRev=active&&r.roleId==='reviewer';
    const cls=active?(isRev?'station reviewing':'station working'):'station';
    const sec=active?Math.max(1,Math.round((Date.now()-active.startedAt)/1000)):0;
    const badge=active?(isRev?'<span class="pill warn">● 审查中 '+sec+'s</span>':'<span class="pill pri">● 工作中 '+sec+'s</span>'):'<span class="pill muted">● 空闲</span>';
    const src=r.isOverridden?'<span class="pill pri">已覆盖</span>':'<span class="pill muted">跟随默认</span>';
    return '<div class="'+cls+'"><div class="st-head"><span class="st-name">@'+esc(r.roleId)+' · '+esc(r.displayName)+'</span>'+badge+'</div>'+
      '<div class="st-meta">'+esc(r.displayLabel||'-')+'</div><div>'+src+'</div></div>';
  }).join('');

  // Project filter bar
  const fbar=document.getElementById('project-filterbar');
  fbar.innerHTML='<button class="fchip'+(projectFilter===''?' on':'')+'" onclick="setProjectFilter(\\'\\')">全部项目</button>'+
    '<button class="fchip'+(projectFilter==='__scratch__'?' on':'')+'" onclick="setProjectFilter(\\'__scratch__\\')">无项目</button>'+
    projects.map(p=>'<button class="fchip'+(projectFilter===p.id?' on':'')+'" onclick="setProjectFilter(\\''+esc(p.id)+'\\')">'+esc(p.name)+'</button>').join('');

  const allTasks=state.tasks||[];
  const tasks=projectFilter==='__scratch__'
    ? allTasks.filter(t=>!t.projectId)
    : projectFilter
      ? allTasks.filter(t=>t.projectId===projectFilter)
      : allTasks;

  const lanes=[
    {id:'backlog',title:'待规划 / 排队',empty:'暂无待规划任务，点右上角「+ 新建任务」或在聊天里 @chief'},
    {id:'developing',title:'开发中',empty:'当前无进行中的开发任务'},
    {id:'review',title:'审查 / 待确认',empty:'当前无待审查或待人工合并的任务'},
    {id:'done',title:'已完成 / 异常',empty:'尚无已完成记录'}
  ];
  document.getElementById('kanban-grid').innerHTML=lanes.map(l=>{
    const items=tasks.filter(t=>t.lane===l.id);
    const body=items.length?items.map(t=>renderTaskCard(t,l.id)).join(''):'<div class="empty-lane">'+esc(l.empty)+'</div>';
    return '<div class="lane"><div class="lane-head"><span>'+esc(l.title)+'</span><span class="lane-count">'+items.length+'</span></div>'+body+'</div>';
  }).join('');
  document.getElementById('btn-clear-done').classList.toggle('hidden',!allTasks.some(t=>t.lane==='done'));
}

function renderTaskCard(t,lane){
  const v=t.verdict||'';
  const pillCls=(v==='MERGED'||v==='PASS'||v==='APPROVED'||v==='DONE')?'ok':(v==='READY_TO_MERGE'?'warn':(v==='HALTED_MAX_HOPS'||v==='FAILED'||v==='CANCELLED')?'err':(lane==='review'?'warn':lane==='developing'?'pri':'muted'));
  const pillTxt=v==='READY_TO_MERGE'?'待人工合并':(v==='MERGED'?'已合并':(v||('@'+t.roleId)));
  const projBadge=t.projectName?'<span class="pill muted">'+esc(t.projectName)+'</span>':'';
  const pct=Math.min(95,Math.max(20,Math.round(((t.hops||1)/Math.max(1,t.maxHops||4))*100)));
  const prog=(lane==='developing'||(lane==='review'&&v!=='READY_TO_MERGE'))?'<div class="prog-track"><div class="prog-fill" style="width:'+pct+'%"></div></div>':'';
  const diffHtml=t.diffSummary?'<details class="tl"><summary><span>查看改动与 Diff</span><span>展开 ▾</span></summary><pre class="diff">'+esc(t.diffSummary)+'</pre></details>':'';
  const tl=(t.timeline||[]);
  const tlHtml=tl.length?'<details class="tl"><summary><span>交接时间线（'+tl.length+' 步）</span><span>展开 ▾</span></summary><div class="tl-list">'+
    tl.map(s=>'<div>'+esc(fmtClock(s.at))+' · <b>'+esc(s.actor)+'</b> · '+esc(s.summary)+'</div>').join('')+'</div></details>':'';
  const ext=t.externalRef&&/^https?:\\/\\//.test(t.externalRef)?'<a class="tlink" target="_blank" href="'+esc(t.externalRef)+'">T3 线程 ↗</a>':'';
  const proj=(state.projects||[]).find(p=>p.id===t.projectId);
  const baseBranch=(proj&&proj.baseBranch)||'main';
  let btns='';
  if(lane==='backlog')btns='<button class="btn sm pri" onclick="doAction(\\'team-bot-board\\',\\'dispatch_task:'+esc(t.runId)+'\\',{})">派单执行 ›</button>';
  else if(lane==='developing')btns='<button class="btn sm danger" onclick="doAction(\\'team-bot-board\\',\\'stop_task:'+esc(t.runId)+'\\',{})">中止</button>';
  else if(lane==='review'&&v==='READY_TO_MERGE'&&t.branch)btns='<button class="btn sm pri" onclick="doAction(\\'team-bot-board\\',\\'merge_task:'+esc(t.runId)+'\\',{})">合并到 '+esc(baseBranch)+'</button><button class="btn sm" onclick="doAction(\\'team-bot-board\\',\\'archive_task:'+esc(t.runId)+'\\',{})">仅归档</button><button class="btn sm" onclick="retryWithFeedback(\\''+esc(t.runId)+'\\')">退回</button>';
  else if(lane==='review')btns='<button class="btn sm pri" onclick="doAction(\\'team-bot-board\\',\\'approve_task:'+esc(t.runId)+'\\',{})">确认通过</button><button class="btn sm" onclick="retryWithFeedback(\\''+esc(t.runId)+'\\')">退回</button>';
  else if(v!=='MERGED'&&v!=='PASS'&&v!=='APPROVED'&&v!=='DONE')btns='<button class="btn sm pri" onclick="retryWithFeedback(\\''+esc(t.runId)+'\\')">重试返工</button>';
  return '<div class="tcard">'+
    '<div class="tcard-title">'+esc(t.title)+'</div>'+
    '<div class="tcard-row"><span class="pill '+pillCls+'">'+esc(pillTxt)+'</span>'+projBadge+'<span>'+esc((t.hops||0)+'/'+(t.maxHops||4)+' 棒')+'</span></div>'+
    prog+
    (t.summary?'<div class="tcard-sum">'+esc(t.summary)+'</div>':'')+
    diffHtml+
    tlHtml+
    '<div class="tcard-foot"><span style="font-size:11px;color:var(--sub)">'+esc(t.branch||t.conversationId)+'</span><div style="display:flex;gap:6px;align-items:center">'+ext+btns+'</div></div>'+
  '</div>';
}

async function retryWithFeedback(runId){
  const fb=window.prompt('可选：输入给 @coder 的返工修改意见（留空直接重试）：','');
  if(fb===null)return;
  await doAction('team-bot-board','retry_task:'+runId,{feedback:fb});
}

async function submitNewTask(autoStart){
  const title=document.getElementById('nt-title').value.trim();
  const prompt=document.getElementById('nt-prompt').value.trim();
  if(!title&&!prompt){toast('请先填写任务标题或说明');return;}
  await doAction('team-bot-board',autoStart?'create_and_dispatch_task':'create_task',{
    new_task_title:title,
    new_task_prompt:prompt,
    new_task_project:document.getElementById('nt-proj').value,
    new_task_conversation:document.getElementById('nt-conv').value,
    new_task_role:document.getElementById('nt-role').value,
    autoStart
  });
  document.getElementById('nt-title').value='';
  document.getElementById('nt-prompt').value='';
  toggleComposer(false);
}

function selectProjectTab(id){activeProjectId=id;renderProjects();}
function renderProjects(){
  if(!state)return;
  const projects=state.projects||[];
  if(!projects.length){
    document.getElementById('projects-list').innerHTML='<div class="card" style="color:var(--sub)">暂无项目，请展开下方添加本地仓库或点击同步 T3 Code 项目。</div>';
    document.getElementById('add-proj-details').open=true;
    return;
  }
  if(!activeProjectId||!projects.some(p=>p.id===activeProjectId))activeProjectId=projects[0].id;
  const p=projects.find(x=>x.id===activeProjectId)||projects[0];
  const pills='<div class="subtabs" style="margin-bottom:12px">'+projects.map(x=>
    '<button class="subtab'+(x.id===p.id?' active':'')+'" onclick="selectProjectTab(\\''+esc(x.id)+'\\')">'+esc(x.name)+'</button>'
  ).join('')+'</div>';
  document.getElementById('projects-list').innerHTML='<div class="card">'+pills+
    '<div class="card-head"><h2>'+esc(p.name)+'</h2><span class="pill muted">#'+esc(p.id)+'</span></div>'+
    '<div style="font:12px var(--mono);color:var(--sub);margin-bottom:10px">'+esc(p.path)+'</div>'+
    '<div class="grid3">'+
      '<div><label>项目名称</label><input id="ep-name" value="'+esc(p.name)+'" oninput="dirtyProjects=true"/></div>'+
      '<div><label>聊天别名（逗号分隔）</label><input id="ep-aliases" value="'+esc((p.aliases||[]).join(', '))+'" placeholder="榫卯, tenon" oninput="dirtyProjects=true"/></div>'+
      '<div><label>默认基线分支</label><input id="ep-branch" value="'+esc(p.baseBranch||'main')+'" oninput="dirtyProjects=true"/></div>'+
    '</div>'+
    '<div class="switch-row" style="margin-bottom:8px"><span style="font-size:12.5px">自动读取仓库根目录 AGENTS.md / CLAUDE.md</span><input type="checkbox" id="ep-agents"'+(p.autoReadAgentsMd?' checked':'')+' style="width:18px;height:18px;margin:0" onchange="dirtyProjects=true"/></div>'+
    '<label>项目专属规则 / 补充说明</label><textarea id="ep-inst" rows="3" oninput="dirtyProjects=true">'+esc(p.instructions||'')+'</textarea>'+
    '<div class="footbar"><button class="btn danger sm" onclick="doAction(\\'team-bot-projects\\',\\'delete_project:'+esc(p.id)+'\\',{})">移出列表</button><button class="btn pri" onclick="saveActiveProject(\\''+esc(p.id)+'\\')">保存项目配置</button></div></div>';
}

async function saveActiveProject(id){
  const dm={};
  dm['proj_'+id+'_name']=document.getElementById('ep-name').value;
  dm['proj_'+id+'_aliases']=document.getElementById('ep-aliases').value;
  dm['proj_'+id+'_branch']=document.getElementById('ep-branch').value;
  dm['proj_'+id+'_agents_md']=document.getElementById('ep-agents').checked;
  dm['proj_'+id+'_instructions']=document.getElementById('ep-inst').value;
  await doAction('team-bot-projects','save_project:'+id,dm);
}

async function addProject(){
  await doAction('team-bot-projects','add_project',{
    new_project_path:document.getElementById('np-path').value,
    new_project_name:document.getElementById('np-name').value,
    new_project_aliases:document.getElementById('np-aliases').value,
    new_project_branch:document.getElementById('np-branch').value,
    new_project_instructions:document.getElementById('np-inst').value,
    new_project_agents_md:true
  });
  document.getElementById('np-path').value='';
  document.getElementById('np-name').value='';
  document.getElementById('np-aliases').value='';
  document.getElementById('np-inst').value='';
}

function selectPromptRole(roleId){captureCurrentPromptDraft();activePromptRole=roleId;renderPrompts();}
function captureCurrentPromptDraft(){
  const ta=document.querySelector('[data-prompt-role]');
  if(ta){promptDrafts[ta.getAttribute('data-prompt-role')]=ta.value;}
  if(activePromptRole){
    const chks=document.querySelectorAll('[data-skill-role="'+activePromptRole+'"]');
    if(chks.length){
      const ids=[];
      chks.forEach(c=>{if(c.checked)ids.push(c.getAttribute('data-skill-id'));});
      skillDrafts[activePromptRole]=ids;
    }
  }
}
function renderPrompts(){
  if(!state)return;
  document.getElementById('chk-agents-md').checked=Boolean(state.autoReadRepoAgentsMd);
  document.getElementById('chk-agents-md').onchange=()=>{dirtyPrompts=true;};
  const skills=state.skills||[];
  const roles=state.roles||[];
  if(!dirtyPrompts){
    promptDrafts={};skillDrafts={};
    for(const r of roles){promptDrafts[r.roleId]=r.prompt||'';skillDrafts[r.roleId]=[...(r.enabledSkills||[])];}
  }
  if(!activePromptRole||!roles.some(r=>r.roleId===activePromptRole))activePromptRole=roles[0]?roles[0].roleId:'';
  document.getElementById('sk-role').innerHTML='<option value="">仅加入 Skill 库</option>'+
    roles.map(r=>'<option value="'+esc(r.roleId)+'">@'+esc(r.roleId)+' · '+esc(r.displayName)+'</option>').join('');
  const r=roles.find(x=>x.roleId===activePromptRole)||roles[0];
  if(!r){document.getElementById('prompts-roles').innerHTML='';return;}
  const pills='<div class="subtabs" style="margin-bottom:12px">'+roles.map(x=>
    '<button class="subtab'+(x.roleId===r.roleId?' active':'')+'" onclick="selectPromptRole(\\''+esc(x.roleId)+'\\')">@'+esc(x.roleId)+' · '+esc(x.displayName)+'</button>'
  ).join('')+'</div>';
  const enabled=new Set(skillDrafts[r.roleId]||r.enabledSkills||[]);
  const chips=skills.map(s=>{
    const on=enabled.has(s.id);
    const del=!s.builtin?' <span title="删除" style="color:var(--err);margin-left:4px" onclick="event.preventDefault();event.stopPropagation();doAction(\\'team-bot-prompts\\',\\'delete_custom_skill:'+esc(s.id)+'\\',{})">×</span>':'';
    return '<label class="skill-chip'+(on?' on':'')+'"><input type="checkbox" data-skill-role="'+esc(r.roleId)+'" data-skill-id="'+esc(s.id)+'"'+(on?' checked':'')+' onchange="dirtyPrompts=true;this.parentElement.classList.toggle(\\'on\\',this.checked);captureCurrentPromptDraft()"/>'+esc(s.name)+del+'</label>';
  }).join('');
  const curText=promptDrafts[r.roleId]!==undefined?promptDrafts[r.roleId]:(r.prompt||'');
  document.getElementById('prompts-roles').innerHTML='<div class="card">'+pills+
    '<div class="card-head"><h2>@'+esc(r.roleId)+' · '+esc(r.displayName)+'</h2>'+
    '<div style="display:flex;gap:8px;align-items:center"><span class="pill '+(r.promptCustomized?'pri':'muted')+'">'+(r.promptCustomized?'已自定义':'内置默认')+'</span>'+
    '<button class="btn sm" onclick="doAction(\\'team-bot-prompts\\',\\'reset_prompt_'+esc(r.roleId)+'\\',{})">恢复默认</button></div></div>'+
    '<label>系统提示词（System Prompt）</label>'+
    '<textarea rows="8" data-prompt-role="'+esc(r.roleId)+'" oninput="dirtyPrompts=true;captureCurrentPromptDraft()">'+esc(curText)+'</textarea>'+
    '<label>挂载 Skills（勾选即注入上下文）</label><div class="skill-grid">'+chips+'</div></div>';
}

async function savePrompts(){
  captureCurrentPromptDraft();
  const dm={autoReadRepoAgentsMd:document.getElementById('chk-agents-md').checked};
  for(const r of (state.roles||[])){
    dm['prompt_'+r.roleId]=promptDrafts[r.roleId]!==undefined?promptDrafts[r.roleId]:(r.prompt||'');
    dm['skills_'+r.roleId]=skillDrafts[r.roleId]!==undefined?skillDrafts[r.roleId]:(r.enabledSkills||[]);
  }
  await doAction('team-bot-prompts','save_prompts',dm);
}

async function createCustomSkill(){
  const name=document.getElementById('sk-name').value.trim();
  const content=document.getElementById('sk-content').value.trim();
  const role=document.getElementById('sk-role').value;
  if(!name||!content){toast('请填写 Skill 名称与规则说明');return;}
  await doAction('team-bot-prompts','add_custom_skill',{new_skill_name:name,new_skill_content:content,new_skill_role:role});
  document.getElementById('sk-name').value='';
  document.getElementById('sk-content').value='';
}

function buildModelOptionsHtml(agentKey,curModelKey){
  const catalog=(state&&state.agentCatalog)||[];
  const defModel=(state&&state.defaultAgent&&state.defaultAgent.model)||'引擎默认';
  let html='<option value=""'+(!curModelKey?' selected':'')+'>跟随默认模型（'+esc(defModel)+'）</option>';
  const agents=agentKey?catalog.filter(a=>a.key===agentKey):catalog;
  const seen=new Set(['']);
  for(const a of agents){
    for(const m of (a.models||[])){
      if(!m.value||seen.has(m.value))continue;
      seen.add(m.value);
      const lbl=agentKey?m.label:(a.label+' · '+m.label);
      html+='<option value="'+esc(m.value)+'"'+(curModelKey===m.value?' selected':'')+'>'+esc(lbl)+'</option>';
    }
  }
  if(curModelKey&&!seen.has(curModelKey)){
    html+='<option value="'+esc(curModelKey)+'" selected>当前已配置：'+esc(curModelKey)+'</option>';
  }
  return html;
}

function onAgentChange(roleId){
  dirtySettings=true;
  const agSel=document.querySelector('[data-k="role_'+roleId+'_agent"]');
  const mdSel=document.querySelector('[data-k="role_'+roleId+'_model"]');
  mdSel.innerHTML=buildModelOptionsHtml(agSel.value,'');
}

function renderSettings(){
  if(!state)return;
  const def=state.defaultAgent||{};
  const defSummary=state.effectiveDefaultSummary||((def.provider||def.runner||'自动')+' · '+(def.model||'引擎默认'));
  document.getElementById('def-hint').textContent='未单独覆盖时，角色自动继承全局/插件默认（'+defSummary+'）';
  document.getElementById('inp-hops').value=String(state.maxHops||4);
  const catalog=state.agentCatalog||[];
  const roles=state.roles||[];
  document.getElementById('settings-roles').innerHTML=roles.map(r=>{
    const curAgent=r.agentKey||'';
    const curModel=r.model?(r.provider?(r.provider+'::'+r.model):r.model):'';
    let agOpts='<option value=""'+(!curAgent?' selected':'')+'>跟随全局/插件默认</option>'+
      catalog.map(a=>'<option value="'+esc(a.key)+'"'+(curAgent===a.key?' selected':'')+'>'+esc(a.label)+'</option>').join('');
    if(curAgent&&!catalog.some(a=>a.key===curAgent)){
      agOpts+='<option value="'+esc(curAgent)+'" selected>当前已配置：'+esc(curAgent)+'</option>';
    }
    return '<div class="card"><div class="card-head"><h2>@'+esc(r.roleId)+' · '+esc(r.displayName)+'</h2>'+
      '<span class="pill '+(r.isOverridden?'pri':'muted')+'">'+(r.isOverridden?'角色单独覆盖':'继承全局默认')+'</span></div>'+
      '<div class="grid2">'+
        '<div><label>智能体（Agent）</label><select data-k="role_'+esc(r.roleId)+'_agent" onchange="onAgentChange(\\''+esc(r.roleId)+'\\')">'+agOpts+'</select></div>'+
        '<div><label>模型（按智能体过滤，★ 常用置顶）</label><select data-k="role_'+esc(r.roleId)+'_model" onchange="dirtySettings=true">'+buildModelOptionsHtml(curAgent,curModel)+'</select></div>'+
      '</div>'+
      '<details class="adv"><summary>高级选项（工作区隔离 / 自定义模型 ID）</summary><div class="adv-body grid2">'+
        '<div><label>工作区隔离模式</label><select data-k="role_'+esc(r.roleId)+'_isolation" onchange="dirtySettings=true"><option value="none"'+(r.isolation!=='worktree'?' selected':'')+'>共享工作区（None）</option><option value="worktree"'+(r.isolation==='worktree'?' selected':'')+'>独立 Git Worktree</option></select></div>'+
        '<div><label>自定义模型 ID（可选）</label><input data-k="role_'+esc(r.roleId)+'_model_custom" value="" placeholder="留空使用上方下拉选择" oninput="dirtySettings=true"/></div>'+
      '</div></details></div>';
  }).join('');
}

async function saveSettings(){
  const dm={maxHops:document.getElementById('inp-hops').value};
  document.querySelectorAll('[data-k]').forEach(el=>{dm[el.getAttribute('data-k')]=el.value;});
  await doAction('team-bot-settings','save_settings',dm);
}

loadState(true);
setInterval(()=>{if(autoRefresh&&activeTab==='board')loadState(false).catch(()=>{});},3000);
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

      // Fast ACK: never hold Tenon's HTTP connection open for multi-minute agent runs.
      writeJson(res, 202, { ok: true, accepted: true, eventId: event.eventId });
      void orchestrator.handleEvent(event).catch((err) => {
        console.error("[team-bot] unhandled error processing event", event.eventId, err);
      });
      return;
    }

    writeJson(res, 404, { ok: false, error: "not_found" });
  });
}
