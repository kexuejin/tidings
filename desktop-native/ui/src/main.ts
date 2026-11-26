// SPDX-License-Identifier: GPL-3.0-only
import { t, setLocale, getLocale, type Locale } from './i18n';
// N4b-1：会话列表 + 聊天主流程。UI 走 Tauri command 白名单，不 fetch localhost。
import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { invoke } from '@tauri-apps/api/core';
import './theme.css';
import './a2ui-container';
import './screens';
import './plugin-page';
import './chat-stream';
import type { ChatWorkspace, UiCard, UiMessage } from './chat-stream';
import './board';
import type { BoardCard } from './board';

/**
 * ui-data::Message.payload 原样：`{"kind":"text","text":...}`。
 * 不是整条信封——过去这里多包一层 `envelope.payload.text`，预览恒空却没人发现，
 * 因为那个字段是靠 `as never` 强构造出来的（ARCH-B：类型必须与真源同形，不许强转）。
 */
type MessagePayload = {
  kind?: string;
  text?: string;
  title?: string;
  card?: string;
  [key: string]: unknown;
};

type Message = {
  id: string;
  from: string;
  at: number;
  payload: MessagePayload;
  topic?: string | null;
  agentIntent?: string | null;
  replyTo?: string | null;
  card?: string;
};

/** cmd_messages 的线形状，与 agent-contract/entity-spec.json 的 Message 字段别名同源。 */
type StoredMessage = {
  id: string;
  conversation_id: string;
  sender_id: string;
  ts: number;
  topic?: string | null;
  agent_intent?: string | null;
  reply_to?: string | null;
  payload: MessagePayload;
};

type StoredConversation = {
  id: string;
  kind?: string;
  last_message?: string;
  unread?: number;
  ts?: number;
};

type Conversation = {
  id: string;
  title: string;
  kind: 'peer' | 'group' | 'bot';
  members: string[];
  preview: string;
  unread: number;
  online: boolean;
  messages: Message[];
};

/** ui-data::Message → chat-stream::UiMessage 的唯一投影点，字段与 entity-spec.json 同源。 */
function toUiMessage(m: Message): UiMessage {
  return {
    id: m.id,
    senderId: m.from === 'me' ? 'local' : m.from,
    ts: m.at,
    topic: m.topic,
    agentIntent: m.agentIntent,
    replyTo: m.replyTo,
    payload: m.payload,
  };
}

const DISCOVER_ID = 'nearby-device';
const BOT_ID = 'assistant-bot';

@customElement('relay-conversation-list')
class ConversationList extends LitElement {
  @property({ type: Array }) conversations: Conversation[] = [];
  @property({ type: String }) selectedId = '';

  static styles = css`
    :host { display: block; height: 100%; overflow-y: auto; border-right: 1px solid var(--relay-outline); }
    h2 { font-size: 14px; margin: 0; padding: 16px; color: var(--relay-on-surface-variant); }
    .row {
      width: 100%; display: grid; grid-template-columns: 40px 1fr auto; gap: 10px;
      align-items: center; padding: 12px 16px; border: 0; text-align: left;
      background: transparent; color: var(--relay-on-surface); cursor: pointer;
    }
    .row:hover, .row[aria-current="true"] { background: var(--relay-surface-variant); }
    .avatar { width: 36px; height: 36px; border-radius: 10px; background: var(--relay-primary-dark); color: #fff; display: grid; place-items: center; }
    .title { font-weight: 600; }
    .preview { color: var(--relay-on-surface-variant); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 230px; }
    .badge { background: var(--relay-primary); color: #fff; border-radius: 10px; padding: 1px 7px; font-size: 12px; }
    .empty { padding: 40px 24px; text-align: center; color: var(--relay-on-surface-variant); }
    .actions { display: flex; gap: 8px; justify-content: center; margin-top: 16px; flex-wrap: wrap; }
  `;

