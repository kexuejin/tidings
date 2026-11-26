// SPDX-License-Identifier: GPL-3.0-only
import { t } from './i18n';
// V2 spike：插件自带完整页面。宿主只提供 iframe 沙箱 + postMessage 通道，
// 页面内容/JS 全部来自插件自己的文档（tenon-plugin://），不是 A2UI 卡片，也不是宿主写死的页。
import { LitElement, html, css } from 'lit';
import { customElement, state } from 'lit/decorators.js';

@customElement('relay-plugin-page')
export class PluginPage extends LitElement {
  @state() private ready = false;
  @state() private origin = '';
  @state() private tauri = '';
  @state() private lastAction = t('尚无动作');
  @state() private taskCount = 0;
  private frame: HTMLIFrameElement | null = null;

  static styles = css`
    :host { display: block; height: 100%; overflow-y: auto; padding: 18px; color: var(--relay-on-surface); }
    h2 { font-size: 16px; margin: 0 0 8px; }
    .meta { font-size: 12px; color: var(--relay-on-surface-variant); margin-bottom: 10px; }
    .note { border: 1px solid var(--relay-outline); border-radius: 8px; padding: 8px 10px; margin-bottom: 10px; background: var(--relay-surface-variant); }
    iframe { width: 100%; min-height: 360px; border: 1px solid var(--relay-outline); border-radius: 10px; background: var(--relay-surface); }
  `;

  connectedCallback() {
    super.connectedCallback();
    window.addEventListener('message', this.onMessage);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener('message', this.onMessage);
  }

  private onMessage = (ev: MessageEvent) => {
    const m = ev.data as Record<string, unknown> | null;
    if (!m || m.pluginId !== 'task-board') return;
    if (m.kind === 'ready') {
      this.ready = true;
      this.origin = String(m.origin ?? '');
      this.tauri = String(m.tauri ?? '');
      this.taskCount = Number(m.count ?? 0);
    }
    if (m.kind === 'action') {
      this.lastAction = `${String(m.action)} / ${String(m.taskId)}`;
    }
  };

  private postInit() {
    // iframe 是沙箱不透明源，postMessage 用 '*'；不传任何宿主凭据。
    this.frame?.contentWindow?.postMessage({ kind: 'init', theme: 'system', pluginId: 'task-board' }, '*');
  }

  render() {
    return html`
      <h2>${t('插件页面（V2 spike）')}</h2>
      <div class="meta">${t('宿主仅提供沙箱 iframe + postMessage；页面 HTML/CSS/JS 由插件提供。')}</div>
      <div class="note" data-spike="handshake">
        ${t('握手：')}${this.ready ? t('已就绪') : t('等待插件') + ' ready'} · ${t('任务数')} ${this.taskCount} ·
        ${t('插件')} origin=${this.origin || '?'} · ${t('插件')} __TAURI__=${this.tauri || '?'}
      </div>
      <div class="note" data-spike="action">${t('最近动作：')}${this.lastAction}</div>
      <iframe title="${t('插件页面：任务看板')}" sandbox="allow-scripts"
        src="tenon-plugin://localhost/task-board/"
        @load="${() => this.postInit()}"
        ${(el: HTMLIFrameElement | null) => { this.frame = el; }}></iframe>`;
  }
}
