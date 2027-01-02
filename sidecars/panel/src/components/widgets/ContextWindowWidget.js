/**
 * @fileoverview Standalone decoupled Context Window Widget (`ContextWindowWidget.js`).
 * Supports both interactive multi-agent inspector mode (`LiveOverviewView`)
 * and pointer-events-none in-place pre-allocated mode (`WindowOverlayShell` hover popup).
 */

import { defineComponent } from '../../core/component.js';
import { usesLiquidGlass, isModernUiActiveForElement } from '../../core/appearance.js';
import {
  h,
  patchAttr,
  patchClasses,
  patchKeyedList,
  patchText,
} from '../../core/domPatch.js';
import { formatTokens, resolveModelDisplayInfo } from '../../core/formatters.js';
import { createSvgIcon } from '../../icons/SvgIcon.js';
import { getEffectiveLocale, isEnglishLocale, t } from '../../i18n/index.js';
import {
  formatAgentBadgeText,
  formatAgentLabel,
  getAgentBadgeClass,
  resolveScopedConversation,
} from '../../store/telemetryStore.js';
import { uiStore } from '../../store/uiStore.js';
import { ContextSegmentMeter } from '../ui/ContextSegmentMeter.js';

function createPill() {
  const labelSpan = h('span', { className: 'ctx-pill-label' });
  const chevronEl = createSvgIcon('chevron-down', { size: 11, className: 'ctx-toggle-chevron' });
  const btn = h('button', { type: 'button', className: 'ctx-agent-pill' }, [labelSpan, chevronEl]);
  return { el: btn, refs: { btn, labelSpan, chevronEl } };
}

// Measure intrinsic button widths in one layout pass, including the selected font weight.
// A hidden sibling keeps the real buttons (and keyboard focus) intact.
function measurePills(group, items, moreLabel) {
  const probe = group.cloneNode(false);
  probe.style.cssText = 'position:absolute;visibility:hidden;width:max-content;flex-wrap:nowrap';
  const sample = (label, active, toggle) => {
    const { el, refs } = createPill();
    patchText(refs.labelSpan, label);
    patchAttr(refs.chevronEl, 'hidden', !toggle);
    patchClasses(el, { 'is-active': active, 'is-more-toggle': toggle });
    probe.append(el);
    return el;
  };
  const pills = items.map(item => sample(item.label, item.isActive, false));
  const toggles = [];
  for (let n = 1; n < items.length; n *= 10) toggles.push(sample(moreLabel(n), false, true));
  group.after(probe);
  const gap = parseFloat(getComputedStyle(probe).columnGap) || 0;
  const width = el => parseFloat(getComputedStyle(el).width) + gap;
  const sizes = { gap, pills: pills.map(width), toggles: toggles.map(width) };
  probe.remove();
  return sizes;
}

function fitPills(items, { pills, toggles, gap }, available) {
  let used = pills.reduce((sum, width) => sum + width, -gap);
  const fullWidth = used;
  const keep = items.slice();
  // Keep Auto, the main agent and the selected agent, in their original order.
  for (let i = items.length - 1; i >= 2; i--) {
    const hidden = items.length - keep.length;
    const reserve = hidden ? toggles[String(hidden).length - 1] : 0;
    if (used + reserve <= available) break;
    if (items[i].isActive) continue;
    used -= pills[i];
    keep.splice(i, 1);
  }
  // A labelled disclosure in the classic theme may be wider than the only
  // item it would hide. Let the original labels wrap in that case.
  if (items.length - keep.length === 1 && used + toggles[0] >= fullWidth) return items;
  return keep;
}

/**
 * 10 通道上下文窗口构成定义（通过动态 getter 自动跟随当前激活语言）。
 */