  render() {
    if (this.conversations.length === 0) {
      return html`
        <h2>${t('会话')}</h2>
        <div class="empty">
          <p>${t('还没有会话。发现附近设备，或邀请 bot 一起协作。')}</p>
          <div class="actions">
            <button class="primary" @click="${() => this.dispatchEvent(new CustomEvent('empty-action', { detail: 'discover', bubbles: true, composed: true }))}">${t('发现附近设备')}</button>
            <button class="secondary" @click="${() => this.dispatchEvent(new CustomEvent('empty-action', { detail: 'bot', bubbles: true, composed: true }))}">${t('邀请')} bot</button>
          </div>
        </div>`;
    }
    return html`
      <h2>${t('会话')}</h2>
      ${this.conversations.map(c => html`
        <button class="row" @click="${() => this.dispatchEvent(new CustomEvent('select-conversation', { detail: c.id, bubbles: true, composed: true }))}" aria-current="${this.selectedId === c.id ? 'true' : 'false'}">
          <span class="avatar" aria-hidden="true">${c.title.slice(0, 1)}</span>
          <span><span class="title">${c.title}</span>${c.online ? html`<span class="online-dot" title="${t('在线')}"></span>` : ''}
            <div class="preview">${c.preview || t('暂无消息')}</div></span>
          ${c.unread ? html`<span class="badge">${c.unread}</span>` : ''}
        </button>`)}
    `;
  }

}

@customElement('relay-chat')
class ChatView extends LitElement {
  @property({ type: Object }) conversation: Conversation | null = null;
  @state() private draft = '';

  static styles = css`
    :host { display: flex; flex-direction: column; height: 100%; min-width: 0; }
    header { padding: 14px 18px; border-bottom: 1px solid var(--relay-outline); font-weight: 600; }
    .messages { flex: 1; overflow-y: auto; padding: 18px; display: flex; flex-direction: column; gap: 8px; }
    .bubble { max-width: 70%; border-radius: 12px; padding: 8px 12px; background: var(--relay-surface-variant); }
    .bubble.mine { align-self: flex-end; background: var(--relay-primary); color: #fff; }
    .empty { margin: auto; text-align: center; color: var(--relay-on-surface-variant); }
    footer { display: flex; gap: 8px; padding: 12px; border-top: 1px solid var(--relay-outline); }
    input { flex: 1; padding: 10px; border: 1px solid var(--relay-outline); border-radius: 8px; background: var(--relay-surface); }
    button { padding: 10px 16px; border-radius: 8px; border: 0; cursor: pointer; }
    .hint { font-size: 12px; color: var(--relay-on-surface-variant); padding: 0 12px 8px; }
  `;

  render() {
    const c = this.conversation;
    if (!c) return html`<div class="empty">${t('选择左侧会话开始聊天，或先发现附近设备。')}</div>`;
    return html`
      <header>${c.title}</header>
      <div class="messages" role="log" aria-live="polite">
        ${c.messages.length === 0 ? html`
          <div class="empty">
            <p>${t('说点什么，或 @bot 让它帮忙。')}</p>
            <button class="secondary" @click="${() => this.dispatchEvent(new CustomEvent('request-bot-card', { detail: c.id, bubbles: true, composed: true }))}">${t('生成样板 bot 卡片')}</button>
          </div>` :
          c.messages.map(m => m.card
            ? html`<a2ui-card-host .card="${m.card}"></a2ui-card-host>`
            : html`<div class="bubble ${m.from === 'me' ? 'mine' : ''}">${m.payload?.text ?? ''}</div>`)}
      </div>
      <div class="hint">${t('输入 @bot 可邀请助手参与；消息经 Rust 控制面送达。')}</div>
      <footer>
        <input aria-label="${t('消息输入框')}" .value="${this.draft}" @input="${(e: Event) => { this.draft = (e.target as HTMLInputElement).value; }}"
          @keydown="${(e: KeyboardEvent) => { if (e.key === 'Enter') this.send(); }}" placeholder="${t('输入消息…')}" />
        <button class="primary" @click="${() => this.send()}">${t('发送')}</button>
      </footer>`;
  }

  private send() {
    const text = this.draft.trim();
    if (!text || !this.conversation) return;
    this.dispatchEvent(new CustomEvent('send-message', { detail: { to: this.conversation.id, text }, bubbles: true, composed: true }));
    this.draft = '';
  }
}

