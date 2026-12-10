/**
 * Center pane: shows the selected resource, or the selected part of it.
 * HTML from the document endpoint is shown in a sandboxed iframe; servers without HTML
 * output get the TEI source instead.
 */
import { LitElement, html, nothing } from './lit.js';
import { store } from './dts-store.js';
import { memberTitle, documentUrl, formats, htmlMediaType, resolveUrl } from './dts-api.js';
import { icons } from './dts-icons.js';
import { unitTitle } from './dts-structure-tree.js';

/** Above this size the source is shown without highlighting, to keep the page responsive. */
const HIGHLIGHT_LIMIT = 300000;

const escape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Light syntax highlighting of XML source, returned as safe HTML (all text is escaped first). */
export function highlightXml(source) {
    return escape(source).replace(
        /(&lt;!--[\s\S]*?--&gt;)|(&lt;\/?)([\w:.-]+)([^&]*?)(\/?&gt;)/g,
        (match, comment, open, name, attrs, close) => {
            if (comment) return `<span class="xml-comment">${comment}</span>`;
            const a = attrs.replace(/([\w:.-]+)=("[^"]*"|'[^']*')/g,
                '<span class="xml-attr">$1</span>=<span class="xml-value">$2</span>');
            return `<span class="xml-tag">${open}${name}</span>${a}<span class="xml-tag">${close}</span>`;
        });
}

export class DtsPreview extends LitElement {
    static properties = {
        _loading: { state: true },
        _source: { state: true },
        _error: { state: true },
        _copied: { state: true },
        _rawOpen: { state: true }
    };

    constructor() {
        super();
        this._loading = false;
        this._source = null;
        this._error = null;
        this._copied = false;
        this._rawOpen = false;
        this._src = null;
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
        if (keys.includes('resource') || keys.includes('ref') || keys.includes('tree') || keys.includes('server')) this._update();
        this.requestUpdate();
    }

    /** The citation tree a ref belongs to: refs from another tree must be resolved in that tree. */
    _params(mediaType) {
        return { ref: store.ref || undefined, tree: store.ref ? store.tree : undefined, mediaType };
    }

    _url(mediaType) {
        const url = documentUrl(store.resource, this._params(mediaType));
        return url ? resolveUrl(url, store.server) : null;
    }

    async _update() {
        const resource = store.resource;
        if (!resource?.document) {
            this._src = null;
            this._source = null;
            this._error = null;
            this._loading = false;
            return;
        }
        const mediaType = htmlMediaType(resource);
        if (mediaType) {
            const src = this._url(mediaType);
            if (src === this._src) return;
            this._src = src;
            this._source = null;
            this._error = null;
            this._loading = true;
            return;
        }
        // no HTML on offer: show the TEI source
        const url = this._url(formats(resource.mediaTypes).find((f) => f.label === 'TEI/XML').mediaType);
        if (url === this._src) return;
        this._src = url;
        this._source = null;
        this._error = null;
        this._loading = true;
        try {
            const response = await fetch(url, { headers: { Accept: 'application/tei+xml, application/xml' } });
            if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
            const text = await response.text();
            if (this._src === url) this._source = text;
        } catch (e) {
            if (this._src === url) this._error = e.message;
        } finally {
            if (this._src === url) this._loading = false;
        }
    }

    async _copy() {
        try {
            await navigator.clipboard.writeText(this._src);
            this._copied = true;
            setTimeout(() => { this._copied = false; }, 1200);
        } catch (e) {
            console.error('DTS: copy failed', e);
        }
    }

    _refTitle() {
        if (!store.ref) return null;
        if (store.refTitle) return store.refTitle;
        const unit = store.trees[store.tree]?.units.find((u) => u.identifier === store.ref);
        return unitTitle(unit) || store.ref;
    }

