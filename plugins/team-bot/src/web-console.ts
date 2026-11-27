// SPDX-License-Identifier: GPL-3.0-only

import { MAX_AVATAR_BYTES } from "./team-store.ts";

/**
 * Single source of truth for the Team Bot rich workspace UI (Studio, Template Gallery,
 * Minimal Create Modal, Kanban Board, Projects).
 *
 * Rendered natively inside Tenon Desktop's embedded WKWebView container (`?embed=1&theme=dark|light`)
 * and also accessible directly in any browser at `http://127.0.0.1:<port>/ui`.
 */
export function renderTeamWebConsoleHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>智能体团队 · Tenon Workspace</title>
<script>
(function(){
  var q = new URLSearchParams(location.search);
  var t = q.get('theme');
  if (!t) t = window.matchMedia && window.matchMedia('(prefers-color-scheme:dark)').matches ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', t === 'dark' ? 'dark' : 'light');
  if (q.get('embed') === '1') document.documentElement.setAttribute('data-embed', '1');
})();
</script>
<style>
:root, html[data-theme="light"]{
  --bg:#FAFAF8;
  --card:#FFFFFF;
  --popover:#FFFFFF;
  --secondary:#F2F1EE;
  --hover:#ECEBE6;
  --fg:#181918;
  --sub:#606560;
  --border:rgba(24,25,24,.10);
  --border-strong:rgba(24,25,24,.18);
  --pri:#2D6A4F;
  --pri-hover:#255842;
  --on-pri:#FFFFFF;
  --pri-s:rgba(45,106,79,.11);
  --ok:#1E8E5A;
  --ok-s:rgba(30,142,90,.12);
  --warn:#B45309;
  --warn-s:rgba(217,119,6,.13);
  --err:#DC2626;
  --err-s:rgba(220,38,38,.10);
  --shadow:0 12px 32px rgba(0,0,0,.10);
  --shadow-pop:0 18px 42px rgba(0,0,0,.18);
  --r:12px;
  --mono:ui-monospace,SFMono-Regular,Menlo,Monaco,monospace;
}
html[data-theme="dark"]{
  --bg:#121413;
  --card:#1B1E1C;
  --popover:#1F2321;
  --secondary:#232825;
  --hover:#2A302D;
  --fg:#E8EAE8;
  --sub:#969D97;
  --border:rgba(255,255,255,.09);
  --border-strong:rgba(255,255,255,.17);
  --pri:#74C69D;
  --pri-hover:#8AD2AE;
  --on-pri:#06291B;
  --pri-s:rgba(116,198,157,.14);
  --ok:#52B788;
  --ok-s:rgba(82,183,136,.15);
  --warn:#F59E0B;
  --warn-s:rgba(245,158,11,.15);
  --err:#FCA5A5;
  --err-s:rgba(248,113,113,.14);
  --shadow:0 14px 36px rgba(0,0,0,.38);
  --shadow-pop:0 20px 48px rgba(0,0,0,.52);
}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%}
body{
  font:13.5px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",system-ui,sans-serif;
  background:var(--bg);
  color:var(--fg);
  -webkit-font-smoothing:antialiased;
  overflow-x:hidden;
}
.hidden{display:none!important}
.app{display:flex;flex-direction:column;height:100vh;overflow:hidden}
/* Standalone browser topbar (hidden in ?embed=1 since Tenon provides its native header) */
.standalone-bar{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:11px 20px;border-bottom:1px solid var(--border);background:var(--card);flex-shrink:0;
}
html[data-embed="1"] .standalone-bar{display:none}
.brand-row{display:flex;align-items:center;gap:14px}
.brand-row h1{font-size:15px;font-weight:700;letter-spacing:-.01em}
.seg{display:inline-flex;gap:3px;padding:3px;background:var(--secondary);border:1px solid var(--border);border-radius:10px}
.seg button{
  border:0;background:transparent;color:var(--sub);padding:4px 12px;border-radius:7px;
  cursor:pointer;font:inherit;font-size:12.5px;font-weight:500;transition:all .14s;
}
.seg button.active{background:var(--card);color:var(--fg);font-weight:600;box-shadow:0 1px 2px rgba(0,0,0,.14)}

.main-scroll{flex:1;overflow-y:auto;padding:20px 24px 36px}
.main-scroll.split-mode{padding:0;overflow:hidden;display:flex;flex-direction:column}
.container{max-width:1040px;margin:0 auto;width:100%}

/* Toast floating banner */
.toast{
  position:fixed;right:20px;bottom:18px;z-index:80;max-width:420px;
  padding:9px 14px;border-radius:10px;font-size:12.5px;font-weight:500;
  background:var(--popover);color:var(--fg);border:1px solid var(--border-strong);
  box-shadow:var(--shadow-pop);opacity:0;pointer-events:none;transform:translateY(8px);
  transition:opacity .18s,transform .18s;
}
.toast.show{opacity:1;transform:translateY(0)}
.toast.ok{border-color:var(--pri);color:var(--pri)}
.toast.err{border-color:var(--err);color:var(--err)}

/* Buttons */
.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:6px;
  padding:6px 13px;border-radius:8px;border:1px solid var(--border);
  background:var(--card);color:var(--fg);cursor:pointer;font:inherit;font-size:12.5px;font-weight:500;
  transition:background .12s,border-color .12s,opacity .12s;white-space:nowrap;
}
.btn:hover{background:var(--secondary);border-color:var(--border-strong)}
.btn:disabled{opacity:.55;cursor:not-allowed}
.btn.pri{background:var(--pri);color:var(--on-pri);border-color:transparent;font-weight:600}
.btn.pri:hover{background:var(--pri-hover)}
.btn.ghost{background:transparent;border-color:transparent;color:var(--sub)}
.btn.ghost:hover{background:var(--secondary);color:var(--fg)}
.btn.danger{border-color:var(--err);color:var(--err);background:var(--err-s)}
.btn.sm{padding:4px 10px;font-size:12px;border-radius:7px}
.btn.full{width:100%;padding:9px 14px;font-size:13px}
.kbd{font-family:var(--mono);font-size:10.5px;opacity:.75;margin-left:3px}

/* Cartoon & Custom Avatar */
.av{
  width:38px;height:38px;border-radius:11px;display:inline-flex;align-items:center;justify-content:center;
  font-size:20px;flex-shrink:0;position:relative;user-select:none;overflow:hidden;
  box-shadow:inset 0 -2px 0 rgba(0,0,0,.14);
}
.av.sm{width:24px;height:24px;border-radius:7px;font-size:13px}
.av.lg{width:56px;height:56px;border-radius:15px;font-size:30px}
.av.xl{width:76px;height:76px;border-radius:20px;font-size:42px}
.av img{width:100%;height:100%;object-fit:cover;display:block}
.av-wrap{position:relative;display:inline-flex;flex-shrink:0}
.av-trigger{cursor:pointer;transition:transform .12s}
.av-trigger:hover{transform:scale(1.03)}
.av-edit{
  position:absolute;right:-4px;bottom:-4px;width:21px;height:21px;border-radius:50%;
  background:var(--popover);border:1px solid var(--border-strong);color:var(--fg);
  display:flex;align-items:center;justify-content:center;font-size:10.5px;box-shadow:0 2px 6px rgba(0,0,0,.22);
}

