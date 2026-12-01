// SPDX-License-Identifier: GPL-3.0-only

/**
 * Master-detail Settings UI for "智能体提供方" (`agent-cli-mcp`), embedded directly inside
 * Tenon Desktop Settings (`placement: "plugin"`, `mode: "web"`) with Tenon Light & D10 Dark sync.
 */
export function renderAgentCliConfigHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>智能体提供方</title>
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
  --panel:#FFFFFF;
  --rail:#F5F4F0;
  --rail-active:#EAE8E1;
  --input:#FFFFFF;
  --hover:#EFECE5;
  --fg:#181A18;
  --sub:#666A66;
  --muted:#8B8F8B;
  --border:rgba(0,0,0,.09);
  --border-strong:rgba(0,0,0,.18);
  --pri:#2D6A4F;
  --pri-hover:#245740;
  --on-pri:#FFFFFF;
  --pri-s:rgba(45,106,79,.12);
  --switch-on:#2D6A4F;
  --switch-off:rgba(0,0,0,.18);
  --ok:#2E9E5B;
  --warn:#B45309;
  --err:#DC2626;
  --err-s:rgba(220,38,38,.1);
  --code-bg:#F2F1EC;
  --mono:ui-monospace,SFMono-Regular,Menlo,Monaco,monospace;
}
html[data-theme="dark"]{
  --bg:#0E100F;
  --panel:#141615;
  --rail:#111312;
  --rail-active:#1D201F;
  --input:#171A19;
  --hover:#1F2321;
  --fg:#ECECE9;
  --sub:#969B97;
  --muted:#6E7370;
  --border:rgba(255,255,255,.09);
  --border-strong:rgba(255,255,255,.18);
  --pri:#74C69D;
  --pri-hover:#8BD3AE;
  --on-pri:#042B1D;
  --pri-s:rgba(116,198,157,.14);
  --switch-on:#2D6A4F;
  --switch-off:rgba(255,255,255,.18);
  --ok:#52B788;
  --warn:#F59E0B;
  --err:#FCA5A5;
  --err-s:rgba(248,113,113,.14);
  --code-bg:#191C1B;
  --mono:ui-monospace,SFMono-Regular,Menlo,Monaco,monospace;
}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;overflow:hidden;background:var(--bg);color:var(--fg)}
body{
  font:13px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",system-ui,sans-serif;
  -webkit-font-smoothing:antialiased;
  display:flex;flex-direction:column;
  padding:14px 18px 16px;
  gap:10px;
}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-shrink:0}
.topbar-left{display:flex;align-items:center;gap:10px}
.page-title{font-size:16px;font-weight:650;letter-spacing:-0.01em}
.topbar-right{display:flex;align-items:center;gap:8px}
.ghost-btn{
  display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:7px;
  border:1px solid transparent;background:transparent;color:var(--sub);
  cursor:pointer;font:inherit;font-size:12px;transition:all .12s;
}
.ghost-btn:hover{background:var(--hover);color:var(--fg)}
.ghost-btn:disabled{opacity:.5;cursor:not-allowed}
.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:5px;
  padding:5px 11px;border-radius:8px;border:1px solid var(--border-strong);
  background:var(--input);color:var(--fg);cursor:pointer;font:inherit;font-size:12px;font-weight:500;
  transition:all .12s;
}
.btn:hover{background:var(--hover)}
.btn:disabled{opacity:.5;cursor:not-allowed}
.btn.pri{background:var(--pri);color:var(--on-pri);border-color:transparent;font-weight:600}
.btn.pri:hover{background:var(--pri-hover)}
.btn.xs{padding:3px 8px;font-size:11.5px;border-radius:6px}
.btn.danger{color:var(--err);border-color:var(--err-s);background:var(--err-s)}
.btn.danger:hover{border-color:var(--err)}
.shell{
  flex:1;min-height:0;
  display:grid;grid-template-columns:256px minmax(0,1fr);
  border:1px solid var(--border);border-radius:12px;overflow:hidden;
  background:var(--panel);
}
@media(max-width:680px){
  .shell{grid-template-columns:1fr;grid-template-rows:190px minmax(0,1fr)}
  .rail{border-right:none!important;border-bottom:1px solid var(--border)}
}
.rail{
  background:var(--rail);border-right:1px solid var(--border);
  overflow-y:auto;display:flex;flex-direction:column;
}
.rail-item{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:13px 14px;border-bottom:1px solid var(--border);cursor:pointer;
  transition:background .12s;
}
.rail-item:hover{background:var(--hover)}
.rail-item.active{background:var(--rail-active)}
.rail-left{display:flex;align-items:center;gap:11px;min-width:0;flex:1}
.ico{
  width:22px;height:22px;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center;
  color:var(--fg);opacity:.92;
}
.rail-item.dim .ico,.rail-item.dim .r-name{opacity:.52}
.r-meta{min-width:0;flex:1}
.r-top{display:flex;align-items:baseline;gap:6px;min-width:0}
.r-name{font-size:13.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.r-ver{font-family:var(--mono);font-size:11px;color:var(--muted);flex-shrink:0}
.r-sub{font-size:11.5px;color:var(--sub);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw{
  position:relative;width:36px;height:20px;border-radius:99px;
  background:var(--switch-off);cursor:pointer;flex-shrink:0;transition:background .15s;
}
.sw::after{
  content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;
  background:#FFFFFF;box-shadow:0 1px 2px rgba(0,0,0,.25);transition:transform .15s;
}
.sw.on{background:var(--switch-on)}
.sw.on::after{transform:translateX(16px)}
.sw.sm{width:32px;height:18px}
.sw.sm::after{width:14px;height:14px}
.sw.sm.on::after{transform:translateX(14px)}

.detail{
  overflow-y:auto;padding:22px 26px 32px;display:flex;flex-direction:column;gap:0;
}
.d-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px}
.d-head-left{display:flex;align-items:center;gap:10px}
.d-head-title{font-size:16px;font-weight:650}
.d-head-right{display:flex;align-items:center;gap:8px}
.sec{padding:16px 0;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:12px}
.sec:last-child{border-bottom:none}
.sec-title{font-size:15px;font-weight:650;margin-bottom:2px}
.sec-sub{font-size:12px;color:var(--sub)}
.row-setting{
  display:grid;grid-template-columns:minmax(0,1fr) minmax(220px,320px);
  align-items:center;gap:16px;padding:6px 0;
}
@media(max-width:780px){.row-setting{grid-template-columns:1fr;gap:6px}}
.rs-label{font-size:13.5px;font-weight:550;color:var(--fg)}
.rs-desc{font-size:12px;color:var(--sub);margin-top:2px}
.input,.select{
  width:100%;padding:7px 11px;border-radius:8px;border:1px solid var(--border-strong);
  background:var(--input);color:var(--fg);font:inherit;font-size:12.5px;outline:none;
  transition:border-color .12s;
}
.input:focus,.select:focus{border-color:var(--pri)}
.mono{font-family:var(--mono);font-size:12px}
.between{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.flex-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.status-line{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.status-text{font-size:12.5px;color:var(--sub)}
.status-text.ok{color:var(--ok)}
.status-text.warn{color:var(--warn)}
.status-text.err{color:var(--err)}
.probe-box{
  padding:9px 12px;border-radius:8px;background:var(--code-bg);border:1px solid var(--border);
  font-family:var(--mono);font-size:11.5px;color:var(--ok);white-space:pre-wrap;
}
.env-item{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:8px 11px;border-radius:8px;background:var(--input);border:1px solid var(--border);
}
.env-form{
  display:grid;grid-template-columns:1fr 1fr auto;gap:8px;align-items:center;
  padding:10px;border-radius:8px;background:var(--code-bg);border:1px solid var(--border);
}
.pill{
  display:inline-flex;align-items:center;padding:2px 7px;border-radius:99px;
  font-size:11px;background:var(--code-bg);color:var(--sub);border:1px solid var(--border);
}
.pill.pri{background:var(--pri-s);color:var(--pri);border-color:transparent;font-weight:500}
.model-toolbar{
  display:flex;align-items:center;gap:10px;flex-wrap:wrap;
}
.model-search{flex:1;min-width:160px}
.model-list{display:flex;flex-direction:column;gap:2px}
.model-row{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:8px 6px;border-radius:8px;transition:background .1s;
}
.model-row:hover{background:var(--hover)}
.model-left{display:flex;align-items:center;gap:10px;min-width:0;flex:1}
.star-btn{
  border:none;background:transparent;color:var(--muted);cursor:pointer;
  font-size:15px;line-height:1;padding:2px;flex-shrink:0;
}
.star-btn:hover,.star-btn.on{color:var(--warn)}
.m-name{font-size:13px;font-weight:550;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.m-id{font-family:var(--mono);font-size:11.5px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.model-right{display:flex;align-items:center;gap:8px;flex-shrink:0}
.m-tag{font-size:11.5px;color:var(--muted);white-space:nowrap}
.icon-btn{
  border:none;background:transparent;color:var(--muted);cursor:pointer;
  padding:3px 5px;border-radius:5px;font-size:12px;line-height:1;
}
.icon-btn:hover{background:var(--code-bg);color:var(--fg)}
.icon-btn:disabled{opacity:.3;cursor:default}

.global-bar{
  display:flex;align-items:center;gap:10px;flex-wrap:wrap;
  padding:10px 14px;border-radius:10px;background:var(--panel);border:1px solid var(--border);
  flex-shrink:0;
}
.global-bar .g-item{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--sub)}
.global-bar .select{width:auto;padding:4px 8px;font-size:12px}

.modal-backdrop{
  position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.55);
  display:flex;align-items:center;justify-content:center;padding:18px;
}
.modal{
  width:100%;max-width:500px;background:var(--panel);border:1px solid var(--border-strong);
  border-radius:14px;padding:18px;display:flex;flex-direction:column;gap:12px;
  box-shadow:0 20px 50px rgba(0,0,0,.45);
}
.tab-bar{display:flex;gap:6px;flex-wrap:wrap}
.tab-btn{
  padding:5px 10px;border-radius:8px;border:1px solid var(--border);
  background:var(--code-bg);color:var(--sub);cursor:pointer;font:inherit;font-size:12px;font-weight:500;
}
.tab-btn.active{background:var(--pri-s);color:var(--pri);border-color:var(--pri);font-weight:600}
.device-box{
  padding:14px;border-radius:10px;background:var(--code-bg);border:1px solid var(--pri);
  display:flex;flex-direction:column;gap:10px;align-items:flex-start;
}
.device-code{
  font-family:var(--mono);font-size:22px;font-weight:700;letter-spacing:2.5px;
  color:var(--pri);user-select:all;
}
.log-box{
  padding:9px 11px;border-radius:8px;background:var(--code-bg);border:1px solid var(--border);
  font-family:var(--mono);font-size:11px;color:var(--sub);white-space:pre-wrap;
  max-height:150px;overflow-y:auto;width:100%;
}
.toast{
  position:fixed;right:20px;bottom:18px;z-index:80;max-width:380px;padding:8px 13px;border-radius:9px;
  background:var(--panel);border:1px solid var(--pri);color:var(--pri);font-size:12px;font-weight:500;
  opacity:0;pointer-events:none;transform:translateY(8px);transition:all .16s;
}
.toast.show{opacity:1;transform:translateY(0)}
.toast.err{border-color:var(--err);color:var(--err)}
</style>
</head>
<body>
<div id="app" style="display:flex;flex-direction:column;gap:10px;height:100%;min-height:0">
  <div style="padding:20px;color:var(--sub)">正在加载智能体提供方…</div>
</div>
<div id="modal-root"></div>
<div id="toast" class="toast"></div>
<script>
const ICONS = {
  codex: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="8.5"/><path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6M12 3.5v17M3.5 12h17" opacity=".7"/></svg>',
  claude: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#D97757" stroke-width="1.9" stroke-linecap="round"><path d="M12 3v18M4.5 7.5l15 9M19.5 7.5l-15 9M3 12h18"/></svg>',
  opencode: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1"><rect x="4" y="4" width="16" height="16" rx="2.5"/><rect x="9" y="9" width="6" height="6" fill="currentColor" stroke="none"/></svg>',
  agy: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#4F8DF5" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 19L12 5l7 14"/><path d="M8.5 14.5c1.8-1.4 5.2-1.4 7 0" stroke="#34A853"/></svg>',
  dsh: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 14c2-4 5-4 7 0 2-4 5-4 7 0 1.2-2.4 2.8-3 4-1.5"/><path d="M3 14c2 2 5 2 7 0 2 2 5 2 7 0"/></svg>',
  gemini: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="#60A5FA" stroke-width="1.9"><path d="M12 3c.8 4.8 4.2 8.2 9 9-4.8.8-8.2 4.2-9 9-.8-4.8-4.2-8.2-9-9 4.8-.8 8.2-4.2 9-9z"/></svg>',
  codebuddy: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="12" rx="3.5"/><path d="M8 21l2.2-4M16 21l-2.2-4"/><circle cx="9" cy="11" r="1.1" fill="currentColor" stroke="none"/><circle cx="15" cy="11" r="1.1" fill="currentColor" stroke="none"/></svg>',
  zcode: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M6 6h12l-12 12h12"/></svg>',
  copilot: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="8" width="16" height="9" rx="4.5"/><path d="M12 4.5v3.5M8.5 13h.01M15.5 13h.01" stroke-width="2.2"/></svg>',
  cursor: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M6 3.5l13 8.2-5.6 1.3-2.4 5.4z"/></svg>',
  qwen: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="11" cy="11" r="6"/><path d="M15.6 15.6L21 21"/></svg>',
  kimi: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M15.5 3.5a8.5 8.5 0 100 17 9.5 9.5 0 010-17z"/></svg>',
  iflow: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 9c3-3.5 6-3.5 9 0s6 3.5 9 0"/><path d="M3 15c3-3.5 6-3.5 9 0s6 3.5 9 0"/></svg>',
};

const ENV_PRESETS = {
  codex: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
  claude: ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL'],
  dsh: ['DEEPSEEK_API_KEY', 'OPENCODE_API_KEY'],
  opencode: ['OPENCODE_API_KEY', 'OPENAI_BASE_URL'],
  agy: ['AGY_APP_DATA_DIR'],
  gemini: ['GEMINI_API_KEY'],
  codebuddy: ['CODEBUDDY_API_KEY', 'CODEBUDDY_BASE_URL'],
  zcode: ['ZCODE_API_KEY', 'ZHIPU_API_KEY'],
  copilot: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN'],
  cursor: ['CURSOR_API_KEY'],
  qwen: ['OPENAI_API_KEY', 'OPENAI_BASE_URL'],
  kimi: ['MOONSHOT_API_KEY'],
  iflow: ['IFLOW_API_KEY'],
};

let S = null;
let selectedId = 'codex';
let busy = false;
let modelQuery = '';
let showGlobalBar = false;
let showAddEnv = false;
let showCustomModelModal = false;
let probeText = '';
let logoutConfirmFor = null;
let loginModal = null;
let loginPollTimer = null;

const esc = s => String(s ?? '').replace(/[&<>"'\\\\]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','\\\\':'&#92;'}[c]));
const isSafeHttpUrl = u => /^https?:\\/\\//i.test(String(u ?? '').trim());
let toastTimer = null;
function showToast(msg, isErr){
  const el = document.getElementById('toast');
  if(!el) return;
  el.textContent = msg;
  el.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}
window.__tenonApplyTheme = function(isDark){
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
};

function relativeChecked(ts){
  if(!ts) return '检查状态';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if(diffSec < 60) return '检查于 刚刚';
  const mins = Math.floor(diffSec / 60);
  if(mins < 60) return '检查于 ' + mins + ' 分钟前';
  return '检查于 ' + Math.floor(mins / 60) + ' 小时前';
}

function railStatusText(d){
  if(!d.enabled) return '已停用';
  if(!d.installed) return '未安装';
  if(d.authStatus === 'authenticated') return '已认证';
  if(d.authStatus === 'hint') return '可用';
  if(d.authStatus === 'not_authenticated') return '未登录';
  return '待确认';
}

function detailStatusClass(d){
  if(!d.enabled) return '';
  if(!d.installed) return 'err';
  if(d.authStatus === 'authenticated' || d.authStatus === 'hint') return 'ok';
  return 'warn';
}

const UI_TOKEN = (() => {
  try {
    const u = new URL(location.href);
    const tok = u.searchParams.get('uiToken') || '';
    if (tok) {
      u.searchParams.delete('uiToken');
      history.replaceState(null, '', u.pathname + u.search + u.hash);
    }
    return tok;
  } catch { return ''; }
})();

function uiHeaders(extra = {}){
  return UI_TOKEN ? Object.assign({ 'X-Tenon-UI-Token': UI_TOKEN }, extra) : Object.assign({}, extra);
}

async function callAction(actionId, dataModel = {}, silent = false){
  if(busy) return;
  busy = true;
  render();
  try {
    const r = await fetch('/ui/action', {
      method: 'POST',
      headers: uiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ actionId, dataModel }),
    });
    const j = await r.json();
    if(j.state) S = j.state;
    if(typeof j.probeText === 'string') probeText = j.probeText;
    if(!silent && (j.notice || !j.ok)) showToast(j.notice || (j.ok ? '已保存' : '操作失败'), !j.ok);
  } catch (err) {
    showToast('请求失败: ' + (err?.message || err), true);
  } finally {
    busy = false;
    render();
  }
}

async function loadInitial(){
  const r = await fetch('/ui/api/state', { headers: uiHeaders() });
  S = await r.json();
  const list = S?.drivers || [];
  const preferred = list.find(d => d.driverId === S?.config?.defaultDriverId) || list.find(d => d.installed) || list[0];
  if(preferred) selectedId = preferred.driverId;
  render();
}

function selectDriver(id){
  selectedId = id;
  modelQuery = '';
  probeText = '';
  showAddEnv = false;
  logoutConfirmFor = null;
  render();
}

function saveCurrentDriver(driverId){
  callAction('save_driver:' + driverId, {
    displayNameOverride: document.getElementById('f-name')?.value ?? '',
    cliPathOverride: document.getElementById('f-path')?.value ?? '',
    homeDirValue: document.getElementById('f-home')?.value ?? '',
    extraArgsText: document.getElementById('f-args')?.value ?? '',
  });
}

function saveGlobalField(){
  callAction('save_global', {
    defaultDriverId: document.getElementById('g-drv')?.value || S?.config?.defaultDriverId || 'dsh',
    preferredTransport: document.getElementById('g-tr')?.value || S?.config?.preferredTransport || 'auto',
    defaultPermissionProfile: document.getElementById('g-perm')?.value || S?.config?.defaultPermissionProfile || 'workspace-write',
    autoWorktree: Boolean(document.getElementById('g-wt')?.checked),
  });
}

function moveModel(driverId, modelId, dir){
  const drv = (S?.drivers || []).find(d => d.driverId === driverId);
  if(!drv) return;
  const ids = (drv.models || []).map(m => m.id);
  const idx = ids.indexOf(modelId);
  const target = idx + dir;
  if(idx < 0 || target < 0 || target >= ids.length) return;
  const tmp = ids[idx];
  ids[idx] = ids[target];
  ids[target] = tmp;
  callAction('reorder_model:' + driverId, { modelIds: ids }, true);
}

function render(){
  const app = document.getElementById('app');
  if(!app || !S) return;
  const drivers = S.drivers || [];
  const cfg = S.config || {};
  const cur = drivers.find(d => d.driverId === selectedId) || drivers[0];

  const allModels = cur?.models || [];
  const q = modelQuery.trim().toLowerCase();
  const filteredModels = q
    ? allModels.filter(m =>
        (m.label || '').toLowerCase().includes(q) ||
        (m.shortId || '').toLowerCase().includes(q) ||
        (m.id || '').toLowerCase().includes(q) ||
        (m.group || '').toLowerCase().includes(q)
      )
    : allModels;
  const anyEnabled = filteredModels.some(m => m.enabled);

  app.innerHTML =
    '<div class="topbar">' +
      '<div class="topbar-left">' +
        '<span class="page-title">智能体提供方</span>' +
        '<button class="ghost-btn" onclick="showGlobalBar=!showGlobalBar;render()">' + (showGlobalBar ? '收起全局选项' : '全局选项 ▾') + '</button>' +
      '</div>' +
      '<div class="topbar-right">' +
        '<button class="ghost-btn" '+(busy?'disabled':'')+' onclick="callAction(\\'rescan_drivers\\')">↻ ' + esc(relativeChecked(S.lastCheckedAt)) + '</button>' +
      '</div>' +
    '</div>' +
    (showGlobalBar ? (
      '<div class="global-bar">' +
        '<div class="g-item"><span>默认提供方</span><select id="g-drv" class="select" onchange="saveGlobalField()">' +
          drivers.map(d => '<option value="'+esc(d.driverId)+'" '+(d.driverId===cfg.defaultDriverId?'selected':'')+'>'+esc(d.displayName)+'</option>').join('') +
        '</select></div>' +
        '<div class="g-item"><span>协议</span><select id="g-tr" class="select" onchange="saveGlobalField()">' +
          '<option value="auto" '+((cfg.preferredTransport||'auto')==='auto'?'selected':'')+'>ACP v1 优先</option>' +
          '<option value="acp" '+(cfg.preferredTransport==='acp'?'selected':'')+'>强制 ACP</option>' +
          '<option value="cli" '+(cfg.preferredTransport==='cli'?'selected':'')+'>仅 CLI</option>' +
        '</select></div>' +
        '<div class="g-item"><span>权限</span><select id="g-perm" class="select" onchange="saveGlobalField()">' +
          '<option value="workspace-write" '+(cfg.defaultPermissionProfile==='workspace-write'?'selected':'')+'>工作区可写</option>' +
          '<option value="read-only" '+(cfg.defaultPermissionProfile==='read-only'?'selected':'')+'>只读排查</option>' +
          '<option value="full-auto" '+(cfg.defaultPermissionProfile==='full-auto'?'selected':'')+'>全自动</option>' +
        '</select></div>' +
        '<label class="g-item" style="cursor:pointer"><input id="g-wt" type="checkbox" '+(cfg.autoWorktree!==false?'checked':'')+' onchange="saveGlobalField()"/> 自动 Worktree 隔离</label>' +
      '</div>'
    ) : '') +
    '<div class="shell">' +
      '<div class="rail">' +
        drivers.map(d =>
          '<div class="rail-item '+(d.driverId===cur?.driverId?'active':'')+(d.enabled?'':' dim')+'" onclick="selectDriver(\\''+esc(d.driverId)+'\\')">' +
            '<div class="rail-left">' +
              '<span class="ico">' + (ICONS[d.driverId] || ICONS.codex) + '</span>' +
              '<div class="r-meta">' +
                '<div class="r-top">' +
                  '<span class="r-name">' + esc(d.displayName) + '</span>' +
                  (d.version ? '<span class="r-ver">' + esc(d.version) + '</span>' : '') +
                '</div>' +
                '<div class="r-sub">' + esc(railStatusText(d)) + '</div>' +
              '</div>' +
            '</div>' +
            '<div class="sw '+(d.enabled?'on':'')+'" title="启用/停用" onclick="event.stopPropagation();callAction(\\'toggle_driver:'+esc(d.driverId)+'\\',{enabled:'+(!d.enabled)+'})"></div>' +
          '</div>'
        ).join('') +
      '</div>' +
      (cur ? (
        '<div class="detail">' +
          '<div class="d-head">' +
            '<div class="d-head-left">' +
              '<span class="ico">' + (ICONS[cur.driverId] || ICONS.codex) + '</span>' +
              '<span class="d-head-title">' + esc(cur.displayName) + '</span>' +
              (cur.supportsAcp ? '<span class="pill pri">ACP v1</span>' : '<span class="pill">CLI</span>') +
            '</div>' +
            '<div class="d-head-right">' +
              (cur.version ? '<span class="mono" style="color:var(--muted)">' + esc(cur.version) + '</span>' : '') +
              ((cur.installed && (cur.authMethods||[]).length > 0)
                ? '<button class="btn xs '+(cur.authStatus==='not_authenticated'||cur.authStatus==='unknown'?'pri':'')+'" '+(busy?'disabled':'')+' onclick="openLoginModal(\\''+esc(cur.driverId)+'\\')">' + (cur.authStatus==='authenticated'?'切换账号':'登录') + '</button>'
                : '') +
              ((cur.installed && cur.supportsLogout && cur.authStatus === 'authenticated')
                ? (logoutConfirmFor === cur.driverId
                    ? '<button class="btn xs danger" onclick="logoutConfirmFor=null;callAction(\\'logout_driver:'+esc(cur.driverId)+'\\')">确认退出</button><button class="btn xs" onclick="logoutConfirmFor=null;render()">取消</button>'
                    : '<button class="btn xs" onclick="logoutConfirmFor=\\''+esc(cur.driverId)+'\\';render()">退出登录</button>')
                : '') +
              '<button class="btn xs" '+(busy?'disabled':'')+' onclick="callAction(\\'probe_driver:'+esc(cur.driverId)+'\\')">测试连通</button>' +
            '</div>' +
          '</div>' +

          '<div class="sec" style="padding-top:4px">' +
            '<div class="status-line">' +
              '<div>' +
                '<div class="rs-label">状态</div>' +
                '<div class="status-text '+detailStatusClass(cur)+'" style="margin-top:3px">' + esc(railStatusText(cur)) + (cur.authDetail ? ' · ' + esc(cur.authDetail) : '') + '</div>' +
              '</div>' +
            '</div>' +
            (probeText ? '<div class="probe-box">' + esc(probeText) + '</div>' : '') +
            '<div class="row-setting" style="margin-top:4px">' +
              '<div class="rs-label">显示名称</div>' +
              '<input id="f-name" class="input" value="'+esc(cur.displayNameOverride || cur.displayName)+'" placeholder="'+esc(cur.baseDisplayName || cur.driverId)+'" onchange="saveCurrentDriver(\\''+esc(cur.driverId)+'\\')"/>' +
            '</div>' +
          '</div>' +

          '<div class="sec">' +
            '<div class="sec-title">运行环境</div>' +
            '<div class="row-setting">' +
              '<div><div class="rs-label">可执行文件路径</div><div class="rs-desc">此实例使用的 ' + esc(cur.baseDisplayName || cur.driverId) + ' 可执行文件路径。</div></div>' +
              '<input id="f-path" class="input mono" value="'+esc(cur.cliPathOverride || '')+'" placeholder="'+esc(cur.cliPath || cur.driverId)+'" onchange="saveCurrentDriver(\\''+esc(cur.driverId)+'\\')"/>' +
            '</div>' +
            (cur.homeDirMeta ? (
              '<div class="row-setting">' +
                '<div><div class="rs-label">' + esc(cur.homeDirMeta.label) + '</div><div class="rs-desc">' + esc(cur.homeDirMeta.description) + '</div></div>' +
                '<input id="f-home" class="input mono" value="'+esc(cur.homeDirValue || '')+'" placeholder="'+esc(cur.homeDirMeta.placeholder)+'" onchange="saveCurrentDriver(\\''+esc(cur.driverId)+'\\')"/>' +
              '</div>'
            ) : '') +
            '<div class="row-setting">' +
              '<div><div class="rs-label">启动参数</div><div class="rs-desc">启动智能体会话时传给 CLI 的额外参数（空格分隔）。</div></div>' +
              '<input id="f-args" class="input mono" value="'+esc(cur.extraArgsText || '')+'" placeholder="留空使用默认参数" onchange="saveCurrentDriver(\\''+esc(cur.driverId)+'\\')"/>' +
            '</div>' +
          '</div>' +

          '<div class="sec">' +
            '<div class="sec-title">环境</div>' +
            '<div class="between">' +
              '<div><div class="rs-label">变量</div><div class="rs-desc">各实例的 API 密钥、基础 URL 和其他 CLI 设置（0600 落盘，敏感值自动脱敏）。</div></div>' +
              '<button class="btn" onclick="showAddEnv=!showAddEnv;render()">+ 添加变量</button>' +
            '</div>' +
            (showAddEnv ? (
              '<div class="env-form">' +
                '<input id="env-k" class="input mono" placeholder="变量名，如 ' + esc((ENV_PRESETS[cur.driverId]||['API_KEY'])[0]) + '"/>' +
                '<input id="env-v" class="input mono" placeholder="变量值"/>' +
                '<button class="btn pri" onclick="addEnv(\\''+esc(cur.driverId)+'\\')">保存</button>' +
              '</div>'
            ) : '') +
            ((cur.envEntries||[]).length > 0
              ? (cur.envEntries||[]).map(e =>
                  '<div class="env-item">' +
                    '<div class="flex-row"><span class="mono" style="font-weight:600">'+esc(e.key)+'</span><span class="mono" style="color:var(--sub)">'+esc(e.valuePreview)+'</span>'+(e.isSecret?'<span class="pill">已脱敏</span>':'')+'</div>' +
                    '<button class="icon-btn" title="删除" data-act="delete-env" data-driver="'+esc(cur.driverId)+'" data-key="'+esc(e.key)+'">✕</button>' +
                  '</div>'
                ).join('')
              : '') +
          '</div>' +

          '<div class="sec">' +
            '<div class="sec-title">模型</div>' +
            '<div class="sec-sub">模型偏好、收藏与自定义模型保存在本机配置中，并同步用于会话与团队调度。</div>' +
            '<div class="model-toolbar">' +
              '<input id="m-filter" class="input model-search" value="'+esc(modelQuery)+'" placeholder="筛选模型" oninput="modelQuery=this.value;render();const el=document.getElementById(\\'m-filter\\');if(el){el.focus();el.setSelectionRange(el.value.length,el.value.length);}"/>' +
              '<button class="ghost-btn" '+(busy?'disabled':'')+' onclick="callAction(\\'toggle_all_models:'+esc(cur.driverId)+'\\',{enabled:'+(!anyEnabled)+',modelIds:'+esc(JSON.stringify(filteredModels.map(m=>m.id)))+'})">' + (anyEnabled ? '全部停用' : '全部启用') + '</button>' +
              '<span class="sec-sub">' + filteredModels.length + ' 个模型</span>' +
              '<button class="btn" onclick="showCustomModelModal=true;renderModal()">+ 添加自定义模型</button>' +
            '</div>' +
            '<div class="model-list">' +
              (filteredModels.length === 0
                ? '<div class="sec-sub" style="padding:10px 4px">没有匹配的模型。</div>'
                : filteredModels.map((m, idx) =>
                    '<div class="model-row">' +
                      '<div class="model-left">' +
                        '<button class="star-btn '+(m.favorite?'on':'')+'" title="收藏" onclick="callAction(\\'toggle_favorite_model:'+esc(cur.driverId)+'\\',{modelId:'+esc(JSON.stringify(m.id))+'},true)">' + (m.favorite ? '★' : '☆') + '</button>' +
                        '<span class="m-name" title="'+esc(m.label)+'">' + esc(m.label) + '</span>' +
                        '<span class="m-id" title="'+esc(m.id)+'">' + esc(m.shortId || m.id) + '</span>' +
                      '</div>' +
                      '<div class="model-right">' +
                        (m.group ? '<span class="m-tag">' + esc(m.group) + '</span>' : '') +
                        (m.custom ? '<button class="icon-btn" title="删除自定义模型" onclick="callAction(\\'remove_custom_model:'+esc(cur.driverId)+'\\',{id:'+esc(JSON.stringify(m.id))+'})">✕</button>' : '') +
                        (!q ? '<button class="icon-btn" title="上移" '+(idx===0?'disabled':'')+' onclick="moveModel(\\''+esc(cur.driverId)+'\\','+esc(JSON.stringify(m.id))+',-1)">↑</button>' : '') +
                        (!q ? '<button class="icon-btn" title="下移" '+(idx===filteredModels.length-1?'disabled':'')+' onclick="moveModel(\\''+esc(cur.driverId)+'\\','+esc(JSON.stringify(m.id))+',1)">↓</button>' : '') +
                        '<div class="sw sm '+(m.enabled?'on':'')+'" title="启用/停用模型" onclick="callAction(\\'toggle_model:'+esc(cur.driverId)+'\\',{modelId:'+esc(JSON.stringify(m.id))+',enabled:'+(!m.enabled)+'},true)"></div>' +
                      '</div>' +
                    '</div>'
                  ).join('')) +
            '</div>' +
          '</div>' +
        '</div>'
      ) : '') +
    '</div>';
  renderModal();
}

function addEnv(driverId){
  const key = (document.getElementById('env-k')?.value || '').trim();
  const value = document.getElementById('env-v')?.value || '';
  if(!key){ showToast('请输入变量名', true); return; }
  showAddEnv = false;
  callAction('set_driver_env:' + driverId, { key, value });
}

function submitCustomModel(){
  const id = (document.getElementById('cm-id')?.value || '').trim();
  const label = (document.getElementById('cm-label')?.value || '').trim();
  if(!id){ showToast('请输入模型 ID', true); return; }
  showCustomModelModal = false;
  renderModal();
  callAction('add_custom_model:' + selectedId, { id, label });
}

function openLoginModal(driverId){
  stopLoginPoll();
  const drv = (S?.drivers || []).find(d => d.driverId === driverId);
  if(!drv) return;
  const methods = drv.authMethods || [];
  loginModal = { driverId, methodId: methods[0]?.id || '', session: null, starting: false };
  renderModal();
}

function stopLoginPoll(){
  if(loginPollTimer){ clearInterval(loginPollTimer); loginPollTimer = null; }
}

async function closeLoginModal(cancelRunning){
  stopLoginPoll();
  if(cancelRunning && loginModal?.session?.status === 'running'){
    try {
      await fetch('/ui/action', {
        method: 'POST',
        headers: uiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ actionId: 'cancel_login:' + loginModal.session.loginId, dataModel: {} }),
      });
    } catch {}
  }
  loginModal = null;
  renderModal();
}

async function triggerLoginStart(){
  if(!loginModal || loginModal.starting) return;
  const drv = (S?.drivers || []).find(d => d.driverId === loginModal.driverId);
  const method = (drv?.authMethods || []).find(m => m.id === loginModal.methodId);
  if(!method) return;
  const apiKey = method.kind === 'api_key' ? (document.getElementById('login-apikey')?.value || '').trim() : undefined;
  if(method.kind === 'api_key' && !apiKey){
    showToast('请先粘贴有效的 API Key', true);
    return;
  }
  loginModal.starting = true;
  renderModal();
  try {
    const r = await fetch('/ui/action', {
      method: 'POST',
      headers: uiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        actionId: 'start_login:' + loginModal.driverId,
        dataModel: { methodId: method.id, ...(apiKey ? { apiKey } : {}) },
      }),
    });
    const j = await r.json();
    if(j.state){ S = j.state; render(); }
    if(!j.ok){
      showToast(j.notice || '启动登录失败', true);
      loginModal.starting = false;
      renderModal();
      return;
    }
    loginModal.session = j.loginSession || null;
    loginModal.starting = false;
    if(loginModal.session?.status === 'succeeded'){
      showToast(j.notice || '登录成功');
      if(method.kind === 'api_key') loginModal = null;
      renderModal();
      return;
    }
    if(loginModal.session?.status === 'running'){
      startLoginPoll(loginModal.session.loginId);
    }
    renderModal();
  } catch (err) {
    showToast('登录请求失败: ' + (err?.message || err), true);
    loginModal.starting = false;
    renderModal();
  }
}