export const CTX_CHANNEL_DEFS = [
  {
    key: 'assistant',
    labelKey: 'ctx.ch.assistant',
    titleKey: 'ctx.ch.assistantTitle',
    get label() {
      return t(this.labelKey);
    },
    get title() {
      return t(this.titleKey);
    },
    segClass: 'seg-assistant',
    getValue: (c) => Number(c.assistantTokens || 0),
  },
  {
    key: 'toolResults',
    labelKey: 'ctx.ch.toolResults',
    titleKey: 'ctx.ch.toolResultsTitle',
    get label() {
      return t(this.labelKey);
    },
    get title() {
      return t(this.titleKey);
    },
    segClass: 'seg-tool-results',
    getValue: (c) => Number(c.toolResultsTokens || 0),
  },
  {
    key: 'userInput',
    labelKey: 'ctx.ch.userInput',
    titleKey: 'ctx.ch.userInputTitle',
    get label() {
      return t(this.labelKey);
    },
    get title() {
      return t(this.titleKey);
    },
    segClass: 'seg-user-input',
    getValue: (c) => Number(c.userInputTokens ?? c.messagesTokens ?? 0),
  },
  {
    key: 'subagent',
    labelKey: 'ctx.ch.subagent',
    titleKey: 'ctx.ch.subagentTitle',
    get label() {
      return t(this.labelKey);
    },
    get title() {
      return t(this.titleKey);
    },
    segClass: 'seg-subagent-msg',
    getValue: (c) => Number(c.subagentTokens || 0),
  },
  {
    key: 'checkpoint',
    labelKey: 'ctx.ch.checkpoint',
    titleKey: 'ctx.ch.checkpointTitle',
    get label() {
      return t(this.labelKey);
    },
    get title() {
      return t(this.titleKey);
    },
    segClass: 'seg-checkpoint',
    getValue: (c) => Number(c.checkpointTokens || 0),
  },
  {
    key: 'systemPrompt',
    labelKey: 'ctx.ch.systemPrompt',
    titleKey: 'ctx.ch.systemPromptTitle',
    get label() {
      return t(this.labelKey);
    },
    get title() {
      return t(this.titleKey);
    },
    segClass: 'seg-system-prompt',
    getValue: (c) => Number(c.systemPromptTokens || 0),
  },
  {
    key: 'systemTools',
    labelKey: 'ctx.ch.systemTools',
    titleKey: 'ctx.ch.systemToolsTitle',
    get label() {
      return t(this.labelKey);
    },
    get title() {
      return t(this.titleKey);
    },
    segClass: 'seg-system-tools',
    getValue: (c) => Number(c.systemToolsTokens || 0),
  },
  {
    key: 'mcpTools',
    labelKey: 'ctx.ch.mcpTools',
    titleKey: 'ctx.ch.mcpToolsTitle',
    get label() {
      return t(this.labelKey);
    },
    get title() {
      return t(this.titleKey);
    },
    segClass: 'seg-mcp-tools',
    getValue: (c) => Number(c.mcpToolsTokens || 0),
  },
  {
    key: 'skills',
    labelKey: 'ctx.ch.skills',
    titleKey: 'ctx.ch.skillsTitle',
    get label() {
      return t(this.labelKey);
    },
    get title() {
      return t(this.titleKey);
    },
    segClass: 'seg-skills',
    getValue: (c) => Number(c.skillsTokens || 0),
  },
  {
    key: 'userRules',
    labelKey: 'ctx.ch.userRules',
    titleKey: 'ctx.ch.userRulesTitle',
    get label() {
      return t(this.labelKey);
    },
    get title() {
      return t(this.titleKey);
    },
    segClass: 'seg-user-rules',
    getValue: (c) => Number(c.userRulesTokens || 0),
  },
];

