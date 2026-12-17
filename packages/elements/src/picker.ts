import { filterOptions, loadPickerOptions, parseFilters, pickerSelection, pickerSnapshot, type PickerOption, type Scalar } from '@dbx-widgets/core';
import { COMMON_ATTRIBUTES, DbxElement } from './base.js';
import { h } from './dom.js';

/**
 * `<dbx-picker heading="Customer" source="customers" value-column="customer_id" label-column="customer_name">`
 *
 * A searchable select over every distinct row of a source (up to 5,000 options). Choosing one sets
 * the `value` attribute and emits `dbx-change` with `{ value, label }`; the page then filters its
 * other widgets by that value. Setting `value` selects without emitting.
 */
export class DbxPicker extends DbxElement {
  static override styles = /* css */ `
    .picker { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
    input, select {
      font: inherit; color: inherit; background: var(--_surface); border: 1px solid var(--_border);
      border-radius: min(6px, var(--_radius)); padding: 6px 8px; min-width: 0;
    }
    input { flex: 1 1 180px; }
    select { flex: 2 1 260px; }
    input:focus-visible, select:focus-visible { outline: 2px solid var(--_accent); outline-offset: 1px; }
    .count { color: var(--_muted); font-size: 12px; }
  `;

  static get observedAttributes(): string[] {
    return [...COMMON_ATTRIBUTES, 'source', 'value-column', 'label-column', 'filters', 'placeholder', 'value'];
  }

  #options: PickerOption[] = [];
  #search: HTMLInputElement | undefined;
  #select: HTMLSelectElement | undefined;
  #count: HTMLSpanElement | undefined;

  /** All loaded options. */
  get options(): PickerOption[] {
    return [...this.#options];
  }

  /** The selected value as a string ("" when nothing is selected). */
  get value(): string {
    return this.getAttribute('value') ?? '';
  }

  set value(v: string) {
    if (v) this.setAttribute('value', v);
    else this.removeAttribute('value');
  }

  /** The selected option, once options are loaded (a value not among them is still reported: see pickerSelection). */
  get selected(): PickerOption | null {
    return pickerSelection(this.#options, this.value);
  }

  protected override reloadsOn(name: string): boolean {
    return name !== 'value' && name !== 'placeholder';
  }

  protected override onAttributeChange(name: string): void {
    if (name === 'value' || name === 'placeholder') this.#renderOptions();
  }

  protected async load(signal: AbortSignal): Promise<void> {
    const valueColumn = this.requireAttr('value-column');
    const client = this.getClientInstance();
    const { options, truncated } = await loadPickerOptions(
      (spec, o) => client.query(spec, o),
      { source: this.requireAttr('source'), valueColumn, labelColumn: this.attr('label-column'), filters: parseFilters(this.attr('filters')) },
      signal,
    );
    signal.throwIfAborted();
    this.#options = options;
    if (!options.length) {
      this.renderState('empty', 'No options');
      return;
    }
    const label = this.attr('heading') ?? 'Choose';
    this.#search = h('input', { type: 'search', placeholder: 'Search…', 'aria-label': `Search ${label.toLowerCase()}`, part: 'search' });
    this.#select = h('select', { 'aria-label': label, part: 'select' });
    this.#count = h('span', { class: 'count', 'aria-live': 'polite' });
    this.#search.addEventListener('input', () => this.#renderOptions());
    this.#select.addEventListener('change', () => this.#choose(this.#select!.value));
    const nodes: Node[] = [h('div', { class: 'picker', part: 'picker' }, this.#search, this.#select, this.#count)];
    if (truncated) nodes.push(h('div', { class: 'notice', role: 'note' }, `Showing the first ${options.length.toLocaleString('en-US')} options.`));
    this.show(...nodes);
    this.#renderOptions();
  }

  /** Entering loading/error/empty: drop the old controls so a later `value` change can't report a stale selection. */
  protected override renderState(kind: 'loading' | 'error' | 'empty', message: string): void {
    this.#select = undefined;
    this.#search = undefined;
    this.#count = undefined;
    if (kind !== 'loading') this.#options = [];
    super.renderState(kind, message);
  }

  #choose(value: string): void {
    this.value = value;
    const option = this.selected;
    this.dispatchEvent(new CustomEvent<{ value: Scalar; label: string | null }>('dbx-change', { detail: { value: option?.value ?? null, label: option?.label ?? null }, bubbles: true, composed: true }));
  }

  #renderOptions(): void {
    const select = this.#select;
    if (!select) return;
    const selected = this.selected;
    const matches = filterOptions(this.#options, this.#search?.value ?? '');
    // Keep the selected option listed even when the search hides it.
    const shown = selected && !matches.some((o) => String(o.value) === String(selected.value)) ? [selected, ...matches] : matches;
    select.replaceChildren(
      h('option', { value: '' }, this.attr('placeholder') ?? 'Choose…'),
      ...shown.map((o) => h('option', { value: String(o.value), selected: String(selected?.value) === String(o.value) }, o.label)),
    );
    select.value = selected ? String(selected.value) : '';
    if (this.#count) this.#count.textContent = this.#search?.value ? `${matches.length.toLocaleString('en-US')} of ${this.#options.length.toLocaleString('en-US')}` : `${this.#options.length.toLocaleString('en-US')} options`;
    this.setSnapshot(pickerSnapshot({ title: this.attr('heading'), selected }));
  }
}