/* Home View */
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.between{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.home-head{margin-bottom:18px}
.home-head h2{font-size:15px;font-weight:650;letter-spacing:-.01em}
.sec-label{font-size:11.5px;font-weight:600;color:var(--sub);letter-spacing:.02em;margin:18px 0 10px}
.sec-label:first-of-type{margin-top:0}
.cards-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
@media(max-width:740px){.cards-grid{grid-template-columns:1fr}}
.card{
  background:var(--card);border:1px solid var(--border);border-radius:var(--r);
  padding:14px 16px;display:flex;flex-direction:column;gap:10px;
  transition:border-color .14s;
}
.card:hover{border-color:var(--border-strong)}
.card-title{font-size:14px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.card-sub{font-size:12px;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pill{
  display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:99px;
  font-size:11px;font-weight:500;background:var(--secondary);color:var(--sub);
}
.pill.pri{background:var(--pri-s);color:var(--pri);font-weight:600}
.pill.warn{background:var(--warn-s);color:var(--warn)}
.pill.click{cursor:pointer}
.pill.click:hover{background:var(--hover);color:var(--fg)}
.empty-box{
  max-width:520px;margin:48px auto;text-align:center;background:var(--card);
  border:1px solid var(--border);border-radius:16px;padding:34px 26px;
}
.empty-box h3{font-size:16px;font-weight:650;margin:12px 0 6px}
.empty-box p{font-size:13px;color:var(--sub);margin-bottom:20px}

/* Minimal Create & Edit Modal (Orca-aligned 480px centered card) */
.modal-stage{display:flex;justify-content:center;align-items:flex-start;padding:18px 0 40px}
.modal{
  width:100%;max-width:480px;background:var(--popover);
  border:1px solid var(--border-strong);border-radius:16px;padding:18px 20px 20px;
  box-shadow:var(--shadow);position:relative;
}
.modal-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:16px}
.modal-head h3{font-size:15px;font-weight:650}
.hero-row{display:flex;align-items:center;gap:14px;margin-bottom:14px;position:relative}
.name-input{
  flex:1;min-width:0;border:0;background:transparent;color:var(--fg);
  font:inherit;font-size:19px;font-weight:650;outline:none;padding:6px 0;
}
.name-input::placeholder{color:var(--sub);opacity:.6;font-weight:500}
.brief-box{
  width:100%;min-height:88px;padding:11px 13px;border-radius:10px;
  border:1px solid var(--border);background:var(--bg);color:var(--fg);
  font:inherit;font-size:13px;line-height:1.5;resize:vertical;outline:none;margin-bottom:12px;
}
.brief-box:focus,.field-input:focus,.field-select:focus{border-color:var(--pri)}
.brief-box::placeholder,.field-input::placeholder{color:var(--sub);opacity:.72}
.field-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px}
@media(max-width:520px){.field-grid{grid-template-columns:1fr}}
.field label{display:block;font-size:11.5px;color:var(--sub);margin-bottom:4px;font-weight:500}
.field-input,.field-select{
  width:100%;padding:8px 10px;border-radius:9px;border:1px solid var(--border);
  background:var(--bg);color:var(--fg);font:inherit;font-size:12.5px;outline:none;
}
.adv-panel{
  border-top:1px solid var(--border);margin:8px 0 14px;padding-top:12px;
  display:flex;flex-direction:column;gap:10px;
}
.check-row{display:flex;align-items:center;gap:14px;flex-wrap:wrap;font-size:12.5px;color:var(--sub)}
.check-row label{display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:var(--fg)}
.modal-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:6px}
.adv-toggle{border:0;background:transparent;color:var(--sub);font:inherit;font-size:12px;cursor:pointer;padding:4px 0}
.adv-toggle:hover{color:var(--fg)}

/* Avatar Carousel Popover (Orca style) */
.av-pop{
  position:absolute;left:0;top:66px;z-index:40;width:316px;
  background:var(--popover);border:1px solid var(--border-strong);border-radius:14px;
  padding:14px;box-shadow:var(--shadow-pop);
}
.carousel{display:flex;align-items:center;justify-content:center;gap:14px;margin-bottom:14px}
.car-arrow{
  width:28px;height:28px;border-radius:50%;border:1px solid var(--border);
  background:var(--secondary);color:var(--fg);cursor:pointer;font-size:14px;
  display:flex;align-items:center;justify-content:center;
}
.car-arrow:hover{border-color:var(--border-strong);background:var(--hover)}
.car-side{opacity:.42;transform:scale(.84);cursor:pointer;transition:opacity .12s}
.car-side:hover{opacity:.8}
.dots{display:flex;align-items:center;justify-content:center;gap:7px;flex-wrap:wrap;margin-bottom:12px}
.dot{width:19px;height:19px;border-radius:50%;cursor:pointer;border:2px solid transparent;transition:transform .12s}
.dot.on{border-color:var(--fg);transform:scale(1.16)}
.upload-bar{display:flex;align-items:center;justify-content:center;gap:12px;font-size:12px}
.upload-link{color:var(--sub);text-decoration:underline;cursor:pointer}
.upload-link:hover{color:var(--fg)}

/* Split-Pane Template Gallery (Full-height independent scrolling panes) */
.tpl-shell{display:flex;flex-direction:column;height:100%;overflow:hidden}
.tpl-topbar{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:10px 18px;border-bottom:1px solid var(--border);background:var(--card);flex-shrink:0;
}
.tpl-topbar-title{font-size:14px;font-weight:650}
.tpl-split{
  flex:1;min-height:0;display:grid;grid-template-columns:minmax(340px,1.08fr) minmax(320px,0.92fr);
  overflow:hidden;
}
@media(max-width:780px){
  .tpl-split{grid-template-columns:1fr;overflow-y:auto}
}
.tpl-left{
  border-right:1px solid var(--border);display:flex;flex-direction:column;min-height:0;
  padding:14px 16px;gap:10px;background:var(--bg);
}
.search-input{
  width:100%;padding:8px 12px;border-radius:9px;border:1px solid var(--border);
  background:var(--card);color:var(--fg);font:inherit;font-size:13px;outline:none;
}
.search-input:focus{border-color:var(--pri)}
.cats{display:flex;gap:6px;flex-wrap:wrap}
.cat{
  border:1px solid var(--border);background:var(--card);color:var(--sub);
  padding:4px 10px;border-radius:8px;font:inherit;font-size:11.5px;cursor:pointer;
}
.cat:hover{border-color:var(--border-strong);color:var(--fg)}
.cat.on{background:var(--pri-s);color:var(--pri);border-color:var(--pri);font-weight:600}
.tpl-list{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:3px;padding-right:2px}
.group-lbl{font-size:11px;font-weight:600;color:var(--sub);margin:8px 0 4px 4px}
.group-lbl:first-child{margin-top:2px}
.tpl-row{
  display:flex;align-items:center;gap:11px;padding:8px 10px;border-radius:10px;
  cursor:pointer;border:1px solid transparent;transition:background .12s,border-color .12s;
}
.tpl-row:hover{background:var(--secondary)}
.tpl-row.on{background:var(--secondary);border-color:var(--border-strong)}
.tpl-row-meta{flex:1;min-width:0}
.tpl-row-name{font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tpl-row-desc{font-size:11.5px;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tpl-row .use-chip{
  opacity:0;padding:3px 9px;border-radius:7px;font-size:11.5px;font-weight:500;
  border:1px solid var(--border-strong);background:var(--card);color:var(--fg);cursor:pointer;
}
.tpl-row.on .use-chip,.tpl-row:hover .use-chip{opacity:1}
.tpl-row .use-chip:hover{background:var(--pri);color:var(--on-pri);border-color:transparent}

.tpl-right{
  min-height:0;overflow-y:auto;padding:22px 24px;background:var(--card);
  display:flex;flex-direction:column;gap:16px;
}
.detail-head{display:flex;align-items:center;gap:13px}
.detail-title{font-size:17px;font-weight:700}
.detail-sub{font-size:12px;color:var(--sub);margin-top:2px}
.chat-prev{
  border:1px solid var(--border);background:var(--bg);border-radius:11px;padding:12px 14px;
  display:flex;flex-direction:column;gap:6px;
}
.chat-prev-head{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600}
.chat-prev-head span{color:var(--sub);font-weight:400}
.chat-prev-body{font-size:12.5px;line-height:1.55;opacity:.92}
.sec-h{font-size:11.5px;font-weight:600;color:var(--sub);margin-bottom:6px}
.inc-item{display:flex;align-items:flex-start;gap:9px;padding:6px 0;font-size:12.5px}
.inc-ico{width:20px;text-align:center;flex-shrink:0}
.inc-sub{font-size:11.5px;color:var(--sub);margin-top:1px}

/* Kanban Board */
.kanban{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;align-items:start}
@media(max-width:1000px){.kanban{grid-template-columns:repeat(2,1fr)}}
@media(max-width:600px){.kanban{grid-template-columns:1fr}}
.lane{
  background:var(--secondary);border:1px solid var(--border);border-radius:var(--r);
  padding:11px;display:flex;flex-direction:column;gap:9px;min-height:160px;
}
.lane-head{display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:600;color:var(--sub);padding:0 2px}
.tcard{
  background:var(--card);border:1px solid var(--border);border-radius:10px;
  padding:11px 12px;display:flex;flex-direction:column;gap:8px;
}
pre.diff{
  padding:9px;border-radius:8px;background:var(--bg);border:1px solid var(--border);
  font:11px/1.45 var(--mono);overflow-x:auto;max-height:200px;
}
pre.diff .d-add{color:var(--ok)}
pre.diff .d-del{color:var(--err)}
pre.diff .d-hunk{color:var(--pri);font-weight:600}

/* Group seat picker inline */
.seat-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:4px;border-top:1px solid var(--border)}
.seat-sel{
  padding:4px 8px;border-radius:7px;border:1px solid var(--border);
  background:var(--bg);color:var(--fg);font:inherit;font-size:11.5px;max-width:170px;
}

/* Automation tab */
.preset-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:20px}
@media(max-width:740px){.preset-grid{grid-template-columns:1fr}}
.preset-card{
  background:var(--card);border:1px solid var(--border);border-radius:var(--r);
  padding:13px 15px;display:flex;align-items:flex-start;gap:12px;transition:border-color .14s;
}
.preset-card:hover{border-color:var(--border-strong)}
.preset-ico{
  width:38px;height:38px;border-radius:10px;background:var(--secondary);
  display:flex;align-items:center;justify-content:center;font-size:19px;flex-shrink:0;
}
.auto-meta{font-size:12px;color:var(--sub);display:flex;flex-wrap:wrap;gap:10px;align-items:center}
.auto-summary{
  font-size:12px;color:var(--sub);background:var(--bg);border:1px solid var(--border);
  border-radius:8px;padding:7px 10px;line-height:1.45;
}
.pill.err{background:var(--err-s);color:var(--err)}
.pill.ok{background:var(--ok-s);color:var(--ok);font-weight:600}
</style>
</head>
<body>
<div class="app">
  <div class="standalone-bar">
    <div class="brand-row">
      <h1>智能体团队</h1>
      <div class="seg">
        <button class="active" data-tab="studio" onclick="switchTab('studio')">智能体与团队</button>
        <button data-tab="board" onclick="switchTab('board')">任务看板</button>
        <button data-tab="projects" onclick="switchTab('projects')">项目</button>
        <button data-tab="automation" onclick="switchTab('automation')">自动化</button>
      </div>
    </div>
    <div class="row">
      <button class="btn sm" onclick="openTemplates()">⊞ 模板库</button>
      <button class="btn pri sm" onclick="openCreate('role')">+ 新建</button>
    </div>
  </div>

  <div id="main-scroll" class="main-scroll">
    <div id="view-studio"></div>
    <div id="view-board" class="hidden"></div>
    <div id="view-projects" class="hidden"></div>
    <div id="view-automation" class="hidden"></div>
  </div>
