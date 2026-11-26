// SPDX-License-Identifier: GPL-3.0-only
import { t } from './i18n';
// N4b-3：插件页 / 群管理 / 设置 / 传输页。内容语义来自同一份 Rust 投影，
// 外壳是 Web DOM；bot 在群管理里是 VirtualAgentMember 身份的成员行，不是专属控制台。
import { LitElement, html, css } from 'lit';
import { customElement, property } from 'lit/decorators.js';

const panel = css`
  :host { display: block; height: 100%; overflow-y: auto; padding: 18px; color: var(--relay-on-surface); }
  h2 { font-size: 16px; margin: 0 0 12px; }
  .empty { padding: 40px 12px; text-align: center; color: var(--relay-on-surface-variant); }
  .actions { display: flex; gap: 8px; justify-content: center; margin-top: 14px; flex-wrap: wrap; }
  .primary { background: var(--relay-primary); color: #fff; border: 0; border-radius: 8px; padding: 8px 12px; cursor: pointer; }
  .secondary { background: var(--relay-surface-variant); color: var(--relay-on-surface); border: 1px solid var(--relay-outline); border-radius: 8px; padding: 8px 12px; cursor: pointer; }
  .row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--relay-outline); border-radius: 8px; margin-bottom: 8px; background: var(--relay-surface); }
  .row .grow { flex: 1; min-width: 0; }
  .muted { color: var(--relay-on-surface-variant); font-size: 12px; }
  .badge { border-radius: 10px; padding: 2px 8px; font-size: 12px; background: var(--relay-secondary-container); color: var(--relay-on-secondary-container); }
  .error { color: var(--relay-on-error-container); background: var(--relay-error-container); border-radius: 8px; padding: 8px 12px; margin-bottom: 10px; }
  button:focus-visible, select:focus-visible { outline: 2px solid var(--relay-primary); outline-offset: 2px; }
`;

export type PluginRow = { id: string; name: string; version: string; enabled: boolean };
export type MemberRow = {
  id: string; name: string; role: 'human' | 'bot';
  agentId?: string; hostNodeId?: string; entityType?: string;
};
export type TransferRow = { id: string; name: string; progress: number; status: string };

@customElement('relay-plugins')
export class PluginsScreen extends LitElement {
  @property({ type: Array }) plugins: PluginRow[] = [];
  @property({ type: String }) error = '';
  static styles = panel;

  render() {
    return html`
      <h2>${t('插件')}</h2>
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : ''}
      ${this.plugins.length === 0 ? html`
        <div class="empty">
          <p>${t('还没有安装插件。插件为会话带来 bot 成员与 A2UI 卡片；文件格式为 .ffp。')}</p>
          <div class="actions"><button class="primary" @click="${() => this.emit('install')}">${t('从本地安装插件')}</button></div>
        </div>` : this.plugins.map(p => html`
        <div class="row">
          <span class="grow"><strong>${p.name}</strong> <span class="muted">v${p.version} · ${p.id}</span></span>
          <span class="badge">${p.enabled ? t('已启用') : t('已停用')}</span>
          <button class="secondary" @click="${() => this.emit('toggle', { id: p.id, enabled: !p.enabled })}">
            ${p.enabled ? t('停用') : t('启用')}
          </button>
        </div>`)}
      <div class="actions"><button class="secondary" @click="${() => this.emit('install')}">${t('安装')} .ffp</button></div>`;
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }
}

@customElement('relay-groups')
export class GroupsScreen extends LitElement {
  @property({ type: Array }) members: MemberRow[] = [];
  @property({ type: String }) error = '';
  static styles = panel;