function startLoginPoll(loginId){
  stopLoginPoll();
  loginPollTimer = setInterval(async () => {
    if(!loginModal || !loginModal.session || loginModal.session.loginId !== loginId){
      stopLoginPoll();
      return;
    }
    try {
      const r = await fetch('/ui/action', {
        method: 'POST',
        headers: uiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ actionId: 'poll_login:' + loginId, dataModel: {} }),
      });
      const j = await r.json();
      if(j.loginSession) loginModal.session = j.loginSession;
      if(j.state){ S = j.state; render(); }
      if(loginModal.session?.status === 'succeeded'){
        stopLoginPoll();
        showToast(j.notice || '登录成功');
        loginModal = null;
        renderModal();
        return;
      }
      if(loginModal.session?.status === 'failed' || loginModal.session?.status === 'cancelled'){
        stopLoginPoll();
        if(loginModal.session.error) showToast(loginModal.session.error, true);
      }
      renderModal();
    } catch {}
  }, 1200);
}

function copyText(txt, label){
  if(navigator.clipboard?.writeText){
    navigator.clipboard.writeText(txt).then(() => showToast('已复制' + (label || '内容')));
  }
}

function renderModal(){
  const host = document.getElementById('modal-root');
  if(!host) return;
  if(showCustomModelModal){
    host.innerHTML =
      '<div class="modal-backdrop" onclick="if(event.target===this){showCustomModelModal=false;renderModal();}">' +
        '<div class="modal">' +
          '<div class="between"><span class="d-head-title">添加自定义模型</span><button class="icon-btn" onclick="showCustomModelModal=false;renderModal()">✕</button></div>' +
          '<div><div class="rs-desc" style="margin-bottom:5px">模型 ID（传给 CLI / ACP 的精确值）</div><input id="cm-id" class="input mono" placeholder="例如 deepseek-v4-pro 或 gpt-6.2-sol"/></div>' +
          '<div><div class="rs-desc" style="margin-bottom:5px">显示名称（可选）</div><input id="cm-label" class="input" placeholder="例如 DeepSeek V4 Pro"/></div>' +
          '<div class="flex-row" style="justify-content:flex-end">' +
            '<button class="btn" onclick="showCustomModelModal=false;renderModal()">取消</button>' +
            '<button class="btn pri" onclick="submitCustomModel()">添加</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    return;
  }
  if(!loginModal){ host.innerHTML = ''; return; }
  const drv = (S?.drivers || []).find(d => d.driverId === loginModal.driverId);
  if(!drv){ host.innerHTML = ''; return; }
  const methods = drv.authMethods || [];
  const method = methods.find(m => m.id === loginModal.methodId) || methods[0];
  const sess = loginModal.session;

  let bodyHtml = '';
  if(method?.kind === 'api_key'){
    bodyHtml =
      '<div><div class="rs-desc" style="margin-bottom:5px">' + esc(method.envVarName || 'API Key') + '（安全提交，保存后不回显明文）</div>' +
      '<input id="login-apikey" class="input mono" type="password" autocomplete="off" placeholder="sk-..."/></div>' +
      '<div class="flex-row" style="justify-content:flex-end">' +
        '<button class="btn" onclick="closeLoginModal(false)">取消</button>' +
        '<button class="btn pri" '+(loginModal.starting?'disabled':'')+' onclick="triggerLoginStart()">'+(loginModal.starting?'保存中…':'安全保存并检查')+'</button>' +
      '</div>';
  } else if(method?.kind === 'terminal_guide'){
    bodyHtml =
      (method.commandHint
        ? '<div class="env-item"><span class="mono">'+esc(method.commandHint)+'</span><button class="btn xs" data-act="copy-text" data-copy="'+esc(method.commandHint)+'" data-label="命令">复制命令</button></div>'
        : '') +
      '<div class="flex-row" style="justify-content:flex-end">' +
        '<button class="btn" onclick="closeLoginModal(false)">关闭</button>' +
        '<button class="btn pri" onclick="const d=loginModal.driverId;closeLoginModal(false);callAction(\\'probe_driver:\\'+d)">已完成，重新检查</button>' +
      '</div>';
  } else {
    bodyHtml =
      (!sess
        ? '<div class="flex-row" style="justify-content:flex-end">' +
            '<button class="btn" onclick="closeLoginModal(false)">取消</button>' +
            '<button class="btn pri" '+(loginModal.starting?'disabled':'')+' onclick="triggerLoginStart()">'+(loginModal.starting?'启动中…':'开始登录')+'</button>' +
          '</div>'
        : (
            (sess.verificationUrl || sess.userCode
              ? '<div class="device-box">' +
                  (sess.userCode
                    ? '<div class="between" style="width:100%"><div><div class="rs-desc">一次性设备码</div><div class="device-code">'+esc(sess.userCode)+'</div></div><button class="btn xs" data-act="copy-text" data-copy="'+esc(sess.userCode)+'" data-label="设备码">复制验证码</button></div>'
                    : '') +
                  (sess.verificationUrl
                    ? (isSafeHttpUrl(sess.verificationUrl)
                        ? '<div class="between" style="width:100%;gap:8px"><a class="btn pri" href="'+esc(sess.verificationUrl)+'" target="_blank" rel="noopener noreferrer">打开授权页面 ↗</a><span class="mono rs-desc" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">'+esc(sess.verificationUrl)+'</span></div>'
                        : '<div class="between" style="width:100%;gap:8px"><span class="mono rs-desc" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">'+esc(sess.verificationUrl)+'</span></div>')
                    : '') +
                '</div>'
              : '<div class="env-item"><span class="rs-desc">正在等待 CLI 返回授权链接或设备码…</span></div>') +
            ((sess.outputLines||[]).length > 0 ? '<div class="log-box">'+esc(sess.outputLines.join('\\n'))+'</div>' : '') +
            (sess.error ? '<div class="status-text err">'+esc(sess.error)+'</div>' : '') +
            '<div class="between">' +
              '<span class="rs-desc">'+(sess.status==='running'?'等待浏览器完成授权，成功后将自动刷新…':sess.status==='failed'?'授权未完成，可重试':'已结束')+'</span>' +
              '<div class="flex-row">' +
                (sess.status==='running' ? '<button class="btn danger" onclick="closeLoginModal(true)">取消登录</button>' : '<button class="btn" onclick="loginModal.session=null;renderModal()">重试</button><button class="btn" onclick="closeLoginModal(false)">关闭</button>') +
              '</div>' +
            '</div>'
          ));
  }

  host.innerHTML =
    '<div class="modal-backdrop" onclick="if(event.target===this)closeLoginModal(true)">' +
      '<div class="modal">' +
        '<div class="between">' +
          '<span class="d-head-title">'+esc(drv.displayName)+' 账号登录</span>' +
          '<button class="icon-btn" onclick="closeLoginModal(true)">✕</button>' +
        '</div>' +
        '<div class="tab-bar">' +
          methods.map(m =>
            '<button class="tab-btn '+(m.id===method?.id?'active':'')+'" data-act="select-login-method" data-method-id="'+esc(m.id)+'">'+esc(m.label)+'</button>'
          ).join('') +
        '</div>' +
        '<div class="rs-desc">'+esc(method?.description || '')+'</div>' +
        bodyHtml +
      '</div>' +
    '</div>';
}

document.addEventListener('click', (ev) => {
  const target = ev.target && ev.target.closest ? ev.target.closest('[data-act]') : null;
  if (!target) return;
  const act = target.getAttribute('data-act');
  if (act === 'delete-env') {
    const driverId = target.getAttribute('data-driver') || '';
    const key = target.getAttribute('data-key') || '';
    if (driverId && key) callAction('delete_driver_env:' + driverId, { key });
  } else if (act === 'copy-text') {
    copyText(target.getAttribute('data-copy') || '', target.getAttribute('data-label') || '内容');
  } else if (act === 'select-login-method') {
    if (!loginModal || loginModal.session?.status === 'running') return;
    loginModal.methodId = target.getAttribute('data-method-id') || '';
    loginModal.session = null;
    renderModal();
  }
});

loadInitial();
</script>
</body>
</html>`;
}