@customElement('relay-app')
class RelayApp extends LitElement {
  @state() private conversations: Conversation[] = [];
  @state() private selected: string | null = null;
  @state() private status = t('连接中…');
  @state() private theme: 'light' | 'dark' | 'system' = 'system';
  @state() private screen: 'chat' | 'board' | 'bots' | 'groups' | 'plugins' | 'pluginPage' | 'settings' | 'transfers' = 'chat';
  @state() private pluginsTab: 'list' | 'page' = 'list';
  @state() private boardTab: 'board' | 'transfers' = 'board';
  @state() private tier: 'single' | 'double' | 'wide' = 'wide';
  @state() private boardCards: BoardCard[] = [];
  @state() private plugins: Array<{ id: string; name: string; version: string; enabled: boolean }> = [];
  @state() private flavor = 'release';
  @state() private transfers: Array<{ id: string; name: string; progress: number; status: string }> = [];
  @state() private error = '';
  @state() private locale: Locale = getLocale();
  @state() private cards: UiCard[] = [];

  static styles = css`
    :host { display: block; height: 100vh; min-height: 0; }
    header { display: flex; align-items: center; justify-content: space-between; padding: 10px 16px; background: var(--relay-surface); color: var(--relay-on-surface); border-bottom: 1px solid var(--relay-outline); }
    header h1 { font-size: 15px; margin: 0; }
    header button { background: var(--relay-surface); color: var(--relay-on-surface); border: 1px solid var(--relay-outline); border-radius: 6px; padding: 6px 10px; cursor: pointer; }
    nav { display: flex; gap: 4px; }
    nav button { background: transparent; color: var(--relay-on-surface-variant); border: 0; border-radius: 6px; padding: 6px 10px; cursor: pointer; }
    nav button[aria-current="true"] { background: var(--relay-primary-wash); color: var(--relay-primary); font-weight: 600; }
    .body { display: grid; grid-template-columns: 320px minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); height: 100%; min-height: 0; }
    .body > .secondary-nav { grid-column: 1 / -1; grid-row: 1; }
    .body > relay-conversation-list { grid-column: 1; grid-row: 2; min-height: 0; }
    .body > relay-chat-workspace { grid-column: 2; grid-row: 2; min-height: 0; }
    .status { font-size: 12px; color: var(--relay-on-surface-variant); padding: 6px 16px; background: var(--relay-surface); border-bottom: 1px solid var(--relay-outline); }
    .rail, .bottom-nav { display: none; }
    .secondary-nav { display: flex; gap: 6px; padding: 6px 16px; border-bottom: 1px solid var(--relay-outline); }
    .secondary-nav button { border: 1px solid var(--relay-outline); background: var(--relay-surface); color: var(--relay-on-surface-variant); border-radius: 4px; padding: 4px 9px; font-size: 12px; cursor: pointer; }
    .secondary-nav button[aria-current="true"] { background: var(--relay-primary-wash); color: var(--relay-primary); }
    .shell { display: grid; height: 100vh; min-height: 0; grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto minmax(0, 1fr) auto; }
    .shell > header { grid-column: 1; grid-row: 1; min-height: 0; }
    /* status 必须留在 row2：下面那条通用屏选择器显式排除 .status，
       否则 :not() 的高特异性会把它拽到 row3，被二级导航压住前几个字。 */
    .shell > .status { grid-column: 1; grid-row: 2; min-height: 0; z-index: 1; }
    /* 所有屏统一进 row3：必须是通用子元素选择器，不能只列 div + relay-board。
       A3 那版只列白名单，relay-settings / relay-groups / relay-transfers 这些自定义元素
       被 Grid 自动投放，在宽档落到 56px rail 列，文字竖排、按钮出屏。 */
    .shell > :not(header):not(.status):not(.rail):not(.bottom-nav) { grid-column: 1; grid-row: 3; min-height: 0; }
    .shell > .bottom-nav { grid-column: 1; grid-row: 4; }
    .shell[data-tier="single"] .top-nav, .shell[data-tier="single"] .rail { display: none; }
    .shell[data-tier="single"] .body { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto auto minmax(0, 1fr); }
    .shell[data-tier="single"] .body > relay-conversation-list { grid-column: 1; grid-row: 2; max-height: 140px; }
    .shell[data-tier="single"] .body > relay-chat-workspace { grid-column: 1; grid-row: 3; }
    .shell[data-tier="single"] .bottom-nav { display: flex; height: 52px; border-top: 1px solid var(--relay-outline); }
    .shell[data-tier="double"] .top-nav { display: flex; }
    .shell[data-tier="wide"] { grid-template-columns: 56px minmax(0, 1fr); }
    /* 宽档把顶栏、状态栏和所有屏整体移到 column2，rail 独占 column1。
       第一条选择器比上面的通用屏规则多一个 [data-tier]，特异性更高，确保 grid-column:2 生效。 */
    .shell[data-tier="wide"] > :not(header):not(.status):not(.rail):not(.bottom-nav),
    .shell[data-tier="wide"] > header,
    .shell[data-tier="wide"] > .status { grid-column: 2; }
    .shell[data-tier="wide"] > .rail { display: flex; flex-direction: column; grid-column: 1; grid-row: 3; width: 56px; height: 100%; min-height: 0; }
    .shell[data-tier="wide"] .top-nav { display: none; }
    button:focus-visible { outline: 2px solid var(--relay-primary); outline-offset: 2px; }
  `;

