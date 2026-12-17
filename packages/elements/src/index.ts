import { createClient, getClient, type DbxClient, type DbxClientOptions } from '@dbx-widgets/core';
import { define } from './base.js';
import { DbxChart } from './chart.js';
import { DbxChat } from './chat.js';
import { DbxInvoiceDetail } from './invoice-detail.js';
import { DbxInvoiceList } from './invoice-list.js';
import { DbxKpi } from './kpi.js';
import { DbxPicker } from './picker.js';
import { DbxTable } from './table.js';

export { DbxElement } from './base.js';
export { DbxTable, DbxKpi, DbxChart, DbxInvoiceList, DbxInvoiceDetail, DbxChat, DbxPicker };
export { createClient, getClient };
export type { DbxClient, DbxClientOptions };

export interface WidgetsConfig {
  /** Default proxy API base URL for every widget without an `endpoint` attribute. */
  endpoint?: string;
}

type Global = { DbxWidgets?: { config?: WidgetsConfig } };

/**
 * Global config. A page may set `window.DbxWidgets = { config: { endpoint } }` before loading the script,
 * or put `data-endpoint="…"` on the <script> tag; both are picked up here.
 */
export const config: WidgetsConfig = (globalThis as Global).DbxWidgets?.config ?? {};
if (typeof document !== 'undefined') {
  const script = document.currentScript as HTMLScriptElement | null;
  if (script?.dataset.endpoint && !config.endpoint) config.endpoint = script.dataset.endpoint;
}
// Make the config visible to core's endpoint resolution even before the IIFE global is assigned.
(globalThis as Global).DbxWidgets = { ...((globalThis as Global).DbxWidgets ?? {}), config };

/** Update global defaults at runtime, e.g. `DbxWidgets.configure({ endpoint: "https://…/api/dbx" })`. */
export function configure(next: WidgetsConfig): void {
  Object.assign(config, next);
}

export const ELEMENTS = {
  'dbx-table': DbxTable,
  'dbx-kpi': DbxKpi,
  'dbx-chart': DbxChart,
  'dbx-invoice-list': DbxInvoiceList,
  'dbx-invoice-detail': DbxInvoiceDetail,
  'dbx-chat': DbxChat,
  'dbx-picker': DbxPicker,
} as const;

for (const [name, ctor] of Object.entries(ELEMENTS)) define(name, ctor);

declare global {
  interface HTMLElementTagNameMap {
    'dbx-table': DbxTable;
    'dbx-kpi': DbxKpi;
    'dbx-chart': DbxChart;
    'dbx-invoice-list': DbxInvoiceList;
    'dbx-invoice-detail': DbxInvoiceDetail;
    'dbx-chat': DbxChat;
    'dbx-picker': DbxPicker;
  }
}
