// SPDX-License-Identifier: GPL-3.0-only
import { t } from './i18n';
// N4b-2：A2UI v0.9 卡片渲染。只用官方 @a2ui/lit renderer + 我们注册的 catalog；
// 不手写 renderer。坏 card / 未知 catalog 一律出兜底卡：不空白、不丢消息。
import { LitElement, html, css } from 'lit';
import { customElement, property, state } from 'lit/decorators.js';
import type { SurfaceModel } from '@a2ui/web_core';
import { MessageProcessor, NodeResolver, effect, getValue } from '@a2ui/web_core';
import { A2uiSurface, renderA2uiNode } from '@a2ui/lit';
import { relayCatalog } from './relay-catalog';

void A2uiSurface; // 触发官方 <a2ui-surface> 自定义元素注册

@customElement('a2ui-card-host')
export class A2uiCardHost extends LitElement {
  /** Card{to, card} 的 card 字符串：A2UI v0.9 消息序列（Rust 侧契约唯一权威源）。 */
  @property({ type: String }) card = '';

  // SurfaceModel 的泛型参数是 ComponentApi（有约束），unknown 不满足；
  // 官方声明已给它默认 ComponentApi，直接用默认即是「不指定具体 catalog 类型」的正确写法。
  @state() private surface: SurfaceModel | null = null;
  @state() private fallback = '';
  private processor: MessageProcessor | null = null;

  static styles = css`
    :host { display: block; margin: 8px 0; }
    .card {
      border: 1px solid var(--relay-outline);
      border-radius: 12px;
      padding: 12px;
      background: var(--relay-surface);
      color: var(--relay-on-surface);
    }
    .fallback {
      border: 1px solid var(--relay-outline);
      border-radius: 8px;
      padding: 12px;
      background: var(--relay-surface-variant);
      color: var(--relay-on-surface-variant);
    }
    /* Agent components use our design system; leaf styles map to tea-green tokens. */
    .card p, .card button, .card span { font: inherit; }
    .card button, .card .primary {
      background: var(--relay-primary);
      color: #FFFFFF;
      border: 0;
      border-radius: 8px;
      padding: 8px 12px;
      cursor: pointer;
    }
    .relay-card-file { padding: 8px 0; color: var(--relay-on-surface); }
    .relay-card-confirm { display: flex; gap: 8px; align-items: center; }
  `;

  willUpdate(changed: Map<string, unknown>) {
    if (!changed.has('card')) return;
    this.surface = null;
    this.fallback = '';
    this.processor?.dispose();
    this.processor = null;
    if (!this.card.trim()) {
      this.fallback = t('空卡片（无内容）');
      return;
    }
    try {
      const messages = JSON.parse(this.card);
      if (!Array.isArray(messages) || messages.length === 0) throw new Error('card ' + t('不是非空 A2UI 消息数组'));
      const processor = new MessageProcessor([relayCatalog]);
      processor.onSurfaceCreated((s) => { this.surface = s; });
      processor.processMessages(messages);
      if (!this.surface) throw new Error('createSurface ' + t('未产生 surface（格式或 catalog 不匹配）'));
      this.processor = processor;
    } catch (e) {
      // 不丢消息：把原始 card 片段展示出来，让人看得见发生了什么。
      this.fallback = `${t('卡片无法渲染（')}${String(e)}${t('）：')}${this.card.slice(0, 160)}`;
    }
  }

  disconnectedCallback() {
    super.disconnectedCallback();
    this.processor?.dispose();
  }

  render() {
    if (this.fallback) {
      return html`<div class="fallback" role="note" data-a2ui="fallback">${this.fallback}</div>`;
    }
    if (!this.surface) return html`<div class="fallback" role="note">${t('卡片加载中…')}</div>`;
    let root: { impl?: { tagName?: string }; context?: unknown; isPlaceholder?: boolean; disposed?: boolean } | undefined;
    let why = '';
    try {
      const r = new NodeResolver(this.surface as never);
      const stop = effect(() => { root = getValue(r.rootNode) as typeof root; });
      stop(); r.dispose();
      if (!root || !root.impl?.tagName) why = 'root unresolved';
    } catch (e) { why = String(e); }
    let mounted: HTMLElement | null = null;
    if (root?.impl?.tagName) {
      // 挂载官方 catalog 注册的自定义元素并交给它 node/context，渲染交给 A2UI 自己。
      mounted = document.createElement(root.impl.tagName);
      Object.assign(mounted, { node: root, context: root.context });
    }
    return html`<div class="card" data-a2ui="rendered">
      ${mounted ?? html`<div data-a2ui="empty">${t('卡片内容为空')} (${why})</div>`}
    </div>`;
  }
}