  connectedCallback() {
    super.connectedCallback();
    this.updateTier();
    window.addEventListener('resize', this.updateTier);
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    window.removeEventListener('resize', this.updateTier);
  }

  private updateTier = () => {
    const w = window.innerWidth;
    this.tier = w < 600 ? 'single' : w < 840 ? 'double' : 'wide';
  };

  async firstUpdated() {
    document.documentElement.dataset.theme = this.theme === 'system' ? '' : this.theme;
    await this.refresh();
    try { this.flavor = await invoke<string>('cmd_flavor'); } catch (e) { this.error = String(e); }
    await this.refreshPlugins();
  }

  private async refreshPlugins() {
    try {
      const r = await invoke<{ plugins: Array<{ id: string; name: string; version: string; enabled?: boolean }>; total: number }>('cmd_plugin_list');
      this.plugins = (r.plugins ?? []).map(p => ({ id: p.id, name: p.name, version: p.version, enabled: p.enabled ?? true }));
    } catch (e) { this.error = `${t('插件列表读取失败：')}${String(e)}`; }
  }

  private async refresh() {
    try {
      const health = await invoke<Record<string, unknown>>('cmd_healthz');
      this.status = `${t('本机')} ${health.nodeId as string} · ${t('对端')} ${health.peers as number} · ${t('在线')} ${health.online as number}`;
      // 会话列表真源是 cmd_conversations（多会话可点选切换）；旧代码只从当前会话的
      // 消息派生，列表恒为 1 行。取不到会话表时仍保留消息派生路径，不吞主流程。
      let storedConversations: StoredConversation[] = [];
      try {
        const rows = await invoke<StoredConversation[]>('cmd_conversations');
        storedConversations = Array.isArray(rows) ? rows : [];
      } catch { /* 列表暂不可用：回退到消息派生，下面照常处理 */ }

      // U1 持久层是消息真源；控制面 inbox 只是内存态，重启即空。
      const stored = await invoke<StoredMessage[]>(
        'cmd_messages', { conversationId: this.selected ?? storedConversations[0]?.id ?? 'nearby-device' });
      const byConv = new Map<string, Message[]>();
      for (const m of stored) {
        const arr = byConv.get(m.conversation_id) ?? [];
        arr.push({
          id: m.id,
          from: m.sender_id === 'local' ? 'me' : m.sender_id,
          at: m.ts,
          payload: m.payload,
          topic: m.topic,
          agentIntent: m.agent_intent,
          replyTo: m.reply_to,
        });
        byConv.set(m.conversation_id, arr);
      }

      // 先按会话表建行（含无消息的会话），再叠加本次取回的消息，最后合并本地新建的会话。
      const merged = new Map<string, Conversation>();
      for (const c of storedConversations) {
        merged.set(String(c.id), {
          id: String(c.id), kind: c.kind === 'single' ? 'peer' : 'group',
          title: String(c.id), preview: c.last_message ?? '', unread: c.unread ?? 0,
          online: false, members: [], messages: byConv.get(String(c.id)) ?? [],
        });
      }
      for (const [id, rows] of byConv) {
        const existing = merged.get(id);
        if (existing) {
          existing.messages = rows;
          if (rows.length) existing.preview = rows.at(-1)?.payload?.text ?? existing.preview;
        } else {
          merged.set(id, {
            id, kind: 'group', members: [], unread: 0, title: id, online: false,
            preview: rows.at(-1)?.payload?.text ?? '', messages: rows,
          });
        }
      }
      for (const c of this.conversations) {
        const fromStore = merged.get(c.id);
        merged.set(c.id, {
          ...c,
          messages: fromStore?.messages ?? byConv.get(c.id) ?? [],
          preview: fromStore?.preview ?? c.preview,
        });
      }
      this.conversations = [...merged.values()];
      this.selected = this.selected ?? this.conversations[0]?.id ?? null;
      await this.refreshCards();
    } catch (e) {
      this.status = `${t('控制面暂不可用')}: ${String(e)}`;
    }
  }

