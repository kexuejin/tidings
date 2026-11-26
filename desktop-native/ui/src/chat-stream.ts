// SPDX-License-Identifier: GPL-3.0-only
// U2：会话主屏。人消息 + bot 任务卡混排；@派活芯片默认关（消息级 agentIntent）；
// 群内 #主题过滤与右栏看板投影都读 U1 的同一份 TaskCard 数据，不自存副本。
import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from './i18n';
import './a2ui-container';

export type UiMessage = {
  id: string; senderId: string; ts: number; topic?: string | null;
  agentIntent?: string | null; replyTo?: string | null; payload: Record<string, unknown>;
};
export type UiCard = {
  card_id: string; rev: number; title: string; status: string; progress: number;
  source: string; source_message_id: string; topic?: string | null;
  actions: string[]; payload: Record<string, unknown>;
};

const TOPICS = ['all', 'design', 'bug', 'release', 'chat'];

@customElement('relay-task-card')
class TaskCardView extends LitElement {
  @property({ type: Object }) card!: UiCard;

  static styles = css`
    :host { display: block; margin: 10px 0 10px 42px; max-width: 640px; }
    .card { background: var(--relay-surface); border: 1px solid var(--relay-outline); border-radius: 12px; padding: 12px 14px; }
    .head { display: flex; gap: 8px; align-items: center; margin-bottom: 6px; flex-wrap: wrap; }
    .cid { font: 11px/1.4 monospace; color: var(--relay-on-surface-variant); }
    .badge { border-radius: 999px; padding: 2px 8px; font-size: 11px; background: var(--relay-surface-variant); color: var(--relay-on-surface); }
    .badge.running { background: var(--relay-info-wash); color: var(--relay-info-ink); }
    .badge.done { background: var(--relay-success-wash); color: var(--relay-success-ink); }
    .badge.blocked { background: var(--relay-error-container); color: var(--relay-on-error-container); }
    .title { font-weight: 600; margin: 4px 0 8px; }
    progress { width: 100%; accent-color: var(--relay-primary); }
    .steps { font-size: 12px; color: var(--relay-on-surface-variant); margin: 6px 0; }
    .banner { padding: 8px 10px; border-radius: 8px; font-size: 12px; margin: 6px 0; }
    .banner.ok { background: var(--relay-success-wash); color: var(--relay-success-ink); }
    .banner.warn { background: var(--relay-error-container); color: var(--relay-on-error-container); }
    .actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    button { border-radius: 8px; padding: 6px 10px; cursor: pointer; border: 1px solid var(--relay-outline); background: var(--relay-surface); }
    button.primary { background: var(--relay-primary); color: #FFFFFF; border-color: var(--relay-primary); }
  `;

  private act(action: string) {
    this.dispatchEvent(new CustomEvent('task-action', { detail: { cardId: this.card.card_id, action }, bubbles: true, composed: true }));
  }

  render() {
    const c = this.card;
    const steps = (c.payload?.steps as string[] | undefined) ?? [];
    const banner = c.payload?.banner as string | undefined;
    const statusKey = c.status === 'doing' ? 'running' : c.status;
    const cls = c.status === 'doing' ? 'running' : c.status === 'open' ? '' : c.status;
    return html`
      <div class="card" data-card-id="${c.card_id}" data-rev="${c.rev}" data-status="${c.status}">
        <div class="head"><span class="cid">${c.card_id.slice(0, 18)} · r${c.rev}</span>
          <span class="badge ${cls}">${statusKey === 'running' ? t('进行中') : c.status === 'done' ? t('已完成') : c.status === 'blocked' ? t('已阻塞') : t('待处理')}</span>
          <span class="cid">${t('来源')}: ${c.source}</span>
          ${c.topic ? html`<span class="badge">${c.topic}</span>` : ''}
        </div>
        <div class="title">${c.title}</div>
        ${c.status === 'doing' || c.status === 'open' ? html`
          <progress max="100" value="${c.progress}" aria-label="${t('进度')}"></progress>
          <div class="steps">${steps.map(s => html`<div>${s}</div>`)}</div>` : ''}
        ${c.status === 'done' ? html`<div class="banner ok">${banner ?? t('任务已完成')}</div>` : ''}
        ${c.status === 'blocked' ? html`<div class="banner warn">${banner ?? t('任务阻塞，需要动作')}</div>` : ''}
        <div class="actions">
          ${c.status === 'blocked' ? html`
            <button class="primary" @click="${() => this.act('retry')}">${t('重试')}</button>
            <button @click="${() => this.act('delegate')}">${t('转人工')}</button>
            <button @click="${() => this.act('takeover')}">${t('本次免审')}</button>
          ` : ''}
          ${c.status === 'open' ? html`<button class="primary" @click="${() => this.act('start')}">${t('开始')}</button>` : ''}
          ${c.status === 'open' || c.status === 'doing' ? html`<button @click="${() => this.act('escalate')}">${t('转人工')}</button>` : ''}
          ${c.status === 'doing' ? html`<button class="primary" @click="${() => this.act('done')}">${t('完成')}</button>` : ''}
        </div>
      </div>`;
  }
}