</div>
<div id="toast" class="toast"></div>

<script>
let S = null;
const ALL_TABS = ['studio','board','projects','automation'];
const initParams = new URLSearchParams(location.search);
let activeTab = ALL_TABS.includes(initParams.get('tab')) ? initParams.get('tab') : 'studio';
let subView = 'home'; // home | create | templates | edit_role
let autoModalOpen = false;
let autoDraft = null;
let createKind = 'role'; // role | team
let popOpen = false;
let advOpen = false;
let busy = false;
let crColor = 1, crAnimal = 4, crCustomDataUrl = '';
let edColor = 1, edAnimal = 4, edPopOpen = false, editRoleId = '';
let tplCat = 'all', tplQuery = '', selTpl = 'dev-delivery';

// Draft form state preserved across popover interactions
let draftName = '', draftBrief = '', draftLeft = '', draftModel = '', draftRoleId = '', draftPrompt = '', draftWorktree = true, draftReview = true;

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let toastTimer = null;
function showToast(msg, kind){
  const el = document.getElementById('toast');
  if(!msg){ el.classList.remove('show'); return; }
  el.textContent = msg;
  el.className = 'toast show' + (kind === 'err' ? ' err' : ' ok');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 4200);
}

// Host bridge hooks invoked by Tenon's native WKWebView container
window.__tenonApplyTheme = function(isDark){
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
};
window.__tenonSetTab = function(tab){
  if(ALL_TABS.includes(tab)) switchTab(tab);
};

function decodeAv(idx){
  const n = Number.isFinite(Number(idx)) && Number(idx) >= 0 ? Number(idx) : 17;
  const cols = S?.avatarColors || [{hex:'#3D8B6B'}];
  const anims = S?.avatarAnimals || ['🐼'];
  const ci = Math.floor(n / 20) % cols.length;
  const ai = n % anims.length;
  return { color: cols[ci]?.hex || '#3D8B6B', emoji: anims[ai] || '🐼', ci, ai };
}

function avHtml(role, cls){
  const c = cls ? 'av ' + cls : 'av';
  if(role && role.avatarUrl){
    return '<span class="'+c+'" style="background:'+esc(role.avatarColor || '#3D8B6B')+'"><img src="'+esc(role.avatarUrl)+'" alt=""/></span>';
  }
  const d = decodeAv(role?.avatar);
  const color = role?.avatarColor || d.color;
  const emoji = role?.avatarEmoji || d.emoji;
  return '<span class="'+c+'" style="background:'+esc(color)+'">'+esc(emoji)+'</span>';
}

function unifiedModelsHtml(selVal){
  let opts = '<option value="">默认 · ' + esc(S?.effectiveDefaultSummary || '跟随全局默认') + '</option>';
  for(const a of (S?.agentCatalog || [])){
    const cleanA = String(a.label || '').replace(/\\s*\\([^)]*\\)$/, '');
    for(const m of (a.models || [])){
      const v = a.runner + '::' + m.value;
      opts += '<option value="'+esc(v)+'" '+(selVal === v ? 'selected' : '')+'>'+esc(cleanA + ' · ' + m.label)+'</option>';
    }
  }
  return opts;
}

function switchTab(t){
  activeTab = t;
  if(t === 'studio' && subView !== 'home' && subView !== 'templates' && subView !== 'create' && subView !== 'edit_role'){
    subView = 'home';
  }
  if(t !== 'automation') autoModalOpen = false;
  document.querySelectorAll('.seg button[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  ALL_TABS.forEach(k => document.getElementById('view-' + k).classList.toggle('hidden', k !== t));
  render();
}

function openHome(){
  activeTab = 'studio'; subView = 'home'; popOpen = false; edPopOpen = false;
  switchTab('studio');
}

function openCreate(kind){
  activeTab = 'studio';
  subView = 'create';
  createKind = kind === 'team' ? 'team' : 'role';
  crColor = createKind === 'team' ? 0 : 1;
  crAnimal = createKind === 'team' ? 6 : 4;
  crCustomDataUrl = '';
  popOpen = false;
  advOpen = false;
  draftName = ''; draftBrief = ''; draftLeft = createKind === 'team' ? 'true' : '';
  draftModel = ''; draftRoleId = ''; draftPrompt = ''; draftWorktree = true; draftReview = true;
  switchTab('studio');
  setTimeout(() => { document.getElementById('cr-name')?.focus(); }, 30);
}

function setCreateKind(kind){
  syncCreateDraft();
  createKind = kind === 'team' ? 'team' : 'role';
  draftLeft = createKind === 'team' ? 'true' : '';
  renderStudio();
}

function openTemplates(){
  activeTab = 'studio';
  subView = 'templates';
  popOpen = false;
  switchTab('studio');
}

function openEditRole(roleId){
  const r = (S?.roles || []).find(x => x.roleId === roleId);
  if(!r) return;
  activeTab = 'studio';
  subView = 'edit_role';
  editRoleId = roleId;
  const d = decodeAv(r.avatar);
  edColor = d.ci; edAnimal = d.ai; edPopOpen = false;
  switchTab('studio');
}

function syncCreateDraft(){
  const n = document.getElementById('cr-name'); if(n) draftName = n.value;
  const b = document.getElementById('cr-brief'); if(b) draftBrief = b.value;
  const l = document.getElementById('cr-left'); if(l) draftLeft = l.value;
  const m = document.getElementById('cr-model'); if(m) draftModel = m.value;
  const rid = document.getElementById('cr-roleid'); if(rid) draftRoleId = rid.value;
  const pr = document.getElementById('cr-prompt'); if(pr) draftPrompt = pr.value;
  const wt = document.getElementById('cr-wt'); if(wt) draftWorktree = wt.checked;
  const rg = document.getElementById('cr-rg'); if(rg) draftReview = rg.checked;
}

async function doAction(surfaceId, actionId, dataModel = {}){
  if(busy) return;
  busy = true;
  render();
  try {
    const res = await fetch('/ui/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ surfaceId, actionId, dataModel }),
    });
    const j = await res.json();
    showToast(j.notice || (j.ok ? '操作成功' : '操作失败'), j.ok ? 'ok' : 'err');
    if(j.ok && (actionId === 'quick_create_instant' || actionId.startsWith('apply_template:') || actionId.startsWith('apply_role_template:') || actionId.startsWith('save_role_profile:') || actionId.startsWith('delete_role:'))){
      subView = 'home';
      popOpen = false;
      edPopOpen = false;
    }
    if(j.ok && actionId === 'save_automation'){
      autoModalOpen = false;
      autoDraft = null;
    }
    await loadState(false);
  } catch (err) {
    showToast('请求失败: ' + (err?.message || err), 'err');
  } finally {
    busy = false;
    render();
  }
}