  private async refreshCards() {
    if (!this.selected) { this.cards = []; return; }
    try {
      const r = await invoke<{ cards?: UiCard[] } | UiCard[]>(
        'cmd_taskcards_for_conversation', { conversationId: this.selected });
      this.cards = Array.isArray(r) ? r : (r?.cards ?? []);
    } catch (e) { this.error = `${t('任务卡读取失败：')}${String(e)}`; }
  }

  private async refreshBoard() {
    try {
      const r = await invoke<{ cards?: BoardCard[] } | BoardCard[]>('cmd_taskcards');
      this.boardCards = Array.isArray(r) ? r : (r?.cards ?? []);
    } catch (e) { this.error = `${t('任务卡读取失败：')}${String(e)}`; }
  }

  render() {
    const selected = this.conversations.find(c => c.id === this.selected) ?? null;
    const navItems = ['chat', 'board', 'bots', 'plugins', 'settings'] as const;
    const labels: Record<string, string> = {
      chat: t('会话'), board: t('看板'), bots: t('Bot'), plugins: t('插件'), settings: t('设置'),
    };
    return html`
      <div class="shell" data-tier="${this.tier}" data-screen="${this.screen}">
        <header><h1>${t('榫卯')} Tenon</h1>
          <nav class="top-nav" aria-label="${t('主导航')}">
            ${navItems.map(name => html`
              <button aria-current="${this.screen === name ? 'true' : 'false'}"
                @click="${() => { this.screen = name; this.error = ''; if (name === 'board') this.refreshBoard(); }}">${labels[name]}</button>`)}
          </nav>
          <button @click="${() => this.toggleTheme()}" aria-label="${t('切换主题')}">${t('主题：')}${this.theme === 'system' ? t('跟随系统') : this.theme === 'dark' ? t('深色') : t('浅色')}</button>
        </header>
        <nav class="rail" aria-label="${t('侧边导航')}">
          ${navItems.map(name => html`<button aria-label="${labels[name]}" aria-current="${this.screen === name ? 'true' : 'false'}"
            @click="${() => { this.screen = name; if (name === 'board') this.refreshBoard(); }}">${labels[name].slice(0, 1)}</button>`)}
        </nav>
        <div class="status" role="status" aria-live="polite">${this.status}${this.error ? html` · ${t('错误')}: ${this.error}` : ''}</div>
        ${this.renderScreen(selected)}
        <nav class="bottom-nav" aria-label="${t('底部导航')}">
          ${navItems.map(name => html`<button aria-current="${this.screen === name ? 'true' : 'false'}"
            @click="${() => { this.screen = name; if (name === 'board') this.refreshBoard(); }}">${labels[name]}</button>`)}
        </nav>
      </div>`;
  }

