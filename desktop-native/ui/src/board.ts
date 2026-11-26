// SPDX-License-Identifier: GPL-3.0-only
// U3：看板全屏页。所有卡片来自 U1 cmd_taskcards 单一源；分组只是视图过滤，不另存卡。
import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import { t } from './i18n';

export type BoardCard = {
  card_id: string; rev: number; title: string; status: string; progress: number;
  source: string; topic?: string | null; source_conversation_id: string;
  source_message_id: string; assignee: string;
};

// 投影：真源是 agent-contract/entity-spec.json 的 domains.taskCardStatus。
// 不许独立演进——:entitySpecParityGate 逐项对拍，改任一栈不同步即红。
const STATUSES = ['open', 'doing', 'approval', 'done', 'blocked'];

@customElement('relay-board')
export class BoardPage extends LitElement {
  @property({ type: Array }) cards: BoardCard[] = [];
  @state() private group: 'status' | 'topic' | 'source' = 'status';
  @state() private announcement = '';

  static styles = css`
    :host { display: block; height: 100%; overflow-y: auto; padding: 14px 16px; color: var(--relay-on-surface); }
    .toolbar { display: flex; gap: 6px; align-items: center; margin-bottom: 14px; flex-wrap: wrap; }
    button { border-radius: 8px; border: 1px solid var(--relay-outline); background: var(--relay-surface); color: var(--relay-on-surface); padding: 7px 11px; cursor: pointer; }
    button[aria-pressed="true"] { background: var(--relay-primary-wash); border-color: var(--relay-primary-line); color: var(--relay-primary); font-weight: 600; }
    button:focus-visible { outline: 2px solid var(--relay-primary); outline-offset: 2px; }
    .columns { display: grid; grid-template-columns: repeat(5, minmax(180px, 1fr)); gap: 10px; align-items: start; }
    .col { background: var(--relay-surface-variant); border: 1px solid var(--relay-outline); border-radius: 12px; padding: 10px; min-height: 120px; }
    h3 { font-size: 13px; margin: 0 0 10px; }
    .count { color: var(--relay-on-surface-variant); font-size: 11px; }
    .card { background: var(--relay-surface); border: 1px solid var(--relay-outline); border-radius: 8px; padding: 9px 10px; margin-bottom: 8px; }
    .cid { font: 11px monospace; color: var(--relay-on-surface-variant); }
    .title { font-weight: 600; margin: 5px 0; }
    .meta { font-size: 11px; color: var(--relay-on-surface-variant); display: flex; gap: 6px; flex-wrap: wrap; }
    progress { width: 100%; accent-color: var(--relay-primary); }
    .jump { margin-top: 6px; font-size: 11px; color: var(--relay-primary); padding: 4px 8px; }
    .empty { color: var(--relay-on-surface-variant); font-size: 12px; padding: 8px 0; }
    .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); }
    @media (max-width: 839px) { .columns { grid-template-columns: repeat(2, minmax(0,1fr)); } }
    @media (max-width: 599px) { .columns { grid-template-columns: minmax(0,1fr); } }
  `;

  private label(s: string) {
    return s === 'open' ? t('待办') : s === 'doing' ? t('进行中') : s === 'approval' ? t('待审批') : s === 'done' ? t('已完成') : s === 'blocked' ? t('已阻塞') : s;
  }

  private jump(c: BoardCard) {
    this.announcement = `${t('已定位源消息')}: ${c.card_id}`;
    this.dispatchEvent(new CustomEvent('jump-to-message', {
      detail: { conversationId: c.source_conversation_id, messageId: c.source_message_id },
      bubbles: true, composed: true,
    }));
  }

  private cardView(c: BoardCard) {
    return html`
      <article class="card" role="status" data-card-id="${c.card_id}" data-status="${c.status}">
        <div class="cid">${c.card_id.slice(0, 12)} · r${c.rev}</div>
        <div class="title">${c.title}</div>
        <div class="meta" data-source="${c.source}" data-topic="${c.topic ?? ''}">
          <span>${t('来源')}: ${c.source}</span>
          ${c.topic ? html`<span>${c.topic}</span>` : ''}
        </div>
        <progress max="100" value="${c.progress}" role="progressbar"
          aria-label="${t('进度')}" aria-valuenow="${c.progress}"></progress>
        <button class="jump" @click="${() => this.jump(c)}"
          aria-label="${t('跳回源消息')}" data-jump="${c.source_message_id}">${t('源消息')} ↗</button>
      </article>`;
  }

  private groups(): Array<{ key: string; label: string; cards: BoardCard[] }> {
    if (this.group === 'status') return STATUSES.map(s => ({ key: s, label: this.label(s), cards: this.cards.filter(c => this.norm(c.status) === s) }));
    if (this.group === 'topic') {
      const keys = [...new Set(this.cards.map(c => c.topic || 'all'))];
      return keys.map(k => ({ key: k, label: k, cards: this.cards.filter(c => (c.topic || 'all') === k) }));
    }
    const keys = [...new Set(this.cards.map(c => c.source))];
    return keys.map(k => ({ key: k, label: k, cards: this.cards.filter(c => c.source === k) }));
  }

  private norm(status: string) {
    return status === 'queued' ? 'open' : status === 'running' ? 'doing' : status === 'pending' || status === 'approval' ? 'approval' : status;
  }

  render() {
    const groups = this.groups();
    return html`
      <div class="toolbar" role="group" aria-label="${t('看板分组')}">
        ${(['status', 'topic', 'source'] as const).map(g => html`
          <button aria-pressed="${this.group === g ? 'true' : 'false'}"
            @click="${() => { this.group = g; }}">${g === 'status' ? t('按状态') : g === 'topic' ? t('按主题') : t('按来源')}</button>`)}
        <span class="count">${this.cards.length} ${t('张卡')}</span>
      </div>
      <div class="sr" aria-live="polite" role="status">${this.announcement}</div>
      ${this.cards.length === 0 ? html`<div class="empty">${t('还没有任务，去群里派活')}</div>` : ''}
      <div class="columns" data-board-columns>
        ${groups.map(g => html`
          <section class="col" data-group="${g.key}">
            <h3>${g.label} <span class="count">${g.cards.length}</span></h3>
            ${g.cards.length === 0 ? html`<div class="empty">${t('暂无')}</div>` : g.cards.map(c => this.cardView(c))}
          </section>`)}
      </div>`;
  }
}
