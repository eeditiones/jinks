/**
 * Left pane: server choice and a lazily loaded tree of collections and documents.
 */
import { LitElement, html, nothing } from './lit.js';
import { store } from './dts-store.js';
import { memberTitle, plainText, dcValue, dublinCore } from './dts-api.js';
import { icons } from './dts-icons.js';
import { treeKeydown } from './dts-tree-keys.js';

const isCollection = (m) => m?.['@type'] === 'Collection';

export class DtsCollectionTree extends LitElement {
    static properties = {
        _focused: { state: true },
        _info: { state: true }
    };

    constructor() {
        super();
        this._reset();
        this._focused = null;
        this._info = false;
        this._onChange = this._onChange.bind(this);
    }

    // light DOM, so the app theme (Pico, jinks variables) applies
    createRenderRoot() {
        return this;
    }

    connectedCallback() {
        super.connectedCallback();
        store.addEventListener('change', this._onChange);
        // the store may have connected before this element was upgraded
        if (store.status === 'ready' && this._root.children === null && !this._root.loading) this._load(this._root);
    }

    disconnectedCallback() {
        store.removeEventListener('change', this._onChange);
        super.disconnectedCallback();
    }

    _reset() {
        /** key -> { key, member, depth, parent, children, expanded, loading, error, next } */
        this._nodes = new Map();
        this._root = { key: '', children: null, loading: false, error: null, next: null, expanded: true, depth: -1 };
    }

    _onChange(ev) {
        const { keys } = ev.detail;
        if (keys.includes('server')) {
            this._reset();
            if (store.status === 'ready') this._load(this._root);
        }
        this.requestUpdate();
    }

    /** Load (the next page of) the members of a collection node. */
    async _load(node, more = false) {
        const url = more ? node.next : store.collectionUrl(node.member?.collection);
        if (!url) return;
        node.loading = true;
        node.error = null;
        this.requestUpdate();
        try {
            const data = await store.fetch(node.member ? `Collection: ${memberTitle(node.member)}` : 'Root collection', store.collectionUrl(url));
            const keys = (data.member || []).map((member) => {
                const key = `${node.key}/${member['@id']}`;
                this._nodes.set(key, {
                    key, member, depth: node.depth + 1, parent: node,
                    children: null, expanded: false, loading: false, error: null, next: null
                });
                return key;
            });
            node.children = more ? [...(node.children || []), ...keys] : keys;
            node.next = data.view?.next || null;
            node.total = data.totalChildren ?? data.totalItems;
            if (!node.member) node.title = plainText(data.title);
        } catch (e) {
            console.error('DTS: failed to load collection', e);
            node.error = e.message;
        } finally {
            node.loading = false;
            this.requestUpdate();
        }
    }

    _toggle(node, open = !node.expanded) {
        node.expanded = open;
        if (open && node.children === null && !node.loading) this._load(node);
        this.requestUpdate();
    }

    _trail(node) {
        const titles = [];
        for (let n = node.parent; n && n.member; n = n.parent) titles.unshift(memberTitle(n.member));
        if (this._root.title) titles.unshift(this._root.title);
        return titles;
    }

    _activate(node) {
        this._focused = node.key;
        if (isCollection(node.member)) this._toggle(node);
        else store.selectResource(node.member, this._trail(node));
    }

    /** Rows in display order, including status rows (loading, more, empty, error). */
    _rows() {
        const rows = [];
        const walk = (node) => {
            for (const key of node.children || []) {
                const child = this._nodes.get(key);
                rows.push({ type: 'node', node: child });
                if (isCollection(child.member) && child.expanded) {
                    if (child.children) walk(child);
                    this._status(rows, child);
                }
            }
        };
        if (this._root.children) walk(this._root);
        this._status(rows, this._root);
        return rows;
    }

    _status(rows, node) {
        const depth = node.depth + 1;
        if (node.loading) rows.push({ type: 'loading', depth });
        else if (node.error) rows.push({ type: 'error', depth, node });
        else if (node.next) rows.push({ type: 'more', depth, node });
        else if (node.children && node.children.length === 0) rows.push({ type: 'empty', depth });
    }