    renderToolbar(resource) {
        const refTitle = this._refTitle();
        return html`
            <div class="dts-preview-bar">
                <nav aria-label="breadcrumb" class="dts-crumbs">
                    <ul>
                        ${store.trail.map((t) => html`<li>${t}</li>`)}
                        <li>${refTitle
                            ? html`<a href="#" @click=${(ev) => { ev.preventDefault(); store.selectRef(null); }}>${memberTitle(resource)}</a>`
                            : memberTitle(resource)}</li>
                        ${refTitle ? html`<li>${refTitle}</li>` : nothing}
                    </ul>
                </nav>
                <span class="dts-spacer"></span>
                <details class="dropdown dts-formats">
                    <summary title="Open in another format">${icons.download} Formats</summary>
                    <ul dir="rtl">
                        ${formats(resource.mediaTypes).map((f) => html`
                            <li><a href=${this._url(f.mediaType)} target="_blank" rel="noopener" dir="ltr">${f.label}</a></li>`)}
                    </ul>
                </details>
                <button class="dts-icon-btn" title=${this._copied ? 'Copied!' : 'Copy the DTS request URL'}
                    aria-label="Copy the DTS request URL" @click=${this._copy}>${icons.copy}</button>
                <a class="dts-icon-btn" href=${this._src} target="_blank" rel="noopener"
                    title="Open in a new tab" aria-label="Open in a new tab">${icons.external}</a>
            </div>`;
    }

    renderBody() {
        if (this._error) return html`<p class="dts-error dts-preview-msg">Could not load the document: ${this._error}</p>`;
        if (this._source !== null) {
            // highlight once per document, not on every render
            if (this._sourceEl?.dataset.src !== this._src) {
                this._sourceEl = document.createElement('pre');
                this._sourceEl.className = 'dts-source';
                this._sourceEl.dataset.src = this._src;
                if (this._source.length > HIGHLIGHT_LIMIT) this._sourceEl.textContent = this._source;
                else this._sourceEl.innerHTML = highlightXml(this._source);
            }
            return this._sourceEl;
        }
        if (htmlMediaType(store.resource) && this._src) {
            // a new iframe per document: changing src would add entries to the browser history
            if (this._frame?.dataset.src !== this._src) {
                const frame = document.createElement('iframe');
                frame.className = 'dts-frame';
                frame.title = 'Document preview';
                // allow-same-origin gives the frame the origin of the document URL, so it can load
                // web fonts and other CORS resources from its server; a remote server's page still
                // cannot reach into this one, as its origin differs
                frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox');
                frame.dataset.src = this._src;
                frame.addEventListener('load', () => { if (this._frame === frame) this._loading = false; });
                frame.src = this._src;
                this._frame = frame;
            }
            return this._frame;
        }
        return nothing;
    }

    renderRaw() {
        const r = store.lastResponse;
        if (!r) return nothing;
        return html`
            <details class="dts-raw" ?open=${this._rawOpen} @toggle=${(ev) => { this._rawOpen = ev.target.open; }}>
                <summary>Last response: ${r.label}</summary>
                ${this._rawOpen ? html`
                    <p><a href=${r.url} target="_blank" rel="noopener"><code>${r.url}</code></a></p>
                    <pre><code>${this._rawJson(r)}</code></pre>` : nothing}
            </details>`;
    }

    /** Pretty-printed JSON of a response, computed once (responses can be megabytes). */
    _rawJson(r) {
        if (this._rawFor !== r) {
            this._rawFor = r;
            this._rawText = JSON.stringify(r.data, null, 2);
        }
        return this._rawText;
    }

    renderWelcome() {
        return html`
            <div class="dts-welcome">
                <h3>DTS Collection Browser</h3>
                <p>Browse text collections served through the
                    <a href="https://distributed-text-services.github.io/specifications/" target="_blank" rel="noopener">Distributed Text Services</a>
                    protocol. Pick a server and a document on the left; its structure appears on the right.</p>
            </div>`;
    }

    render() {
        const resource = store.resource;
        return html`
            ${resource ? this.renderToolbar(resource) : nothing}
            <div class="dts-preview-body" aria-busy=${this._loading ? 'true' : 'false'}>
                ${resource ? this.renderBody() : this.renderWelcome()}
            </div>
            ${this.renderRaw()}`;
    }
}

customElements.define('dts-preview', DtsPreview);