async function submitQuickCreate(){
  syncCreateDraft();
  if(!draftName.trim() && !draftBrief.trim()){
    showToast('请先填写名称或用一句话描述职责', 'err');
    document.getElementById('cr-brief')?.focus();
    return;
  }
  await doAction('team-bot-studio', 'quick_create_instant', {
    createKind,
    quickAvatar: crColor * 20 + crAnimal,
    quickAvatarDataUrl: crCustomDataUrl || '',
    quickName: draftName,
    quickBrief: draftBrief,
    quickModelKey: draftModel,
    quickTargetTeamId: createKind === 'role' ? draftLeft : '',
    quickAutoGroup: createKind === 'team' ? draftLeft !== 'false' : false,
    quickRoleId: draftRoleId,
    quickPrompt: draftPrompt,
    quickIsolation: draftWorktree ? 'worktree' : 'shared',
    quickReviewGate: draftReview,
  });
}

function handleCreateAvatarFile(file){
  if(!file) return;
  if(file.size > ${MAX_AVATAR_BYTES}){ showToast('图片超过 512 KiB 上限', 'err'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    syncCreateDraft();
    crCustomDataUrl = String(reader.result || '');
    popOpen = false;
    renderStudio();
  };
  reader.readAsDataURL(file);
}

async function uploadEditAvatar(roleId, file){
  if(!file) return;
  if(file.size > ${MAX_AVATAR_BYTES}){ showToast('图片超过 512 KiB 上限', 'err'); return; }
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const res = await fetch('/ui/api/roles/' + encodeURIComponent(roleId) + '/avatar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dataUrl: reader.result }),
      });
      const j = await res.json();
      showToast(j.notice || '头像已更新', j.ok ? 'ok' : 'err');
      edPopOpen = false;
      await loadState(true);
    } catch (err) {
      showToast('上传失败: ' + (err?.message || err), 'err');
    }
  };
  reader.readAsDataURL(file);
}

async function loadState(renderNow){
  const r = await fetch('/ui/api/state');
  S = await r.json();
  if(renderNow) render();
}

function render(){
  if(!S) return;
  const scroller = document.getElementById('main-scroll');
  scroller.classList.toggle('split-mode', activeTab === 'studio' && subView === 'templates');
  document.querySelectorAll('.seg button[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
  ALL_TABS.forEach(k => document.getElementById('view-' + k).classList.toggle('hidden', k !== activeTab));
  if(activeTab === 'studio') renderStudio();
  else if(activeTab === 'board') renderBoard();
  else if(activeTab === 'projects') renderProjects();
  else renderAutomation();
}

function renderStudio(){
  const el = document.getElementById('view-studio');
  if(subView === 'create'){
    renderCreateModal(el);
    return;
  }
  if(subView === 'templates'){
    renderTemplatesSplit(el);
    return;
  }
  if(subView === 'edit_role'){
    renderEditRoleModal(el);
    return;
  }
  renderHome(el);
}

function renderCreateModal(el){
  const isTeam = createKind === 'team';
  const cols = S.avatarColors || [];
  const anims = S.avatarAnimals || [];
  const col = (cols[crColor] || cols[0] || {hex:'#2F80A7'}).hex;
  const em = anims[crAnimal] || '🐼';
  const prevEm = anims[(crAnimal + anims.length - 1) % anims.length] || '🦊';
  const nextEm = anims[(crAnimal + 1) % anims.length] || '🦉';
  const avInner = crCustomDataUrl ? '<img src="'+esc(crCustomDataUrl)+'" alt=""/>' : esc(em);

  el.innerHTML = '<div class="container"><div class="modal-stage"><div class="modal" onkeydown="if((event.metaKey||event.ctrlKey)&&event.key===\\'Enter\\'){event.preventDefault();submitQuickCreate();}">' +
    '<div class="modal-head">' +
      '<h3>' + (isTeam ? '新建协作团队' : '新建智能体') + '</h3>' +
      '<div class="row">' +
        '<div class="seg"><button class="' + (!isTeam ? 'active' : '') + '" onclick="setCreateKind(\\'role\\')">单个角色</button><button class="' + (isTeam ? 'active' : '') + '" onclick="setCreateKind(\\'team\\')">协作团队</button></div>' +
        '<button class="btn ghost sm" onclick="openHome()" title="返回">✕</button>' +
      '</div>' +
    '</div>' +
    '<div class="hero-row">' +
      '<div class="av-wrap av-trigger" onclick="syncCreateDraft();popOpen=!popOpen;renderStudio();" title="点击更换卡通头像或上传图片">' +
        '<div class="av lg" style="background:' + esc(col) + '">' + avInner + '</div>' +
        '<span class="av-edit">✎</span>' +
      '</div>' +
      '<input id="cr-name" class="name-input" value="' + esc(draftName) + '" placeholder="名称（留空自动生成）"/>' +
      (popOpen ? (
        '<div class="av-pop" onclick="event.stopPropagation()">' +
          '<div class="carousel">' +
            '<button class="car-arrow" onclick="syncCreateDraft();crCustomDataUrl=\\'\\';crAnimal=(crAnimal+'+(anims.length-1)+')%'+anims.length+';renderStudio()">‹</button>' +
            '<div class="av car-side" style="background:'+esc(col)+'" onclick="syncCreateDraft();crCustomDataUrl=\\'\\';crAnimal=(crAnimal+'+(anims.length-1)+')%'+anims.length+';renderStudio()">'+esc(prevEm)+'</div>' +
            '<div class="av xl" style="background:'+esc(col)+'">'+avInner+'</div>' +
            '<div class="av car-side" style="background:'+esc(col)+'" onclick="syncCreateDraft();crCustomDataUrl=\\'\\';crAnimal=(crAnimal+1)%'+anims.length+';renderStudio()">'+esc(nextEm)+'</div>' +
            '<button class="car-arrow" onclick="syncCreateDraft();crCustomDataUrl=\\'\\';crAnimal=(crAnimal+1)%'+anims.length+';renderStudio()">›</button>' +
          '</div>' +
          '<div class="dots">' + cols.map((c, i) => '<span class="dot '+(i===crColor?'on':'')+'" style="background:'+esc(c.hex)+'" title="'+esc(c.label)+'" onclick="syncCreateDraft();crColor='+i+';renderStudio()"></span>').join('') + '</div>' +
          '<div class="upload-bar">' +
            '<label class="upload-link">上传自定义图片<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="hidden" onchange="handleCreateAvatarFile(this.files[0])"/></label>' +
            (crCustomDataUrl ? '<span class="upload-link" onclick="syncCreateDraft();crCustomDataUrl=\\'\\';renderStudio()">恢复卡通</span>' : '') +
            '<span class="upload-link" onclick="syncCreateDraft();popOpen=false;renderStudio()">完成</span>' +
          '</div>' +
        '</div>'
      ) : '') +
    '</div>' +
    '<textarea id="cr-brief" class="brief-box" placeholder="' + (isTeam
      ? '一句话描述这支团队负责什么（例如：负责移动和桌面端全栈交付，自动拆任务、写代码并做代码审查）'
      : '它是谁，负责做什么（一句话即可，例如：专注 Kotlin/Compose 开发的工程师，改完自动跑单测）') + '">' + esc(draftBrief) + '</textarea>' +
    '<div class="field-grid">' +
      '<div class="field"><label>' + (isTeam ? '创建后自动建群' : '加入团队') + '</label>' +
        (isTeam
          ? '<select id="cr-left" class="field-select"><option value="true" '+(draftLeft!=='false'?'selected':'')+'>立即创建团队专属群</option><option value="false" '+(draftLeft==='false'?'selected':'')+'>仅创建团队，稍后拉群</option></select>'
          : '<select id="cr-left" class="field-select"><option value="">独立角色（不归属团队）</option>' + (S.teams || []).map(t => '<option value="'+esc(t.teamId)+'" '+(draftLeft===t.teamId?'selected':'')+'>'+esc(t.name)+' (@'+esc(t.leaderRoleId)+')</option>').join('') + '</select>') +
      '</div>' +
      '<div class="field"><label>智能体与模型</label><select id="cr-model" class="field-select">' + unifiedModelsHtml(draftModel) + '</select></div>' +
    '</div>' +
    (advOpen ? (
      '<div class="adv-panel">' +
        (!isTeam ? '<div class="field"><label>自定义 @handle（可选，仅英文数字）</label><input id="cr-roleid" class="field-input" value="'+esc(draftRoleId)+'" placeholder="留空自动生成"/></div>' : '') +
        '<div class="field"><label>附加 System Prompt（可选）</label><textarea id="cr-prompt" class="brief-box" style="min-height:64px;margin:0" placeholder="补充工作规范、代码风格或禁区…">'+esc(draftPrompt)+'</textarea></div>' +
        (!isTeam ? '<div class="check-row"><label><input id="cr-wt" type="checkbox" '+(draftWorktree?'checked':'')+'/> Worktree 隔离改动</label><label><input id="cr-rg" type="checkbox" '+(draftReview?'checked':'')+'/> 审查关卡</label></div>' : '') +
      '</div>'
    ) : '') +
    '<div class="modal-foot">' +
      '<button class="adv-toggle" onclick="syncCreateDraft();advOpen=!advOpen;renderStudio()">' + (advOpen ? '▾ 收起高级选项' : '▸ 高级选项') + '</button>' +
      '<div class="row">' +
        '<button class="btn" onclick="openTemplates()">⊞ 模板</button>' +
        '<button class="btn pri" '+(busy?'disabled':'')+' onclick="submitQuickCreate()">' + (busy ? '创建中…' : '创建 <span class="kbd">⌘↩</span>') + '</button>' +
      '</div>' +
    '</div>' +
  '</div></div></div>';
}

function getAllTemplates(){
  return [...(S?.templates || []), ...(S?.roleTemplates || [])];
}

function renderTemplatesSplit(el){
  // Build static shell once so typing in search NEVER drops input focus!
  if(!document.getElementById('tpl-search-input')){
    el.innerHTML = '<div class="tpl-shell">' +
      '<div class="tpl-topbar">' +
        '<span class="tpl-topbar-title">智能体与团队模板库</span>' +
        '<div class="row">' +
          '<button class="btn sm" onclick="openHome()">← 返回列表</button>' +
          '<button class="btn pri sm" onclick="openCreate(\\'role\\')">+ 空白新建</button>' +
        '</div>' +
      '</div>' +
      '<div class="tpl-split">' +
        '<div class="tpl-left">' +
          '<input id="tpl-search-input" class="search-input" placeholder="🔍 搜索模板名称或用途…" value="'+esc(tplQuery)+'" oninput="tplQuery=this.value;updateTemplatePanes()"/>' +
          '<div id="tpl-cats" class="cats"></div>' +
          '<div id="tpl-list" class="tpl-list"></div>' +
        '</div>' +
        '<div id="tpl-right" class="tpl-right"></div>' +
      '</div>' +
    '</div>';
  }
  updateTemplatePanes();
}

function updateTemplatePanes(){
  const catsEl = document.getElementById('tpl-cats');
  const listEl = document.getElementById('tpl-list');
  const rightEl = document.getElementById('tpl-right');
  if(!catsEl || !listEl || !rightEl || !S) return;

  catsEl.innerHTML = (S.templateCategories || []).map(c =>
    '<button class="cat ' + (tplCat === c.id ? 'on' : '') + '" onclick="tplCat=\\'' + esc(c.id) + '\\';updateTemplatePanes()">' + esc(c.label) + '</button>'
  ).join('');

  const all = getAllTemplates();
  const q = tplQuery.trim().toLowerCase();
  const filtered = all.filter(t =>
    (tplCat === 'all' || t.category === tplCat) &&
    (!q || t.name.toLowerCase().includes(q) || t.tagline.toLowerCase().includes(q))
  );
  if(!filtered.some(t => t.templateId === selTpl) && filtered[0]) selTpl = filtered[0].templateId;

  const teamItems = filtered.filter(t => t.kind === 'team');
  const roleItems = filtered.filter(t => t.kind === 'role');
  const renderRow = t => {
    const act = (t.kind === 'team' ? 'apply_template:' : 'apply_role_template:') + t.templateId;
    return '<div class="tpl-row ' + (t.templateId === selTpl ? 'on' : '') + '" onclick="selTpl=\\'' + esc(t.templateId) + '\\';updateTemplatePanes()">' +
      avHtml({ avatar: t.avatar }) +
      '<div class="tpl-row-meta"><div class="tpl-row-name">' + esc(t.name) + '</div><div class="tpl-row-desc">' + esc(t.tagline) + '</div></div>' +
      '<button class="use-chip" '+(busy?'disabled':'')+' onclick="event.stopPropagation();doAction(\\'team-bot-studio\\',\\'' + esc(act) + '\\')">使用</button>' +
    '</div>';
  };
  let listHtml = '';
  if(teamItems.length > 0) listHtml += '<div class="group-lbl">协作团队 (' + teamItems.length + ')</div>' + teamItems.map(renderRow).join('');
  if(roleItems.length > 0) listHtml += '<div class="group-lbl">单角色智能体 (' + roleItems.length + ')</div>' + roleItems.map(renderRow).join('');
  if(!listHtml) listHtml = '<div style="padding:28px 12px;text-align:center;color:var(--sub)">没有匹配的模板，点右上角「+ 空白新建」即可自定义</div>';
  listEl.innerHTML = listHtml;

  const cur = filtered.find(t => t.templateId === selTpl) || filtered[0];
  if(!cur){
    rightEl.innerHTML = '';
    return;
  }
  const applyAct = (cur.kind === 'team' ? 'apply_template:' : 'apply_role_template:') + cur.templateId;
  const p = cur.preview || {};
  rightEl.innerHTML =
    '<div class="detail-head">' + avHtml({ avatar: cur.avatar }, 'lg') +
      '<div><div class="detail-title">' + esc(cur.name) + '</div>' +
      '<div class="detail-sub">' + (cur.kind === 'team' ? '协作团队 · 含 ' + esc(cur.roleCount || 3) + ' 个角色与自动调度协议' : '单角色智能体 · 开箱即用') + '</div></div>' +
    '</div>' +
    '<div style="color:var(--sub);font-size:13px">' + esc(cur.tagline) + '</div>' +
    '<button class="btn pri full" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-studio\\',\\'' + esc(applyAct) + '\\')">' + (busy ? '正在启用…' : '使用模板并上线') + '</button>' +
    '<div class="chat-prev">' +
      '<div class="chat-prev-head">' + avHtml({ avatar: cur.avatar }, 'sm') + ' ' + esc(p.previewBot || cur.name) + ' <span>在群聊中</span></div>' +
      '<div class="chat-prev-body">' + esc(p.previewText || '') + '</div>' +
    '</div>' +
    '<div><div class="sec-h">它首先会做什么</div><div style="font-size:13px;line-height:1.55">' + esc(p.firstDo || '') + '</div></div>' +
    '<div><div class="sec-h">包含内容</div>' +
      (p.includes || []).map(x => '<div class="inc-item"><span class="inc-ico">' + esc(x.icon || '•') + '</span><div><div style="font-weight:600">' + esc(x.title) + '</div><div class="inc-sub">' + esc(x.subtitle) + '</div></div></div>').join('') +
    '</div>';
}

