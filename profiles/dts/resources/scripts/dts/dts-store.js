/**
 * Shared state of the DTS browser. Panes never call each other: they read this store,
 * change it through its methods, and re-render when it emits "change".
 */
import {
    readConfig, listServers, getJSON, expandTemplate, resolveUrl, navigationUrl,
    defaultTree, treeIds, CITABLE_UNIT
} from './dts-api.js';

/** Depth of the citation tree fetched at once; deeper levels load when expanded. */
export const STRUCTURE_DEPTH = 3;

const citable = (data) => (data?.member || []).filter((m) => m['@type'] === CITABLE_UNIT);

class DtsStore extends EventTarget {
    constructor() {
        super();
        this.config = {};
        this.servers = [];
        this.server = '';
        this.entry = null;
        this.status = 'idle'; // idle | connecting | ready | error
        this.error = null;
        this.resource = null;
        this.trail = []; // titles of the collections leading to the resource
        this.ref = null;
        this.refTitle = null;
        this.tree = null;
        /** citation trees of the current resource: id -> { units, loading, error } */
        this.trees = {};
        this.lastResponse = null;
        this._restoring = false;
    }

    emit(...keys) {
        this.dispatchEvent(new CustomEvent('change', { detail: { keys } }));
    }

    /** Remember a server response for the raw JSON view. */
    record(label, url, data) {
        this.lastResponse = { label, url, data };
        this.emit('response');
    }

    async fetch(label, url) {
        const data = await getJSON(url);
        this.record(label, url, data);
        return data;
    }

    async init() {
        this.config = readConfig();
        this.servers = await listServers(this.config);
        this.emit('servers');
        window.addEventListener('popstate', () => this.restore(new URLSearchParams(location.search)));
        const params = new URLSearchParams(location.search);
        if (!params.get('server')) {
            // default: the only server, or else this app's own DTS endpoint
            const own = new URL(`${(this.config['base-path'] || '').replace(/\/+$/, '')}/api/dts`, location.href).href;
            const server = this.servers.length === 1 ? this.servers[0] : this.servers.find((s) => s.entry === own);
            if (server) params.set('server', server.entry);
        }
        await this.restore(params);
    }

    /** Bring the state in line with the URL parameters (initial load and back/forward). */
    async restore(params) {
        this._restoring = true;
        try {
            const server = params.get('server');
            if (server && server !== this.server) await this.connect(server);
            const resource = params.get('resource');
            if (!resource) {
                this.clearResource();
            } else if (resource !== this.resource?.['@id']) {
                await this.openResourceById(resource, params.get('tree'));
            } else if ((params.get('tree') || null) !== (this.tree === defaultTree(this.resource) ? null : this.tree)) {
                this.selectTree(params.get('tree') || defaultTree(this.resource));
            }
            if (this.resource) this.selectRef(params.get('ref'));
        } finally {
            this._restoring = false;
        }
    }

    syncUrl(push = true) {
        if (this._restoring) return;
        const params = new URLSearchParams();
        if (this.server) params.set('server', this.server);
        if (this.resource) params.set('resource', this.resource['@id']);
        if (this.resource && this.tree && this.tree !== defaultTree(this.resource)) params.set('tree', this.tree);
        if (this.ref) params.set('ref', this.ref);
        const url = `${location.pathname}?${params}`;
        if (url === `${location.pathname}${location.search}`) return;
        history[push ? 'pushState' : 'replaceState'](null, '', url);
    }

    async connect(entryUrl) {
        this.server = entryUrl;
        this.entry = null;
        this.error = null;
        this.status = 'connecting';
        this.clearResource();
        this.emit('server');
        try {
            this.entry = await this.fetch('Entry endpoint', entryUrl);
            this.status = 'ready';
        } catch (e) {
            console.error('DTS: connect failed', e);
            this.status = 'error';
            this.error = e.message;
        }
        this.emit('server');
        this.syncUrl(false);
    }

    /** URL of the root collection, or of a collection page given by the server. */
    collectionUrl(url) {
        if (url) return resolveUrl(expandTemplate(url, {}), this.server);
        return resolveUrl(expandTemplate(this.entry?.collection, {}), this.server);
    }

