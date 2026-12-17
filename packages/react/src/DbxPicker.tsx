import { filterOptions, isAbortError, loadPickerOptions, pickerSelection, pickerSnapshot, type Filter, type PickerOption, type Scalar } from '@dbx-widgets/core';
import { useEffect, useMemo, useState } from 'react';
import { useDbxClient, useDbxSnapshot } from './context.js';
import { Frame, StateMessage, type CommonProps } from './frame.js';

export interface DbxPickerProps extends CommonProps {
  source: string;
  /** Column whose value is selected (e.g. "customer_id"). */
  valueColumn: string;
  /** Column shown to the user (e.g. "customer_name"). Defaults to valueColumn. */
  labelColumn?: string;
  filters?: Filter[];
  /** Selected value (controlled), compared as a string; null/undefined/"" = nothing selected. */
  value?: Scalar | undefined;
  /** Called when the user picks an option (null when they pick the placeholder). */
  onChange?: (value: Scalar, option: PickerOption | null) => void;
  placeholder?: string;
}

/**
 * A searchable select over every distinct row of a source (up to 5,000 options), e.g. to choose
 * one customer and filter the other components by it. Tells <DbxChat> which option is selected.
 */
export function DbxPicker({ source, valueColumn, labelColumn, filters, value, onChange, placeholder = 'Choose…', ...common }: DbxPickerProps) {
  const client = useDbxClient();
  const filtersKey = JSON.stringify(filters ?? []);
  const [state, setState] = useState<{ options?: PickerOption[]; truncated?: boolean; error?: Error; loading: boolean }>({ loading: true });
  const [search, setSearch] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    loadPickerOptions((spec, o) => client.query(spec, o), { source, valueColumn, labelColumn, filters: JSON.parse(filtersKey) as Filter[] }, controller.signal)
      .then(({ options, truncated }) => {
        if (!controller.signal.aborted) setState({ options, truncated, loading: false });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted || isAbortError(err)) return;
        setState({ error: err instanceof Error ? err : new Error(String(err)), loading: false });
      });
    return () => controller.abort();
  }, [client, source, valueColumn, labelColumn, filtersKey]);

  const options = state.options;
  const selectedKey = value === null || value === undefined ? '' : String(value);
  // A value not among the options is still the selection (see pickerSelection).
  const selected = useMemo(() => (options ? pickerSelection(options, selectedKey) : null), [options, selectedKey]);
  const matches = useMemo(() => (options ? filterOptions(options, search) : []), [options, search]);
  // Keep the selected option listed even when the search hides it.
  const shown = selected && !matches.some((o) => String(o.value) === selectedKey) ? [selected, ...matches] : matches;

  useDbxSnapshot(options && !state.loading ? pickerSnapshot({ title: common.heading, selected }) : null);

  let body;
  if (state.error) body = <StateMessage kind="error">{state.error.message}</StateMessage>;
  else if (!options) body = <StateMessage kind="loading">Loading…</StateMessage>;
  else if (!options.length) body = <StateMessage kind="empty">No options</StateMessage>;
  else {
    const label = common.heading ?? 'Choose';
    const n = (x: number) => x.toLocaleString('en-US');
    body = (
      <>
        <div className="dbx-picker">
          <input type="search" placeholder="Search…" aria-label={`Search ${label.toLowerCase()}`} value={search} onChange={(e) => setSearch(e.target.value)} />
          <select
            aria-label={label}
            value={selected ? String(selected.value) : ''}
            onChange={(e) => {
              const next = shown.find((o) => String(o.value) === e.target.value) ?? null;
              onChange?.(next?.value ?? null, next);
            }}
          >
            <option value="">{placeholder}</option>
            {shown.map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {o.label}
              </option>
            ))}
          </select>
          <span className="dbx-picker-count" aria-live="polite">
            {search ? `${n(matches.length)} of ${n(options.length)}` : `${n(options.length)} options`}
          </span>
        </div>
        {state.truncated ? (
          <div className="dbx-notice" role="note">
            Showing the first {n(options.length)} options.
          </div>
        ) : null}
      </>
    );
  }
  return (
    <Frame {...common} busy={state.loading}>
      {body}
    </Frame>
  );
}
