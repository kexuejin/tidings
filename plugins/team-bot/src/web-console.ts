// SPDX-License-Identifier: GPL-3.0-only

import { MAX_AVATAR_BYTES } from "./team-store.ts";

/**
 * Single source of truth for the Team Bot rich workspace UI:
 * - Studio (Teams, Roles, Pending Proposals, Minimal Create/Edit Modals, Split-Pane Template Gallery)
 * - Kanban Board (Filters, Create & Dispatch Task, Detail Drawer with Timeline & Diff, Stop/Merge/Rework/Archive)
 * - Projects (T3 Code Sync + Full Manual Add/Edit/Delete with Aliases, Base Branch, Instructions & AGENTS.md)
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
/* Exact Tenon Desktop palette alignment (Color.kt light + D10 dark surface hierarchy) */
:root, html[data-theme="light"]{
  --bg:#FAFAF8;
  --card:#FFFFFF;
  --popover:#FFFFFF;
  --secondary:#F0EFE9;
  --hover:#E7E6DF;
  --fg:#1A1C1A;
  --sub:#5C5F5C;
  --border:rgba(0,0,0,.07);
  --border-strong:rgba(0,0,0,.15);
  --pri:#2D6A4F;
  --pri-hover:#245740;
  --on-pri:#FFFFFF;
  --pri-s:rgba(45,106,79,.11);
  --ok:#2E9E5B;
  --ok-s:rgba(46,158,91,.12);
  --warn:#B45309;
  --warn-s:rgba(217,119,6,.13);
  --info:#457B9D;
  --info-s:rgba(69,123,157,.13);
  --err:#E63946;
  --err-s:rgba(230,57,70,.10);
  --scrim:rgba(0,0,0,.32);
  --shadow:0 10px 28px rgba(0,0,0,.09);
  --shadow-pop:0 18px 42px rgba(0,0,0,.16);
  --r:12px;
  --mono:ui-monospace,SFMono-Regular,Menlo,Monaco,monospace;
}
html[data-theme="dark"]{
  --bg:#121413;
  --card:#232625;
  --popover:#262928;
  --secondary:#2A2C2B;
  --hover:#323534;
  --fg:#E8E8E6;
  --sub:#A0A3A0;
  --border:rgba(255,255,255,.09);
  --border-strong:rgba(255,255,255,.17);
  --pri:#74C69D;
  --pri-hover:#8BD3AE;
  --on-pri:#003826;
  --pri-s:rgba(116,198,157,.15);
  --ok:#52B788;
  --ok-s:rgba(82,183,136,.16);
  --warn:#F59E0B;
  --warn-s:rgba(245,158,11,.15);
  --info:#89B4C8;
  --info-s:rgba(137,180,200,.15);
  --err:#FCA5A5;
  --err-s:rgba(248,113,113,.15);
  --scrim:rgba(0,0,0,.56);
  --shadow:0 14px 36px rgba(0,0,0,.38);
  --shadow-pop:0 20px 48px rgba(0,0,0,.54);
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
::-webkit-scrollbar{width:7px;height:7px}
::-webkit-scrollbar-track{background:transparent}
::-webkit-scrollbar-thumb{background:var(--border-strong);border-radius:99px}
::-webkit-scrollbar-thumb:hover{background:var(--sub)}

.hidden{display:none!important}
.app{display:flex;flex-direction:column;height:100vh;overflow:hidden}
/* Standalone browser topbar (hidden in ?embed=1 since Tenon provides its native header) */
.standalone-bar{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:10px 20px;border-bottom:1px solid var(--border);background:var(--card);flex-shrink:0;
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

.main-scroll{flex:1;overflow-y:auto;padding:18px 22px 36px}
.main-scroll.split-mode{padding:0;overflow:hidden;display:flex;flex-direction:column}
.container{max-width:1120px;margin:0 auto;width:100%}

/* Toast floating banner */
.toast{
  position:fixed;right:20px;bottom:18px;z-index:120;max-width:440px;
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
  display:inline-flex;align-items:center;justify-content:center;gap:5px;
  padding:6px 12px;border-radius:8px;border:1px solid var(--border);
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
.btn.danger:hover{opacity:.88}
.btn.sm{padding:4px 9px;font-size:12px;border-radius:7px}
.btn.xs{padding:2px 8px;font-size:11.5px;border-radius:6px}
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

/* Pulse dot for active jobs */
@keyframes pulseDot{
  0%,100%{opacity:1;transform:scale(1)}
  50%{opacity:.45;transform:scale(.82)}
}
.pulse{width:7px;height:7px;border-radius:50%;background:currentColor;display:inline-block;animation:pulseDot 1.4s ease-in-out infinite}

/* Layout helpers */
.row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.between{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.summary-bar{
  display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;
  margin-bottom:14px;padding-bottom:12px;border-bottom:1px solid var(--border);
}
.summary-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px;color:var(--sub)}
.summary-meta strong{color:var(--fg);font-weight:650}
.sec-label{font-size:11.5px;font-weight:600;color:var(--sub);letter-spacing:.02em;margin:16px 0 9px}
.sec-label:first-of-type{margin-top:0}
.cards-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
@media(max-width:740px){.cards-grid{grid-template-columns:1fr}}
.card{
  background:var(--card);border:1px solid var(--border);border-radius:var(--r);
  padding:14px 16px;display:flex;flex-direction:column;gap:10px;
  transition:border-color .14s,box-shadow .14s;
}
.card:hover{border-color:var(--border-strong)}
.card-title-row{display:flex;align-items:baseline;gap:6px;min-width:0}
.card-title{font-size:14px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.card-handle{font-family:var(--mono);font-size:11px;color:var(--sub);opacity:.78;flex-shrink:0}
.card-sub{font-size:12px;color:var(--sub);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.pill{
  display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:99px;
  font-size:11px;font-weight:500;background:var(--secondary);color:var(--sub);max-width:100%;
}
.pill.pri{background:var(--pri-s);color:var(--pri);font-weight:600}
.pill.ok{background:var(--ok-s);color:var(--ok);font-weight:600}
.pill.warn{background:var(--warn-s);color:var(--warn);font-weight:600}
.pill.info{background:var(--info-s);color:var(--info);font-weight:600}
.pill.err{background:var(--err-s);color:var(--err);font-weight:600}
.pill.mono{font-family:var(--mono);font-size:10.5px}
.pill.click{cursor:pointer}
.pill.click:hover{background:var(--hover);color:var(--fg)}
.pill.chip-on{background:var(--pri-s);color:var(--pri);border:1px solid var(--pri);font-weight:600;cursor:pointer}
.pill.chip-off{background:var(--bg);color:var(--sub);border:1px solid var(--border);cursor:pointer}
.pill.chip-off:hover{border-color:var(--border-strong);color:var(--fg)}

.proposal-banner{
  background:var(--card);border:1px solid var(--pri);border-radius:var(--r);
  padding:12px 14px;margin-bottom:14px;display:flex;flex-direction:column;gap:8px;
}
.proposal-item{
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
  padding-top:8px;border-top:1px solid var(--border);
}
.proposal-item:first-of-type{padding-top:0;border-top:0}

.empty-box{
  max-width:520px;margin:44px auto;text-align:center;background:var(--card);
  border:1px solid var(--border);border-radius:16px;padding:34px 26px;
}
.empty-box h3{font-size:16px;font-weight:650;margin:12px 0 6px}
.empty-box p{font-size:13px;color:var(--sub);margin-bottom:20px}

/* Minimal Create & Edit Modal (centered card) */
.modal-stage{display:flex;justify-content:center;align-items:flex-start;padding:12px 0 40px}
.modal{
  width:100%;max-width:520px;background:var(--popover);
  border:1px solid var(--border-strong);border-radius:16px;padding:18px 20px 20px;
  box-shadow:var(--shadow);position:relative;
}
.modal-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:14px}
.modal-head h3{font-size:15px;font-weight:650;display:flex;align-items:baseline;gap:7px}
.hero-row{display:flex;align-items:center;gap:14px;margin-bottom:14px;position:relative}
.name-input{
  flex:1;min-width:0;border:0;background:transparent;color:var(--fg);
  font:inherit;font-size:19px;font-weight:650;outline:none;padding:6px 0;
}
.name-input::placeholder{color:var(--sub);opacity:.6;font-weight:500}
.brief-box{
  width:100%;min-height:84px;padding:10px 12px;border-radius:10px;
  border:1px solid var(--border);background:var(--bg);color:var(--fg);
  font:inherit;font-size:13px;line-height:1.5;resize:vertical;outline:none;margin-bottom:12px;
}
.brief-box:focus,.field-input:focus,.field-select:focus{border-color:var(--pri)}
.brief-box::placeholder,.field-input::placeholder{color:var(--sub);opacity:.72}
.field-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px}
@media(max-width:520px){.field-grid{grid-template-columns:1fr}}
.field{margin-bottom:10px}
.field-grid .field{margin-bottom:0}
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
.modal-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px}
.adv-toggle{border:0;background:transparent;color:var(--sub);font:inherit;font-size:12px;cursor:pointer;padding:4px 0}
.adv-toggle:hover{color:var(--fg)}

/* Avatar Carousel Popover */
.av-pop{
  position:absolute;left:0;top:66px;z-index:50;width:320px;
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

/* Split-Pane Template Gallery */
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
@media(max-width:780px){.tpl-split{grid-template-columns:1fr;overflow-y:auto}}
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
.filter-sel{
  padding:5px 9px;border-radius:8px;border:1px solid var(--border);
  background:var(--card);color:var(--fg);font:inherit;font-size:12px;outline:none;max-width:170px;
}
.filter-sel:focus{border-color:var(--pri)}
.kanban{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;align-items:start}
@media(max-width:1040px){.kanban{grid-template-columns:repeat(2,1fr)}}
@media(max-width:600px){.kanban{grid-template-columns:1fr}}
.lane{
  background:var(--secondary);border:1px solid var(--border);border-radius:var(--r);
  padding:10px;display:flex;flex-direction:column;gap:9px;min-height:200px;
}
.lane-head{display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:650;color:var(--sub);padding:2px 3px}
.tcard{
  background:var(--card);border:1px solid var(--border);border-radius:10px;
  padding:11px 12px;display:flex;flex-direction:column;gap:8px;cursor:pointer;
  transition:border-color .14s,transform .12s;
}
.tcard:hover{border-color:var(--border-strong)}
.tcard-title{
  font-size:13px;font-weight:650;line-height:1.38;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
}
.tcard-sum{
  font-size:12px;color:var(--sub);line-height:1.45;
  display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;
}
pre.diff{
  padding:9px 10px;border-radius:8px;background:var(--bg);border:1px solid var(--border);
  font:11px/1.48 var(--mono);overflow-x:auto;max-height:220px;white-space:pre;
}
pre.diff .d-add{color:var(--ok)}
pre.diff .d-del{color:var(--err)}
pre.diff .d-hunk{color:var(--pri);font-weight:600}

/* Overlay Dialog & Right Detail Drawer (replaces window.confirm for WKWebView compatibility) */
.overlay{
  position:fixed;inset:0;z-index:100;background:var(--scrim);
  display:flex;align-items:center;justify-content:center;padding:20px;
}
.overlay.drawer-wrap{justify-content:flex-end;padding:0}
.dialog-box{
  width:100%;max-width:440px;background:var(--popover);
  border:1px solid var(--border-strong);border-radius:15px;padding:18px 20px;
  box-shadow:var(--shadow-pop);display:flex;flex-direction:column;gap:12px;
}
.dialog-box.wide{max-width:540px}
.dialog-box h3{font-size:15px;font-weight:650}
.dialog-desc{font-size:13px;color:var(--sub);line-height:1.55}
.drawer{
  width:min(560px,94vw);height:100%;background:var(--popover);
  border-left:1px solid var(--border-strong);box-shadow:var(--shadow-pop);
  display:flex;flex-direction:column;overflow:hidden;
}
.drawer-head{
  padding:14px 18px;border-bottom:1px solid var(--border);
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-shrink:0;
}
.drawer-body{flex:1;overflow-y:auto;padding:16px 18px 24px;display:flex;flex-direction:column;gap:14px}
.drawer-foot{
  padding:12px 18px;border-top:1px solid var(--border);background:var(--card);
  display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;flex-shrink:0;
}
.tl-list{display:flex;flex-direction:column;gap:8px;border-left:2px solid var(--border-strong);margin-left:6px;padding-left:12px}
.tl-item{position:relative;font-size:12.5px}
.tl-item::before{
  content:"";position:absolute;left:-17px;top:5px;width:8px;height:8px;border-radius:50%;
  background:var(--pri);border:2px solid var(--popover);
}
.tl-head{display:flex;align-items:center;gap:6px;font-size:11.5px;color:var(--sub)}
.tl-actor{font-weight:600;color:var(--fg)}
.tl-text{margin-top:2px;line-height:1.45;word-break:break-word}

/* Group seat picker inline */
.seat-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:6px;border-top:1px solid var(--border)}
.seat-sel{
  padding:4px 8px;border-radius:7px;border:1px solid var(--border);
  background:var(--bg);color:var(--fg);font:inherit;font-size:11.5px;max-width:170px;
}
.link-ext{color:var(--pri);text-decoration:none;font-size:12px;font-weight:500}
.link-ext:hover{text-decoration:underline}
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
        <button data-tab="memory" onclick="switchTab('memory')">长期记忆</button>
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
    <div id="view-memory" class="hidden"></div>
  </div>
</div>
<div id="overlay-root"></div>
<div id="toast" class="toast"></div>

<script>
let S = null;
let lastStateSig = '';
const initParams = new URLSearchParams(location.search);
let activeTab = ['studio','board','projects','memory'].includes(initParams.get('tab')) ? initParams.get('tab') : 'studio';
let subView = 'home'; // home | create | templates | edit_role | edit_team
let createKind = 'role'; // role | team
let popOpen = false;
let advOpen = false;
let busy = false;

// Create modal draft state
let crColor = 1, crAnimal = 4, crCustomDataUrl = '';
let draftName = '', draftBrief = '', draftLeft = '', draftModel = '', draftRoleId = '', draftPrompt = '', draftWorktree = true, draftReview = true;

// Edit role modal draft state (preserved across avatar & skill clicks!)
let editRoleId = '', edColor = 1, edAnimal = 4, edPopOpen = false, edClearCustomImg = false, edAddSkillOpen = false;
let edDraft = { name: '', desc: '', model: '', prompt: '', worktree: false, review: false, skills: [], newSkillName: '', newSkillContent: '' };

// Edit team modal draft state
let editTeamId = '', etColor = 0, etAnimal = 6, etPopOpen = false;
let etDraft = { name: '', desc: '', leaderId: '', members: [], maxSteps: 8, maxRework: 2 };

// Template gallery state
let tplCat = 'all', tplQuery = '', selTpl = 'dev-delivery';

// Board & Memory filters & overlays
let boardTeamFilter = '', boardProjectFilter = '';
let memScopeFilter = 'all', memSearchQuery = '';
let activeTaskDrawerId = '';
let activeModal = null;
// activeModal shapes:
//   { kind: 'confirm', title, desc, confirmLabel, danger, onConfirm }
//   { kind: 'create_task' }
//   { kind: 'rework_task', runId, title }
//   { kind: 'project_form', mode: 'add'|'edit', projectId? }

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
  if(['studio','board','projects','memory'].includes(tab)) switchTab(tab);
};

function fmtTime(ts){
  if(!ts) return '';
  const d = new Date(Number(ts));
  if(Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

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

function roleDisplayName(roleId){
  const clean = String(roleId || '').replace(/^@+/, '');
  const r = (S?.roles || []).find(x => x.roleId === clean);
  return r?.displayName || clean || '智能体';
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
  if(t === 'studio' && !['home','templates','create','edit_role','edit_team'].includes(subView)){
    subView = 'home';
  }
  document.querySelectorAll('.seg button[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  ['studio','board','projects'].forEach(k => document.getElementById('view-' + k).classList.toggle('hidden', k !== t));
  render();
}

function openHome(){
  activeTab = 'studio'; subView = 'home'; popOpen = false; edPopOpen = false; etPopOpen = false;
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
  edColor = d.ci; edAnimal = d.ai; edPopOpen = false; edClearCustomImg = false; edAddSkillOpen = false;
  const curKey = r.runner ? (r.provider && r.model ? r.runner + '::' + r.provider + '::' + r.model : r.model ? r.runner + '::' + r.model : r.runner) : '';
  edDraft = {
    name: r.displayName || '',
    desc: r.description || '',
    model: curKey,
    prompt: r.prompt || '',
    worktree: r.isolation === 'worktree',
    review: Boolean(r.reviewGate),
    skills: Array.isArray(r.enabledSkills) ? [...r.enabledSkills] : [],
    newSkillName: '',
    newSkillContent: '',
  };
  switchTab('studio');
}

function openEditTeam(teamId){
  const t = (S?.teams || []).find(x => x.teamId === teamId);
  if(!t) return;
  activeTab = 'studio';
  subView = 'edit_team';
  editTeamId = teamId;
  const d = decodeAv(t.avatar);
  etColor = d.ci; etAnimal = d.ai; etPopOpen = false;
  etDraft = {
    name: t.name || '',
    desc: t.description || '',
    leaderId: t.leaderRoleId || '',
    members: Array.isArray(t.memberRoleIds) ? [...t.memberRoleIds] : [],
    maxSteps: Number(t.maxSteps || 8),
    maxRework: Number(t.maxRework ?? 2),
  };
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

function syncEditRoleDraft(){
  const n = document.getElementById('er-n'); if(n) edDraft.name = n.value;
  const d = document.getElementById('er-d'); if(d) edDraft.desc = d.value;
  const m = document.getElementById('er-m'); if(m) edDraft.model = m.value;
  const p = document.getElementById('er-p'); if(p) edDraft.prompt = p.value;
  const wt = document.getElementById('er-wt'); if(wt) edDraft.worktree = wt.checked;
  const rg = document.getElementById('er-rg'); if(rg) edDraft.review = rg.checked;
  const sn = document.getElementById('er-sk-n'); if(sn) edDraft.newSkillName = sn.value;
  const sc = document.getElementById('er-sk-c'); if(sc) edDraft.newSkillContent = sc.value;
}

function syncEditTeamDraft(){
  const n = document.getElementById('et-n'); if(n) etDraft.name = n.value;
  const d = document.getElementById('et-d'); if(d) etDraft.desc = d.value;
  const l = document.getElementById('et-l'); if(l) etDraft.leaderId = l.value;
  const ms = document.getElementById('et-steps'); if(ms) etDraft.maxSteps = Number(ms.value) || 8;
  const mr = document.getElementById('et-rework'); if(mr) etDraft.maxRework = Number(mr.value);
}

function toggleEditRoleSkill(skillId){
  syncEditRoleDraft();
  if(edDraft.skills.includes(skillId)) edDraft.skills = edDraft.skills.filter(s => s !== skillId);
  else edDraft.skills = [...edDraft.skills, skillId];
  renderStudio();
}

function toggleEditTeamMember(roleId){
  syncEditTeamDraft();
  if(roleId === etDraft.leaderId) return;
  if(etDraft.members.includes(roleId)) etDraft.members = etDraft.members.filter(m => m !== roleId);
  else etDraft.members = [...etDraft.members, roleId];
  renderStudio();
}

function openConfirm(opts){
  activeModal = { kind: 'confirm', ...opts };
  renderOverlays();
}

function closeOverlays(){
  activeModal = null;
  activeTaskDrawerId = '';
  renderOverlays();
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

async function doAction(surfaceId, actionId, dataModel = {}){
  if(busy) return;
  busy = true;
  render();
  renderOverlays();
  try {
    const res = await fetch('/ui/action', {
      method: 'POST',
      headers: uiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ surfaceId, actionId, dataModel }),
    });
    const j = await res.json();
    showToast(j.notice || (j.ok ? '操作成功' : '操作失败'), j.ok ? 'ok' : 'err');
    if(j.ok && (
      actionId === 'quick_create_instant' ||
      actionId.startsWith('apply_') ||
      actionId.startsWith('save_role_profile:') ||
      actionId.startsWith('delete_role:') ||
      actionId.startsWith('save_team:') ||
      actionId.startsWith('delete_team:')
    )){
      subView = 'home';
      popOpen = false;
      edPopOpen = false;
      etPopOpen = false;
    }
    if(j.ok && (
      actionId === 'add_project' ||
      actionId.startsWith('save_project:') ||
      actionId === 'create_and_dispatch_task' ||
      actionId === 'create_backlog_task' ||
      actionId.startsWith('retry_task:')
    )){
      activeModal = null;
    }
    await loadState(false);
  } catch (err) {
    showToast('请求失败: ' + (err?.message || err), 'err');
  } finally {
    busy = false;
    render();
    renderOverlays();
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

async function submitEditRole(){
  syncEditRoleDraft();
  await doAction('team-bot-studio', 'save_role_profile:' + editRoleId, {
    roleDisplayName: edDraft.name,
    roleDesc: edDraft.desc,
    roleUnifiedModel: edDraft.model,
    rolePrompt: edDraft.prompt,
    roleAvatar: edColor * 20 + edAnimal,
    clearAvatarImage: edClearCustomImg,
    roleIsolation: edDraft.worktree,
    roleReviewGate: edDraft.review,
    enabledSkills: edDraft.skills,
  });
}

async function submitAddCustomSkillInEdit(){
  syncEditRoleDraft();
  if(!edDraft.newSkillName.trim() || !edDraft.newSkillContent.trim()){
    showToast('请填写 Skill 名称和说明内容', 'err');
    return;
  }
  await doAction('team-bot-studio', 'add_custom_skill', {
    new_skill_name: edDraft.newSkillName.trim(),
    new_skill_content: edDraft.newSkillContent.trim(),
    new_skill_role: editRoleId,
  });
  const latestRole = (S?.roles || []).find(x => x.roleId === editRoleId);
  if(latestRole && Array.isArray(latestRole.enabledSkills)){
    edDraft.skills = [...latestRole.enabledSkills];
  }
  edDraft.newSkillName = '';
  edDraft.newSkillContent = '';
  edAddSkillOpen = false;
  renderStudio();
}

async function submitEditTeam(){
  syncEditTeamDraft();
  if(!etDraft.name.trim()){
    showToast('请填写团队名称', 'err');
    return;
  }
  const cleanMembers = etDraft.members.filter(id => id !== etDraft.leaderId);
  await doAction('team-bot-studio', 'save_team:' + editTeamId, {
    editTeamName: etDraft.name.trim(),
    editTeamDesc: etDraft.desc.trim(),
    editTeamAvatar: etColor * 20 + etAnimal,
    editTeamLeaderId: etDraft.leaderId,
    editTeamMemberIds: cleanMembers,
    editTeamMaxSteps: etDraft.maxSteps,
    editTeamMaxRework: etDraft.maxRework,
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
  syncEditRoleDraft();
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const res = await fetch('/ui/api/roles/' + encodeURIComponent(roleId) + '/avatar', {
        method: 'POST',
        headers: uiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ dataUrl: reader.result }),
      });
      const j = await res.json();
      showToast(j.notice || '头像已更新', j.ok ? 'ok' : 'err');
      edPopOpen = false;
      edClearCustomImg = false;
      await loadState(true);
    } catch (err) {
      showToast('上传失败: ' + (err?.message || err), 'err');
    }
  };
  reader.readAsDataURL(file);
}

function computeStateSig(data){
  if(!data) return '';
  return JSON.stringify({
    s: data.status,
    j: (data.activeJobs || []).map(x => [x.jobId, x.roleId, x.runId]),
    t: (data.tasks || []).map(x => [x.runId, x.lane, x.verdict, x.hops, x.updatedAt, x.summary]),
    p: (data.pendingProposals || []).map(x => [x.proposalId, x.status]),
    r: (data.roles || []).map(x => [x.roleId, x.displayName, x.avatar, x.avatarUrl, Boolean(x.activeJob)]),
    tm: (data.teams || []).map(x => [x.teamId, x.name, x.maxSteps, (x.memberRoleIds || []).length]),
    pr: (data.projects || []).map(x => [x.id, x.name, x.baseBranch, x.updatedAt]),
    mem: data.memory ? [data.memory.botNotes, data.memory.teamNotes, data.memory.projectNotes, data.memory.journalEntries, data.memoryDetail?.lastDreamDate || ''] : [],
  });
}

async function loadState(renderNow, onlyIfChanged = false){
  const r = await fetch('/ui/api/state', { headers: uiHeaders() });
  const next = await r.json();
  const sig = computeStateSig(next);
  S = next;
  const changed = sig !== lastStateSig;
  lastStateSig = sig;
  if(renderNow && (!onlyIfChanged || changed)){
    render();
    if(activeTaskDrawerId) renderOverlays();
  }
}

function render(){
  if(!S) return;
  const scroller = document.getElementById('main-scroll');
  scroller.classList.toggle('split-mode', activeTab === 'studio' && subView === 'templates');
  document.querySelectorAll('.seg button[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === activeTab));
  ['studio','board','projects','memory'].forEach(k => document.getElementById('view-' + k).classList.toggle('hidden', k !== activeTab));
  if(activeTab === 'studio') renderStudio();
  else if(activeTab === 'board') renderBoard();
  else if(activeTab === 'projects') renderProjects();
  else renderMemory();
}

function renderStudio(){
  const el = document.getElementById('view-studio');
  if(subView === 'create'){ renderCreateModal(el); return; }
  if(subView === 'templates'){ renderTemplatesSplit(el); return; }
  if(subView === 'edit_role'){ renderEditRoleModal(el); return; }
  if(subView === 'edit_team'){ renderEditTeamModal(el); return; }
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
        '<button class="btn ghost sm" onclick="openHome()" title="返回 (Esc)">✕</button>' +
      '</div>' +
    '</div>' +
    '<div class="hero-row">' +
      '<div class="av-wrap av-trigger" onclick="event.stopPropagation();syncCreateDraft();popOpen=!popOpen;renderStudio();" title="点击更换卡通头像或上传图片">' +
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
          '<div class="dots">' + cols.map((c, i) => '<span class="dot '+(i===crColor?'on':'')+'" style="background:'+esc(c.hex)+'" title="'+esc(c.name || '')+'" onclick="syncCreateDraft();crColor='+i+';renderStudio()"></span>').join('') + '</div>' +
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
          : '<select id="cr-left" class="field-select"><option value="">独立角色（不归属团队）</option>' + (S.teams || []).map(t => '<option value="'+esc(t.teamId)+'" '+(draftLeft===t.teamId?'selected':'')+'>'+esc(t.name)+' · '+esc(roleDisplayName(t.leaderRoleId))+'</option>').join('') + '</select>') +
      '</div>' +
      '<div class="field"><label>智能体与模型</label><select id="cr-model" class="field-select">' + unifiedModelsHtml(draftModel) + '</select></div>' +
    '</div>' +
    (advOpen ? (
      '<div class="adv-panel">' +
        (!isTeam ? '<div class="field"><label>自定义英文标识（可选，供 @ 提及使用）</label><input id="cr-roleid" class="field-input" value="'+esc(draftRoleId)+'" placeholder="留空自动生成"/></div>' : '') +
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

function cleanTemplateTitle(raw){
  // Prefer Chinese name first when format is "@id · 中文名"
  const m = String(raw || '').match(/^@([a-z0-9-]+)\\s*·\\s*(.+)$/i);
  if(m) return esc(m[2]) + ' <span class="card-handle">@' + esc(m[1]) + '</span>';
  return esc(raw || '');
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
  if(!cur){ rightEl.innerHTML = ''; return; }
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
      '<div class="chat-prev-head">' + avHtml({ avatar: cur.avatar }, 'sm') + ' ' + esc(cur.name) + ' <span>在群聊中</span></div>' +
      '<div class="chat-prev-body">' + esc(p.previewText || '') + '</div>' +
    '</div>' +
    '<div><div class="sec-h">它首先会做什么</div><div style="font-size:13px;line-height:1.55">' + esc(p.firstDo || '') + '</div></div>' +
    '<div><div class="sec-h">包含内容</div>' +
      (p.includes || []).map(x => '<div class="inc-item"><span class="inc-ico">' + esc(x.icon || '•') + '</span><div><div style="font-weight:600">' + cleanTemplateTitle(x.title) + '</div><div class="inc-sub">' + esc(x.subtitle) + '</div></div></div>').join('') +
    '</div>';
}

function renderEditRoleModal(el){
  const r = (S.roles || []).find(x => x.roleId === editRoleId);
  if(!r){ openHome(); return; }
  const cols = S.avatarColors || [];
  const anims = S.avatarAnimals || [];
  const col = (cols[edColor] || cols[0] || {hex:'#3D8B6B'}).hex;
  const em = anims[edAnimal] || '🐼';
  const prevEm = anims[(edAnimal + anims.length - 1) % anims.length] || '🦊';
  const nextEm = anims[(edAnimal + 1) % anims.length] || '🦉';
  const useCustomImg = Boolean(r.avatarUrl) && !edClearCustomImg;
  const avPreview = useCustomImg ? '<img src="'+esc(r.avatarUrl)+'" alt=""/>' : esc(em);
  const allSkills = S.skills || [];

  el.innerHTML = '<div class="container"><div class="modal-stage"><div class="modal" onkeydown="if((event.metaKey||event.ctrlKey)&&event.key===\\'Enter\\'){event.preventDefault();submitEditRole();}">' +
    '<div class="modal-head">' +
      '<h3>编辑 ' + esc(edDraft.name || r.displayName || r.roleId) + ' <span class="card-handle">@' + esc(r.roleId) + '</span></h3>' +
      '<button class="btn ghost sm" onclick="openHome()" title="返回 (Esc)">✕</button>' +
    '</div>' +
    '<div class="hero-row">' +
      '<div class="av-wrap av-trigger" onclick="event.stopPropagation();syncEditRoleDraft();edPopOpen=!edPopOpen;renderStudio();" title="更换卡通头像或上传图片">' +
        '<div class="av lg" style="background:' + esc(col) + '">' + avPreview + '</div>' +
        '<span class="av-edit">✎</span>' +
      '</div>' +
      '<input id="er-n" class="name-input" value="' + esc(edDraft.name) + '" placeholder="显示名称"/>' +
      (edPopOpen ? (
        '<div class="av-pop" onclick="event.stopPropagation()">' +
          '<div class="carousel">' +
            '<button class="car-arrow" onclick="syncEditRoleDraft();edClearCustomImg=true;edAnimal=(edAnimal+'+(anims.length-1)+')%'+anims.length+';renderStudio()">‹</button>' +
            '<div class="av car-side" style="background:'+esc(col)+'" onclick="syncEditRoleDraft();edClearCustomImg=true;edAnimal=(edAnimal+'+(anims.length-1)+')%'+anims.length+';renderStudio()">'+esc(prevEm)+'</div>' +
            '<div class="av xl" style="background:'+esc(col)+'">'+avPreview+'</div>' +
            '<div class="av car-side" style="background:'+esc(col)+'" onclick="syncEditRoleDraft();edClearCustomImg=true;edAnimal=(edAnimal+1)%'+anims.length+';renderStudio()">'+esc(nextEm)+'</div>' +
            '<button class="car-arrow" onclick="syncEditRoleDraft();edClearCustomImg=true;edAnimal=(edAnimal+1)%'+anims.length+';renderStudio()">›</button>' +
          '</div>' +
          '<div class="dots">' + cols.map((c, i) => '<span class="dot '+(i===edColor?'on':'')+'" style="background:'+esc(c.hex)+'" title="'+esc(c.name || '')+'" onclick="syncEditRoleDraft();edClearCustomImg=true;edColor='+i+';renderStudio()"></span>').join('') + '</div>' +
          '<div class="upload-bar">' +
            '<label class="upload-link">上传自定义图片<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" class="hidden" onchange="uploadEditAvatar(\\''+esc(r.roleId)+'\\',this.files[0])"/></label>' +
            (useCustomImg ? '<span class="upload-link" onclick="syncEditRoleDraft();edClearCustomImg=true;renderStudio()">恢复卡通</span>' : '') +
            '<span class="upload-link" onclick="syncEditRoleDraft();edPopOpen=false;renderStudio()">完成</span>' +
          '</div>' +
        '</div>'
      ) : '') +
    '</div>' +
    '<div class="field-grid">' +
      '<div class="field"><label>职责描述</label><input id="er-d" class="field-input" value="' + esc(edDraft.desc) + '"/></div>' +
      '<div class="field"><label>智能体与模型</label><select id="er-m" class="field-select">' + unifiedModelsHtml(edDraft.model) + '</select></div>' +
    '</div>' +
    '<div class="field"><label>System Prompt</label><textarea id="er-p" class="brief-box" style="min-height:104px;margin:0">' + esc(edDraft.prompt) + '</textarea></div>' +
    '<div class="check-row" style="margin:10px 0 12px">' +
      '<label><input id="er-wt" type="checkbox" ' + (edDraft.worktree ? 'checked' : '') + '/> Worktree 隔离改动</label>' +
      '<label><input id="er-rg" type="checkbox" ' + (edDraft.review ? 'checked' : '') + '/> 独立审查关卡</label>' +
    '</div>' +
    '<div class="field">' +
      '<div class="between" style="margin-bottom:6px"><label style="margin:0">挂载 Skills (' + edDraft.skills.length + '/' + allSkills.length + ')</label>' +
      '<button class="btn ghost xs" onclick="syncEditRoleDraft();edAddSkillOpen=!edAddSkillOpen;renderStudio()">' + (edAddSkillOpen ? '收起' : '+ 新增自定义 Skill') + '</button></div>' +
      '<div class="row">' + allSkills.map(sk => {
        const on = edDraft.skills.includes(sk.id);
        return '<span class="pill ' + (on ? 'chip-on' : 'chip-off') + '" title="' + esc(sk.content) + '" onclick="toggleEditRoleSkill(\\'' + esc(sk.id) + '\\')">' + (on ? '✓ ' : '+ ') + esc(sk.name) + '</span>';
      }).join('') + '</div>' +
      (edAddSkillOpen ? (
        '<div class="adv-panel" style="margin-bottom:4px">' +
          '<input id="er-sk-n" class="field-input" value="' + esc(edDraft.newSkillName) + '" placeholder="Skill 名称（例如：严格遵循 Debug 隔离）"/>' +
          '<textarea id="er-sk-c" class="brief-box" style="min-height:56px;margin:0" placeholder="Skill 约束内容…">' + esc(edDraft.newSkillContent) + '</textarea>' +
          '<div class="row" style="justify-content:flex-end"><button class="btn sm pri" '+(busy?'disabled':'')+' onclick="submitAddCustomSkillInEdit()">添加并挂载</button></div>' +
        '</div>'
      ) : '') +
    '</div>' +
    '<div class="modal-foot">' +
      (!r.isBuiltinGuide
        ? '<button class="btn danger sm" onclick="confirmDeleteRole(\\'' + esc(r.roleId) + '\\',\\'' + esc(r.displayName || r.roleId) + '\\')">删除角色</button>'
        : '<span></span>') +
      '<div class="row">' +
        '<button class="btn" onclick="openHome()">取消</button>' +
        '<button class="btn pri" '+(busy?'disabled':'')+' onclick="submitEditRole()">' + (busy ? '保存中…' : '保存并同步 <span class="kbd">⌘↩</span>') + '</button>' +
      '</div>' +
    '</div>' +
  '</div></div></div>';
}

function renderEditTeamModal(el){
  const t = (S.teams || []).find(x => x.teamId === editTeamId);
  if(!t){ openHome(); return; }
  const cols = S.avatarColors || [];
  const anims = S.avatarAnimals || [];
  const col = (cols[etColor] || cols[0] || {hex:'#2D6A4F'}).hex;
  const em = anims[etAnimal] || '🦊';
  const prevEm = anims[(etAnimal + anims.length - 1) % anims.length] || '🐼';
  const nextEm = anims[(etAnimal + 1) % anims.length] || '🦉';
  const customRoles = (S.roles || []).filter(r => !r.isBuiltinGuide);

  el.innerHTML = '<div class="container"><div class="modal-stage"><div class="modal" onkeydown="if((event.metaKey||event.ctrlKey)&&event.key===\\'Enter\\'){event.preventDefault();submitEditTeam();}">' +
    '<div class="modal-head">' +
      '<h3>编辑团队 · ' + esc(etDraft.name || t.name) + '</h3>' +
      '<button class="btn ghost sm" onclick="openHome()" title="返回 (Esc)">✕</button>' +
    '</div>' +
    '<div class="hero-row">' +
      '<div class="av-wrap av-trigger" onclick="event.stopPropagation();syncEditTeamDraft();etPopOpen=!etPopOpen;renderStudio();" title="更换团队头像">' +
        '<div class="av lg" style="background:' + esc(col) + '">' + esc(em) + '</div>' +
        '<span class="av-edit">✎</span>' +
      '</div>' +
      '<input id="et-n" class="name-input" value="' + esc(etDraft.name) + '" placeholder="团队名称"/>' +
      (etPopOpen ? (
        '<div class="av-pop" onclick="event.stopPropagation()">' +
          '<div class="carousel">' +
            '<button class="car-arrow" onclick="syncEditTeamDraft();etAnimal=(etAnimal+'+(anims.length-1)+')%'+anims.length+';renderStudio()">‹</button>' +
            '<div class="av car-side" style="background:'+esc(col)+'" onclick="syncEditTeamDraft();etAnimal=(etAnimal+'+(anims.length-1)+')%'+anims.length+';renderStudio()">'+esc(prevEm)+'</div>' +
            '<div class="av xl" style="background:'+esc(col)+'">'+esc(em)+'</div>' +
            '<div class="av car-side" style="background:'+esc(col)+'" onclick="syncEditTeamDraft();etAnimal=(etAnimal+1)%'+anims.length+';renderStudio()">'+esc(nextEm)+'</div>' +
            '<button class="car-arrow" onclick="syncEditTeamDraft();etAnimal=(etAnimal+1)%'+anims.length+';renderStudio()">›</button>' +
          '</div>' +
          '<div class="dots">' + cols.map((c, i) => '<span class="dot '+(i===etColor?'on':'')+'" style="background:'+esc(c.hex)+'" title="'+esc(c.name || '')+'" onclick="syncEditTeamDraft();etColor='+i+';renderStudio()"></span>').join('') + '</div>' +
          '<div class="upload-bar"><span class="upload-link" onclick="syncEditTeamDraft();etPopOpen=false;renderStudio()">完成</span></div>' +
        '</div>'
      ) : '') +
    '</div>' +
    '<div class="field"><label>团队定位描述</label><input id="et-d" class="field-input" value="' + esc(etDraft.desc) + '" placeholder="描述团队职责边界…"/></div>' +
    '<div class="field-grid">' +
      '<div class="field"><label>团队负责人（Leader）</label><select id="et-l" class="field-select" onchange="syncEditTeamDraft();etDraft.members=etDraft.members.filter(x=>x!==etDraft.leaderId);renderStudio()">' +
        customRoles.map(r => '<option value="'+esc(r.roleId)+'" '+(etDraft.leaderId===r.roleId?'selected':'')+'>'+esc(r.displayName)+' (@'+esc(r.roleId)+')</option>').join('') +
      '</select></div>' +
      '<div class="field-grid" style="margin-bottom:0">' +
        '<div class="field"><label>自治步数上限</label><input id="et-steps" type="number" min="2" max="12" class="field-input" value="' + esc(etDraft.maxSteps) + '"/></div>' +
        '<div class="field"><label>审查返工上限</label><input id="et-rework" type="number" min="0" max="4" class="field-input" value="' + esc(etDraft.maxRework) + '"/></div>' +
      '</div>' +
    '</div>' +
    '<div class="field"><label>协作专家成员（点选增删）</label><div class="row">' +
      customRoles.filter(r => r.roleId !== etDraft.leaderId).map(r => {
        const on = etDraft.members.includes(r.roleId);
        return '<span class="pill ' + (on ? 'chip-on' : 'chip-off') + '" onclick="toggleEditTeamMember(\\'' + esc(r.roleId) + '\\')">' + (on ? '✓ ' : '+ ') + esc((r.avatarEmoji || '') + ' ' + r.displayName) + '</span>';
      }).join('') +
    '</div></div>' +
    '<div class="modal-foot">' +
      '<button class="btn danger sm" onclick="confirmDeleteTeam(\\'' + esc(t.teamId) + '\\',\\'' + esc(t.name) + '\\')">解散团队</button>' +
      '<div class="row">' +
        '<button class="btn" onclick="openHome()">取消</button>' +
        '<button class="btn pri" '+(busy?'disabled':'')+' onclick="submitEditTeam()">' + (busy ? '保存中…' : '保存团队 <span class="kbd">⌘↩</span>') + '</button>' +
      '</div>' +
    '</div>' +
  '</div></div></div>';
}

function confirmDeleteRole(roleId, label){
  openConfirm({
    title: '删除智能体「' + label + '」？',
    desc: '删除后该角色将从 Bot 目录同步下线，并自动从所属团队移除（已产生的聊天记录与看板任务保留）。',
    confirmLabel: '确认删除',
    danger: true,
    onConfirm: () => { activeModal = null; doAction('team-bot-studio', 'delete_role:' + roleId); },
  });
}

function confirmDeleteTeam(teamId, name){
  openConfirm({
    title: '解散团队「' + name + '」？',
    desc: '解散后团队编排关系将被移除，成员智能体角色与聊天群均保留。',
    confirmLabel: '确认解散',
    danger: true,
    onConfirm: () => { activeModal = null; doAction('team-bot-studio', 'delete_team:' + teamId); },
  });
}

function renderHome(el){
  const customRoles = (S.roles || []).filter(r => !r.isBuiltinGuide);
  const totalTpls = (S.templates?.length || 0) + (S.roleTemplates?.length || 0);
  const pending = (S.pendingProposals || []).filter(p => p.status === 'pending');
  const activeCount = (S.activeJobs || []).length;

  let proposalHtml = '';
  if(pending.length > 0){
    proposalHtml = '<div class="proposal-banner">' +
      '<div class="row"><span class="pill pri">待确认草案 (' + pending.length + ')</span><span style="font-size:12px;color:var(--sub)">来自聊天向导生成的角色/团队方案，确认后立即上线</span></div>' +
      pending.map(p =>
        '<div class="proposal-item">' +
          '<div style="font-size:12.5px;flex:1;min-width:200px">' + esc(p.summary) + '</div>' +
          '<div class="row">' +
            '<button class="btn pri sm" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-studio\\',\\'confirm_proposal:' + esc(p.proposalId) + '\\')">确认上线</button>' +
            '<button class="btn ghost sm" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-studio\\',\\'dismiss_proposal:' + esc(p.proposalId) + '\\')">放弃</button>' +
          '</div>' +
        '</div>'
      ).join('') +
    '</div>';
  }

  if(customRoles.length === 0){
    const guide = (S.roles || [])[0] || { avatar: 17 };
    el.innerHTML = '<div class="container">' + proposalHtml + '<div class="empty-box">' +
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
    '<div class="summary-bar">' +
      '<div class="summary-meta">' +
        '<span><strong>' + (S.teams?.length || 0) + '</strong> 支团队</span>' +
        '<span>·</span>' +
        '<span><strong>' + customRoles.length + '</strong> 个智能体</span>' +
        (activeCount > 0
          ? '<span class="pill ok"><span class="pulse"></span> ' + activeCount + ' 个任务执行中</span>'
          : '<span class="pill">空闲待命</span>') +
      '</div>' +
      '<div class="row">' +
        '<button class="btn sm" onclick="openRuntimeSettingsModal()" title="配置智能体单轮执行超时时间">⏱ 超时 ' + esc(S.turnTimeoutMinutes || Math.max(1, Math.round((S.turnTimeoutMs || 900000) / 60000))) + ' 分钟</button>' +
        '<button class="btn sm" onclick="openTemplates()">⊞ 模板库 (' + totalTpls + ')</button>' +
        '<button class="btn sm" onclick="openCreate(\\'team\\')">+ 新建团队</button>' +
        '<button class="btn pri sm" onclick="openCreate(\\'role\\')">+ 新建智能体</button>' +
      '</div>' +
    '</div>' +
    proposalHtml;

  if((S.teams || []).length > 0){
    html += '<div class="sec-label">协作团队 (' + S.teams.length + ')</div><div class="cards-grid">';
    for(const t of S.teams){
      const memberIds = [t.leaderRoleId, ...(t.memberRoleIds || [])];
      const leaderLabel = roleMap[t.leaderRoleId]?.displayName || t.leaderRoleId;
      html += '<div class="card">' +
        '<div class="between">' +
          '<div class="row" style="flex:1;min-width:0">' + avHtml({ avatar: t.avatar }) +
            '<div style="flex:1;min-width:0"><div class="card-title">' + esc(t.name) + '</div>' +
            '<div class="card-sub">负责人 ' + esc(leaderLabel) + ' · 步数上限 ' + esc(t.maxSteps || 8) + ' · 返工上限 ' + esc(t.maxRework ?? 2) + '</div></div>' +
          '</div>' +
          '<div class="row">' +
            '<button class="btn sm" onclick="openEditTeam(\\'' + esc(t.teamId) + '\\')">编辑</button>' +
            '<button class="btn ghost sm" onclick="confirmDeleteTeam(\\'' + esc(t.teamId) + '\\',\\'' + esc(t.name) + '\\')">解散</button>' +
          '</div>' +
        '</div>' +
        '<div class="row">' + memberIds.map(id => {
          const rm = roleMap[id];
          const isBusy = Boolean(rm?.activeJob);
          return '<span class="pill click ' + (id === t.leaderRoleId ? 'pri' : '') + '" onclick="openEditRole(\\'' + esc(id) + '\\')">' +
            (isBusy ? '<span class="pulse"></span> ' : '') +
            esc((rm?.avatarEmoji || '') + ' ' + (rm?.displayName || id)) +
          '</span>';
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
    const isRunning = Boolean(r.activeJob);
    const skillCount = Array.isArray(r.enabledSkills) ? r.enabledSkills.length : 0;
    html += '<div class="card">' +
      '<div class="between">' +
        '<div class="row" style="flex:1;min-width:0">' + avHtml(r) +
          '<div style="flex:1;min-width:0">' +
            '<div class="card-title-row"><div class="card-title">' + esc(r.displayName || r.roleId) + '</div><span class="card-handle">@' + esc(r.roleId) + '</span></div>' +
            '<div class="card-sub">' + esc(r.description || r.title || '') + '</div>' +
          '</div>' +
        '</div>' +
        '<button class="btn sm" onclick="openEditRole(\\'' + esc(r.roleId) + '\\')">编辑</button>' +
      '</div>' +
      '<div class="row">' +
        '<span class="pill pri">' + esc(r.displayLabel || '默认模型') + '</span>' +
        (r.isolation === 'worktree' ? '<span class="pill">Worktree</span>' : '') +
        (r.reviewGate ? '<span class="pill info">审查关卡</span>' : '') +
        (skillCount > 0 ? '<span class="pill">' + skillCount + ' Skills</span>' : '') +
        (isRunning ? '<span class="pill ok"><span class="pulse"></span> 运行中</span>' : '') +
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

function verdictPillHtml(verdict){
  if(!verdict) return '';
  const map = {
    PASS: ['ok', '审查通过'],
    READY_TO_MERGE: ['warn', '待确认合并'],
    MERGED: ['ok', '已合并'],
    APPROVED: ['ok', '已归档'],
    DONE: ['ok', '已完成'],
    REJECT: ['err', '审查退回'],
    WAITING_HUMAN: ['warn', '待人工确认'],
    WAITING_DEP: ['info', '等待前置'],
    STALLED: ['warn', '已停滞'],
    INTERRUPTED: ['warn', '重启中断'],
    CANCELLED: ['err', '已中止'],
    FAILED: ['err', '执行异常'],
    BUDGET_REACHED: ['warn', '已达步数上限'],
    HALTED_MAX_HOPS: ['warn', '已达上限熔断'],
  };
  const [cls, label] = map[verdict] || ['', verdict];
  return '<span class="pill ' + cls + '">' + esc(label) + '</span>';
}

function openTaskDrawer(runId){
  activeTaskDrawerId = runId;
  renderOverlays();
}

function openCreateTaskModal(){
  activeModal = { kind: 'create_task' };
  renderOverlays();
  setTimeout(() => { document.getElementById('nt-title')?.focus(); }, 30);
}

function openReworkModal(runId, title){
  activeModal = { kind: 'rework_task', runId, title };
  renderOverlays();
  setTimeout(() => { document.getElementById('rw-feedback')?.focus(); }, 30);
}

function confirmStopTask(runId, title){
  openConfirm({
    title: '中止运行中的任务？',
    desc: '将立即取消「' + title + '」当前正在执行的底层智能体作业，并将其标记为已中止。',
    confirmLabel: '确认中止',
    danger: true,
    onConfirm: () => { activeModal = null; doAction('team-bot-board', 'stop_task:' + runId); },
  });
}

function confirmClearDoneTasks(){
  openConfirm({
    title: '清理所有已完成任务？',
    desc: '将清空「已完成 / 异常」列的历史卡片（不影响聊天记录和 Git 分支）。',
    confirmLabel: '确认清理',
    danger: true,
    onConfirm: () => { activeModal = null; activeTaskDrawerId = ''; doAction('team-bot-board', 'clear_done_tasks'); },
  });
}

function renderBoard(){
  const el = document.getElementById('view-board');
  const roleMap = Object.fromEntries((S.roles || []).map(r => [r.roleId, r]));
  const activeRunIds = new Set((S.activeJobs || []).map(j => j.runId));
  const allTasks = S.tasks || [];
  const filtered = allTasks.filter(t =>
    (!boardTeamFilter || t.teamId === boardTeamFilter) &&
    (!boardProjectFilter || t.projectId === boardProjectFilter)
  );
  const doneCount = filtered.filter(t => t.lane === 'done').length;
  const lanes = [['backlog','待规划'],['developing','执行中'],['review','审查 / 待合并'],['done','已完成 / 异常']];

  const toolbarHtml = '<div class="summary-bar">' +
    '<div class="row">' +
      '<select class="filter-sel" onchange="boardTeamFilter=this.value;renderBoard()">' +
        '<option value="">全部团队</option>' +
        (S.teams || []).map(t => '<option value="'+esc(t.teamId)+'" '+(boardTeamFilter===t.teamId?'selected':'')+'>'+esc(t.name)+'</option>').join('') +
      '</select>' +
      '<select class="filter-sel" onchange="boardProjectFilter=this.value;renderBoard()">' +
        '<option value="">全部项目</option>' +
        (S.projects || []).map(p => '<option value="'+esc(p.id)+'" '+(boardProjectFilter===p.id?'selected':'')+'>'+esc(p.name)+'</option>').join('') +
      '</select>' +
      (activeRunIds.size > 0
        ? '<span class="pill ok"><span class="pulse"></span> ' + activeRunIds.size + ' 个运行中</span>'
        : '<span class="pill">共 ' + filtered.length + ' 项任务</span>') +
      (S.scheduler
        ? '<span class="pill">槽位 ' + esc(S.scheduler.activeNormal || 0) + '/' + esc(S.scheduler.maxConcurrent || 4) +
          ((S.scheduler.activeHuman || 0) > 0 ? ' + 追问专槽' : '') + '</span>'
        : '') +
      (S.memory
        ? '<span class="pill">记忆 ' + esc((S.memory.botNotes || 0) + (S.memory.teamNotes || 0) + (S.memory.projectNotes || 0)) + ' 条</span>'
        : '') +
    '</div>' +
    '<div class="row">' +
      (doneCount > 0 ? '<button class="btn ghost sm" '+(busy?'disabled':'')+' onclick="confirmClearDoneTasks()">清理已完成 (' + doneCount + ')</button>' : '') +
      '<button class="btn pri sm" onclick="openCreateTaskModal()">+ 新建并派单</button>' +
    '</div>' +
  '</div>';

  el.innerHTML = '<div class="container">' + toolbarHtml + '<div class="kanban">' + lanes.map(([k, lbl]) => {
    const items = filtered.filter(t => t.lane === k);
    return '<div class="lane"><div class="lane-head"><span>' + lbl + '</span><span class="pill">' + items.length + '</span></div>' +
      (items.length === 0
        ? '<div style="font-size:12px;color:var(--sub);padding:22px 8px;text-align:center">暂无任务</div>'
        : items.map(t => {
            const role = roleMap[t.roleId] || { avatar: 17, displayName: t.roleId };
            const isActive = activeRunIds.has(t.runId);
            const stepCount = Array.isArray(t.timeline) ? t.timeline.length : 0;
            return '<div class="tcard" onclick="openTaskDrawer(\\'' + esc(t.runId) + '\\')">' +
              '<div class="row" style="align-items:flex-start">' + avHtml(role, 'sm') +
                '<div style="flex:1;min-width:0">' +
                  '<div class="tcard-title">' + esc(t.title) + '</div>' +
                  '<div style="font-size:11px;color:var(--sub);margin-top:2px">' + esc(role.displayName || t.roleId) + (t.updatedAt ? ' · ' + esc(fmtTime(t.updatedAt)) : '') + '</div>' +
                '</div>' +
              '</div>' +
              '<div class="row">' +
                (isActive ? '<span class="pill ok"><span class="pulse"></span> 执行中</span>' : '') +
                (t.needCode ? '<span class="pill mono">#' + esc(t.needCode) + '</span>' : '') +
                (t.ticketCode ? '<span class="pill mono">#' + esc(t.ticketCode) + '</span>' : '') +
                verdictPillHtml(t.verdict) +
                (t.projectName ? '<span class="pill info">' + esc(t.projectName) + '</span>' : '') +
                (t.branch ? '<span class="pill mono">' + esc(t.branch) + '</span>' : '') +
                (t.hops > 0 ? '<span class="pill">' + esc(t.hops) + '/' + esc(t.maxHops || 8) + ' 棒</span>' : '') +
                (stepCount > 0 ? '<span class="pill">' + stepCount + ' 条轨迹</span>' : '') +
              '</div>' +
              '<div class="tcard-sum">' + esc(t.summary) + '</div>' +
              '<div class="row" onclick="event.stopPropagation()">' +
                (k === 'backlog'
                  ? '<button class="btn pri xs" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-board\\',\\'dispatch_task:' + esc(t.runId) + '\\')">▶ 立即派单</button>'
                  : '') +
                (isActive
                  ? '<button class="btn danger xs" '+(busy?'disabled':'')+' onclick="confirmStopTask(\\'' + esc(t.runId) + '\\',\\'' + esc(t.title) + '\\')">■ 中止</button>'
                  : '') +
                (t.verdict === 'READY_TO_MERGE'
                  ? '<button class="btn pri xs" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-board\\',\\'merge_task:' + esc(t.runId) + '\\')">合并到基线</button>' +
                    '<button class="btn xs" '+(busy?'disabled':'')+' onclick="openReworkModal(\\'' + esc(t.runId) + '\\',\\'' + esc(t.title) + '\\')">退回返工</button>' +
                    '<button class="btn ghost xs" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-board\\',\\'archive_task:' + esc(t.runId) + '\\')">仅归档</button>'
                  : '') +
                (k === 'done' && !isActive
                  ? '<button class="btn xs" '+(busy?'disabled':'')+' onclick="openReworkModal(\\'' + esc(t.runId) + '\\',\\'' + esc(t.title) + '\\')">重新执行</button>'
                  : '') +
                '<button class="btn ghost xs" style="margin-left:auto" onclick="openTaskDrawer(\\'' + esc(t.runId) + '\\')">详情 ›</button>' +
              '</div>' +
            '</div>';
          }).join('')) +
      '</div>';
  }).join('') + '</div></div>';
}

function openProjectModal(mode, projectId){
  activeModal = { kind: 'project_form', mode, projectId: projectId || '' };
  renderOverlays();
  setTimeout(() => { document.getElementById(mode === 'add' ? 'pf-path' : 'pf-name')?.focus(); }, 30);
}

function confirmDeleteProject(projectId, name){
  openConfirm({
    title: '移除关联项目「' + name + '」？',
    desc: '仅从智能体团队的项目列表中解除关联，不会删除磁盘上的任何仓库文件。',
    confirmLabel: '确认移除',
    danger: true,
    onConfirm: () => { activeModal = null; doAction('team-bot-projects', 'delete_project:' + projectId); },
  });
}

function renderProjects(){
  const el = document.getElementById('view-projects');
  const projects = S.projects || [];
  el.innerHTML = '<div class="container">' +
    '<div class="summary-bar">' +
      '<div class="summary-meta"><span>已关联 <strong>' + projects.length + '</strong> 个代码仓库</span><span>·</span><span>聊天中可用 <code style="font-family:var(--mono)">#项目名</code> 随时指派</span></div>' +
      '<div class="row">' +
        '<button class="btn sm" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-projects\\',\\'sync_projects\\')">↻ 同步 T3 Code 项目</button>' +
        '<button class="btn pri sm" onclick="openProjectModal(\\'add\\')">+ 添加本地项目</button>' +
      '</div>' +
    '</div>' +
    (projects.length === 0
      ? '<div class="empty-box"><h3>尚未关联代码仓库</h3><p>同步本机 T3 Code 工作区，或手动添加任意本地 Git 仓库路径。</p><div class="row" style="justify-content:center"><button class="btn pri" onclick="openProjectModal(\\'add\\')">+ 添加本地项目</button><button class="btn" onclick="doAction(\\'team-bot-projects\\',\\'sync_projects\\')">同步 T3 Code 项目</button></div></div>'
      : '<div class="cards-grid">' + projects.map(p =>
          '<div class="card">' +
            '<div class="between">' +
              '<div style="flex:1;min-width:0">' +
                '<div class="card-title-row"><div class="card-title">' + esc(p.name) + '</div><span class="card-handle">#' + esc(p.id) + '</span></div>' +
                '<div class="card-sub" style="font-family:var(--mono);font-size:11.5px;margin-top:2px" title="' + esc(p.path) + '">' + esc(p.path) + '</div>' +
              '</div>' +
              '<div class="row">' +
                '<button class="btn sm" onclick="openProjectModal(\\'edit\\',\\'' + esc(p.id) + '\\')">编辑</button>' +
                '<button class="btn ghost sm" onclick="confirmDeleteProject(\\'' + esc(p.id) + '\\',\\'' + esc(p.name) + '\\')">移除</button>' +
              '</div>' +
            '</div>' +
            '<div class="row">' +
              '<span class="pill pri">基线 ' + esc(p.baseBranch || 'main') + '</span>' +
              (p.autoReadAgentsMd !== false ? '<span class="pill">自动读 AGENTS.md</span>' : '<span class="pill">不自动读规范</span>') +
              (p.source === 't3' ? '<span class="pill info">T3 同步</span>' : '<span class="pill">手动添加</span>') +
              (p.aliases || []).map(a => '<span class="pill mono">#' + esc(a) + '</span>').join('') +
            '</div>' +
            (p.instructions ? '<div style="font-size:12px;color:var(--sub);border-top:1px solid var(--border);padding-top:7px">' + esc(p.instructions) + '</div>' : '') +
          '</div>'
        ).join('') + '</div>') +
  '</div>';
}

function openMemoryModal(){
  activeModal = { kind: 'memory_form', scope: 'team' };
  renderOverlays();
  setTimeout(() => { document.getElementById('mf-text')?.focus(); }, 30);
}

function confirmDeleteMemory(noteId, preview){
  openConfirm({
    title: '删除这条长期记忆？',
    desc: preview,
    confirmLabel: '确认删除',
    danger: true,
    onConfirm: () => { activeModal = null; doAction('team-bot-board', 'memory_del:' + noteId); },
  });
}

function renderMemory(){
  const el = document.getElementById('view-memory');
  const detail = S.memoryDetail || { counts: {}, bots: {}, teams: {}, projects: {}, journal: [], latestDigest: null, lastDreamDate: null };
  const q = memSearchQuery.trim().toLowerCase();
  const matchQ = (str) => !q || String(str || '').toLowerCase().includes(q);
  const roleMap = Object.fromEntries((S.roles || []).map(r => [r.roleId, r.displayName || r.roleId]));
  const teamMap = Object.fromEntries((S.teams || []).map(t => [t.teamId, t.name || t.teamId]));
  const projMap = Object.fromEntries((S.projects || []).map(p => [p.id, p.name || p.id]));

  const renderTier = (scope, label, bucketObj, nameFn) => {
    const entries = [];
    for (const [k, list] of Object.entries(bucketObj || {})) {
      const targetName = nameFn(k);
      for (const n of (list || [])) {
        if (matchQ(n.text + ' ' + n.kind + ' ' + targetName + ' ' + k)) {
          entries.push({ key: k, targetName, note: n });
        }
      }
    }
    return '<div class="card" style="margin-bottom:14px">' +
      '<div class="between"><div class="card-title">' + esc(label) + '</div><span class="pill">' + entries.length + ' 条</span></div>' +
      (entries.length === 0
        ? '<div style="font-size:12px;color:var(--sub);padding:10px 0">暂无匹配记忆</div>'
        : entries.map(e =>
            '<div class="between" style="border-top:1px solid var(--border);padding:8px 0;gap:10px;align-items:flex-start">' +
              '<div style="flex:1;min-width:0">' +
                '<div style="font-size:13px;line-height:1.45">' + esc(e.note.text) + '</div>' +
                '<div class="row" style="margin-top:4px">' +
                  '<span class="pill info">' + esc(e.targetName) + '</span>' +
                  '<span class="pill">' + esc(e.note.kind) + '</span>' +
                  (e.note.pinned ? '<span class="pill pri">置顶保护</span>' : '') +
                  (e.note.until ? '<span class="pill warn">至 ' + esc(e.note.until) + '</span>' : '') +
                  '<span class="pill mono">' + esc(e.note.id) + '</span>' +
                '</div>' +
              '</div>' +
              '<div class="row">' +
                '<button class="btn ghost xs" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-board\\',\\'' + (e.note.pinned ? 'memory_unpin:' : 'memory_pin:') + esc(e.note.id) + '\\')">' + (e.note.pinned ? '取消置顶' : '置顶') + '</button>' +
                '<button class="btn ghost xs" '+(busy?'disabled':'')+' onclick="confirmDeleteMemory(\\'' + esc(e.note.id) + '\\',\\'' + esc(e.note.text.slice(0, 80)) + '\\')">删除</button>' +
              '</div>' +
            '</div>'
          ).join('')) +
    '</div>';
  };

  const digestHtml = detail.latestDigest
    ? '<div class="card" style="margin-bottom:14px">' +
        '<div class="between"><div class="card-title">✨ 最新团队整理日报（' + esc(detail.latestDigest.date) + '）</div>' +
        '<span class="pill ok">清理过期 ' + esc(detail.latestDigest.prunedExpired) + ' · 合并重复 ' + esc(detail.latestDigest.mergedDuplicates) + '</span></div>' +
        '<pre style="margin:6px 0 0;white-space:pre-wrap;font-family:inherit;font-size:12.5px;line-height:1.5;color:var(--fg)">' + esc(detail.latestDigest.summary) + '</pre>' +
      '</div>'
    : '';

  const journalItems = (detail.journal || []).filter(j => matchQ(j.title + ' ' + j.summary + ' ' + j.botId + ' ' + j.outcome));
  const journalHtml = '<div class="card">' +
    '<div class="between"><div class="card-title">近期任务复盘日志</div><span class="pill">' + journalItems.length + ' 条</span></div>' +
    (journalItems.length === 0
      ? '<div style="font-size:12px;color:var(--sub);padding:10px 0">暂无复盘记录（任务完成后自动写入）</div>'
      : journalItems.slice(0, 20).map(j =>
          '<div style="border-top:1px solid var(--border);padding:7px 0;font-size:12px">' +
            '<div class="row"><span class="pill mono">@' + esc(j.botId) + '</span>' +
              (j.ticketId ? '<span class="pill mono">#' + esc(j.ticketId) + '</span>' : '') +
              verdictPillHtml(j.outcome) +
              '<span style="color:var(--sub);margin-left:auto">' + esc(fmtTime(j.at)) + '</span></div>' +
            '<div style="margin-top:4px;font-weight:500">' + esc(j.title) + '</div>' +
            '<div style="color:var(--sub);margin-top:2px">' + esc(j.summary) + '</div>' +
          '</div>'
        ).join('')) +
  '</div>';

  el.innerHTML = '<div class="container">' +
    '<div class="summary-bar">' +
      '<div class="row">' +
        '<select class="filter-sel" onchange="memScopeFilter=this.value;renderMemory()">' +
          '<option value="all" '+(memScopeFilter==='all'?'selected':'')+'>全部作用域</option>' +
          '<option value="bot" '+(memScopeFilter==='bot'?'selected':'')+'>角色个人记忆</option>' +
          '<option value="team" '+(memScopeFilter==='team'?'selected':'')+'>团队共享记忆</option>' +
          '<option value="project" '+(memScopeFilter==='project'?'selected':'')+'>项目记忆</option>' +
          '<option value="journal" '+(memScopeFilter==='journal'?'selected':'')+'>复盘日志</option>' +
        '</select>' +
        '<input class="filter-sel" style="max-width:220px" value="' + esc(memSearchQuery) + '" placeholder="搜索记忆或日志…" oninput="memSearchQuery=this.value;renderMemory()"/>' +
        (detail.lastDreamDate ? '<span class="pill">上次整理 ' + esc(detail.lastDreamDate) + '</span>' : '') +
      '</div>' +
      '<div class="row">' +
        '<button class="btn sm" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-board\\',\\'memory_dream\\')">✨ 立即整理记忆</button>' +
        '<button class="btn pri sm" onclick="openMemoryModal()">+ 新增记忆</button>' +
      '</div>' +
    '</div>' +
    digestHtml +
    (memScopeFilter === 'all' || memScopeFilter === 'team' ? renderTier('team', '团队共享记忆（Team）', detail.teams, k => k === 'global' ? '全局团队' : (teamMap[k] || k)) : '') +
    (memScopeFilter === 'all' || memScopeFilter === 'project' ? renderTier('project', '项目记忆（Project）', detail.projects, k => projMap[k] || k) : '') +
    (memScopeFilter === 'all' || memScopeFilter === 'bot' ? renderTier('bot', '角色个人记忆（Bot）', detail.bots, k => '@' + k + (roleMap[k] ? ' · ' + roleMap[k] : '')) : '') +
    (memScopeFilter === 'all' || memScopeFilter === 'journal' ? journalHtml : '') +
  '</div>';
}

function submitMemoryForm(){
  const scope = document.getElementById('mf-scope')?.value || 'team';
  const scopeKey = document.getElementById('mf-key')?.value || '';
  const kind = document.getElementById('mf-kind')?.value || 'fact';
  const until = (document.getElementById('mf-until')?.value || '').trim();
  const pinned = Boolean(document.getElementById('mf-pin')?.checked);
  const text = (document.getElementById('mf-text')?.value || '').trim();
  if(!text){ showToast('请填写记忆内容', 'err'); return; }
  activeModal = null;
  doAction('team-bot-board', 'memory_add', {
    memScope: scope,
    memScopeKey: scopeKey,
    memKind: kind,
    memUntil: until,
    memPinned: pinned,
    memText: text,
  });
}

function submitCreateTask(dispatchNow){
  const title = (document.getElementById('nt-title')?.value || '').trim();
  const prompt = (document.getElementById('nt-prompt')?.value || '').trim();
  if(!title && !prompt){ showToast('请填写任务标题或需求说明', 'err'); return; }
  const teamId = document.getElementById('nt-team')?.value || '';
  const projectId = document.getElementById('nt-proj')?.value || '';
  const convId = document.getElementById('nt-conv')?.value || '';
  const afterNeeds = (document.getElementById('nt-after')?.value || '').trim();
  doAction('team-bot-board', dispatchNow ? 'create_and_dispatch_task' : 'create_backlog_task', {
    newTitle: title,
    newPrompt: prompt,
    newTeamId: teamId,
    newProjectId: projectId,
    new_task_conversation: convId,
    newAfterNeeds: afterNeeds,
  });
}

function submitReworkTask(){
  if(!activeModal || activeModal.kind !== 'rework_task') return;
  const fb = (document.getElementById('rw-feedback')?.value || '').trim();
  doAction('team-bot-board', 'retry_task:' + activeModal.runId, { feedback: fb });
}

function submitProjectForm(){
  if(!activeModal || activeModal.kind !== 'project_form') return;
  const mode = activeModal.mode;
  const name = (document.getElementById('pf-name')?.value || '').trim();
  const aliases = (document.getElementById('pf-aliases')?.value || '').trim();
  const branch = (document.getElementById('pf-branch')?.value || '').trim() || 'main';
  const instructions = (document.getElementById('pf-inst')?.value || '').trim();
  const agentsMd = Boolean(document.getElementById('pf-agents')?.checked);
  if(mode === 'add'){
    const path = (document.getElementById('pf-path')?.value || '').trim();
    if(!path){ showToast('请填写本地仓库目录绝对路径', 'err'); return; }
    doAction('team-bot-projects', 'add_project', {
      new_project_path: path,
      new_project_name: name,
      new_project_aliases: aliases,
      new_project_branch: branch,
      new_project_instructions: instructions,
      new_project_agents_md: agentsMd,
    });
  } else {
    const id = activeModal.projectId;
    const data = {};
    data['proj_' + id + '_name'] = name;
    data['proj_' + id + '_aliases'] = aliases;
    data['proj_' + id + '_branch'] = branch;
    data['proj_' + id + '_instructions'] = instructions;
    data['proj_' + id + '_agents_md'] = agentsMd;
    doAction('team-bot-projects', 'save_project:' + id, data);
  }
}

function renderOverlays(){
  const root = document.getElementById('overlay-root');
  if(!root) return;
  let html = '';

  // 1. Task Detail Drawer
  if(activeTaskDrawerId && S){
    const t = (S.tasks || []).find(x => x.runId === activeTaskDrawerId);
    if(t){
      const activeRunIds = new Set((S.activeJobs || []).map(j => j.runId));
      const isActive = activeRunIds.has(t.runId);
      const tl = Array.isArray(t.timeline) ? t.timeline : [];
      html += '<div class="overlay drawer-wrap" onclick="if(event.target===this){activeTaskDrawerId=\\'\\';renderOverlays();}">' +
        '<div class="drawer">' +
          '<div class="drawer-head">' +
            '<div style="min-width:0"><div style="font-size:15px;font-weight:650">' + esc(t.title) + '</div>' +
            '<div style="font-size:11.5px;color:var(--sub);margin-top:2px">' + esc(t.runId) + (t.startedAt ? ' · 开始于 ' + esc(fmtTime(t.startedAt)) : '') + '</div></div>' +
            '<button class="btn ghost sm" onclick="activeTaskDrawerId=\\'\\';renderOverlays()">✕</button>' +
          '</div>' +
          '<div class="drawer-body">' +
            '<div class="row">' +
              (isActive ? '<span class="pill ok"><span class="pulse"></span> 执行中</span>' : '') +
              verdictPillHtml(t.verdict) +
              (t.teamName ? '<span class="pill pri">' + esc(t.teamName) + '</span>' : '') +
              (t.projectName ? '<span class="pill info">' + esc(t.projectName) + '</span>' : '') +
              (t.branch ? '<span class="pill mono">' + esc(t.branch) + '</span>' : '') +
              (t.hops > 0 ? '<span class="pill">' + esc(t.hops) + '/' + esc(t.maxHops || 8) + ' 棒</span>' : '') +
            '</div>' +
            (t.worktreePath ? '<div style="font-size:11.5px;color:var(--sub);font-family:var(--mono);word-break:break-all">Worktree: ' + esc(t.worktreePath) + '</div>' : '') +
            (t.externalRef ? '<div><a class="link-ext" href="' + esc(t.externalRef) + '" target="_blank" rel="noopener">↗ 在 T3 Code 中查看底层执行线程</a></div>' : '') +
            '<div><div class="sec-h">原始需求</div><div style="font-size:12.5px;line-height:1.55;white-space:pre-wrap;background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:10px 12px">' + esc(t.prompt || t.title) + '</div></div>' +
            '<div><div class="sec-h">当前摘要</div><div style="font-size:12.5px;line-height:1.55;white-space:pre-wrap">' + esc(t.summary || '暂无') + '</div></div>' +
            (t.diffSummary ? '<div><div class="sec-h">代码改动预览 (Diff)</div><pre class="diff">' + formatDiffHtml(t.diffSummary) + '</pre></div>' : '') +
            '<div><div class="sec-h">自治流转轨迹 (' + tl.length + ' 步)</div>' +
              (tl.length === 0
                ? '<div style="font-size:12px;color:var(--sub)">暂无轨迹记录</div>'
                : '<div class="tl-list">' + tl.map(e =>
                    '<div class="tl-item">' +
                      '<div class="tl-head"><span class="tl-actor">' + esc(roleDisplayName(e.actor)) + '</span><span>' + esc(fmtTime(e.at)) + '</span></div>' +
                      '<div class="tl-text">' + esc(e.summary) + '</div>' +
                    '</div>'
                  ).join('') + '</div>') +
            '</div>' +
          '</div>' +
          '<div class="drawer-foot">' +
            '<div class="row">' +
              (t.lane === 'backlog' ? '<button class="btn pri sm" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-board\\',\\'dispatch_task:' + esc(t.runId) + '\\')">▶ 立即派单</button>' : '') +
              (isActive ? '<button class="btn danger sm" '+(busy?'disabled':'')+' onclick="confirmStopTask(\\'' + esc(t.runId) + '\\',\\'' + esc(t.title) + '\\')">■ 中止任务</button>' : '') +
              (t.verdict === 'READY_TO_MERGE'
                ? '<button class="btn pri sm" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-board\\',\\'merge_task:' + esc(t.runId) + '\\')">合并到基线</button>' +
                  '<button class="btn sm" '+(busy?'disabled':'')+' onclick="openReworkModal(\\'' + esc(t.runId) + '\\',\\'' + esc(t.title) + '\\')">退回返工</button>' +
                  '<button class="btn ghost sm" '+(busy?'disabled':'')+' onclick="doAction(\\'team-bot-board\\',\\'archive_task:' + esc(t.runId) + '\\')">仅归档</button>'
                : '') +
              (t.lane === 'done' && !isActive
                ? '<button class="btn sm" '+(busy?'disabled':'')+' onclick="openReworkModal(\\'' + esc(t.runId) + '\\',\\'' + esc(t.title) + '\\')">重新执行</button>'
                : '') +
            '</div>' +
            '<button class="btn ghost sm" onclick="activeTaskDrawerId=\\'\\';renderOverlays()">关闭</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }
  }

  // 2. Modal Dialogs (Confirm / Create Task / Rework Feedback / Add or Edit Project)
  if(activeModal){
    if(activeModal.kind === 'confirm'){
      html += '<div class="overlay" onclick="if(event.target===this){activeModal=null;renderOverlays();}">' +
        '<div class="dialog-box">' +
          '<h3>' + esc(activeModal.title) + '</h3>' +
          '<div class="dialog-desc">' + esc(activeModal.desc) + '</div>' +
          '<div class="row" style="justify-content:flex-end;margin-top:4px">' +
            '<button class="btn sm" onclick="activeModal=null;renderOverlays()">取消</button>' +
            '<button class="btn sm ' + (activeModal.danger ? 'danger' : 'pri') + '" onclick="runActiveConfirm()">' + esc(activeModal.confirmLabel || '确认') + '</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    } else if(activeModal.kind === 'create_task'){
      const groups = S?.groups || [];
      html += '<div class="overlay" onclick="if(event.target===this){activeModal=null;renderOverlays();}">' +
        '<div class="dialog-box wide" onkeydown="if((event.metaKey||event.ctrlKey)&&event.key===\\'Enter\\'){event.preventDefault();submitCreateTask(true);}">' +
          '<div class="between"><h3>新建看板任务</h3><button class="btn ghost sm" onclick="activeModal=null;renderOverlays()">✕</button></div>' +
          '<div class="field"><label>任务标题</label><input id="nt-title" class="field-input" placeholder="例如：排查消息解码边界缺陷并补齐回归单测"/></div>' +
          '<div class="field"><label>详细需求 / 验收标准</label><textarea id="nt-prompt" class="brief-box" style="min-height:90px;margin:0" placeholder="说明排查范围、修复要求、测试命令等…"></textarea></div>' +
          '<div class="field-grid">' +
            '<div class="field"><label>指派团队</label><select id="nt-team" class="field-select">' +
              (S?.teams || []).map(t => '<option value="'+esc(t.teamId)+'">'+esc(t.name)+'</option>').join('') +
            '</select></div>' +
            '<div class="field"><label>关联项目</label><select id="nt-proj" class="field-select"><option value="">自动推断 / 无项目</option>' +
              (S?.projects || []).map(p => '<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('') +
            '</select></div>' +
          '</div>' +
          '<div class="field"><label>结果同步群聊</label><select id="nt-conv" class="field-select">' +
            (groups.length > 0
              ? groups.map(g => '<option value="group:'+esc(g.groupId)+'">'+esc(g.name)+'</option>').join('')
              : '<option value="group:team-board">看板默认会话</option>') +
          '</select></div>' +
          '<div class="field"><label>前置依赖（可选，如 N-1, N-2）</label><input id="nt-after" class="field-input" placeholder="等待前置需求全部完成后自动解锁启动"/></div>' +
          '<div class="row" style="justify-content:flex-end;margin-top:4px">' +
            '<button class="btn sm" onclick="activeModal=null;renderOverlays()">取消</button>' +
            '<button class="btn sm" '+(busy?'disabled':'')+' onclick="submitCreateTask(false)">加入待规划</button>' +
            '<button class="btn pri sm" '+(busy?'disabled':'')+' onclick="submitCreateTask(true)">立即派单执行 <span class="kbd">⌘↩</span></button>' +
          '</div>' +
        '</div>' +
      '</div>';
    } else if(activeModal.kind === 'rework_task'){
      html += '<div class="overlay" onclick="if(event.target===this){activeModal=null;renderOverlays();}">' +
        '<div class="dialog-box wide" onkeydown="if((event.metaKey||event.ctrlKey)&&event.key===\\'Enter\\'){event.preventDefault();submitReworkTask();}">' +
          '<div class="between"><h3>退回返工 / 重新执行</h3><button class="btn ghost sm" onclick="activeModal=null;renderOverlays()">✕</button></div>' +
          '<div class="dialog-desc">任务：' + esc(activeModal.title) + '</div>' +
          '<div class="field"><label>返工意见 / 补充指令（可选）</label><textarea id="rw-feedback" class="brief-box" style="min-height:86px;margin:0" placeholder="说明需要修改的问题、遗漏边界或新的验收标准…"></textarea></div>' +
          '<div class="row" style="justify-content:flex-end">' +
            '<button class="btn sm" onclick="activeModal=null;renderOverlays()">取消</button>' +
            '<button class="btn pri sm" '+(busy?'disabled':'')+' onclick="submitReworkTask()">派发返工 <span class="kbd">⌘↩</span></button>' +
          '</div>' +
        '</div>' +
      '</div>';
    } else if(activeModal.kind === 'memory_form'){
      const scope = activeModal.scope || 'team';
      const keyOpts = scope === 'bot'
        ? (S?.roles || []).map(r => '<option value="'+esc(r.roleId)+'">@'+esc(r.roleId)+' ('+esc(r.displayName)+')</option>').join('')
        : scope === 'project'
          ? (S?.projects || []).map(p => '<option value="'+esc(p.id)+'">'+esc(p.name)+'</option>').join('')
          : '<option value="global">全局团队共享</option>' + (S?.teams || []).map(t => '<option value="'+esc(t.teamId)+'">'+esc(t.name)+'</option>').join('');
      html += '<div class="overlay" onclick="if(event.target===this){activeModal=null;renderOverlays();}">' +
        '<div class="dialog-box wide" onkeydown="if((event.metaKey||event.ctrlKey)&&event.key===\\'Enter\\'){event.preventDefault();submitMemoryForm();}">' +
          '<div class="between"><h3>新增长期记忆</h3><button class="btn ghost sm" onclick="activeModal=null;renderOverlays()">✕</button></div>' +
          '<div class="field-grid">' +
            '<div class="field"><label>作用域</label><select id="mf-scope" class="field-select" onchange="activeModal.scope=this.value;renderOverlays()">' +
              '<option value="team" '+(scope==='team'?'selected':'')+'>团队共享（Team）</option>' +
              '<option value="project" '+(scope==='project'?'selected':'')+'>项目记忆（Project）</option>' +
              '<option value="bot" '+(scope==='bot'?'selected':'')+'>角色个人（Bot）</option>' +
            '</select></div>' +
            '<div class="field"><label>所属对象</label><select id="mf-key" class="field-select">' + (keyOpts || '<option value="">无可选对象</option>') + '</select></div>' +
          '</div>' +
          '<div class="field-grid">' +
            '<div class="field"><label>分类</label><select id="mf-kind" class="field-select">' +
              '<option value="fact">fact（事实）</option><option value="preference">preference（偏好）</option>' +
              '<option value="procedure">procedure（流程/命令）</option><option value="lesson">lesson（经验教训）</option>' +
              '<option value="project">project（项目）</option><option value="person">person（人物）</option>' +
            '</select></div>' +
            '<div class="field"><label>有效期（可选 YYYY-MM-DD）</label><input id="mf-until" class="field-input" placeholder="留空表示长期有效"/></div>' +
          '</div>' +
          '<div class="field"><label>记忆内容（系统自动拦截密钥/Token/密码）</label><textarea id="mf-text" class="brief-box" style="min-height:80px;margin:0" placeholder="一句自包含的长期事实、规范或经验（≤240字）…"></textarea></div>' +
          '<label class="row" style="font-size:12.5px;cursor:pointer"><input id="mf-pin" type="checkbox"/> 置顶保护（免受上限淘汰与自动删除）</label>' +
          '<div class="row" style="justify-content:flex-end;margin-top:6px">' +
            '<button class="btn sm" onclick="activeModal=null;renderOverlays()">取消</button>' +
            '<button class="btn pri sm" '+(busy?'disabled':'')+' onclick="submitMemoryForm()">保存记忆 <span class="kbd">⌘↩</span></button>' +
          '</div>' +
        '</div>' +
      '</div>';
    } else if(activeModal.kind === 'project_form'){
      const isEdit = activeModal.mode === 'edit';
      const p = isEdit ? (S?.projects || []).find(x => x.id === activeModal.projectId) : null;
      html += '<div class="overlay" onclick="if(event.target===this){activeModal=null;renderOverlays();}">' +
        '<div class="dialog-box wide" onkeydown="if((event.metaKey||event.ctrlKey)&&event.key===\\'Enter\\'){event.preventDefault();submitProjectForm();}">' +
          '<div class="between"><h3>' + (isEdit ? '编辑项目配置' : '添加本地代码仓库') + '</h3><button class="btn ghost sm" onclick="activeModal=null;renderOverlays()">✕</button></div>' +
          (!isEdit
            ? '<div class="field"><label>本地仓库目录（绝对路径）</label><input id="pf-path" class="field-input" style="font-family:var(--mono)" placeholder="/path/to/your-repo"/></div>'
            : '<div class="field"><label>仓库目录</label><input class="field-input" style="font-family:var(--mono);opacity:.72" value="' + esc(p?.path || '') + '" disabled/></div>') +
          '<div class="field-grid">' +
            '<div class="field"><label>显示名称</label><input id="pf-name" class="field-input" value="' + esc(p?.name || '') + '" placeholder="留空默认目录名"/></div>' +
            '<div class="field"><label>基线分支 (baseBranch)</label><input id="pf-branch" class="field-input" style="font-family:var(--mono)" value="' + esc(p?.baseBranch || 'main') + '"/></div>' +
          '</div>' +
          '<div class="field"><label>快捷别名（逗号分隔，聊天中可用 #别名 指派）</label><input id="pf-aliases" class="field-input" value="' + esc((p?.aliases || []).join(', ')) + '" placeholder="例如：mobile, app, 榫卯"/></div>' +
          '<div class="field"><label>项目专属约束（可选，自动注入该项目的智能体提示词）</label><textarea id="pf-inst" class="brief-box" style="min-height:74px;margin:0" placeholder="例如：桌面调试必须使用 -Ptenon.flavor=debug，不得触碰 Release…">' + esc(p?.instructions || '') + '</textarea></div>' +
          '<div class="check-row"><label><input id="pf-agents" type="checkbox" ' + ((p ? p.autoReadAgentsMd !== false : true) ? 'checked' : '') + '/> 自动读取仓库 AGENTS.md / CLAUDE.md</label></div>' +
          '<div class="row" style="justify-content:flex-end;margin-top:6px">' +
            '<button class="btn sm" onclick="activeModal=null;renderOverlays()">取消</button>' +
            '<button class="btn pri sm" '+(busy?'disabled':'')+' onclick="submitProjectForm()">' + (isEdit ? '保存配置' : '添加项目') + ' <span class="kbd">⌘↩</span></button>' +
          '</div>' +
        '</div>' +
      '</div>';
    } else if(activeModal.kind === 'runtime_settings'){
      const curMin = S?.turnTimeoutMinutes || Math.max(1, Math.round((S?.turnTimeoutMs || 900000) / 60000));
      html += '<div class="overlay" onclick="if(event.target===this){activeModal=null;renderOverlays();}">' +
        '<div class="modal-sm">' +
          '<h3 style="margin:0 0 8px;font-size:15px">运行超时设置</h3>' +
          '<p style="margin:0 0 12px;font-size:12.5px;color:var(--sub);line-height:1.5">控制单个智能体每轮调用 Runner 的最大等待时长（1 ~ 120 分钟）。长任务巡检或重构建议设为 15 ~ 30 分钟。</p>' +
          '<div class="row" style="margin-bottom:10px;gap:6px">' +
            [5, 15, 30, 60].map(m => '<button class="btn sm ' + (curMin === m ? 'pri' : '') + '" onclick="document.getElementById(\\'rt-timeout-min\\').value=' + m + '">' + m + ' 分钟</button>').join('') +
          '</div>' +
          '<label style="display:block;font-size:12px;color:var(--sub);margin-bottom:4px">自定义超时（分钟）</label>' +
          '<input id="rt-timeout-min" class="input" type="number" min="1" max="120" value="' + esc(curMin) + '" style="width:100%;margin-bottom:14px"/>' +
          '<div class="row" style="justify-content:flex-end">' +
            '<button class="btn sm" onclick="activeModal=null;renderOverlays()">取消</button>' +
            '<button class="btn pri sm" '+(busy?'disabled':'')+' onclick="saveRuntimeSettings()">保存</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }
  }
  root.innerHTML = html;
}

function openRuntimeSettingsModal(){
  activeModal = { kind: 'runtime_settings' };
  renderOverlays();
}

function saveRuntimeSettings(){
  const input = document.getElementById('rt-timeout-min');
  const mins = Number(input ? input.value : 15);
  if(!Number.isFinite(mins) || mins < 1 || mins > 120){
    showToast('请输入 1 ~ 120 之间的分钟数');
    return;
  }
  activeModal = null;
  renderOverlays();
  doAction('team-bot-studio', 'update_runtime_settings', { turnTimeoutMinutes: Math.round(mins) });
}

function runActiveConfirm(){
  if(activeModal && activeModal.kind === 'confirm' && typeof activeModal.onConfirm === 'function'){
    const fn = activeModal.onConfirm;
    fn();
  }
}

// Click outside closes avatar popovers
document.addEventListener('click', () => {
  if(popOpen){ syncCreateDraft(); popOpen = false; renderStudio(); }
  if(edPopOpen){ syncEditRoleDraft(); edPopOpen = false; renderStudio(); }
  if(etPopOpen){ syncEditTeamDraft(); etPopOpen = false; renderStudio(); }
});

// Escape key closes overlays / popovers / subviews
document.addEventListener('keydown', (e) => {
  if(e.key !== 'Escape') return;
  if(activeModal){ activeModal = null; renderOverlays(); return; }
  if(activeTaskDrawerId){ activeTaskDrawerId = ''; renderOverlays(); return; }
  if(popOpen){ syncCreateDraft(); popOpen = false; renderStudio(); return; }
  if(edPopOpen){ syncEditRoleDraft(); edPopOpen = false; renderStudio(); return; }
  if(etPopOpen){ syncEditTeamDraft(); etPopOpen = false; renderStudio(); return; }
  if(activeTab === 'studio' && subView !== 'home'){ openHome(); }
});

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
  // Never disrupt active form inputs, modals, or avatar popovers; only repaint when state signature changes.
  const ae = document.activeElement;
  const typing = ae && ['INPUT', 'TEXTAREA', 'SELECT'].includes(ae.tagName);
  if(busy || activeModal || popOpen || edPopOpen || etPopOpen || typing) return;
  if(activeTab === 'board' || (activeTab === 'studio' && subView === 'home')){
    loadState(true, true).catch(() => {});
  }
}, 4000);
</script>
</body>
</html>`;
}
