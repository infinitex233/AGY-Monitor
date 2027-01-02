/**
 * @fileoverview View 1: Decoupled `LiveOverviewView.js` (实时监控视图).
 * Acts as a lightweight host container delegating all telemetry cards
 * (`metrics`, `context`, `live_tasks`) to `widgetRegistry.js` (`a` calls `b`),
 * allowing users to freely reorder or remove any module down to 1 item.
 */

import { defineComponent } from '../core/component.js';
import { h, patchStyleVar, readElementAxisScale } from '../core/domPatch.js';
import { i18nStore } from '../i18n/index.js';
import { createDynamicWidgetHost } from '../registries/widgetRegistry.js';
import {
  DEFAULT_CLIENT_OVERVIEW_MODULES,
  normalizeClientOverviewModules,
  telemetryStore,
} from '../store/telemetryStore.js';
import { getVisibleMonitorView, uiStore } from '../store/uiStore.js';
import { CustomScrollbar } from '../components/ui/CustomScrollbar.js';
import { StepsDetailView } from './StepsDetailView.js';

export { CTX_CHANNEL_DEFS } from '../components/widgets/ContextWindowWidget.js';

function resolveOverviewModules(raw) {
  const normalized = normalizeClientOverviewModules(raw);
  return normalized.length > 0 ? normalized : ['metrics', 'context', 'live_tasks'];
}

function* detailRows(header, { stepsTheadRow, stepsTbody }) {
  yield header;
  yield stepsTheadRow;
  for (const row of stepsTbody.rows) {
    if (!row.classList.contains('step-vsizer') && !row.classList.contains('step-vspacer')) yield row;
  }
}

// Align the fold to whitespace without changing row heights or hiding any rows.
// Measure against the unadjusted fold so observing our own padding is idempotent.
function firstPageInset(view, modules, header, steps, current) {
  if (!view.closest('[data-ui-theme="liquid-glass"]') || !header || !steps.stepsTableEl.offsetHeight || !steps.stepsTbody.rows) return 0;
  const rect = view.getBoundingClientRect();
  const scale = readElementAxisScale(view, 'y', null, rect);
  // Share the correction across card padding and gaps, including the gap
  // before details. With no running sessions, large text needs both gaps.
  let cards = 0;
  for (const card of modules.children) {
    if (card.classList.contains('panel') && card.offsetHeight) cards++;
  }
  const count = 2 * cards + Math.max(1, cards) + 1;
  const edge = rect.bottom + current * count * scale;
  const guard = 2 * scale;
  for (const row of detailRows(header, steps)) {
    const box = row.getBoundingClientRect();
    if (box.top >= edge + guard) break;
    if (box.bottom <= edge - guard) continue;

    // Only inspect text in the row at the fold. Cell boxes include generous padding.
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let top = Infinity;
    let bottom = -Infinity;
    while (walker.nextNode()) {
      if (!walker.currentNode.data.trim()) continue;
      range.selectNodeContents(walker.currentNode);
      for (const run of range.getClientRects()) {
        // The toolbar can wrap. Only move the line near the fold.
        if (!run.width || !run.height || run.top >= edge + guard || run.bottom <= edge - guard) continue;
        top = Math.min(top, run.top);
        bottom = Math.max(bottom, run.bottom);
      }
    }
    if (top === Infinity) continue;
    const down = edge + guard - top;
    const up = bottom - edge + guard;
    const inset = (up <= down ? -up : down) / (scale * count);
    // At the limit, give up some of the guard only if the text will still fit.
    if ((Math.abs(inset) - 2) * count > 1.5) return 0;
    return Math.max(-2, Math.min(2, inset));
  }
  return 0;
}