  private renderScreen(selected: Conversation | null) {
    switch (this.screen) {
      case 'chat': return html`
        <div class="body">
        <div class="secondary-nav" role="group" aria-label="${t('会话二级视图')}">
          <button @click="${() => { this.screen = 'groups'; }}">${t('群管理')}</button>
          <button @click="${() => { this.screen = 'transfers'; }}">${t('传输')}</button>
        </div>
        <relay-conversation-list .conversations="${this.conversations}" .selectedId="${this.selected ?? ''}"
          @select-conversation="${(e: CustomEvent<string>) => { this.selected = e.detail; void this.refresh(); }}"
          @empty-action="${(e: CustomEvent<string>) => this.onEmptyAction(e.detail)}"></relay-conversation-list>
        <relay-chat-workspace .conversation="${selected ? { id: selected.id, title: selected.title } : null}"
          .messages="${selected?.messages.map(toUiMessage) ?? []}"
          .cards="${this.cards}"
          @send-chat="${(e: CustomEvent<{ text: string; topic: string | null }>) => this.onWorkspaceSend(e.detail)}"
          @create-task="${(e: CustomEvent<{ text: string; topic: string | null }>) => this.onWorkspaceTask(e.detail)}"
          @task-action="${(e: CustomEvent<{ cardId: string; action: string }>) => this.onWorkspaceAction(e.detail)}"
          @open-board="${() => { this.status = t('看板页由 U3 提供'); }}"></relay-chat-workspace></div>`;
      case 'plugins': return html`<div>
        <div class="secondary-nav" role="group" aria-label="${t('插件二级视图')}">
          <button aria-current="${this.pluginsTab === 'list' ? 'true' : 'false'}" @click="${() => { this.pluginsTab = 'list'; }}">${t('已安装插件')}</button>
          <button aria-current="${this.pluginsTab === 'page' ? 'true' : 'false'}" @click="${() => { this.pluginsTab = 'page'; }}">${t('插件页面')}</button>
        </div>
        ${this.pluginsTab === 'page' ? html`<relay-plugin-page></relay-plugin-page>` : html`<relay-plugins .plugins="${this.plugins}" .error="${this.error}"
          @toggle="${(e: CustomEvent<{ id: string; enabled: boolean }>) => this.onToggle(e.detail)}"
          @install="${() => this.onInstall()}"></relay-plugins>`}
      </div>`;
      case 'pluginPage': this.pluginsTab = 'page'; return html`<relay-plugin-page></relay-plugin-page>`;
      case 'board': return html`<div>
        <div class="secondary-nav" role="group" aria-label="${t('看板二级视图')}">
          <button aria-current="${this.boardTab === 'board' ? 'true' : 'false'}" @click="${() => { this.boardTab = 'board'; }}">${t('看板')}</button>
          <button aria-current="${this.boardTab === 'transfers' ? 'true' : 'false'}" @click="${() => { this.boardTab = 'transfers'; }}">${t('传输')}</button>
        </div>
        ${this.boardTab === 'transfers' ? html`<relay-transfers .transfers="${this.transfers}" .error="${this.error}"
          @pick="${() => { this.status = t('文件发送将在传输真链路接入后可用（N2）。'); }}"></relay-transfers>`
          : html`<relay-board .cards="${this.boardCards as never}"
            @jump-to-message="${(e: CustomEvent<{ conversationId: string; messageId: string }>) => this.jumpToMessage(e.detail)}"></relay-board>`}
      </div>`;
      case 'bots':
      case 'groups': return html`<relay-groups .members="${this.members()}" .error="${this.error}"
        @add-bot="${() => { this.screen = 'plugins'; this.error = ''; }}"
        @invite="${() => { this.status = t('邀请链接需要先与对端配对；请到会话页发现附近设备。'); }}"
        @remove="${(e: CustomEvent<string>) => { this.status = `${t('已请求移除成员')} ${e.detail}${t('（等待对端确认）')}`; }}"></relay-groups>`;
      case 'settings': return html`<relay-settings .theme="${this.theme}" .flavor="${this.flavor}" .error="${this.error}"
        @theme="${(e: CustomEvent<'system' | 'light' | 'dark'>) => this.setTheme(e.detail)}"
        @language="${(e: CustomEvent<string>) => this.setLanguage(e.detail)}"></relay-settings>`;
      case 'transfers': return html`<relay-transfers .transfers="${this.transfers}" .error="${this.error}"
        @pick="${() => { this.status = t('文件发送将在传输真链路接入后可用（N2）。'); }}"></relay-transfers>`;
    }
  }

  /** bot 是 VirtualAgentMember 身份的成员行，与普通成员同列，不另开智能体控制台。 */
  private members(): Array<{ id: string; name: string; role: 'human' | 'bot'; agentId?: string; hostNodeId?: string; entityType?: string }> {
    const local = this.conversations.filter(c => c.kind === 'peer').map(c => ({ id: c.id, name: c.title, role: 'human' as const }));
    const bots = this.plugins.filter(p => p.enabled).map(p => ({
      id: p.id, name: p.name, role: 'bot' as const,
      agentId: p.id, hostNodeId: 'local', entityType: 'single',
    }));
    return [...local, ...bots];
  }

