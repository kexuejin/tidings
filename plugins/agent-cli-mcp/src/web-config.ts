// SPDX-License-Identifier: GPL-3.0-only

/**
 * Interactive configuration page for `agent-cli-mcp`, faithful to the approved
 * `design/prototypes/agent-cli-config-prototype.html` layout and aligned with Tenon Desktop's
 * light + D10 dark surface palette.
 */
export function renderAgentCliConfigHtml(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>独立 Agent CLI 引擎配置</title>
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
  --secondary:#F0EFE9;
  --hover:#E7E6DF;
  --fg:#1A1C1A;
  --sub:#5C5F5C;
  --border:rgba(0,0,0,.08);
  --border-strong:rgba(0,0,0,.16);
  --pri:#2D6A4F;
  --pri-hover:#245740;
  --on-pri:#FFFFFF;
  --pri-s:rgba(45,106,79,.12);
  --ok:#2E9E5B;
  --ok-s:rgba(46,158,91,.13);
  --info:#457B9D;
  --info-s:rgba(69,123,157,.13);
  --warn:#B45309;
  --warn-s:rgba(217,119,6,.13);
  --err:#E63946;
  --err-s:rgba(230,57,70,.11);
  --code-bg:#F4F3EE;
  --r:12px;
  --mono:ui-monospace,SFMono-Regular,Menlo,Monaco,monospace;
}
html[data-theme="dark"]{
  --bg:#121413;
  --card:#232625;
  --secondary:#2A2C2B;
  --hover:#323534;
  --fg:#E8E8E6;
  --sub:#A0A3A0;
  --border:rgba(255,255,255,.09);
  --border-strong:rgba(255,255,255,.18);
  --pri:#74C69D;
  --pri-hover:#8BD3AE;
  --on-pri:#003826;
  --pri-s:rgba(116,198,157,.15);
  --ok:#52B788;
  --ok-s:rgba(82,183,136,.16);
  --info:#89B4C8;
  --info-s:rgba(137,180,200,.15);
  --warn:#F59E0B;
  --warn-s:rgba(245,158,11,.15);
  --err:#FCA5A5;
  --err-s:rgba(248,113,113,.15);
  --code-bg:#191C1B;
  --r:12px;
  --mono:ui-monospace,SFMono-Regular,Menlo,Monaco,monospace;
}
*{box-sizing:border-box;margin:0;padding:0}
body{
  font:13px/1.5 -apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",system-ui,sans-serif;
  background:var(--bg);color:var(--fg);-webkit-font-smoothing:antialiased;
  padding:18px 22px 36px;
}
.container{max-width:960px;margin:0 auto;display:flex;flex-direction:column;gap:14px}
.box{background:var(--card);border:1px solid var(--border);border-radius:var(--r);padding:16px}
.between{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.title-sm{font-size:14px;font-weight:650}
.sub{font-size:12px;color:var(--sub)}
.mono{font-family:var(--mono);font-size:11.5px}
.pill{
  display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:99px;
  font-size:11px;font-weight:500;background:var(--secondary);color:var(--sub);
}
.pill.ok{background:var(--ok-s);color:var(--ok);font-weight:600}
.pill.info{background:var(--info-s);color:var(--info);font-weight:600}
.pill.warn{background:var(--warn-s);color:var(--warn);font-weight:600}
.pill.err{background:var(--err-s);color:var(--err);font-weight:600}
.pill.pri{background:var(--pri-s);color:var(--pri);font-weight:600}
.dot{width:6px;height:6px;border-radius:50%;background:currentColor;display:inline-block}
.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:5px;
  padding:5px 11px;border-radius:8px;border:1px solid var(--border);
  background:var(--secondary);color:var(--fg);cursor:pointer;font:inherit;font-size:12px;font-weight:500;
}
.btn:hover{border-color:var(--border-strong);background:var(--hover)}
.btn:disabled{opacity:.55;cursor:not-allowed}
.btn.pri{background:var(--pri);color:var(--on-pri);border-color:transparent;font-weight:600}
.btn.pri:hover{background:var(--pri-hover)}
.btn.xs{padding:3px 8px;font-size:11.5px;border-radius:7px}
.form-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin-top:12px}
.form-grid-2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
@media(max-width:720px){.form-grid,.form-grid-2,.drivers-grid{grid-template-columns:1fr!important}}
.field label{display:block;font-size:11.5px;color:var(--sub);margin-bottom:4px;font-weight:500}
.input,.select{
  width:100%;padding:7px 10px;border-radius:8px;border:1px solid var(--border);
  background:var(--bg);color:var(--fg);font:inherit;font-size:12px;outline:none;
}
.input:focus,.select:focus{border-color:var(--pri)}
.sec-label{font-size:11.5px;font-weight:600;color:var(--sub);margin-bottom:8px;display:block}
.drivers-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
.dcard{
  background:var(--card);border:1px solid var(--border);border-radius:var(--r);
  padding:13px 14px;display:flex;flex-direction:column;gap:9px;cursor:pointer;
  transition:border-color .14s,box-shadow .14s;
}
.dcard:hover{border-color:var(--border-strong)}
.dcard.selected{border-color:var(--pri);box-shadow:0 0 0 1px var(--pri)}
.badge-ico{
  width:32px;height:32px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;
  font-weight:700;font-size:12px;flex-shrink:0;background:var(--secondary);border:1px solid var(--border);
}
.dcard.selected .badge-ico{background:var(--pri-s);color:var(--pri);border-color:var(--pri)}
.dname{font-size:13.5px;font-weight:650}
.dpath{font-family:var(--mono);font-size:11px;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sw{
  position:relative;width:32px;height:18px;border-radius:99px;background:var(--secondary);
  border:1px solid var(--border);cursor:pointer;flex-shrink:0;transition:background .15s;
}
.sw::after{
  content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;
  background:var(--sub);transition:transform .15s,background .15s;
}
.sw.on{background:var(--pri);border-color:transparent}
.sw.on::after{transform:translateX(14px);background:var(--on-pri)}
.detail-card{
  background:var(--card);border:1px solid var(--pri);border-radius:var(--r);
  padding:16px;display:flex;flex-direction:column;gap:12px;
}
.kv-strip{
  padding:9px 11px;border-radius:8px;background:var(--code-bg);
  border:1px solid var(--border);font-size:11.5px;color:var(--sub);
}
.kv-strip strong{color:var(--fg)}
.probe-out{
  padding:9px 11px;border-radius:8px;background:var(--code-bg);
  border:1px solid var(--border);font-family:var(--mono);font-size:11.5px;
  color:var(--ok);white-space:pre-wrap;
}
.sdk-bar{
  background:var(--card);border:1px dashed var(--border-strong);border-radius:var(--r);
  padding:12px 14px;display:flex;flex-direction:column;gap:8px;
}
.sdk-code{
  padding:9px 11px;border-radius:8px;background:var(--code-bg);border:1px solid var(--border);
  font-family:var(--mono);font-size:11.5px;overflow-x:auto;white-space:pre;
}
.check-inline{display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer}
.toast{
  position:fixed;right:20px;bottom:18px;z-index:80;max-width:420px;padding:8px 13px;border-radius:9px;
  background:var(--card);border:1px solid var(--pri);color:var(--pri);font-size:12px;font-weight:500;
  opacity:0;pointer-events:none;transform:translateY(8px);transition:all .16s;
}
.toast.show{opacity:1;transform:translateY(0)}
.toast.err{border-color:var(--err);color:var(--err)}
.btn.danger{color:var(--err);border-color:var(--err-s);background:var(--err-s)}
.btn.danger:hover{border-color:var(--err)}
.modal-backdrop{
  position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.52);
  display:flex;align-items:center;justify-content:center;padding:18px;
}
.modal{
  width:100%;max-width:520px;background:var(--card);border:1px solid var(--border-strong);
  border-radius:14px;padding:18px;display:flex;flex-direction:column;gap:12px;
  box-shadow:0 18px 46px rgba(0,0,0,.35);
}
.tab-bar{display:flex;gap:6px;flex-wrap:wrap}
.tab-btn{
  padding:5px 10px;border-radius:8px;border:1px solid var(--border);
  background:var(--secondary);color:var(--sub);cursor:pointer;font:inherit;font-size:12px;font-weight:500;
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
.env-panel{
  border-top:1px solid var(--border);padding-top:10px;display:flex;flex-direction:column;gap:8px;
}
.env-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;border-radius:8px;background:var(--code-bg);border:1px solid var(--border)}
</style>
</head>
<body>
<div class="container" id="root"><div class="box sub">正在探测本机 Agent CLI…</div></div>
<div id="modal-root"></div>
<div id="toast" class="toast"></div>
<script>
const BADGES = { dsh:'DS', claude:'CL', codex:'CX', opencode:'OC', agy:'AG', gemini:'GM' };
const NOTES = {
  dsh: '支持 ACP v1（dsh --profile acp）与 Headless CLI 双模式：自动通过 ACP session/new 拉取全部多提供商模型（30+），原生支持 session/resume 与动态切换模型；CLI 兜底模式下自动把提供商+模型拆入 --patch。',
  claude: 'Headless CLI 模式（-p --output-format stream-json --verbose）；支持 --resume 续聊与原生 --json-schema，只读模式自动切 plan。',
  codex: 'Headless CLI 模式（codex exec --json --sandbox）；支持 exec resume 续聊与原生 --output-schema，结束后自动清理临时 schema。',
  opencode: '支持 ACP v1（opencode acp）与 Headless CLI 双模式：通过 ACP 实时拉取多提供商模型并流式执行，CLI 兜底使用 run --standalone --format json。',
  agy: '支持 ACP v1（agy acp）与 Headless CLI 双模式：常规回合走 ACP 流式通信，带 outputSchema 时自动切 CLI 原生 --json-schema。',
  gemini: '支持 ACP v1（gemini --experimental-acp）与 Headless CLI（-p -o stream-json）双模式，支持权限分级与会话续聊。',
};
let S = null;
let selectedId = 'dsh';
let busy = false;
let showSdk = false;
let showEnv = false;
let probeText = '';
let logoutConfirmFor = null;
let loginModal = null; // { driverId, methodId, session, starting }
let loginPollTimer = null;
const ENV_PRESETS = {
  claude: ['CLAUDE_CONFIG_DIR', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY'],
  codex: ['CODEX_HOME', 'OPENAI_BASE_URL', 'OPENAI_API_KEY'],
  dsh: ['DEEPSEEK_API_KEY', 'OPENCODE_API_KEY'],
  opencode: ['OPENCODE_API_KEY', 'OPENAI_BASE_URL'],
  agy: ['AGY_APP_DATA_DIR'],
  gemini: ['GEMINI_API_KEY'],
};
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
let toastTimer = null;
function showToast(msg, isErr){
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3600);
}
window.__tenonApplyTheme = function(isDark){
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
};