@customElement('relay-approval-card')
class ApprovalCardView extends LitElement {
  @property({ type: Object }) card!: UiCard;
  static styles = css`
    :host { display: block; margin: 10px 0 10px 42px; }
    .box { border: 1px solid var(--relay-accent-line); background: var(--relay-accent-wash); color: var(--relay-on-secondary-container); border-radius: 12px; padding: 12px 14px; max-width: 640px; }
    .actions { display: flex; gap: 8px; margin-top: 8px; }
    button { border-radius: 8px; padding: 6px 10px; cursor: pointer; border: 1px solid var(--relay-accent-line); background: var(--relay-surface); }
  `;
  private act(action: string) {
    this.dispatchEvent(new CustomEvent('task-action', { detail: { cardId: this.card.card_id, action }, bubbles: true, composed: true }));
  }
  render() {
    return html`<div class="box" data-approval="${this.card.card_id}">
      <strong>${t('待审批')}</strong>
      <div>${this.card.title}</div>
      <div class="actions">
        <button @click="${() => this.act('approve')}">${t('批准')}</button>
        <button @click="${() => this.act('reject')}">${t('拒绝')}</button>
        <button @click="${() => this.act('tune')}">${t('改参数')}</button>
        <button @click="${() => this.act('takeover')}">${t('本次免审')}</button>
      </div>
    </div>`;
  }
}

@customElement('relay-topic-bar')
class TopicBar extends LitElement {
  @property({ type: Array }) topics: Array<{ id: string; count: number }> = [];
  @property({ type: String }) active = 'all';
  static styles = css`
    :host { display: flex; gap: 6px; align-items: center; padding: 8px 16px; border-bottom: 1px solid var(--relay-outline); overflow-x: auto; }
    button { border: 0; background: transparent; color: var(--relay-on-surface-variant); border-radius: 999px; padding: 5px 10px; font-size: 12px; cursor: pointer; white-space: nowrap; }
    button[aria-current="true"] { background: var(--relay-primary-wash); color: var(--relay-primary); font-weight: 600; }
    .count { color: var(--relay-on-surface-variant); font-size: 10px; }
    .link { margin-left: auto; color: var(--relay-primary); border: 0; background: transparent; cursor: pointer; font-weight: 600; }
  `;
  render() {
    return html`${this.topics.map(x => html`
      <button aria-current="${x.id === this.active ? 'true' : 'false'}" @click="${() => this.dispatchEvent(new CustomEvent('topic-filter', { detail: x.id, bubbles: true, composed: true }))}">
        #${x.id}<span class="count">${x.count}</span>
      </button>`)}
      <button class="link" @click="${() => this.dispatchEvent(new CustomEvent('open-board', { bubbles: true, composed: true }))}">${t('在看板查看')}</button>`;
  }
}