function renderEditRoleModal(el){
  const r = (S.roles || []).find(x => x.roleId === editRoleId) || (S.roles || [])[0];
  if(!r){ openHome(); return; }
  const cols = S.avatarColors || [];
  const anims = S.avatarAnimals || [];
  const col = (cols[edColor] || cols[0] || {hex:'#3D8B6B'}).hex;
  const em = anims[edAnimal] || '🐼';
  const prevEm = anims[(edAnimal + anims.length - 1) % anims.length] || '🦊';
  const nextEm = anims[(edAnimal + 1) % anims.length] || '🦉';
  const curKey = r.runner ? (r.provider && r.model ? r.runner + '::' + r.provider + '::' + r.model : r.model ? r.runner + '::' + r.model : r.runner) : '';
  const avPreview = r.avatarUrl ? '<img src="'+esc(r.avatarUrl)+'" alt=""/>' : esc(em);

  el.innerHTML = '<div class="container"><div class="modal-stage"><div class="modal">' +
    '<div class="modal-head">' +
      '<h3>编辑 @' + esc(r.roleId) + '</h3>' +
      '<button class="btn ghost sm" onclick="openHome()">✕</button>' +
    '</div>' +
    '<div class="hero-row">' +
      '<div class="av-wrap av-trigger" onclick="edPopOpen=!edPopOpen;renderStudio();" title="更换头像">' +
        '<div class="av lg" style="background:' + esc(col) + '">' + avPreview + '</div>' +
        '<span class="av-edit">✎</span>' +
      '</div>' +
      '<input id="er-n" class="name-input" value="' + esc(r.displayName) + '" placeholder="显示名称"/>' +
      (edPopOpen ? (
        '<div class="av-pop" onclick="event.stopPropagation()">' +
          '<div class="carousel">' +
            '<button class="car-arrow" onclick="edAnimal=(edAnimal+'+(anims.length-1)+')%'+anims.length+';renderStudio()">‹</button>' +
            '<div class="av car-side" style="background:'+esc(col)+'" onclick="edAnimal=(edAnimal+'+(anims.length-1)+')%'+anims.length+';renderStudio()">'+esc(prevEm)+'</div>' +
            '<div class="av xl" style="background:'+esc(col)+'">'+esc(em)+'</div>' +
            '<div class="av car-side" style="background:'+esc(col)+'" onclick="edAnimal=(edAnimal+1)%'+anims.length+';renderStudio()">'+esc(nextEm)+'</div>' +
            '<button class="car-arrow" onclick="edAnimal=(edAnimal+1)%'+anims.length+';renderStudio()">›</button>' +
          '</div>' +
          '<div class="dots">' + cols.map((c, i) => '<span class="dot '+(i===edColor?'on':'')+'" style="background:'+esc(c.hex)+'" onclick="edColor='+i+';renderStudio()"></span>').join('') + '</div>' +
          '<div class="upload-bar">' +
            '<label class="upload-link">上传图片<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="hidden" onchange="uploadEditAvatar(\\''+esc(r.roleId)+'\\',this.files[0])"/></label>' +
            '<span class="upload-link" onclick="edPopOpen=false;renderStudio()">完成</span>' +
          '</div>' +
        '</div>'
      ) : '') +
    '</div>' +
    '<div class="field-grid">' +
      '<div class="field"><label>职责描述</label><input id="er-d" class="field-input" value="' + esc(r.description || '') + '"/></div>' +
      '<div class="field"><label>智能体与模型</label><select id="er-m" class="field-select">' + unifiedModelsHtml(curKey) + '</select></div>' +
    '</div>' +
    '<div class="field" style="margin-bottom:10px"><label>System Prompt</label><textarea id="er-p" class="brief-box" style="min-height:110px;margin:0">' + esc(r.prompt || '') + '</textarea></div>' +
    '<div class="check-row" style="margin-bottom:14px">' +
      '<label><input id="er-wt" type="checkbox" ' + (r.isolation === 'worktree' ? 'checked' : '') + '/> Worktree 隔离</label>' +
      '<label><input id="er-rg" type="checkbox" ' + (r.reviewGate ? 'checked' : '') + '/> 审查关卡</label>' +
    '</div>' +
    '<div class="modal-foot">' +
      (!r.isBuiltinGuide
        ? '<button class="btn danger sm" onclick="if(confirm(\\'确认删除角色 @'+esc(r.roleId)+'？\\')){doAction(\\'team-bot-studio\\',\\'delete_role:'+esc(r.roleId)+'\\');}">删除角色</button>'
        : '<span></span>') +
      '<div class="row">' +
        '<button class="btn" onclick="openHome()">取消</button>' +
        '<button class="btn pri" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-studio\\',\\'save_role_profile:'+esc(r.roleId)+'\\',{roleDisplayName:document.getElementById(\\'er-n\\').value,roleDesc:document.getElementById(\\'er-d\\').value,roleUnifiedModel:document.getElementById(\\'er-m\\').value,rolePrompt:document.getElementById(\\'er-p\\').value,roleAvatar:edColor*20+edAnimal,roleIsolation:document.getElementById(\\'er-wt\\').checked?\\'worktree\\':\\'shared\\',roleReviewGate:document.getElementById(\\'er-rg\\').checked})">保存并同步</button>' +
      '</div>' +
    '</div>' +
  '</div></div></div>';
}

