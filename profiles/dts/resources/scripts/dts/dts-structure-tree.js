/**
 * Right pane: metadata of the selected resource and its citation trees.
 */
import { LitElement, html, nothing } from './lit.js';
import { store, STRUCTURE_DEPTH } from './dts-store.js';
import { memberTitle, plainText, dcValue, dublinCore } from './dts-api.js';
import { icons } from './dts-icons.js';
import { treeKeydown } from './dts-tree-keys.js';

export function unitTitle(unit) {
    return plainText(unit?.dublinCore?.title) || plainText(unit?.title) || '';
}

export class DtsStructureTree extends LitElement {
    static properties = {
        _focused: { state: true }
    };

    constructor() {
        super();
        this._focused = null;
        /** per tree: identifiers of expanded units, and units known to have no children */
        this._expanded = new Map();
        this._leaves = new Map();
        this._loading = new Set();
        this._onChange = this._onChange.bind(this);
    }

    createRenderRoot() {
        return this;
    }

    connectedCallback() {
        super.connectedCallback();
        store.addEventListener('change', this._onChange);
    }

    disconnectedCallback() {
        store.removeEventListener('change', this._onChange);
        super.disconnectedCallback();
    }

    _onChange(ev) {
        const { keys } = ev.detail;
        if (keys.includes('resource') && !store.resource) {
            this._expanded.clear();
            this._leaves.clear();
            this._focused = null;
        }
        if (keys.includes('ref') || keys.includes('tree')) this._revealRef();
        this.requestUpdate();
    }

    _set(map) {
        const tree = store.tree ?? '';
        if (!map.has(tree)) map.set(tree, new Set());
        return map.get(tree);
    }

    /** Build parent -> children from the flat list of citable units. */
    _index(units) {
        const ids = new Set(units.map((u) => u.identifier));
        const byParent = new Map();
        const byId = new Map();
        for (const unit of units) {
            byId.set(unit.identifier, unit);
            const parent = unit.parent && ids.has(unit.parent) ? unit.parent : null;
            if (!byParent.has(parent)) byParent.set(parent, []);
            byParent.get(parent).push(unit);
        }
        return { byParent, byId };
    }

    /** Expand the ancestors of the selected ref so it is visible. */
    _revealRef() {
        const units = store.trees[store.tree]?.units;
        if (!store.ref || !units) return;
        const { byId } = this._index(units);
        const expanded = this._set(this._expanded);
        for (let u = byId.get(byId.get(store.ref)?.parent); u; u = byId.get(u.parent)) expanded.add(u.identifier);
        this.updateComplete.then(() =>
            this.querySelector(`[data-ref="${CSS.escape(store.ref)}"]`)?.scrollIntoView({ block: 'nearest' }));
    }

    _hasChildren(unit, byParent) {
        if (byParent.has(unit.identifier)) return true;
        if (this._set(this._leaves).has(unit.identifier)) return false;
        // below the depth fetched at once, children may exist but are not loaded yet
        return (unit.level || 1) >= STRUCTURE_DEPTH;
    }

    async _toggle(unit, open, byParent) {
        const expanded = this._set(this._expanded);
        if (!open) {
            expanded.delete(unit.identifier);
            this.requestUpdate();
            return;
        }
        expanded.add(unit.identifier);
        this.requestUpdate();
        if (byParent.has(unit.identifier)) return;
        this._loading.add(unit.identifier);
        try {
            const added = await store.loadChildren(unit.identifier);
            if (!added.length) {
                this._set(this._leaves).add(unit.identifier);
                expanded.delete(unit.identifier);
            }
        } catch (e) {
            console.error('DTS: failed to load children of', unit.identifier, e);
            this._set(this._leaves).add(unit.identifier);
        } finally {
            this._loading.delete(unit.identifier);
            this.requestUpdate();
        }
    }

    _select(unit) {
        this._focused = unit.identifier;
        store.selectRef(unit.identifier, unitTitle(unit) || unit.identifier);
    }

    _visible(byParent) {
        const rows = [];
        const expanded = this._set(this._expanded);
        const walk = (parent, depth) => {
            for (const unit of byParent.get(parent) || []) {
                rows.push({ unit, depth });
                if (expanded.has(unit.identifier)) {
                    if (byParent.has(unit.identifier)) walk(unit.identifier, depth + 1);
                    else if (this._loading.has(unit.identifier)) rows.push({ loading: true, depth: depth + 1 });
                }
            }
        };
        walk(null, 0);
        return rows;
    }