    clearResource() {
        this.resource = null;
        this.trail = [];
        this.ref = null;
        this.refTitle = null;
        this.tree = null;
        this.trees = {};
        this.emit('resource', 'ref', 'tree');
    }

    /** A document was chosen in the collection tree. */
    async selectResource(member, trail = []) {
        if (this.resource?.['@id'] === member['@id']) return;
        this.resource = { ...member };
        this.trail = trail;
        this.ref = null;
        this.refTitle = null;
        this.tree = null;
        this.trees = {};
        this.emit('resource', 'ref', 'tree');
        this.syncUrl();
        await this.loadNavigation(this.resource);
    }

    /** Open a resource known only by its id (from the URL), via the entry's navigation template. */
    async openResourceById(id, tree) {
        if (!this.entry?.navigation) return;
        this.resource = { '@id': id, navigation: this.entry.navigation, document: this.entry.document };
        this.trail = [];
        this.ref = null;
        this.refTitle = null;
        this.tree = null;
        this.trees = {};
        this.emit('resource', 'ref', 'tree');
        await this.loadNavigation(this.resource, tree);
    }

    /** Fetch the default citation tree; it also tells us which other trees exist. */
    async loadNavigation(resource, wantedTree) {
        const url = navigationUrl(resource, { down: STRUCTURE_DEPTH });
        this.trees = { '': { units: [], loading: true } };
        this.emit('tree');
        try {
            const data = await this.fetch('Navigation endpoint', resolveUrl(url, this.server));
            if (this.resource !== resource) return;
            // keep what the collection told us (e.g. mediaTypes) and add what navigation knows
            this.resource = { ...data.resource, ...resource, citationTrees: data.resource?.citationTrees };
            const def = defaultTree(this.resource) || '';
            this.trees = { [def]: { units: citable(data), loading: false } };
            this.tree = def;
            this.emit('resource', 'tree');
            if (wantedTree && wantedTree !== def) this.selectTree(wantedTree);
        } catch (e) {
            if (this.resource !== resource) return;
            this.trees = { '': { units: [], loading: false, error: e.message } };
            this.emit('tree');
        }
    }

    availableTrees() {
        const ids = treeIds(this.resource);
        return ids.length ? ids : Object.keys(this.trees).filter(Boolean);
    }

    async selectTree(id) {
        if (!this.resource || id === this.tree) return;
        this.tree = id;
        // refs belong to one citation tree: a ref from the previous tree means nothing here
        if (!this._restoring) {
            this.ref = null;
            this.refTitle = null;
        }
        this.emit('tree', 'ref');
        this.syncUrl();
        if (this.trees[id]) return;
        const resource = this.resource;
        this.trees = { ...this.trees, [id]: { units: [], loading: true } };
        this.emit('tree');
        try {
            const url = navigationUrl(resource, { tree: id, down: STRUCTURE_DEPTH });
            const data = await this.fetch(`Navigation endpoint (${id})`, resolveUrl(url, this.server));
            if (this.resource !== resource) return;
            this.trees = { ...this.trees, [id]: { units: citable(data), loading: false } };
        } catch (e) {
            this.trees = { ...this.trees, [id]: { units: [], loading: false, error: e.message } };
        }
        this.emit('tree');
    }

    /** Children of a unit below the depth fetched initially. Returns the units added. */
    async loadChildren(ref) {
        const resource = this.resource;
        const tree = this.tree;
        const url = navigationUrl(resource, { ref, tree, down: 1 });
        const data = await this.fetch(`Navigation endpoint (${ref})`, resolveUrl(url, this.server));
        if (this.resource !== resource) return [];
        const current = this.trees[tree];
        const known = new Set(current.units.map((u) => u.identifier));
        const added = citable(data)
            .filter((u) => u.identifier !== ref && !known.has(u.identifier))
            .map((u) => ({ ...u, parent: u.parent || ref }));
        this.trees = { ...this.trees, [tree]: { ...current, units: [...current.units, ...added] } };
        this.emit('tree');
        return added;
    }

    selectRef(ref, title = null) {
        if (ref === this.ref) return;
        this.ref = ref || null;
        this.refTitle = ref ? title : null;
        this.emit('ref');
        this.syncUrl();
    }
}

export const store = new DtsStore();