@customElement('relay-right-panel')
class RightPanel extends LitElement {
  @property({ type: Array }) cards: UiCard[] = [];
  @property({ type: Array }) topics: string[] = [];
  static styles = css`
    :host { display: block; border-left: 1px solid var(--relay-outline); padding: 14px; overflow-y: auto; min-height: 0; }
    h3 { font-size: 13px; margin: 0 0 10px; }
    .row { padding: 8px 0; border-bottom: 1px solid var(--relay-outline); font-size: 12px; }
    .muted { color: var(--relay-on-surface-variant); }
    .empty { color: var(--relay-on-surface-variant); font-size: 12px; padding: 14px 0; }
  `;
  render() {
    const running = this.cards.filter(c => c.status === 'doing').length;
    const pending = this.cards.filter(c => c.status === 'open' || c.status === 'blocked').length;
    return html`
      <h3>${t('活动')}</h3>
      <div class="row" data-right="running">${t('正在运行')}: ${running}</div>
      <div class="row" data-right="pending">${t('待你处理')}: ${pending}</div>
      <div class="row" data-right="bots">${t('本群 Bot')}: ${new Set(this.cards.map(c => c.source)).size}</div>
      <div class="row" data-right="topics">${t('订阅主题')}: ${this.topics.join(', ') || t('无')}</div>
      ${this.cards.length === 0 ? html`<div class="empty">${t('还没有任务，去群里派活')}</div>` : ''}`;
  }
}

@customElement('relay-chat-workspace')
export class ChatWorkspace extends LitElement {
  @property({ type: Object }) conversation: { id: string; title: string } | null = null;
  @property({ type: Array }) messages: UiMessage[] = [];
  @property({ type: Array }) cards: UiCard[] = [];
  @state() private topic = 'all';
  @state() private dispatchOn = false; // @派活芯片默认关
  @state() private draft = '';

  static styles = css`
    :host { display: grid; grid-template-columns: minmax(0,1fr) 280px; height: 100%; min-height: 0; overflow: hidden; }
    .main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
    .scroll { flex: 1; overflow-y: auto; padding: 14px 18px; }
    .bubble { max-width: 70%; border-radius: 12px; padding: 9px 13px; background: var(--relay-surface); border: 1px solid var(--relay-outline); margin: 6px 0; }
    .bubble.mine { margin-left: auto; background: var(--relay-primary-wash); border-color: var(--relay-primary-line); }
    /* 看板「跳回源消息」落点：真滚动到这里并短暂高亮，不能只写状态说“已定位”。 */
    .bubble.located { outline: 2px solid var(--relay-primary); outline-offset: 2px; background: var(--relay-primary-wash); }
    .meta { font-size: 11px; color: var(--relay-on-surface-variant); margin-bottom: 3px; }
    .composer { flex: none; display: flex; gap: 8px; align-items: center; padding: 10px 14px; border-top: 1px solid var(--relay-outline); }
    input { flex: 1; padding: 8px 10px; border: 1px solid var(--relay-outline); border-radius: 6px; background: var(--relay-surface); min-width: 0; }
    button { border-radius: 8px; padding: 8px 12px; cursor: pointer; border: 1px solid var(--relay-outline); background: var(--relay-surface); }
    /* 窄档下按钮不许被中文的单字折行压成“派/活”“发/送”。 */
    .composer button { white-space: nowrap; flex: none; }
    button.dispatch[aria-pressed="true"] { background: var(--relay-primary); color: #FFFFFF; border-color: var(--relay-primary); }
    button.send { background: var(--relay-primary); color: #FFFFFF; border-color: var(--relay-primary); }
    .empty { color: var(--relay-on-surface-variant); text-align: center; padding: 30px 0; }
    /* 800px 档的 280px 右栏会把聊天区压到约 200px：按钮竖排、输入框只剩几十像素。
       活动栏信息在看板同源可见，这里收起右栏，让输入真正可用。 */
    @media (max-width: 839px) {
      :host { grid-template-columns: minmax(0,1fr); }
      relay-right-panel { display: none; }
      .composer { padding: 8px 10px; gap: 6px; }
      .composer button { padding: 8px 10px; }
    }
  `;