    _onKeydown(ev, rows, byParent, byId) {
        const units = rows.filter((r) => r.unit).map((r) => r.unit);
        const index = treeKeydown(ev, units, units.findIndex((u) => u.identifier === this._focused), {
            expandable: (u) => this._hasChildren(u, byParent),
            expanded: (u) => this._set(this._expanded).has(u.identifier),
            toggle: (u, open) => this._toggle(u, open, byParent),
            parent: (u) => byId.get(u.parent) || null,
            activate: (u) => this._select(u)
        });
        if (index === null) return;
        this._focused = units[index].identifier;
        this.updateComplete.then(() => this.querySelector(`[data-ref="${CSS.escape(this._focused)}"]`)?.focus());
    }

    renderMetadata(resource) {
        const entries = Object.entries(dublinCore(resource))
            .map(([key, value]) => [key, dcValue(value)])
            .filter(([key, value]) => value && key !== 'title');
        return html`
            <h4 class="dts-resource-title">${memberTitle(resource)}</h4>
            ${entries.length ? html`
                <details class="dts-metadata">
                    <summary>Metadata</summary>
                    <dl>${entries.map(([k, v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>
                </details>` : nothing}`;
    }

    renderTreeSwitcher() {
        const ids = store.availableTrees();
        if (ids.length < 2) return nothing;
        return html`
            <div class="dts-segmented" role="tablist" aria-label="Citation trees">
                ${ids.map((id) => html`
                    <button role="tab" aria-selected=${id === store.tree} @click=${() => store.selectTree(id)}>${id}</button>`)}
            </div>`;
    }

    renderTree() {
        const state = store.trees[store.tree ?? ''];
        if (!state || state.loading) return html`<p class="dts-hint" aria-busy="true">Loading structure…</p>`;
        if (state.error) return html`<p class="dts-error">${state.error}</p>`;
        if (!state.units.length) return html`<p class="dts-hint">This resource has no citable parts.</p>`;
        const { byParent, byId } = this._index(state.units);
        const rows = this._visible(byParent);
        const expanded = this._set(this._expanded);
        const focus = this._focused ?? rows[0]?.unit?.identifier;
        return html`
            <div class="dts-tree" role="tree" aria-label="Document structure"
                @keydown=${(ev) => this._onKeydown(ev, rows, byParent, byId)}>
                ${rows.map(({ unit, depth, loading }) => {
                    if (loading) {
                        return html`<div class="dts-row dts-row-status" style="--d: ${depth}"><span></span><span aria-busy="true">Loading…</span></div>`;
                    }
                    const branch = this._hasChildren(unit, byParent);
                    const open = expanded.has(unit.identifier);
                    const selected = unit.identifier === store.ref;
                    const title = unitTitle(unit);
                    return html`
                        <div class="dts-row ${selected ? 'selected' : ''}" style="--d: ${depth}"
                            role="treeitem" aria-level=${depth + 1} aria-selected=${selected}
                            aria-expanded=${branch ? String(open) : nothing}
                            tabindex=${unit.identifier === focus ? 0 : -1}
                            data-ref=${unit.identifier} title=${unit.identifier}
                            @click=${() => { this._select(unit); if (branch && !open) this._toggle(unit, true, byParent); }}>
                            <span class="dts-chevron" @click=${branch ? (ev) => { ev.stopPropagation(); this._toggle(unit, !open, byParent); } : nothing}>
                                ${branch ? (open ? icons.chevronDown : icons.chevronRight) : ''}</span>
                            <span class="dts-name">${title || html`<span class="dts-muted">${unit.citeType || 'part'}</span> ${unit.identifier}`}</span>
                            ${unit.citeType && title ? html`<span class="dts-tag">${unit.citeType}</span>` : nothing}
                        </div>`;
                })}
            </div>`;
    }

    render() {
        const resource = store.resource;
        if (!resource) return html`<p class="dts-hint">Select a document to see its structure.</p>`;
        return html`
            ${this.renderMetadata(resource)}
            <div class="dts-caption">Structure</div>
            ${this.renderTreeSwitcher()}
            ${this.renderTree()}`;
    }
}

customElements.define('dts-structure-tree', DtsStructureTree);