  private setTheme(next: 'system' | 'light' | 'dark') {
    // CR：参数不能叫 t —— 会遮蔽 i18n 的 t()，点击主题按钮时抛 TypeError。
    this.theme = next;
    document.documentElement.dataset.theme = next === 'system' ? '' : next;
    this.status = `${t('主题：')}${next === 'system' ? t('跟随系统') : next === 'light' ? t('浅色') : t('深色')}`;
  }

  /**
   * CR-H5：命令返回 ok 不等于状态真的变了。后端未落实时旧代码照样显示「已启用」，
   * 用户以为生效、重启即回退。改从插件列表（命令回读的真源）判定：只有读回的状态
   * 与请求一致才说成功，否则如实说未生效。异常原样展示，不吞。
   */
  private async onToggle(detail: { id: string; enabled: boolean }) {
    try {
      this.error = '';
      await invoke('cmd_plugin_set_enabled', { pluginId: detail.id, enabled: detail.enabled });
      await this.refreshPlugins();
      const row = this.plugins.find(p => p.id === detail.id);
      if (row && row.enabled === detail.enabled) {
        this.status = `${t('插件')} ${detail.id} ${detail.enabled ? t('已启用') : t('已停用')}`;
      } else {
        this.status = `${t('插件')} ${detail.id} ${t('状态未变更（后端尚未落实）')}`;
      }
    } catch (e) { this.error = `${t('插件状态变更失败：')}${String(e)}`; }
  }

  private async onInstall() {
    try {
      this.error = '';
      const before = new Set(this.plugins.map(p => p.id));
      await invoke('cmd_plugin_install');
      await this.refreshPlugins();
      const added = this.plugins.filter(p => !before.has(p.id));
      if (added.length > 0) {
        this.status = `${t('已安装插件：')}${added.map(p => p.name).join(', ')}`;
      } else {
        this.status = t('安装未生效（后端尚未落实）');
      }
    } catch (e) { this.error = `${t('安装失败：')}${String(e)}`; }
  }

  private async jumpToMessage(detail: { conversationId: string; messageId: string }) {
    this.screen = 'chat';
    this.selected = detail.conversationId;
    // Lit 的状态更新是异步的：必须先等 DOM 提交再定位，否则目标气泡还不存在。
    await this.updateComplete;
    await this.refresh();
    await this.updateComplete;
    const workspace = this.shadowRoot?.querySelector('relay-chat-workspace') as ChatWorkspace | null;
    const located = await workspace?.locateMessage(detail.messageId);
    // 找不到就如实说找不到，不能只写“已定位”骗用户（UX review 抓到的假定位）。
    this.status = located
      ? `${t('已定位源消息')}: ${detail.messageId}`
      : `${t('未找到源消息')}: ${detail.messageId}`;
  }

  private async onWorkspaceSend(detail: { text: string; topic: string | null }) {
    if (!this.selected) return;
    try {
      // CR：#主题必须随发送事件过命令边界，不能停在这里被丢掉。
      // 后端 cmd_send_message 目前只声明 to/text，额外 topic 参数会被 serde 忽略；
      // 前端已不再丢弃它，后端持久化需 task-51 在 command 侧接收（本任务不碰 Rust/命令层）。
      await invoke('cmd_send_message', { to: this.selected, text: detail.text, topic: detail.topic });
      await this.refresh();
      // 反馈写在 refresh() 之后：旧代码先写再刷新，立刻被健康状态覆盖，用户看不到回执。
      // refresh() 自己报告控制面不可用时如实保留，不假报“消息已写入”。
      if (!this.status.startsWith(t('控制面暂不可用'))) {
        this.status = t('消息已保存');
      }
    } catch (e) { this.error = `${t('发送失败')}: ${String(e)}`; }
  }

  private async onWorkspaceTask(detail: { text: string; topic: string | null }) {
    if (!this.selected) return;
    try {
      await invoke('cmd_create_task', {
        conversationId: this.selected, title: detail.text, assignee: 'bot',
        source: 'group', pushTarget: 'group', kind: 'task',
        topic: detail.topic, agentIntent: 'invoke_agent', invokeMode: 'chat',
        replyTo: null, issueKey: null,
      });
      await this.refresh();
      await this.refreshCards();
      // 与 onWorkspaceSend 同样：反馈必须写在 refresh() 之后，否则被健康状态覆盖。
      this.status = `${t('派活')}: ${detail.text}`;
    } catch (e) { this.error = `${t('派活')}${t('失败')}: ${String(e)}`; }
  }