function renderHome(el){
  const customRoles = (S.roles || []).filter(r => !r.isBuiltinGuide);
  const totalTpls = (S.templates?.length || 0) + (S.roleTemplates?.length || 0);
  if(customRoles.length === 0){
    const guide = (S.roles || [])[0] || { avatar: 17 };
    el.innerHTML = '<div class="container"><div class="empty-box">' +
      avHtml(guide, 'lg') +
      '<h3>开始组建你的智能体团队</h3>' +
      '<p>选一个卡通头像、用一句话描述职责即可立即上线，或从 ' + totalTpls + ' 套开箱模板一键启用。</p>' +
      '<div class="row" style="justify-content:center">' +
        '<button class="btn pri" onclick="openCreate(\\'role\\')">+ 新建智能体</button>' +
        '<button class="btn" onclick="openCreate(\\'team\\')">+ 新建协作团队</button>' +
        '<button class="btn" onclick="openTemplates()">⊞ 浏览模板库 (' + totalTpls + ')</button>' +
      '</div>' +
    '</div></div>';
    return;
  }

  const roleMap = Object.fromEntries((S.roles || []).map(r => [r.roleId, r]));
  const groups = S.groups || [];
  let html = '<div class="container">' +
    '<div class="between home-head">' +
      '<h2>智能体与团队</h2>' +
      '<div class="row">' +
        '<button class="btn sm" onclick="openTemplates()">⊞ 模板库 (' + totalTpls + ')</button>' +
        '<button class="btn sm" onclick="openCreate(\\'team\\')">+ 新建团队</button>' +
        '<button class="btn pri sm" onclick="openCreate(\\'role\\')">+ 新建</button>' +
      '</div>' +
    '</div>';

  if((S.teams || []).length > 0){
    html += '<div class="sec-label">我的团队 (' + S.teams.length + ')</div><div class="cards-grid">';
    for(const t of S.teams){
      const memberIds = [t.leaderRoleId, ...(t.memberRoleIds || [])];
      const leaderRole = roleMap[t.leaderRoleId];
      const leaderLabel = leaderRole?.displayName || t.leaderRoleId;
      html += '<div class="card">' +
        '<div class="between">' +
          '<div class="row" style="flex:1;min-width:0">' + avHtml({ avatar: t.avatar }) +
            '<div style="flex:1;min-width:0"><div class="card-title">' + esc(t.name) + '</div>' +
            '<div class="card-sub">负责人 ' + esc(leaderLabel) + ' · 自治步数上限 ' + esc(t.maxSteps || 6) + '</div></div>' +
          '</div>' +
          '<button class="btn ghost sm" onclick="if(confirm(\\'确认删除团队「'+esc(t.name)+'」？（角色保留）\\')){doAction(\\'team-bot-studio\\',\\'delete_team:'+esc(t.teamId)+'\\');}">删除</button>' +
        '</div>' +
        '<div class="row">' + memberIds.map(id => {
          const rm = roleMap[id];
          return '<span class="pill click ' + (id === t.leaderRoleId ? 'pri' : '') + '" onclick="openEditRole(\\'' + esc(id) + '\\')">' + esc((rm?.avatarEmoji || '') + ' ' + (rm?.displayName || id)) + '</span>';
        }).join('') + '</div>' +
        '<div class="seat-bar">' +
          '<button class="btn pri sm" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-studio\\',\\'create_team_group:'+esc(t.teamId)+'\\')">一键建专属群</button>' +
          (groups.length > 0
            ? '<select class="seat-sel" id="seat-grp-' + esc(t.teamId) + '">' + groups.map(g => '<option value="'+esc(g.groupId)+'">'+esc(g.name)+'</option>').join('') + '</select>' +
              '<button class="btn sm" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-studio\\',\\'seat_team_in_group:'+esc(t.teamId)+'\\',{targetGroupId:document.getElementById(\\'seat-grp-'+esc(t.teamId)+'\\').value})">拉入该群</button>'
            : '') +
        '</div>' +
      '</div>';
    }
    html += '</div>';
  }

  html += '<div class="sec-label">所有智能体 (' + customRoles.length + ')</div><div class="cards-grid">';
  for(const r of customRoles){
    html += '<div class="card">' +
      '<div class="between">' +
        '<div class="row" style="flex:1;min-width:0">' + avHtml(r) +
          '<div style="flex:1;min-width:0"><div class="card-title">' + esc(r.displayName || r.roleId) + '</div>' +
          '<div class="card-sub">' + esc(r.description || r.title || '') + '</div></div>' +
        '</div>' +
        '<button class="btn sm" onclick="openEditRole(\\'' + esc(r.roleId) + '\\')">编辑</button>' +
      '</div>' +
      '<div class="row">' +
        '<span class="pill pri">' + esc(r.displayLabel || '默认模型') + '</span>' +
        (r.isolation === 'worktree' ? '<span class="pill">Worktree</span>' : '') +
        (r.reviewGate ? '<span class="pill">审查关卡</span>' : '') +
        (r.busy ? '<span class="pill warn">运行中</span>' : '') +
      '</div>' +
    '</div>';
  }
  html += '</div></div>';
  el.innerHTML = html;
}

function formatDiffHtml(diffText){
  return String(diffText || '').split('\\n').map(line => {
    const safe = esc(line);
    if(line.startsWith('@@')) return '<span class="d-hunk">' + safe + '</span>';
    if(line.startsWith('+') && !line.startsWith('+++')) return '<span class="d-add">' + safe + '</span>';
    if(line.startsWith('-') && !line.startsWith('---')) return '<span class="d-del">' + safe + '</span>';
    return safe;
  }).join('\\n');
}

