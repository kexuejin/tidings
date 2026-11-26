// SPDX-License-Identifier: GPL-3.0-only
import { t } from './i18n';
// A2UI 自定义 catalog：agent 只能使用我们注册的组件与设计系统（官方原则：
// agents use your design system and nothing else）。组件实现走官方 A2uiLitElement。
import { z } from 'zod';
import { html, nothing, css } from 'lit';
import { customElement } from 'lit/decorators.js';
import { A2uiLitElement } from '@a2ui/lit';
import { Catalog, ComponentContext } from '@a2ui/web_core';
import { CommonSchemas } from '@a2ui/web_core/v0_9';

export const RELAY_CATALOG_ID = 'https://tenon.app/catalogs/relay-v0.9.json';

const RelayTextApi = {
  name: 'RelayText',
  schema: z.object({ text: CommonSchemas.DynamicString, ...CommonSchemas.AccessibilityAttributes.shape }),
};

const RelayButtonApi = {
  name: 'RelayButton',
  schema: z.object({
    // AccessibilityAttributes 自身也带 label（可选）；展开必须放在前面，
    // 让 Button 自己要求的必填 label 最后覆盖它——顺序反了会被无声覆盖且 TS2783 报警。
    ...CommonSchemas.AccessibilityAttributes.shape,
    label: CommonSchemas.DynamicString,
    onClick: CommonSchemas.Action.optional(),
  }),
};

const RelayListApi = {
  name: 'RelayList',
  schema: z.object({ children: CommonSchemas.ChildList, ...CommonSchemas.AccessibilityAttributes.shape }),
};

const RelayFileApi = {
  name: 'RelayFile',
  schema: z.object({
    name: CommonSchemas.DynamicString,
    size: CommonSchemas.DynamicString.optional(),
    ...CommonSchemas.AccessibilityAttributes.shape,
  }),
};

const RelayConfirmApi = {
  name: 'RelayConfirm',
  schema: z.object({
    message: CommonSchemas.DynamicString,
    onConfirm: CommonSchemas.Action.optional(),
    ...CommonSchemas.AccessibilityAttributes.shape,
  }),
};

@customElement('relay-a2ui-text')
class RelayTextElement extends A2uiLitElement<typeof RelayTextApi> {
  protected readonly api = RelayTextApi;
  static styles = css`.relay-card-text { margin: 4px 0; color: var(--relay-on-surface); font-weight: 600; }`;
  render() {
    const p = this.controller?.props;
    if (!p) return nothing;
    return html`<p class="relay-card-text">${p.text}</p>`;
  }
}

@customElement('relay-a2ui-button')
class RelayButtonElement extends A2uiLitElement<typeof RelayButtonApi> {
  protected readonly api = RelayButtonApi;
  static styles = css`button.primary { background: var(--relay-primary); color: #FFFFFF; border: 0; border-radius: 8px; padding: 8px 12px; cursor: pointer; }`;
  render() {
    const p = this.controller?.props;
    if (!p) return nothing;
    return html`<button class="primary" @click=${p.onClick}>${p.label}</button>`;
  }
}

@customElement('relay-a2ui-list')
class RelayListElement extends A2uiLitElement<typeof RelayListApi> {
  protected readonly api = RelayListApi;
  static styles = css`.relay-card-list { display: flex; flex-direction: column; gap: 8px; }`;
  render() {
    const p = this.controller?.props;
    if (!p) return nothing;
    // 官方 renderNode() 负责把 childRef 解析成对应组件元素；不手写 child DOM。
    const surface = this.context?.dataContext?.surface;
    const basePath = this.context?.dataContext?.path ?? '/';
    const children = (p.children ?? []) as unknown[];
    const els: HTMLElement[] = [];
    for (const ref of children) {
      const id = typeof ref === 'string' ? ref : (ref as { id?: string })?.id;
      if (!id || !surface) continue;
      const model = surface.componentsModel?.get(id) as unknown as { type?: string; catalog?: { components?: Map<string, { tagName?: string }> } } | undefined;
      const tag = model?.catalog?.components?.get(model?.type ?? '')?.tagName;
      if (!tag) continue;
      const el = document.createElement(tag);
      Object.assign(el, { context: new ComponentContext(surface, id, basePath) });
      els.push(el);
    }
    return html`<div class="relay-card-list">${els}</div>`;
  }
}

@customElement('relay-a2ui-file')
class RelayFileElement extends A2uiLitElement<typeof RelayFileApi> {
  protected readonly api = RelayFileApi;
  static styles = css`.relay-card-file { color: var(--relay-on-surface); background: var(--relay-surface-variant); border-radius: 8px; padding: 8px; }`;
  render() {
    const p = this.controller?.props;
    if (!p) return nothing;
    return html`<div class="relay-card-file">📎 ${p.name}${p.size ? ` · ${p.size}` : ''}</div>`;
  }
}

@customElement('relay-a2ui-confirm')
class RelayConfirmElement extends A2uiLitElement<typeof RelayConfirmApi> {
  protected readonly api = RelayConfirmApi;
  static styles = css`.relay-card-confirm { display: flex; gap: 8px; align-items: center; color: var(--relay-on-surface); }
    button.primary { background: var(--relay-primary); color: #FFFFFF; border: 0; border-radius: 8px; padding: 8px 12px; }`;
  render() {
    const p = this.controller?.props;
    if (!p) return nothing;
    return html`<div class="relay-card-confirm">
      <span>${p.message}</span>
      <button class="primary" @click=${p.onConfirm}>${t('确认')}</button>
    </div>`;
  }
}

export const relayCatalog = new Catalog(RELAY_CATALOG_ID, 'v0.9', [
  { ...RelayTextApi, tagName: 'relay-a2ui-text' },
  { ...RelayButtonApi, tagName: 'relay-a2ui-button' },
  { ...RelayListApi, tagName: 'relay-a2ui-list' },
  { ...RelayFileApi, tagName: 'relay-a2ui-file' },
  { ...RelayConfirmApi, tagName: 'relay-a2ui-confirm' },
]);