    _onKeydown(ev) {
        const nodes = this._rows().filter((r) => r.type === 'node').map((r) => r.node);
        if (!nodes.length) return;
        const index = treeKeydown(ev, nodes, nodes.findIndex((n) => n.key === this._focused), {
            expandable: (n) => isCollection(n.member),
            expanded: (n) => n.expanded,
            toggle: (n, open) => this._toggle(n, open),
            parent: (n) => (n.parent?.member ? n.parent : null),
            activate: (n) => this._activate(n)
        });
        if (index === null) return;
        this._focused = nodes[index].key;
        this.updateComplete.then(() => this.querySelector(`[data-key="${CSS.escape(this._focused)}"]`)?.focus());
    }

    _serverChanged(ev) {
        if (ev.target.value) store.connect(ev.target.value);
    }

    renderHeader() {
        const entry = store.entry;
        return html`
            <div class="dts-pane-head">
                <select aria-label="DTS server" @change=${this._serverChanged}>
                    <option value="" ?selected=${!store.server}>Select a DTS server…</option>
                    ${store.servers.map((s) => html`<option value=${s.entry} ?selected=${s.entry === store.server}>${s.title || s.entry}</option>`)}
                    ${store.server && !store.servers.some((s) => s.entry === store.server)
                        ? html`<option value=${store.server} selected>${store.server}</option>` : nothing}
                </select>
                <button class="dts-icon-btn" title="Server details" aria-label="Server details"
                    aria-expanded=${this._info} ?disabled=${!entry} @click=${() => { this._info = !this._info; }}>${icons.info}</button>
            </div>
            ${this._info && entry ? html`
                <dl class="dts-server-info">
                    <dt>DTS version</dt><dd>${entry.dtsVersion || '–'}</dd>
                    ${['collection', 'navigation', 'document'].map((k) => html`<dt>${k}</dt><dd><code>${entry[k] || '–'}</code></dd>`)}
                </dl>` : nothing}
        `;
    }

    renderRow(row) {
        const pad = `--d: ${row.depth ?? row.node.depth}`;
        switch (row.type) {
            case 'loading':
                return html`<div class="dts-row dts-row-status" style=${pad}><span></span><span aria-busy="true">Loading…</span></div>`;
            case 'empty':
                return html`<div class="dts-row dts-row-status" style=${pad}><span></span><span>Empty</span></div>`;
            case 'error':
                return html`<div class="dts-row dts-row-status dts-error" style=${pad}><span></span>
                    <span>${row.node.error} <button class="dts-link" @click=${() => this._load(row.node)}>Retry</button></span></div>`;
            case 'more':
                return html`<div class="dts-row dts-row-status" style=${pad}><span></span>
                    <button class="dts-link" @click=${() => this._load(row.node, true)}>Load more…</button></div>`;
        }
        const node = row.node;
        const m = node.member;
        const collection = isCollection(m);
        const selected = !collection && store.resource?.['@id'] === m['@id'];
        const description = plainText(m.description) || dcValue(dublinCore(m).description);
        return html`
            <div class="dts-row ${selected ? 'selected' : ''} ${collection ? 'dir' : ''}" style=${pad}
                role="treeitem" aria-level=${node.depth + 1} aria-selected=${selected}
                aria-expanded=${collection ? String(node.expanded) : nothing}
                tabindex=${node.key === (this._focused ?? this._root.children?.[0]) ? 0 : -1}
                data-key=${node.key} title=${description || m['@id']}
                @click=${() => this._activate(node)}>
                <span class="dts-chevron">${collection ? (node.expanded ? icons.chevronDown : icons.chevronRight) : ''}</span>
                <span class="dts-icon">${collection ? (node.expanded ? icons.folderOpen : icons.folder) : icons.document}</span>
                <span class="dts-name">${memberTitle(m)}</span>
            </div>`;
    }

    render() {
        let body;
        if (store.status === 'connecting') body = html`<p class="dts-hint" aria-busy="true">Connecting…</p>`;
        else if (store.status === 'error') body = html`<p class="dts-error">Could not connect: ${store.error}</p>`;
        else if (store.status !== 'ready') body = html`<p class="dts-hint">Choose a server to browse its collections.</p>`;
        else {
            body = html`
                ${this._root.title ? html`<div class="dts-caption">${this._root.title}</div>` : nothing}
                <div class="dts-tree" role="tree" aria-label="Collections" @keydown=${this._onKeydown}>
                    ${this._rows().map((r) => this.renderRow(r))}
                </div>`;
        }
        return html`${this.renderHeader()}${body}`;
    }
}

customElements.define('dts-collection-tree', DtsCollectionTree);