  private async onWorkspaceAction(detail: { cardId: string; action: string }) {
    // U1 action 取值域只有 start/retry/delegate/escalate/done/takeover；
    // 审批卡显示动作先映射到同语义的已支持动作，权限门由后续卡契约层补。
    const map: Record<string, string> = { approve: 'done', reject: 'escalate', tune: 'delegate' };
    const action = map[detail.action] ?? detail.action;
    try {
      const r = await invoke<Record<string, unknown>>('cmd_task_action', { cardId: detail.cardId, action });
      this.status = `${t('已请求动作')}: ${detail.action} · r${String(r.rev ?? '')}`;
      await this.refreshCards();
    } catch (e) { this.error = `${t('动作失败')}: ${String(e)}`; }
  }

  private onEmptyAction(action: string) {
    if (action === 'discover') {
      const c: Conversation = { id: DISCOVER_ID, title: t('附近的设备'), kind: 'peer', members: [], preview: t('等待发现…'), unread: 0, online: false, messages: [] };
      this.conversations = [c];
      this.selected = c.id;
      this.status = t('正在发现附近设备（局域网）…');
    } else if (action === 'bot') {
      const c: Conversation = { id: BOT_ID, title: t('助手') + ' bot', kind: 'bot', members: [], preview: t('输入 @bot 开始协作'), unread: 0, online: true, messages: [] };
      this.conversations = [c];
      this.selected = c.id;
    }
  }

  private async onSend(detail: { to: string; text: string }) {
    try {
      const result = await invoke<Record<string, unknown>>('cmd_send_message', detail);
      const conv = this.conversations.find(c => c.id === detail.to);
      if (!conv) return;
      const mine: Message = {
        id: `local-${Date.now()}`, from: 'me', at: Date.now(),
        payload: { kind: 'text', text: detail.text },
      };
      this.conversations = this.conversations.map(c => c.id === conv.id
        ? { ...c, preview: detail.text, messages: [...c.messages, mine] }
        : c);
      this.status = result.via === 'rust-transport' ? t('消息已送达') : t('消息已保存');
    } catch (e) {
      this.status = `${t('发送失败：')}${String(e)}`;
    }
  }


  private async onBotCard(to: string) {
    try {
      const result = await invoke<{ card: string }>('cmd_bot_card', { to });
      const conv = this.conversations.find(c => c.id === to);
      if (!conv) return;
      const cardMsg: Message = {
        id: `card-${Date.now()}`, from: 'bot', at: Date.now(),
        payload: { kind: 'a2ui-card', text: '[A2UI ' + t('卡片') + ']', card: result.card },
        card: result.card,
      };
      this.conversations = this.conversations.map(c => c.id === to
        ? { ...c, preview: '[bot ' + t('卡片') + ']', messages: [...c.messages, cardMsg] }
        : c);
      this.status = t('样板 bot 经 message.card 产出 A2UI v0.9 卡片');
    } catch (e) {
      this.status = `bot ${t('卡片失败：')}${String(e)}`;
    }
  }

  private setLanguage(next: string) {
    const locale: Locale = next === 'en' ? 'en' : 'zh-CN';
    setLocale(locale);
    this.locale = locale;
    this.status = `${t('语言已选择')} ${locale}`;
    this.requestUpdate();
    // 子组件的模板也直接调 t()，切语言后强制它们重渲染，避免旧文案残留。
    this.shadowRoot?.querySelectorAll('*').forEach(el => {
      const u = (el as unknown as { requestUpdate?: () => void }).requestUpdate;
      if (typeof u === 'function') u.call(el);
    });
  }

  private toggleTheme() {
    this.theme = this.theme === 'system' ? 'light' : this.theme === 'light' ? 'dark' : 'system';
    document.documentElement.dataset.theme = this.theme === 'system' ? '' : this.theme;
  }
}

function messagesCount(map: Map<string, Conversation>, id: string): number {
  return map.get(id)?.messages.length ?? 0;
}