function renderBoard(){
  const el = document.getElementById('view-board');
  const roleMap = Object.fromEntries((S.roles || []).map(r => [r.roleId, r]));
  const lanes = [['backlog','待规划'],['developing','执行中'],['review','审查 / 待合并'],['done','已完成 / 异常']];
  el.innerHTML = '<div class="container"><div class="kanban">' + lanes.map(([k, lbl]) => {
    const items = (S.tasks || []).filter(t => t.lane === k);
    return '<div class="lane"><div class="lane-head"><span>' + lbl + '</span><span class="pill">' + items.length + '</span></div>' +
      (items.length === 0
        ? '<div style="font-size:12px;color:var(--sub);padding:18px 8px;text-align:center">暂无任务</div>'
        : items.map(t => '<div class="tcard">' +
            '<div class="row">' + avHtml(roleMap[t.roleId] || { avatar: 17 }, 'sm') + '<strong style="font-size:13px">' + esc(t.title) + '</strong></div>' +
            '<div style="font-size:12px;color:var(--sub)">' + esc(t.summary) + '</div>' +
            (t.diffSummary ? '<pre class="diff">' + formatDiffHtml(t.diffSummary) + '</pre>' : '') +
            (t.verdict === 'READY_TO_MERGE'
              ? '<div class="row"><button class="btn pri sm" onclick="doAction(\\'team-bot-board\\',\\'merge_task:' + esc(t.runId) + '\\')">合并到基线</button><button class="btn sm" onclick="doAction(\\'team-bot-board\\',\\'retry_task:' + esc(t.runId) + '\\')">退回返工</button></div>'
              : '') +
          '</div>').join('')) +
      '</div>';
  }).join('') + '</div></div>';
}

function renderProjects(){
  const el = document.getElementById('view-projects');
  const projects = S.projects || [];
  el.innerHTML = '<div class="container">' +
    '<div class="between home-head"><h2>关联代码仓库 (' + projects.length + ')</h2>' +
      '<button class="btn sm" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-projects\\',\\'sync_projects\\')">同步 T3 Code 项目</button>' +
    '</div>' +
    (projects.length === 0
      ? '<div class="empty-box"><h3>尚未关联代码仓库</h3><p>点击上方「同步 T3 Code 项目」自动导入本机工作区。</p></div>'
      : '<div class="cards-grid">' + projects.map(p =>
          '<div class="card">' +
            '<div class="between"><div class="card-title">' + esc(p.name) + '</div><span class="pill pri">' + esc(p.baseBranch || 'main') + '</span></div>' +
            '<div class="card-sub" style="font-family:var(--mono);font-size:11.5px">' + esc(p.path) + '</div>' +
          '</div>'
        ).join('') + '</div>') +
  '</div>';
}