function statusPill(d){
  if(!d.installed) return '<span class="pill err"><span class="dot"></span>未安装</span>';
  if(d.authStatus === 'authenticated') return '<span class="pill ok"><span class="dot"></span>已登录</span>';
  if(d.authStatus === 'hint') return '<span class="pill info"><span class="dot"></span>凭证在位</span>';
  if(d.authStatus === 'not_authenticated') return '<span class="pill warn"><span class="dot"></span>未登录</span>';
  return '<span class="pill warn"><span class="dot"></span>待确认</span>';
}

async function callAction(actionId, dataModel = {}){
  if(busy) return;
  busy = true;
  render();
  try {
    const r = await fetch('/ui/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ actionId, dataModel }),
    });
    const j = await r.json();
    if(j.state) S = j.state;
    if(typeof j.probeText === 'string') probeText = j.probeText;
    showToast(j.notice || (j.ok ? '已更新' : '操作失败'), !j.ok);
  } catch (err) {
    showToast('请求失败: ' + (err?.message || err), true);
  } finally {
    busy = false;
    render();
  }
}

async function loadInitial(){
  const r = await fetch('/ui/api/state');
  S = await r.json();
  if(S?.config?.defaultDriverId) selectedId = S.config.defaultDriverId;
  render();
}

function renderModelOptions(models, currentId){
  const list = models || [];
  let html = '<option value="">跟随 CLI 默认</option>';
  const hasGroups = list.some(m => m.group);
  if(!hasGroups){
    return html + list.map(m => '<option value="'+esc(m.id)+'" '+(m.id===currentId?'selected':'')+'>'+esc(m.label)+'</option>').join('');
  }
  const grouped = new Map();
  for(const m of list){
    const g = m.group || '其他';
    if(!grouped.has(g)) grouped.set(g, []);
    grouped.get(g).push(m);
  }
  for(const [g, items] of grouped.entries()){
    html += '<optgroup label="'+esc(g)+' ('+items.length+')">' +
      items.map(m => '<option value="'+esc(m.id)+'" '+(m.id===currentId?'selected':'')+'>'+esc(m.label)+'</option>').join('') +
      '</optgroup>';
  }
  return html;
}

