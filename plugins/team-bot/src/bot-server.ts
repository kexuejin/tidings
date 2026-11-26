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
<title>Team Bot · 独立控制台</title>
<style>
:root{--bg:#FAFAF8;--surface:#FFFFFF;--surface2:#F0EFE9;--text:#1A1C1A;--muted:#5C5F5C;--pri:#2D6A4F;--on-pri:#FFFFFF;--pri-c:#B7E4C7;--on-pri-c:#1B4332;--danger:#E63946;--hair:rgba(0,0,0,.08);--r:12px}
@media(prefers-color-scheme:dark){:root{--bg:#121413;--surface:#232625;--surface2:#2A2C2B;--text:#E8E8E6;--muted:#A0A3A0;--pri:#74C69D;--on-pri:#003826;--pri-c:#1B4332;--on-pri-c:#B7E4C7;--danger:#FFB4AB;--hair:rgba(255,255,255,.09)}}
*{box-sizing:border-box;margin:0;padding:0}
body{font:14px/1.5 -apple-system,"PingFang SC",system-ui,sans-serif;background:var(--bg);color:var(--text);display:flex;min-height:100vh}
aside{width:220px;border-right:1px solid var(--hair);padding:20px 14px;display:flex;flex-direction:column;gap:6px;background:var(--surface)}
.brand{font-weight:700;font-size:15px;padding:4px 8px 12px;display:flex;align-items:center;gap:8px}
.dot{width:8px;height:8px;border-radius:99px;background:#2E9E5B}
.nav{border:0;background:transparent;color:var(--muted);text-align:left;padding:9px 12px;border-radius:10px;cursor:pointer;font:inherit;font-weight:500}
.nav.active{background:var(--pri-c);color:var(--on-pri-c);font-weight:600}
main{flex:1;padding:24px 28px;max-width:860px}
h1{font-size:20px;font-weight:600;margin-bottom:4px}
.sub{color:var(--muted);font-size:13px;margin-bottom:18px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin-bottom:18px}
.stat{background:var(--surface);border:1px solid var(--hair);border-radius:var(--r);padding:14px 16px}
.stat .k{font-size:12px;color:var(--muted)}
.stat .v{font-size:22px;font-weight:700;margin-top:4px}
.card{background:var(--surface);border:1px solid var(--hair);border-radius:var(--r);padding:16px 18px;margin-bottom:14px}
.card h2{font-size:13px;font-weight:600;color:var(--pri);margin-bottom:12px}
.row{display:flex;align-items:center;justify-content:space-between;padding:8px 0;border-top:1px solid var(--hair)}
.row:first-of-type{border-top:0}
label{display:block;font-size:12px;color:var(--muted);margin-bottom:4px}
input,select{width:100%;padding:8px 10px;border-radius:8px;border:1px solid var(--hair);background:var(--bg);color:var(--text);font:inherit;margin-bottom:10px}
.form-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.actions{display:flex;justify-content:flex-end;gap:10px;margin-top:10px}
.btn{padding:8px 16px;border-radius:99px;border:1px solid var(--hair);background:transparent;color:var(--text);cursor:pointer;font:inherit;font-weight:500}
.btn.pri{background:var(--pri);color:var(--on-pri);border-color:var(--pri)}
.btn.danger{border-color:var(--danger);color:var(--danger)}
.toast{font-size:12px;color:var(--pri);margin-left:auto}
.hidden{display:none}
</style>
</head>
<body>
<aside>
  <div class="brand"><span class="dot"></span>Team Bot 控制台</div>
  <button class="nav active" id="nav-board" onclick="switchTab('board')">团队实时看板</button>
  <button class="nav" id="nav-settings" onclick="switchTab('settings')">角色与模型配置</button>
</aside>
<main>
  <section id="view-board">
    <h1>团队实时看板</h1>
    <div class="sub">独立插件控制台 · 与 Tenon 聊天内 A2UI 卡片共享同一运行态</div>
    <div class="grid">
      <div class="stat"><div class="k">运行状态</div><div class="v" id="st-status">-</div></div>
      <div class="stat"><div class="k">活跃任务</div><div class="v" id="st-jobs">0</div></div>
      <div class="stat"><div class="k">最大交接轮数</div><div class="v" id="st-hops">6</div></div>
      <div class="stat"><div class="k">已挂载 Runner</div><div class="v" id="st-runners" style="font-size:15px">-</div></div>
    </div>
    <div class="card">
      <h2>团队成员槽位</h2>
      <div id="board-roles"></div>
    </div>
    <div class="actions">
      <span class="toast" id="board-toast"></span>
      <button class="btn" onclick="loadState()">刷新</button>
      <button class="btn danger" id="btn-stop" onclick="stopAll()">停止全部任务</button>
    </div>
  </section>
  <section id="view-settings" class="hidden">
    <h1>角色与模型配置</h1>
    <div class="sub">保存后立即生效，无需重启 Tenon 客户端</div>
    <div class="card">
      <h2>全局编排</h2>
      <label>单次流水线最大交接轮数（1–12）</label>
      <input id="inp-hops" type="number" min="1" max="12" value="6"/>
    </div>
    <div id="settings-roles"></div>
    <div class="actions">
      <span class="toast" id="settings-toast"></span>
      <button class="btn pri" onclick="saveSettings()">保存配置</button>
    </div>
  </section>
</main>
<script>
let current = null;
function esc(s){return String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]))}
function switchTab(t){
  document.getElementById('view-board').classList.toggle('hidden',t!=='board');
  document.getElementById('view-settings').classList.toggle('hidden',t!=='settings');
  document.getElementById('nav-board').classList.toggle('active',t==='board');
  document.getElementById('nav-settings').classList.toggle('active',t==='settings');
}
async function loadState(){
  const res = await fetch('/ui/api/state');
  current = await res.json();
  document.getElementById('st-status').textContent = current.status === 'WORKING' ? '执行中' : '空闲待命';
  document.getElementById('st-jobs').textContent = String((current.activeJobs||[]).length);
  document.getElementById('st-hops').textContent = String(current.maxHops);
  document.getElementById('st-runners').textContent = (current.runners||[]).join(', ') || '未挂载';
  document.getElementById('btn-stop').disabled = (current.activeJobs||[]).length === 0;
  document.getElementById('board-roles').innerHTML = (current.roles||[]).map(r => {
    const rn = r.runner ? r.effectiveRunner : (r.effectiveRunner + '（跟随默认）');
    const md = r.effectiveModel ? (' / ' + r.effectiveModel) : ' / 默认模型';
    return '<div class="row"><div><b>@'+esc(r.roleId)+'</b> · '+esc(r.displayName)+'</div><div style="color:var(--muted)">'+esc(rn+md)+' · '+(r.isolation==='worktree'?'Worktree':'共享目录')+'</div></div>';
  }).join('');
  document.getElementById('inp-hops').value = String(current.maxHops);
  const runners = (current.runners && current.runners.length) ? current.runners : ['t3code'];
  const targetsByRunner = current.targetsByRunner || {};
  const defRunner = (current.defaultAgent && current.defaultAgent.runner) || runners[0] || '自动';
  const defModel = (current.defaultAgent && current.defaultAgent.model) || '引擎默认';
  document.getElementById('settings-roles').innerHTML = (current.roles||[]).map(r => {
    const roleRunners = Array.from(new Set([...runners, r.runner].filter(Boolean)));
    const runnerOpts = '<option value=""'+(!r.runner?' selected':'')+'>跟随插件默认（'+esc(defRunner)+'）</option>' +
      roleRunners.map(id => '<option value="'+esc(id)+'"'+(r.runner===id?' selected':'')+'>'+esc(id)+'</option>').join('');
    const effRunner = r.effectiveRunner || runners[0] || '';
    const liveTargets = Array.isArray(targetsByRunner[effRunner]) ? targetsByRunner[effRunner] : [];
    const curKey = r.model ? (r.provider ? (r.provider + '::' + r.model) : r.model) : '';
    const seenKeys = new Set(['']);
    let modelOpts = '<option value=""'+(!curKey?' selected':'')+'>跟随默认模型（'+esc(defModel)+'）</option>';
    for (const t of liveTargets) {
      const k = t.provider ? (t.provider + '::' + t.model) : t.model;
      if (!k || seenKeys.has(k)) continue;
      seenKeys.add(k);
      modelOpts += '<option value="'+esc(k)+'"'+(curKey===k?' selected':'')+'>'+esc(t.label)+'</option>';
    }
    if (curKey && !seenKeys.has(curKey)) {
      modelOpts += '<option value="'+esc(curKey)+'" selected>当前已配置：'+esc(r.provider ? (r.provider+' · '+r.model) : r.model)+'</option>';
    }
    return '<div class="card"><h2>@'+esc(r.roleId)+' · '+esc(r.displayName)+'</h2><div class="form-grid">'+
      '<div><label>执行引擎（Runner MCP）</label><select data-k="role_'+esc(r.roleId)+'_runner">'+runnerOpts+'</select></div>'+
      '<div><label>工作区隔离</label><select data-k="role_'+esc(r.roleId)+'_isolation"><option value="none"'+(r.isolation!=='worktree'?' selected':'')+'>共享工作区</option><option value="worktree"'+(r.isolation==='worktree'?' selected':'')+'>Git Worktree</option></select></div>'+
      '<div><label>智能体与模型（实时同步自 '+esc(effRunner)+'）</label><select data-k="role_'+esc(r.roleId)+'_model">'+modelOpts+'</select></div>'+
      '<div><label>自定义模型 ID（可选）</label><input data-k="role_'+esc(r.roleId)+'_model_custom" value="" placeholder="留空使用上方下拉选择"/></div>'+
    '</div></div>';
  }).join('');
}
async function saveSettings(){
  const dm = { maxHops: document.getElementById('inp-hops').value };
  document.querySelectorAll('[data-k]').forEach(el => { dm[el.getAttribute('data-k')] = el.value; });
  await fetch('/ui/action', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ surfaceId:'team-bot-settings', actionId:'save_settings', dataModel: dm }) });
  document.getElementById('settings-toast').textContent = '配置已保存';
  await loadState();
}
async function stopAll(){
  await fetch('/ui/action', { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ surfaceId:'team-bot-board', actionId:'stop_all_jobs', dataModel:{} }) });
  document.getElementById('board-toast').textContent = '已发送停止指令';
  await loadState();
}
loadState();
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