export const ContextWindowWidget = defineComponent({
  name: 'ContextWindowWidget',
  setup({ props, onCleanup }) {
    const interactiveInspector = props.interactiveInspector !== false;
    const getCtxAgentId =
      typeof props.getCtxAgentId === 'function'
        ? props.getCtxAgentId
        : () => uiStore.getState().ctxInspectorAgentId;
    const setCtxAgentId =
      typeof props.setCtxAgentId === 'function'
        ? props.setCtxAgentId
        : (nextId) => uiStore.setState({ ctxInspectorAgentId: nextId });
    const isVisibleFn =
      typeof props.isVisibleFn === 'function' ? props.isVisibleFn : () => true;

    const titleTextEl = h('span', { text: t('module.context') });
    const ctxAgentBadge = h('span', {
      className: 'agent-badge badge-main',
      hidden: true,
      text: t('fmt.mainAgent'),
    });
    const ctxPctEl = h('strong', { className: 'ctx-summary-pct text-mono', text: '0%' });
    const ctxRatioEl = h('span', { className: 'ctx-summary-ratio text-mono', text: '(0 / 256.0k)' });
    const ctxSummaryText = h('span', { className: 'ctx-summary-meta text-mono' }, [
      ctxPctEl,
      ctxRatioEl,
    ]);
    const ctxLegendToggleBtn = interactiveInspector
      ? h(
          'button',
          {
            type: 'button',
            className: 'ctx-legend-toggle',
            'aria-expanded': 'false',
            'aria-label': t('ctx.toggleLegendExpand'),
            title: t('ctx.toggleLegendExpand'),
          },
          [createSvgIcon('chevron-down', { size: 12 })]
        )
      : null;
    const ctxHoverSwatch = h('span', { className: 'swatch seg-assistant' });
    const ctxHoverLabel = h('span', { text: '' });
    const ctxHoverReadout = interactiveInspector
      ? h('span', { className: 'ctx-hover-readout text-mono', 'aria-hidden': 'true' }, [
          ctxHoverSwatch,
          ctxHoverLabel,
        ])
      : null;

    function syncHoverReadout(meta) {
      if (!ctxHoverReadout) return;
      if (!meta) {
        patchClasses(ctxHoverReadout, { 'is-visible': false });
        for (const entry of ctxChannels) {
          patchClasses(entry.itemEl, { 'is-seg-hovered': false });
        }
        return;
      }
      patchAttr(ctxHoverSwatch, 'class', `swatch ${meta.cls}`);
      patchText(ctxHoverLabel, `${meta.label} ${meta.valText} (${meta.pctText})`);
      patchClasses(ctxHoverReadout, { 'is-visible': true });
      for (const entry of ctxChannels) {
        patchClasses(entry.itemEl, { 'is-seg-hovered': entry.ch.key === meta.key });
      }
    }

    const ctxSegmentBar = ContextSegmentMeter({
      context: {},
      onHoverSegment: interactiveInspector ? syncHoverReadout : null,
    });

    const ctxPillGroup = h('div', { className: 'ctx-pill-group' });
    const ctxInspectorBar = h(
      'div',
      { className: 'ctx-inspector-bar', hidden: true },
      [ctxPillGroup]
    );

    const ctxChannels = CTX_CHANNEL_DEFS.map((ch, idx) => {
      const swatchEl = h('span', { className: `swatch ${ch.segClass}` });
      const labelEl = h('span', { text: ch.label });
      const valEl = h('strong', { className: 'text-mono', text: '0' });
      const itemEl = h(
        'div',
        {
          className: 'legend-item',
          ...(interactiveInspector
            ? {
                title: ch.title,
                onMouseenter: () => ctxSegmentBar.refs.setHoveredKey?.(ch.key),
                onMouseleave: () => ctxSegmentBar.refs.setHoveredKey?.(''),
              }
            : {}),
        },
        [h('span', { className: 'legend-left' }, [swatchEl, labelEl]), valEl]
      );
      return { ch, defaultOrder: idx, swatchEl, labelEl, valEl, itemEl };
    });

    const ctxLegendGrid = h(
      'div',
      { className: 'ctx-legend-grid', hidden: true },
      ctxChannels.map((entry) => entry.itemEl)
    );
    let lastLegendOrderSig = ctxChannels.map((entry) => entry.ch.key).join(',');
    let lastLocale = getEffectiveLocale();

    const children = [
      h('div', { className: 'panel-header' }, [
        h('span', { className: 'panel-title' }, [
          createSvgIcon('layers', { size: 13 }),
          titleTextEl,
          ctxAgentBadge,
          ...(ctxHoverReadout ? [ctxHoverReadout] : []),
        ]),
        h('span', { className: 'panel-meta' }, [
          ctxSummaryText,
          ...(ctxLegendToggleBtn ? [ctxLegendToggleBtn] : []),
        ]),
      ]),
    ];
    if (interactiveInspector) {
      children.push(ctxInspectorBar);
    }
    children.push(ctxSegmentBar.el, ctxLegendGrid);

    const ctxPanel = h('section', { className: 'panel context-panel' }, children);

    let latestData = null;
    let ctxPillsExpanded = false;
    let ctxLegendExpanded = false;
    let isCollapsingCtxPills = false;
    let ctxCollapseTimer = null;
    let lastCascadeId = '';
    let cachedBarWidth = 0;
    let pillSizes = null;

    function syncLegendVisibility() {
      patchAttr(ctxLegendGrid, 'hidden', !ctxLegendExpanded);
      if (ctxLegendToggleBtn) {
        const tip = t(ctxLegendExpanded ? 'ctx.toggleLegendCollapse' : 'ctx.toggleLegendExpand');
        patchClasses(ctxLegendToggleBtn, { 'is-expanded': ctxLegendExpanded });
        patchAttr(ctxLegendToggleBtn, 'aria-expanded', ctxLegendExpanded ? 'true' : 'false');
        patchAttr(ctxLegendToggleBtn, 'aria-label', tip);
        patchAttr(ctxLegendToggleBtn, 'title', tip);
      }
    }

    if (ctxLegendToggleBtn) {
      ctxLegendToggleBtn.onclick = () => {
        ctxLegendExpanded = !ctxLegendExpanded;
        syncLegendVisibility();
      };
    }

    function clearCtxExpandAnim() {
      if (ctxCollapseTimer) {
        clearTimeout(ctxCollapseTimer);
        ctxCollapseTimer = null;
      }
      isCollapsingCtxPills = false;
      ctxInspectorBar.ontransitionend = null;
      ctxInspectorBar.style.height = '';
      ctxInspectorBar.style.overflow = '';
      ctxInspectorBar.style.transition = '';
      for (const child of ctxPillGroup.children) {
        child.onanimationend = null;
        patchClasses(child, {
          'is-pill-entering': false,
          'is-pill-collapsing': false,
        });
      }
    }

    function update({ data } = {}) {
      latestData = data || null;
      const curLocale = getEffectiveLocale();
      patchText(titleTextEl, t('module.context'));

      const glass = interactiveInspector && usesLiquidGlass(data?.settings);
      if (interactiveInspector) {
        const currentCascadeId = data?.activeConversation?.cascadeId || '';
        if (currentCascadeId !== lastCascadeId) {
          if (lastCascadeId) {
            clearCtxExpandAnim();
            ctxPillsExpanded = false;
            ctxLegendExpanded = false;
            syncLegendVisibility();
            ctxSegmentBar.refs.setHoveredKey('');
            syncHoverReadout(null);
          }
          lastCascadeId = currentCascadeId;
        }
      }

      const {
        hasSubagents,
        effectiveCtxScope,
        agents,
        aggregated,
        scopedConv,
        ctxAgent,
      } = resolveScopedConversation(data, 'all', getCtxAgentId());

      const active = scopedConv || data?.activeConversation || {};
      const ctx = ctxAgent?.context || active.context || {};

      patchAttr(ctxAgentBadge, 'hidden', !(hasSubagents && ctxAgent));
      if (hasSubagents && ctxAgent) {
        const badgeCls = getAgentBadgeClass(ctxAgent.index || 0, Boolean(ctxAgent.isMain));
        patchAttr(ctxAgentBadge, 'class', `agent-badge ${badgeCls}`);
        const badgeFullText = formatAgentLabel(ctxAgent);
        patchText(ctxAgentBadge, badgeFullText);
        if (interactiveInspector) {
          patchAttr(ctxAgentBadge, 'title', badgeFullText);
        }
      }

      if (interactiveInspector) {
        patchAttr(ctxInspectorBar, 'hidden', !hasSubagents);
        if (!data) patchKeyedList(ctxPillGroup, []);
        if (!hasSubagents && isCollapsingCtxPills) {
          clearCtxExpandAnim();
        }
        if (hasSubagents && ctxAgent && !isCollapsingCtxPills) {
          const activeBadgeText = formatAgentBadgeText({
            agentKind:
              aggregated?.activeAgentKind ||
              (!aggregated?.activeAgentId || aggregated.activeAgentId === 'main'
                ? 'main'
                : 'subagent'),
            agentOrdinal: Number(aggregated?.activeAgentOrdinal || 0),
            isMain: !aggregated?.activeAgentId || aggregated.activeAgentId === 'main',
            badgeText: aggregated?.activeAgentBadge,
          });

          const follow = {
            key: 'auto',
            label: glass ? t('ctx.followShort') : t('ctx.followActive', { badge: activeBadgeText }),
            title: glass
              ? `${t('ctx.followActive', { badge: activeBadgeText })} · ${t('ctx.followActiveTitle')}`
              : t('ctx.followActiveTitle'),
            isActive: effectiveCtxScope === 'auto',
            mode: 'ctx-only',
          };

          const allAgentPills = agents.map((ag) => {
            const agPct = ag.context?.usedPct ?? 0;
            const agModelDisplay = resolveModelDisplayInfo(ag, data.settings, {
              fallback: t('fmt.unknownModel'),
            }).text;
            const badgeLabel = formatAgentBadgeText(ag);
            return {
              key: ag.agentId,
              label: `${badgeLabel} ${agPct}%`,
              title: `${formatAgentLabel(ag)} (${agModelDisplay} · ${t('header.convMetaSteps', { count: ag.stepCount || 0 })})`,
              isActive: effectiveCtxScope === ag.agentId,
              mode: 'ctx-only',
            };
          });

          const moreLabel = count => glass ? `+${count}` : t('ctx.expandMore', { count });
          const all = [follow, ...allAgentPills];
          const width = ctxInspectorBar.clientWidth;
          cachedBarWidth = width;
          let visible = all;
          if (!width || !ctxPillGroup.cloneNode) {
            // Until layout is available, keep the selection and a usable disclosure.
            visible = all.filter((item, index) => index < 3 || item.isActive);
          } else {
            const signature = [glass, isModernUiActiveForElement(ctxPanel), curLocale, data.settings?.fontScale,
              ...all.map(item => `${item.isActive}:${item.label}`)].join('|');
            if (pillSizes?.signature !== signature) {
              pillSizes = { signature, ...measurePills(ctxPillGroup, all, moreLabel) };
            }
            visible = fitPills(all, pillSizes, width - 0.5);
          }
          const hiddenCount = all.length - visible.length;
          const expanded = hiddenCount > 0 && ctxPillsExpanded;
          patchClasses(ctxPillGroup, { 'is-expanded': expanded });
          const rows = expanded ? all : visible;
          if (hiddenCount) {
            rows.push({
              key: '__toggle_more__',
              label: expanded ? t('ctx.collapse') : moreLabel(hiddenCount),
              title: expanded ? t('ctx.collapseTitle') : t('ctx.expandMoreTitle', { count: hiddenCount }),
              isActive: false,
              isMoreToggle: true,
              isExpanded: expanded,
              mode: 'toggle-expand',
            });
          }

          patchKeyedList(ctxPillGroup, rows, {
            keyFn: (item) => item.key,
            sigFn: (item) =>
              `${item.key}:${item.label}:${item.isActive}:${item.isMoreToggle}:${Boolean(item.isExpanded)}:${item.mode}:${item.title}`,
            createRow: createPill,
            updateRow: (refs, item) => {
              patchText(refs.labelSpan, item.label);
              patchAttr(refs.chevronEl, 'hidden', !item.isMoreToggle);
              patchAttr(refs.btn, 'title', item.title);
              patchAttr(refs.btn, 'aria-label', item.isMoreToggle ? item.title : null);
              patchAttr(refs.btn, 'aria-expanded', item.isMoreToggle ? String(item.isExpanded) : null);
              patchAttr(refs.btn, 'aria-pressed', item.isMoreToggle ? null : String(item.isActive));
              patchAttr(refs.btn, 'data-pill-key', item.key);
              patchClasses(refs.btn, {
                'is-active': item.isActive,
                'is-more-toggle': Boolean(item.isMoreToggle),
                'is-expanded': Boolean(item.isExpanded),
                'is-pill-collapsing': false,
              });
              refs.btn.onclick = () => {
                if (item.mode === 'toggle-expand') {
                  const modern = isModernUiActiveForElement(ctxPanel);
                  const startH = Number(ctxInspectorBar.offsetHeight || 0);
                  clearCtxExpandAnim();
                  if (!modern || !(startH > 0)) {
                    ctxPillsExpanded = !ctxPillsExpanded;
                    if (latestData) update({ data: latestData });
                    return;
                  }

                  if (!ctxPillsExpanded) {
                    const prevKeys = new Set(
                      Array.from(ctxPillGroup.children, (el) => el.getAttribute?.('data-pill-key') || '')
                    );
                    ctxPillsExpanded = true;
                    if (latestData) update({ data: latestData });
                    const endH = Number(ctxPillGroup.offsetHeight || 0);
                    for (const child of ctxPillGroup.children) {
                      const k = child.getAttribute?.('data-pill-key') || '';
                      if (k && k !== '__toggle_more__' && !prevKeys.has(k)) {
                        patchClasses(child, { 'is-pill-entering': true });
                        child.onanimationend = () => {
                          child.onanimationend = null;
                          patchClasses(child, { 'is-pill-entering': false });
                        };
                      }
                    }
                    if (endH > startH + 1) {
                      ctxInspectorBar.style.height = `${startH}px`;
                      ctxInspectorBar.style.overflow = 'hidden';
                      void ctxInspectorBar.offsetHeight;
                      ctxInspectorBar.style.transition =
                        'height 220ms cubic-bezier(0.16, 1, 0.3, 1)';
                      ctxInspectorBar.style.height = `${endH}px`;
                      const finishExpand = () => clearCtxExpandAnim();
                      ctxInspectorBar.ontransitionend = (ev) => {
                        if (
                          ev?.target === ctxInspectorBar &&
                          (!ev.propertyName || ev.propertyName === 'height')
                        ) {
                          finishExpand();
                        }
                      };
                      ctxCollapseTimer = setTimeout(finishExpand, 260);
                    }
                  } else {
                    const firstPill = ctxPillGroup.children[0] || null;
                    const firstTop = Number(firstPill?.offsetTop || 0);
                    let firstRowH = Number(firstPill?.offsetHeight || 20);
                    for (const child of ctxPillGroup.children) {
                      const top = Number(child.offsetTop || 0);
                      if (top <= firstTop + 4) {
                        const bottom = top - firstTop + Number(child.offsetHeight || 0);
                        if (bottom > firstRowH) firstRowH = bottom;
                      }
                    }
                    const targetH = Math.max(18, firstRowH);
                    ctxPillsExpanded = false;
                    isCollapsingCtxPills = true;
                    patchClasses(refs.btn, { 'is-expanded': false });
                    for (const child of ctxPillGroup.children) {
                      if (Number(child.offsetTop || 0) > firstTop + 4) {
                        patchClasses(child, { 'is-pill-collapsing': true });
                      }
                    }
                    ctxInspectorBar.style.height = `${startH}px`;
                    ctxInspectorBar.style.overflow = 'hidden';
                    void ctxInspectorBar.offsetHeight;
                    ctxInspectorBar.style.transition =
                      'height 200ms cubic-bezier(0.16, 1, 0.3, 1)';
                    ctxInspectorBar.style.height = `${targetH}px`;
                    const finishCollapse = () => {
                      clearCtxExpandAnim();
                      if (latestData) update({ data: latestData });
                    };
                    ctxInspectorBar.ontransitionend = (ev) => {
                      if (
                        ev?.target === ctxInspectorBar &&
                        (!ev.propertyName || ev.propertyName === 'height')
                      ) {
                        finishCollapse();
                      }
                    };
                    ctxCollapseTimer = setTimeout(finishCollapse, 240);
                  }
                } else {
                  setCtxAgentId(item.key);
                }
              };
            },
          });
        }
      }

      const limitTokens = Number(ctx.compactionLimitTokens || ctx.limitTokens || 256000);
      const totalTokens = Number(ctx.totalTokens || 0);
      const usedPct =
        limitTokens > 0 ? Math.min(100, +((totalTokens / limitTokens) * 100).toFixed(1)) : 0;
      const ctxToneCls =
        usedPct >= 88 ? 'tone-danger' : usedPct >= 70 ? 'tone-warn' : '';
      patchAttr(
        ctxPctEl,
        'class',
        ctxToneCls ? `ctx-summary-pct text-mono ${ctxToneCls}` : 'ctx-summary-pct text-mono'
      );
      patchText(ctxPctEl, data ? `${usedPct}%` : '—');
      const ratio = `${formatTokens(totalTokens)} / ${formatTokens(limitTokens)}`;
      patchText(ctxRatioEl, !data ? '' : glass ? ratio : `(${ratio})`);
      const isRunning = Boolean(aggregated?.isRunning || active.isRunning);
      ctxSegmentBar.setProps({
        context: { ...ctx, limitTokens, usedPct },
        isShimmer: isRunning,
        isDanger: usedPct >= 88,
        onHoverSegment: interactiveInspector ? syncHoverReadout : null,
      });

      if (interactiveInspector) {
        const localeChanged = curLocale !== lastLocale;
        lastLocale = curLocale;
        if (localeChanged) {
          syncLegendVisibility();
        }
        const scored = ctxChannels.map((entry) => {
          const val = entry.ch.getValue(ctx);
          if (localeChanged) {
            patchText(entry.labelEl, entry.ch.label);
            patchAttr(entry.itemEl, 'title', entry.ch.title);
          }
          patchAttr(entry.itemEl, 'hidden', val <= 0);
          patchText(entry.valEl, formatTokens(val));
          return { entry, val };
        });
        scored.sort((a, b) => b.val - a.val || a.entry.defaultOrder - b.entry.defaultOrder);
        const nextLegendOrderSig = scored.map((x) => x.entry.ch.key).join(',');
        if (nextLegendOrderSig !== lastLegendOrderSig) {
          lastLegendOrderSig = nextLegendOrderSig;
          for (const { entry } of scored) {
            ctxLegendGrid.appendChild(entry.itemEl);
          }
        }
      } else {
        lastLocale = curLocale;
        const scoredChannels = CTX_CHANNEL_DEFS.map((ch, defaultOrder) => ({
          ch,
          defaultOrder,
          val: ch.getValue(ctx),
        }));
        scoredChannels.sort((a, b) => b.val - a.val || a.defaultOrder - b.defaultOrder);
        for (let i = 0; i < ctxChannels.length; i += 1) {
          const slot = ctxChannels[i];
          const item = scoredChannels[i];
          if (!slot || !item) continue;
          patchAttr(slot.swatchEl, 'class', `swatch ${item.ch.segClass}`);
          patchText(slot.labelEl, item.ch.label);
          patchText(slot.valEl, formatTokens(item.val));
        }
      }
    }

    let ro = null;
    if (interactiveInspector && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (!isVisibleFn()) return;
        const nextW =
          ctxInspectorBar.clientWidth || (ctxPanel.clientWidth ? ctxPanel.clientWidth - 24 : 0);
        if (nextW > 0 && nextW !== cachedBarWidth) {
          cachedBarWidth = nextW;
          if (latestData?.activeConversation?.hasSubagents) {
            update({ data: latestData });
          }
        }
      });
      ro.observe(ctxPanel);
    }

    onCleanup(() => {
      clearCtxExpandAnim();
      if (ro) ro.disconnect();
      ctxSegmentBar.destroy();
    });

    return {
      el: ctxPanel,
      refs: { update, ctxSegmentBar },
    };
  },
});