function render(){
  const root = document.getElementById('root');
  if(!S) return;
  const drivers = S.drivers || [];
  const cfg = S.config || {};
  const installedCount = drivers.filter(d => d.installed).length;
  const enabledCount = drivers.filter(d => d.installed && d.enabled).length;
  const cur = drivers.find(d => d.driverId === selectedId) || drivers[0];

  root.innerHTML =
    '<div class="box">' +
      '<div class="between">' +
        '<div>' +
          '<div class="row">' +
            '<span class="title-sm">独立 Agent CLI 引擎</span>' +
            '<span class="pill pri">@tenon/agent-cli-sdk</span>' +
            '<span class="pill ok"><span class="dot"></span>已探测 ' + installedCount + '/' + drivers.length + ' 家 CLI · ' + enabledCount + ' 家已启用</span>' +
          '</div>' +
          '<div class="sub" style="margin-top:3px">直连本机编码智能体 CLI，支持连续多轮对话、跨 Agent 上下文桥接与自管 Git Worktree；与 T3 Code、LLM API 引擎平级共存。</div>' +
        '</div>' +
        '<div class="row">' +
          '<button class="btn" '+(busy?'disabled':'')+' onclick="callAction(\\'rescan_drivers\\')">↻ 重新探测</button>' +
          '<button class="btn pri" '+(busy?'disabled':'')+' onclick="saveGlobal()">保存全局配置</button>' +
        '</div>' +
      '</div>' +
      '<div class="form-grid">' +
        '<div class="field"><label>默认驱动引擎</label><select id="g-drv" class="select">' +
          drivers.map(d => '<option value="'+esc(d.driverId)+'" '+(d.driverId===cfg.defaultDriverId?'selected':'')+'>'+esc(d.displayName)+' ('+esc(d.driverId)+')</option>').join('') +
        '</select></div>' +
        '<div class="field"><label>通信协议策略</label><select id="g-tr" class="select">' +
          '<option value="auto" '+((cfg.preferredTransport||'auto')==='auto'?'selected':'')+'>ACP v1 优先，CLI 自动兜底（推荐）</option>' +
          '<option value="acp" '+(cfg.preferredTransport==='acp'?'selected':'')+'>强制 ACP v1（仅限支持 ACP 的驱动）</option>' +
          '<option value="cli" '+(cfg.preferredTransport==='cli'?'selected':'')+'>仅 Headless CLI 模式</option>' +
        '</select></div>' +
        '<div class="field"><label>默认执行权限姿态</label><select id="g-perm" class="select">' +
          '<option value="workspace-write" '+(cfg.defaultPermissionProfile==='workspace-write'?'selected':'')+'>工作区可写（推荐）</option>' +
          '<option value="read-only" '+(cfg.defaultPermissionProfile==='read-only'?'selected':'')+'>只读排查（审查专用）</option>' +
          '<option value="full-auto" '+(cfg.defaultPermissionProfile==='full-auto'?'selected':'')+'>全自动放行（仅建议 Worktree）</option>' +
        '</select></div>' +
        '<div class="field"><label>单回合超时（秒）</label><input id="g-to" class="input mono" type="number" min="30" max="3600" value="'+esc(cfg.defaultTimeoutSeconds || 600)+'"/></div>' +
      '</div>' +
      '<div class="between" style="margin-top:10px;padding-top:10px;border-top:1px solid var(--border)">' +
        '<label class="check-inline"><input id="g-wt" type="checkbox" '+(cfg.autoWorktree!==false?'checked':'')+'/> 默认启用插件自管 Git Worktree 隔离（固定分支命名 + 进程组真取消）</label>' +
        '<span class="sub">Worktree 根目录：<span class="mono">~/.agent-cli-sdk/worktrees/</span></span>' +
      '</div>' +
    '</div>' +
    '<div>' +
      '<span class="sec-label">已适配的 CLI 驱动（点击任意卡片查看与编辑配置）</span>' +
      '<div class="drivers-grid">' +
        drivers.map(d =>
          '<div class="dcard '+(d.driverId===selectedId?'selected':'')+'" onclick="selectedId=\\''+esc(d.driverId)+'\\';probeText=\\'\\';render()">' +
            '<div class="between">' +
              '<div class="row" style="min-width:0;flex:1">' +
                '<span class="badge-ico">'+esc(BADGES[d.driverId] || d.driverId.slice(0,2).toUpperCase())+'</span>' +
                '<div style="min-width:0;flex:1">' +
                  '<div class="row" style="gap:6px"><span class="dname">'+esc(d.displayName)+'</span><span class="mono sub">'+esc(d.driverId)+'</span></div>' +
                  '<div class="dpath" title="'+esc(d.cliPath || '未检测到可执行文件')+'">'+esc(d.cliPath || '未检测到可执行文件')+'</div>' +
                '</div>' +
              '</div>' +
              '<div class="sw '+(d.enabled?'on':'')+'" title="启用/停用" onclick="event.stopPropagation();callAction(\\'toggle_driver:'+esc(d.driverId)+'\\',{enabled:'+(!d.enabled)+'})"></div>' +
            '</div>' +
            '<div class="between">' +
              '<div class="row" style="gap:5px">'+statusPill(d)+(d.supportsAcp?'<span class="pill pri">ACP v1</span>':'<span class="pill">CLI</span>')+'<span class="pill">'+esc((d.models||[]).length)+' 模型</span></div>' +
              '<div class="row" style="gap:5px">' +
                ((d.installed && (d.authStatus === 'not_authenticated' || d.authStatus === 'unknown') && (d.authMethods||[]).length > 0)
                  ? '<button class="btn xs pri" '+(busy?'disabled':'')+' onclick="event.stopPropagation();openLoginModal(\\''+esc(d.driverId)+'\\')">登录</button>'
                  : '') +
                '<button class="btn xs" '+(busy?'disabled':'')+' onclick="event.stopPropagation();selectedId=\\''+esc(d.driverId)+'\\';callAction(\\'probe_driver:'+esc(d.driverId)+'\\')">测试连通</button>' +
              '</div>' +
            '</div>' +
          '</div>'
        ).join('') +
      '</div>' +
    '</div>' +
    (cur ? (
      '<div class="detail-card">' +
        '<div class="between">' +
          '<div class="row">' +
            '<span class="badge-ico">'+esc(BADGES[cur.driverId] || 'CL')+'</span>' +
            '<div>' +
              '<div class="row" style="gap:6px"><span class="title-sm">'+esc(cur.displayName)+' 详细配置</span>'+statusPill(cur)+'</div>' +
              '<div class="sub">'+esc(cur.authDetail || '')+'</div>' +
            '</div>' +
          '</div>' +
          '<div class="row">' +
            ((cur.installed && (cur.authMethods||[]).length > 0)
              ? '<button class="btn '+(cur.authStatus==='not_authenticated'||cur.authStatus==='unknown'?'pri':'')+'" '+(busy?'disabled':'')+' onclick="openLoginModal(\\''+esc(cur.driverId)+'\\')">🔑 '+(cur.authStatus==='authenticated'?'切换账号 / 重登':'登录账号')+'</button>'
              : '') +
            ((cur.installed && cur.supportsLogout && cur.authStatus === 'authenticated')
              ? (logoutConfirmFor === cur.driverId
                  ? '<button class="btn danger" '+(busy?'disabled':'')+' onclick="logoutConfirmFor=null;callAction(\\'logout_driver:'+esc(cur.driverId)+'\\')">确认退出</button><button class="btn xs" onclick="logoutConfirmFor=null;render()">取消</button>'
                  : '<button class="btn" '+(busy?'disabled':'')+' onclick="logoutConfirmFor=\\''+esc(cur.driverId)+'\\';render()">退出登录</button>')
              : '') +
            '<button class="btn" '+(busy?'disabled':'')+' onclick="callAction(\\'probe_driver:'+esc(cur.driverId)+'\\')">⚡ 探针测试</button>' +
            '<button class="btn pri" '+(busy?'disabled':'')+' onclick="saveDriver(\\''+esc(cur.driverId)+'\\')">保存驱动配置</button>' +
          '</div>' +
        '</div>' +
        '<div class="row">' +
          (cur.supportsAcp ? '<span class="pill pri">ACP v1 (JSON-RPC stdio)</span>' : '<span class="pill">Headless JSON-lines CLI</span>') +
          (cur.supportsResume ? '<span class="pill pri">原生 Session 续聊</span>' : '') +
          (cur.supportsNativeSchema ? '<span class="pill pri">原生 JSON Schema</span>' : '<span class="pill pri">JSON 校验 + 自动修复兜底</span>') +
          '<span class="pill">跨 Agent 上下文桥接</span>' +
        '</div>' +
        '<div class="form-grid-2">' +
          '<div class="field"><label>可执行路径覆盖（留空自动发现）</label><input id="d-path" class="input mono" value="'+esc(cur.cliPathOverride || '')+'" placeholder="'+esc(cur.cliPath || '/path/to/' + cur.driverId)+'"/></div>' +
          '<div class="field"><label>该驱动默认模型（共 ' + esc((cur.models||[]).length) + ' 个可选）</label>' +
            ((cur.models || []).length > 0
              ? '<select id="d-model" class="select">' + renderModelOptions(cur.models, cur.defaultModel) + '</select>'
              : '<input id="d-model" class="input mono" value="'+esc(cur.defaultModel || '')+'" placeholder="留空跟随 CLI 默认"/>') +
          '</div>' +
        '</div>' +
        '<div class="kv-strip"><strong>适配机制：</strong>' + esc(NOTES[cur.driverId] || '通过 @tenon/agent-cli-sdk 标准驱动接口调度') + '</div>' +
        '<div class="env-panel">' +
          '<div class="between">' +
            '<span class="sub"><strong>环境变量 / 多账号目录覆盖</strong>（如 <span class="mono">CLAUDE_CONFIG_DIR</span>、<span class="mono">CODEX_HOME</span>、<span class="mono">BASE_URL</span> · 0600 落盘，敏感值自动脱敏）</span>' +
            '<button class="btn xs" onclick="showEnv=!showEnv;render()">'+(showEnv?'收起':'展开 ('+esc((cur.envEntries||[]).length)+')')+'</button>' +
          '</div>' +
          (showEnv ? (
            ((cur.envEntries||[]).length > 0
              ? (cur.envEntries||[]).map(e =>
                  '<div class="env-row">' +
                    '<div class="row"><span class="mono" style="font-weight:600">'+esc(e.key)+'</span><span class="mono sub">'+esc(e.valuePreview)+'</span>'+(e.isSecret?'<span class="pill warn">已脱敏</span>':'')+'</div>' +
                    '<button class="btn xs danger" onclick="callAction(\\'delete_driver_env:'+esc(cur.driverId)+'\\',{key:\\''+esc(e.key)+'\\'})">删除</button>' +
                  '</div>'
                ).join('')
              : '<div class="sub">尚未配置自定义环境变量覆盖。</div>') +
            '<div class="row" style="gap:5px">' +
              (ENV_PRESETS[cur.driverId] || []).map(k =>
                '<button class="btn xs" onclick="const el=document.getElementById(\\'env-k\\');if(el)el.value=\\''+esc(k)+'\\'">+ '+esc(k)+'</button>'
              ).join('') +
            '</div>' +
            '<div class="form-grid-2">' +
              '<input id="env-k" class="input mono" placeholder="变量名，如 CLAUDE_CONFIG_DIR"/>' +
              '<div class="row" style="flex-wrap:nowrap"><input id="env-v" class="input mono" placeholder="变量值（KEY/TOKEN 保存后不回显）"/><button class="btn pri" onclick="saveEnv(\\''+esc(cur.driverId)+'\\')">写入</button></div>' +
            '</div>'
          ) : '') +
        '</div>' +
        (probeText ? '<div class="probe-out">'+esc(probeText)+'</div>' : '') +
      '</div>'
    ) : '') +
    '<div class="sdk-bar">' +
      '<div class="between">' +
        '<div class="row"><span class="title-sm" style="font-size:12.5px">独立 SDK 复用（零 Tenon 依赖）</span><span class="pill mono">@tenon/agent-cli-sdk</span></div>' +
        '<button class="btn xs" onclick="showSdk=!showSdk;render()">'+(showSdk?'收起示例':'查看外部项目接入代码')+'</button>' +
      '</div>' +
      (showSdk
        ? '<div class="sdk-code">import { createAgentCliClient } from "@tenon/agent-cli-sdk";\\n\\nconst client = createAgentCliClient({ dbPath: ".data/agent-cli.sqlite" });\\nconst session = client.openSession({\\n  driverId: "dsh", // 支持 dsh / claude / codex / opencode / agy / gemini\\n  projectPath: "/path/to/repo",\\n  isolation: { mode: "worktree", baseRef: "main" },\\n});\\nawait client.sendMessage(session.sessionId, "先排查项目边界缺陷").promise;\\n// 中途无缝切到 Claude 或 Codex，自动桥接历史并保留同一 worktree：\\nawait client.sendMessage(session.sessionId, "实施修复并跑单测", { driverId: "claude" }).promise;</div>'
        : '<div class="sub">底层 6 家驱动、连续对话队列、跨 Agent 切换桥接与 Git Worktree 隔离已沉淀为独立包 <span class="mono">packages/agent-cli-sdk</span>，其他项目可直接 import 接入。</div>') +
    '</div>';
}