  render() {
    const bots = this.members.filter(m => m.role === 'bot').length;
    return html`
      <h2>${t('群管理')}</h2>
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : ''}
      <p class="muted">${t('成员共')} ${this.members.length} ${t('位，其中插件成员')} ${bots} ${t('位。bot 与普通成员同列，按 @token 呼出。')}</p>
      ${this.members.length === 0 ? html`
        <div class="empty">
          <p>${t('群里还没有成员。先安装插件，即可把 bot 作为成员邀请进群。')}</p>
          <div class="actions">
            <button class="primary" @click="${() => this.emit('add-bot')}">${t('添加 bot 插件')}</button>
            <button class="secondary" @click="${() => this.emit('invite')}">${t('邀请成员')}</button>
          </div>
        </div>` : html`
        ${this.members.map(m => html`
          <div class="row" data-member-id="${m.id}" data-role="${m.role}">
            <span class="grow"><strong>${m.name}</strong>
              <span class="muted">${m.role === 'bot'
                ? `@${m.name} · agent:${m.agentId ?? ''} · host:${m.hostNodeId ?? ''} · ${m.entityType ?? 'single'}`
                : t('本机成员')}</span>
            </span>
            <button class="secondary" aria-label="${t('移除')} ${m.name}" @click="${() => this.emit('remove', m.id)}">${t('移除')}</button>
          </div>`)}
        <div class="actions">
          <button class="primary" @click="${() => this.emit('add-bot')}">${t('添加 bot 插件')}</button>
          <button class="secondary" @click="${() => this.emit('invite')}">${t('邀请成员')}</button>
        </div>`}`;
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }
}

@customElement('relay-settings')
export class SettingsScreen extends LitElement {
  @property({ type: String }) theme: 'system' | 'light' | 'dark' = 'system';
  @property({ type: String }) flavor = 'release';
  @property({ type: String }) language = 'zh-CN';
  @property({ type: String }) error = '';
  static styles = panel;

  render() {
    return html`
      <h2>${t('设置')}</h2>
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : ''}
      <div class="row"><span class="grow">${t('主题')}</span>
        <button class="${this.theme === 'system' ? 'primary' : 'secondary'}" @click="${() => this.emit('theme', 'system')}">${t('跟随系统')}</button>
        <button class="${this.theme === 'light' ? 'primary' : 'secondary'}" @click="${() => this.emit('theme', 'light')}">${t('浅色')}</button>
        <button class="${this.theme === 'dark' ? 'primary' : 'secondary'}" @click="${() => this.emit('theme', 'dark')}">${t('深色')}</button>
      </div>
      <div class="row"><span class="grow">${t('语言')}</span>
        <select .value="${this.language}" @change="${(e: Event) => this.emit('language', (e.target as HTMLSelectElement).value)}" aria-label="${t('语言')}">
          <option value="zh-CN">${t('简体中文')}</option><option value="en">English</option>
        </select>
      </div>
      <div class="row"><span class="grow">${t('运行环境（只读）')}</span><span class="badge">${this.flavor}</span></div>
      <div class="row"><span class="grow">${t('关于')}</span><span class="muted">${t('榫卯')} Tenon · Tauri + Rust ${t('桌面客户端')}</span></div>`;
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }
}

@customElement('relay-transfers')
export class TransfersScreen extends LitElement {
  @property({ type: Array }) transfers: TransferRow[] = [];
  @property({ type: String }) error = '';
  static styles = panel;

  render() {
    return html`
      <h2>${t('传输')}</h2>
      ${this.error ? html`<div class="error" role="alert">${this.error}</div>` : ''}
      ${this.transfers.length === 0 ? html`
        <div class="empty">
          <p>${t('还没有文件传输。把文件拖入会话窗口即可发送给对端；历史会留在这里。')}</p>
          <div class="actions"><button class="primary" @click="${() => this.emit('pick')}">${t('选择文件')}</button></div>
        </div>` : this.transfers.map(row => html`
        <div class="row">
          <span class="grow"><strong>${row.name}</strong><span class="muted"> ${row.status} · ${row.progress}%</span>
            <progress max="100" value="${row.progress}" aria-label="${row.name} ${t('进度')}"></progress></span>
        </div>`)}`;
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }
}