function fmtTime(ts){
  if(!ts) return '未安排';
  const d = new Date(ts);
  const pad = n => String(n).padStart(2, '0');
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function openAutomationModal(ruleId){
  const existing = ruleId ? (S?.automations || []).find(a => a.id === ruleId) : null;
  const firstTeam = (S?.teams || [])[0];
  const firstRole = (S?.roles || []).find(r => !r.isBuiltinGuide) || (S?.roles || [])[0];
  const firstProj = (S?.projects || [])[0];
  const firstGrp = (S?.groups || [])[0];
  autoDraft = existing ? { ...existing } : {
    id: '',
    name: '',
    enabled: true,
    scheduleType: 'weekdays',
    intervalMinutes: 60,
    timeOfDay: '09:30',
    cron: '30 9 * * 1-5',
    targetKind: firstTeam ? 'team' : 'role',
    targetId: firstTeam ? firstTeam.teamId : (firstRole?.roleId || 'guide'),
    projectId: firstProj?.projectId || '',
    conversationId: firstGrp ? ('group:' + firstGrp.groupId) : '',
    mode: 'implement',
    prompt: '',
  };
  autoModalOpen = true;
  renderAutomation();
}

function syncAutomationDraft(){
  if(!autoDraft) return;
  const g = id => document.getElementById(id);
  if(g('au-name')) autoDraft.name = g('au-name').value;
  if(g('au-mode')) autoDraft.mode = g('au-mode').value;
  if(g('au-target')){
    const raw = g('au-target').value;
    const idx = raw.indexOf(':');
    if(idx > 0){
      autoDraft.targetKind = raw.slice(0, idx);
      autoDraft.targetId = raw.slice(idx + 1);
    }
  }
  if(g('au-proj')) autoDraft.projectId = g('au-proj').value;
  if(g('au-conv')) autoDraft.conversationId = g('au-conv').value;
  if(g('au-sched')) autoDraft.scheduleType = g('au-sched').value;
  if(g('au-int')) autoDraft.intervalMinutes = Number(g('au-int').value || 60);
  if(g('au-time')) autoDraft.timeOfDay = g('au-time').value;
  if(g('au-cron')) autoDraft.cron = g('au-cron').value;
  if(g('au-prompt')) autoDraft.prompt = g('au-prompt').value;
  if(g('au-en')) autoDraft.enabled = g('au-en').checked;
}

async function submitAutomation(){
  syncAutomationDraft();
  if(!autoDraft?.name?.trim()){ showToast('请填写自动化任务名称', 'err'); return; }
  if(!autoDraft?.prompt?.trim()){ showToast('请填写任务执行指令', 'err'); return; }
  await doAction('team-bot-automation', 'save_automation', autoDraft);
}

function renderAutomation(){
  const el = document.getElementById('view-automation');
  if(!S) return;
  const teams = S.teams || [];
  const roles = S.roles || [];
  const projects = S.projects || [];
  const groups = S.groups || [];
  const rules = S.automations || [];
  const presets = S.automationPresets || [];
  const roleMap = Object.fromEntries(roles.map(r => [r.roleId, r]));
  const teamMap = Object.fromEntries(teams.map(t => [t.teamId, t]));
  const projMap = Object.fromEntries(projects.map(p => [p.projectId, p]));
  const grpMap = Object.fromEntries(groups.map(g => ['group:' + g.groupId, g]));

  if(autoModalOpen && autoDraft){
    const d = autoDraft;
    const targetVal = d.targetKind + ':' + d.targetId;
    const targetOpts = [
      ...teams.map(t => '<option value="team:' + esc(t.teamId) + '" ' + (targetVal === 'team:' + t.teamId ? 'selected' : '') + '>团队 · ' + esc(t.name) + '</option>'),
      ...roles.filter(r => !r.isBuiltinGuide).map(r => '<option value="role:' + esc(r.roleId) + '" ' + (targetVal === 'role:' + r.roleId ? 'selected' : '') + '>角色 · ' + esc(r.displayName) + '</option>'),
    ].join('') || '<option value="role:guide">团队向导</option>';

    const schedInput = d.scheduleType === 'interval'
      ? '<div class="field"><label>间隔分钟（最少 5）</label><input id="au-int" type="number" min="5" max="10080" class="field-input" value="' + esc(d.intervalMinutes || 60) + '"/></div>'
      : (d.scheduleType === 'daily' || d.scheduleType === 'weekdays')
        ? '<div class="field"><label>触发时间（HH:MM）</label><input id="au-time" class="field-input" value="' + esc(d.timeOfDay || '09:30') + '" placeholder="09:30"/></div>'
        : '<div class="field"><label>5 段 Cron（分 时 日 月 周）</label><input id="au-cron" class="field-input" value="' + esc(d.cron || '0 9 * * 1-5') + '" placeholder="0 9 * * 1-5"/></div>';

    el.innerHTML = '<div class="container"><div class="modal-stage"><div class="modal" style="max-width:540px" onkeydown="if((event.metaKey||event.ctrlKey)&&event.key===\\'Enter\\'){event.preventDefault();submitAutomation();}">' +
      '<div class="modal-head"><h3>' + (d.id ? '编辑自动化任务' : '新建自动化任务') + '</h3><button class="btn ghost sm" onclick="autoModalOpen=false;renderAutomation()">✕</button></div>' +
      '<div class="field" style="margin-bottom:10px"><label>任务名称</label><input id="au-name" class="field-input" value="' + esc(d.name) + '" placeholder="例如：每日 Bug 自动排查与修复"/></div>' +
      '<div class="field-grid">' +
        '<div class="field"><label>委派给团队 / 角色</label><select id="au-target" class="field-select">' + targetOpts + '</select></div>' +
        '<div class="field"><label>执行模式</label><select id="au-mode" class="field-select">' +
          '<option value="implement" ' + (d.mode !== 'analyze' ? 'selected' : '') + '>Worktree 自动修复 · 审后待合并</option>' +
          '<option value="analyze" ' + (d.mode === 'analyze' ? 'selected' : '') + '>只读分析 · 自动汇报到群</option>' +
        '</select></div>' +
      '</div>' +
      '<div class="field-grid">' +
        '<div class="field"><label>关联代码仓库</label><select id="au-proj" class="field-select"><option value="">使用默认项目 / 当前上下文</option>' +
          projects.map(p => '<option value="' + esc(p.projectId) + '" ' + (d.projectId === p.projectId ? 'selected' : '') + '>' + esc(p.name) + '</option>').join('') +
        '</select></div>' +
        '<div class="field"><label>进度与结果汇报群聊</label><select id="au-conv" class="field-select"><option value="">自动匹配团队所在群（无群则记入看板）</option>' +
          groups.map(g => '<option value="group:' + esc(g.groupId) + '" ' + (d.conversationId === 'group:' + g.groupId ? 'selected' : '') + '>' + esc(g.name) + '</option>').join('') +
        '</select></div>' +
      '</div>' +
      '<div class="field-grid">' +
        '<div class="field"><label>触发周期</label><select id="au-sched" class="field-select" onchange="syncAutomationDraft();renderAutomation()">' +
          '<option value="interval" ' + (d.scheduleType === 'interval' ? 'selected' : '') + '>每隔 N 分钟</option>' +
          '<option value="daily" ' + (d.scheduleType === 'daily' ? 'selected' : '') + '>每天固定时间</option>' +
          '<option value="weekdays" ' + (d.scheduleType === 'weekdays' ? 'selected' : '') + '>工作日固定时间</option>' +
          '<option value="cron" ' + (d.scheduleType === 'cron' ? 'selected' : '') + '>自定义 Cron</option>' +
        '</select></div>' +
        schedInput +
      '</div>' +
      '<div class="field" style="margin-bottom:10px"><label>执行指令（Prompt）</label><textarea id="au-prompt" class="brief-box" style="min-height:110px;margin:0" placeholder="描述团队到点后要排查哪些 Bug、分析哪些需求以及验收标准…">' + esc(d.prompt) + '</textarea></div>' +
      '<div class="check-row" style="margin-bottom:14px"><label><input id="au-en" type="checkbox" ' + (d.enabled ? 'checked' : '') + '/> 保存后立即启用定时调度</label></div>' +
      '<div class="modal-foot">' +
        '<button class="btn" onclick="autoModalOpen=false;renderAutomation()">取消</button>' +
        '<button class="btn pri" ' + (busy ? 'disabled' : '') + ' onclick="submitAutomation()">保存任务 <span class="kbd">⌘↩</span></button>' +
      '</div>' +
    '</div></div></div>';
    return;
  }

  let html = '<div class="container">' +
    '<div class="between home-head">' +
      '<div><h2>自动化任务 (' + rules.length + ')</h2><div style="font-size:12px;color:var(--sub);margin-top:2px">按周期自动唤醒智能体团队处理需求分析、Bug 修复与代码巡检，修改类任务在 Worktree 内审后推送 Diff 审批卡</div></div>' +
      '<button class="btn pri sm" onclick="openAutomationModal()">+ 新建自动化</button>' +
    '</div>';

  html += '<div class="sec-label">需求与 Bug 自动化预设（一键启用）</div><div class="preset-grid">';
  for(const p of presets){
    html += '<div class="preset-card">' +
      '<div class="preset-ico">' + esc(p.icon) + '</div>' +
      '<div style="flex:1;min-width:0">' +
        '<div class="between" style="margin-bottom:4px"><strong style="font-size:13.5px">' + esc(p.name) + '</strong>' +
          '<span class="pill ' + (p.mode === 'implement' ? 'pri' : '') + '">' + (p.mode === 'implement' ? 'Worktree 修复' : '只读分析') + '</span>' +
        '</div>' +
        '<div style="font-size:12px;color:var(--sub);margin-bottom:10px;line-height:1.45">' + esc(p.tagline) + '</div>' +
        '<button class="btn sm" ' + (busy ? 'disabled' : '') + ' onclick="doAction(\\'team-bot-automation\\',\\'apply_automation_preset:' + esc(p.presetId) + '\\')">+ 一键启用</button>' +
      '</div>' +
    '</div>';
  }
  html += '</div>';

  html += '<div class="sec-label">已配置的自动化 (' + rules.length + ')</div>';
  if(rules.length === 0){
    html += '<div class="empty-box" style="margin:12px auto"><h3>还没有自动化任务</h3><p>点上方任意预设一键启用，或点右上角「+ 新建自动化」自定义触发周期与团队指令。</p></div>';
  } else {
    html += '<div class="cards-grid">';
    for(const r of rules){
      const team = r.targetKind === 'team' ? teamMap[r.targetId] : null;
      const role = team ? roleMap[team.leaderRoleId] : roleMap[r.targetId];
      const targetName = team ? ('团队 · ' + team.name) : (role ? role.displayName : r.targetId);
      const proj = r.projectId ? projMap[r.projectId] : null;
      const grp = r.conversationId ? grpMap[r.conversationId] : null;
      const statusPill = r.running || r.lastStatus === 'running'
        ? '<span class="pill warn">运行中</span>'
        : r.lastStatus === 'error'
          ? '<span class="pill err">上次异常</span>'
          : r.enabled
            ? '<span class="pill ok">已启用</span>'
            : '<span class="pill">已暂停</span>';

      html += '<div class="card">' +
        '<div class="between">' +
          '<div class="row" style="flex:1;min-width:0">' + avHtml(team ? { avatar: team.avatar } : (role || { avatar: 17 })) +
            '<div style="flex:1;min-width:0"><div class="card-title">' + esc(r.name) + '</div>' +
            '<div class="card-sub">' + esc(r.scheduleLabel || '') + ' · ' + esc(targetName) + '</div></div>' +
          '</div>' +
          statusPill +
        '</div>' +
        '<div class="row">' +
          '<span class="pill ' + (r.mode === 'implement' ? 'pri' : '') + '">' + (r.mode === 'implement' ? 'Worktree 修复·待审批合并' : '只读分析·群汇报') + '</span>' +
          (proj ? '<span class="pill">📁 ' + esc(proj.name) + '</span>' : '') +
          (grp ? '<span class="pill">💬 ' + esc(grp.name) + '</span>' : '') +
        '</div>' +
        '<div class="auto-meta">' +
          '<span>下次：' + esc(r.enabled ? fmtTime(r.nextRunAt) : '已暂停') + '</span>' +
          '<span>已跑 ' + esc(r.runCount || 0) + ' 次' + (r.lastRunAt ? '（最近 ' + esc(fmtTime(r.lastRunAt)) + '）' : '') + '</span>' +
        '</div>' +
        (r.lastSummary ? '<div class="auto-summary">' + esc(r.lastSummary) + '</div>' : '') +
        '<div class="between" style="padding-top:4px;border-top:1px solid var(--border)">' +
          '<div class="row">' +
            '<button class="btn pri sm" ' + (busy || r.running ? 'disabled' : '') + ' onclick="doAction(\\'team-bot-automation\\',\\'run_automation_now:' + esc(r.id) + '\\')">▶ 立即运行</button>' +
            '<button class="btn sm" ' + (busy ? 'disabled' : '') + ' onclick="doAction(\\'team-bot-automation\\',\\'toggle_automation:' + esc(r.id) + '\\')">' + (r.enabled ? '暂停' : '启用') + '</button>' +
          '</div>' +
          '<div class="row">' +
            '<button class="btn ghost sm" onclick="openAutomationModal(\\'' + esc(r.id) + '\\')">编辑</button>' +
            '<button class="btn ghost sm" onclick="if(confirm(\\'确认删除自动化任务「' + esc(r.name) + '」？\\')){doAction(\\'team-bot-automation\\',\\'delete_automation:' + esc(r.id) + '\\');}">删除</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }
    html += '</div>';
  }

  html += '</div>';
  el.innerHTML = html;
}

// Paste image support when Create modal is open
window.addEventListener('paste', (e) => {
  if(activeTab !== 'studio' || subView !== 'create') return;
  const items = e.clipboardData?.items || [];
  for(const item of items){
    if(item.type && item.type.startsWith('image/')){
      const file = item.getAsFile();
      if(file){ handleCreateAvatarFile(file); break; }
    }
  }
});

loadState(true);
setInterval(() => {
  if(activeTab === 'board' || (activeTab === 'automation' && !autoModalOpen)) loadState(true).catch(() => {});
}, 4000);
</script>
</body>
</html>`;
}