function saveGlobal(){
  callAction('save_global', {
    defaultDriverId: document.getElementById('g-drv')?.value || 'dsh',
    preferredTransport: document.getElementById('g-tr')?.value || 'auto',
    defaultPermissionProfile: document.getElementById('g-perm')?.value || 'workspace-write',
    defaultTimeoutSeconds: Number(document.getElementById('g-to')?.value) || 600,
    autoWorktree: Boolean(document.getElementById('g-wt')?.checked),
  });
}

function saveDriver(driverId){
  callAction('save_driver:' + driverId, {
    cliPathOverride: document.getElementById('d-path')?.value || '',
    defaultModel: document.getElementById('d-model')?.value || '',
  });
}

function saveEnv(driverId){
  const key = (document.getElementById('env-k')?.value || '').trim();
  const value = document.getElementById('env-v')?.value || '';
  if(!key){ showToast('请先输入变量名', true); return; }
  callAction('set_driver_env:' + driverId, { key, value });
}

function openLoginModal(driverId){
  stopLoginPoll();
  const drv = (S?.drivers || []).find(d => d.driverId === driverId);
  if(!drv) return;
  const methods = drv.authMethods || [];
  loginModal = { driverId, methodId: methods[0]?.id || '', session: null, starting: false };
  renderLoginModal();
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionId: 'cancel_login:' + loginModal.session.loginId, dataModel: {} }),
      });
    } catch {}
  }
  loginModal = null;
  renderLoginModal();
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
  renderLoginModal();
  try {
    const r = await fetch('/ui/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
      renderLoginModal();
      return;
    }
    loginModal.session = j.loginSession || null;
    loginModal.starting = false;
    if(loginModal.session?.status === 'succeeded'){
      showToast(j.notice || '登录成功');
      if(method.kind === 'api_key'){
        loginModal = null;
      }
      renderLoginModal();
      return;
    }
    if(loginModal.session?.status === 'running'){
      startLoginPoll(loginModal.session.loginId);
    }
    renderLoginModal();
  } catch (err) {
    showToast('登录请求失败: ' + (err?.message || err), true);
    loginModal.starting = false;
    renderLoginModal();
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actionId: 'poll_login:' + loginId, dataModel: {} }),
      });
      const j = await r.json();
      if(j.loginSession) loginModal.session = j.loginSession;
      if(j.state){ S = j.state; render(); }
      if(loginModal.session?.status === 'succeeded'){
        stopLoginPoll();
        showToast(j.notice || '登录成功');
        loginModal = null;
        renderLoginModal();
        return;
      }
      if(loginModal.session?.status === 'failed' || loginModal.session?.status === 'cancelled'){
        stopLoginPoll();
        if(loginModal.session.error) showToast(loginModal.session.error, true);
      }
      renderLoginModal();
    } catch {}
  }, 1200);
}