  private topics() {
    const counts = new Map<string, number>();
    for (const c of this.cards) {
      const key = (c.topic ?? 'all').replace('#', '') || 'all';
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return TOPICS.map(id => ({ id, count: counts.get(id) ?? 0 }));
  }

  private visibleMessages() {
    if (this.topic === 'all') return this.messages;
    return this.messages.filter(m => (m.topic ?? '').replace('#', '') === this.topic
      || this.cards.some(c => c.source_message_id === m.id && (c.topic ?? '').replace('#', '') === this.topic));
  }

  private emit(name: string, detail?: unknown) {
    this.dispatchEvent(new CustomEvent(name, { detail, bubbles: true, composed: true }));
  }

  private submit() {
    const text = this.draft.trim();
    if (!text) return;
    if (this.dispatchOn) {
      this.emit('create-task', { text, topic: this.topic === 'all' ? null : '#' + this.topic });
    } else {
      this.emit('send-chat', { text, topic: this.topic === 'all' ? null : '#' + this.topic });
    }
    this.draft = '';
    // 派活是一次性动作：发完即复位，避免下一条普通消息被静默建成任务卡。
    this.dispatchOn = false;
  }

  /**
   * 看板「跳回源消息」的真定位：清掉可能隐藏目标的主题过滤，等 DOM 提交后
   * 滚动到目标气泡并短暂高亮。返回 false 表示目标不在当前会话/视图里。
   */
  async locateMessage(messageId: string): Promise<boolean> {
    if (this.topic !== 'all') this.topic = 'all';
    // 父组件状态提交后子组件的 shadow DOM 才更新，必须等自己的 updateComplete。
    await this.updateComplete;
    const bubble = this.shadowRoot?.querySelector(`[data-message-id="${CSS.escape(messageId)}"]`) as HTMLElement | null;
    if (!bubble) return false;
    this.shadowRoot?.querySelectorAll('.bubble.located').forEach(el => {
      if (el !== bubble) el.classList.remove('located');
    });
    bubble.scrollIntoView({ block: 'center', inline: 'nearest' });
    bubble.classList.add('located');
    window.setTimeout(() => bubble.classList.remove('located'), 4000);
    return true;
  }

  render() {
    if (!this.conversation) return html`<div class="empty">${t('选择左侧会话开始聊天')}</div>`;
    const cardsById = new Map(this.cards.map(c => [c.source_message_id, c]));
    return html`
      <div class="main">
        <relay-topic-bar .topics="${this.topics()}" .active="${this.topic}"
          @topic-filter="${(e: CustomEvent<string>) => { this.topic = e.detail; }}"
          @open-board="${() => this.emit('open-board')}"></relay-topic-bar>
        <div class="scroll" data-chat-stream>
          ${this.visibleMessages().length === 0 && this.cards.length === 0 ? html`<div class="empty">${t('说点什么，或 @bot 让它帮忙')}</div>` : ''}
          ${this.visibleMessages().map(m => {
            const card = cardsById.get(m.id);
            const mine = m.senderId === 'local';
            return html`
              <div class="bubble ${mine ? 'mine' : ''}" data-message-id="${m.id}">
                <div class="meta">${mine ? t('我') : m.senderId}
                  ${m.topic ? html`<span data-topic="${m.topic}">${m.topic}</span>` : ''}
                  ${m.agentIntent ? html`<span data-intent="${m.agentIntent}">${t('派活')}</span>` : html`<span>${t('聊天')}</span>`}
                  ${m.replyTo ? html`<span>${t('引用')}: ${m.replyTo}</span>` : ''}
                </div>${String(m.payload?.text ?? m.payload?.title ?? '')}
              </div>
              ${card ? (card.status === 'pending' || card.status === 'approval'
                ? html`<relay-approval-card .card="${card}" @task-action="${(e: CustomEvent) => this.emit('task-action', e.detail)}"></relay-approval-card>`
                : html`<relay-task-card .card="${card}" @task-action="${(e: CustomEvent) => this.emit('task-action', e.detail)}"></relay-task-card>`) : ''}
              ${m.payload?.kind === 'a2ui-card' ? html`<a2ui-card-host .card="${String(m.payload.card ?? '')}"></a2ui-card-host>` : ''}
            `;
          })}
        </div>
        <div class="composer">
          <button class="dispatch" aria-pressed="${this.dispatchOn}" @click="${() => { this.dispatchOn = !this.dispatchOn; }}">${t('派活')}</button>
          <input aria-label="${t('消息输入框')}" .value="${this.draft}" @input="${(e: Event) => { this.draft = (e.target as HTMLInputElement).value; }}"
            @keydown="${(e: KeyboardEvent) => { if (e.key === 'Enter') this.submit(); }}" placeholder="${t('输入消息…')}" />
          <button class="send" @click="${() => this.submit()}">${t('发送')}</button>
        </div>
      </div>
      <relay-right-panel .cards="${this.cards}" .topics="${this.topics().filter(x => x.id !== 'all').map(x => '#' + x.id)}"></relay-right-panel>`;
  }
}