export const LiveOverviewView = defineComponent({
  name: 'LiveOverviewView',
  setup({ onCleanup }) {
    const overviewModulesEl = h('div', {
      className: 'overview-modules-host',
    });

    const widgetHost = createDynamicWidgetHost({
      containerEl: overviewModulesEl,
      mode: 'overview',
      isVisibleFn: () => getVisibleMonitorView() === 'overview',
      initialModuleKeys: resolveOverviewModules(DEFAULT_CLIENT_OVERVIEW_MODULES),
    });

    const overviewContentEl = h('div', { className: 'overview-merged-stack' }, [
      overviewModulesEl,
    ]);
    const viewScrollbar = CustomScrollbar({
      contentEl: overviewContentEl,
      className: 'view-pane',
    });
    const stepsView = StepsDetailView({
      embedded: true,
      scrollViewport: viewScrollbar.refs.contentEl,
      onLayoutChange: () => viewScrollbar.refresh(),
    });
    overviewContentEl.appendChild(stepsView.el);

    const stepsHeader = stepsView.el.querySelector('.steps-panel-header');
    let inset = 0;
    let fitFrame = 0;
    function scheduleFit() {
      if (typeof requestAnimationFrame !== 'function') return;
      if (fitFrame || overviewContentEl.scrollTop > 0 || getVisibleMonitorView() !== 'overview') return;
      fitFrame = requestAnimationFrame(() => {
        fitFrame = 0;
        if (overviewContentEl.scrollTop > 0 || getVisibleMonitorView() !== 'overview') return;
        if (overviewModulesEl.querySelector('.is-sub-animating') ||
            overviewModulesEl.querySelector('.ctx-inspector-bar')?.style.transition) {
          scheduleFit();
          return;
        }
        const next = firstPageInset(overviewContentEl, overviewModulesEl, stepsHeader, stepsView.refs, inset);
        // Ignore subpixel rounding when ResizeObserver reports the adjusted cards.
        if (next === inset || (next && Math.abs(next - inset) < 0.05)) return;
        inset = next;
        patchStyleVar(overviewContentEl, '--overview-inset-adjust', inset ? `${inset}px` : null);
      });
    }
    overviewContentEl.addEventListener('scroll', scheduleFit, { passive: true });
    const fitObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleFit) : null;
    fitObserver?.observe(overviewContentEl);
    fitObserver?.observe(stepsView.refs.stepsTableEl);
    fitObserver?.observe(stepsView.refs.stepsTheadRow);
    if (stepsHeader) fitObserver?.observe(stepsHeader);

    const modulesResizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver((entries) => {
          if (getVisibleMonitorView() !== 'overview') return;
          if (
            Array.isArray(entries) &&
            entries.length > 0 &&
            entries.every(
              (entry) =>
                entry?.contentRect &&
                entry.contentRect.width === 0 &&
                entry.contentRect.height === 0
            )
          ) {
            return;
          }
          stepsView.refs.refreshStepTableViewport();
          viewScrollbar.refresh();
          scheduleFit();
        })
      : null;
    modulesResizeObserver?.observe(overviewModulesEl, { box: 'border-box' });

    let latestData = null;
    let isDirty = false;

    function renderData(data) {
      const moduleKeys = data ? resolveOverviewModules(data.settings?.overviewModules) : widgetHost.getActiveKeys();
      widgetHost.update({ moduleKeys, data });
      viewScrollbar.refresh();
    }

    const unsubTelemetry = telemetryStore.subscribe(
      (st) => ({ telemetry: st.telemetry }),
      ({ telemetry: data }) => {
        if (data?.activeConversation?.cascadeId !== latestData?.activeConversation?.cascadeId) scheduleFit();
        latestData = data;
        if (data && getVisibleMonitorView() !== 'overview') {
          const stillRunning =
            (Array.isArray(data?.runningConversations) && data.runningConversations.length > 0) ||
            Boolean(
              data?.activeConversation?.isRunning ||
                data?.activeConversation?.aggregated?.isRunning
            );
          if (!stillRunning) {
            widgetHost.pauseTickers();
          }
          isDirty = true;
          return;
        }
        isDirty = false;
        renderData(data);
      }
    );

    let prevCtxTarget = uiStore.getState().ctxInspectorAgentId;

    const unsubView = uiStore.subscribe(
      (st) => ({
        activeView: getVisibleMonitorView(st),
        ctxInspectorAgentId: st.ctxInspectorAgentId,
      }),
      (slice) => {
        const scopeChanged = slice.ctxInspectorAgentId !== prevCtxTarget;
        prevCtxTarget = slice.ctxInspectorAgentId;

        if (slice.activeView !== 'overview') {
          widgetHost.pauseTickers();
          if (scopeChanged) isDirty = true;
          return;
        }
        if (isDirty || scopeChanged) {
          isDirty = false;
          renderData(latestData);
        } else if (latestData) {
          widgetHost.resumeTickers();
        }
        scheduleFit();
      }
    );

    const unsubI18n = i18nStore.subscribe(
      (st) => st.locale,
      () => {
        if (latestData && getVisibleMonitorView() !== 'overview') {
          isDirty = true;
        } else {
          renderData(latestData);
        }
      }
    );

    onCleanup(() => {
      unsubTelemetry();
      unsubView();
      unsubI18n();
      if (fitFrame) cancelAnimationFrame(fitFrame);
      fitObserver?.disconnect();
      overviewContentEl.removeEventListener('scroll', scheduleFit);
      modulesResizeObserver?.disconnect();
      widgetHost.destroy();
      stepsView.destroy();
      viewScrollbar.destroy();
    });

    return {
      el: viewScrollbar.el,
      refs: { viewScrollbar, widgetHost, stepsView },
    };
  },
});