function copyText(txt, label){
  if(navigator.clipboard?.writeText){
    navigator.clipboard.writeText(txt).then(() => showToast('已复制' + (label || '内容')));
  }
}

function renderLoginModal(){
  const host = document.getElementById('modal-root');
  if(!host) return;
  if(!loginModal){ host.innerHTML = ''; return; }
  const drv = (S?.drivers || []).find(d => d.driverId === loginModal.driverId);
  if(!drv){ host.innerHTML = ''; return; }
  const methods = drv.authMethods || [];
  const method = methods.find(m => m.id === loginModal.methodId) || methods[0];
  const sess = loginModal.session;

  let bodyHtml = '';
  if(method?.kind === 'api_key'){
    bodyHtml =
      '<div class="field"><label>' + esc(method.envVarName || 'API Key') + '（安全提交，保存后不回显明文）</label>' +
      '<input id="login-apikey" class="input mono" type="password" autocomplete="off" placeholder="sk-..."/></div>' +
      '<div class="row" style="justify-content:flex-end">' +
        '<button class="btn" onclick="closeLoginModal(false)">取消</button>' +
        '<button class="btn pri" '+(loginModal.starting?'disabled':'')+' onclick="triggerLoginStart()">'+(loginModal.starting?'保存中…':'安全保存并探测')+'</button>' +
      '</div>';
  } else if(method?.kind === 'terminal_guide'){
    bodyHtml =
      (method.commandHint
        ? '<div class="between kv-strip"><span class="mono">'+esc(method.commandHint)+'</span><button class="btn xs" onclick="copyText(\\''+esc(method.commandHint)+'\\',\\'命令\\')">复制命令</button></div>'
        : '') +
      '<div class="row" style="justify-content:flex-end">' +
        '<button class="btn" onclick="closeLoginModal(false)">关闭</button>' +
        '<button class="btn pri" onclick="const d=loginModal.driverId;closeLoginModal(false);callAction(\\'probe_driver:\\'+d)">已完成，重新探测</button>' +
      '</div>';
  } else {
    bodyHtml =
      (!sess
        ? '<div class="row" style="justify-content:flex-end">' +
            '<button class="btn" onclick="closeLoginModal(false)">取消</button>' +
            '<button class="btn pri" '+(loginModal.starting?'disabled':'')+' onclick="triggerLoginStart()">'+(loginModal.starting?'启动中…':'开始登录')+'</button>' +
          '</div>'
        : (
            (sess.verificationUrl || sess.userCode
              ? '<div class="device-box">' +
                  (sess.userCode
                    ? '<div class="between" style="width:100%"><div><div class="sub">一次性设备码</div><div class="device-code">'+esc(sess.userCode)+'</div></div><button class="btn xs" onclick="copyText(\\''+esc(sess.userCode)+'\\',\\'设备码\\')">复制验证码</button></div>'
                    : '') +
                  (sess.verificationUrl
                    ? '<div class="between" style="width:100%;gap:8px"><a class="btn pri" href="'+esc(sess.verificationUrl)+'" target="_blank" rel="noopener noreferrer">打开授权页面 ↗</a><span class="mono sub" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1">'+esc(sess.verificationUrl)+'</span></div>'
                    : '') +
                '</div>'
              : '<div class="kv-strip">正在等待 CLI 返回授权链接或设备码（约 2–5 秒）…</div>') +
            ((sess.outputLines||[]).length > 0 ? '<div class="log-box">'+esc(sess.outputLines.join('\\n'))+'</div>' : '') +
            (sess.error ? '<div class="pill err">'+esc(sess.error)+'</div>' : '') +
            '<div class="between">' +
              '<span class="sub">'+(sess.status==='running'?'等待浏览器完成授权，成功后将自动刷新状态…':sess.status==='failed'?'授权未完成，可重新发起':'已结束')+'</span>' +
              '<div class="row">' +
                (sess.status==='running' ? '<button class="btn danger" onclick="closeLoginModal(true)">取消登录</button>' : '<button class="btn" onclick="loginModal.session=null;renderLoginModal()">重试</button><button class="btn" onclick="closeLoginModal(false)">关闭</button>') +
              '</div>' +
            '</div>'
          ));
  }

  host.innerHTML =
    '<div class="modal-backdrop" onclick="if(event.target===this)closeLoginModal(true)">' +
      '<div class="modal">' +
        '<div class="between">' +
          '<div class="row"><span class="title-sm">'+esc(drv.displayName)+' 账号登录</span>'+statusPill(drv)+'</div>' +
          '<button class="btn xs" onclick="closeLoginModal(true)">✕</button>' +
        '</div>' +
        '<div class="tab-bar">' +
          methods.map(m =>
            '<button class="tab-btn '+(m.id===method?.id?'active':'')+'" onclick="if(loginModal.session?.status===\\'running\\')return;loginModal.methodId=\\''+esc(m.id)+'\\';loginModal.session=null;renderLoginModal()">'+esc(m.label)+'</button>'
          ).join('') +
        '</div>' +
        '<div class="sub">'+esc(method?.description || '')+'</div>' +
        bodyHtml +
      '</div>' +
    '</div>';
}

loadInitial();
</script>
</body>
</html>`;
}
