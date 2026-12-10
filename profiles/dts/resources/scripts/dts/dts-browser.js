/**
 * Entry point of the DTS browser page: registers the panes and starts the shared store.
 * Each pane reads the store (dts-store.js) and changes it through its methods; the store
 * keeps the browser URL (server, resource, tree, ref) in step, so views can be linked.
 */
import './dts-collection-tree.js';
import './dts-preview.js';
import './dts-structure-tree.js';
import { store } from './dts-store.js';

store.init().catch((e) => console.error('DTS: initialisation failed', e));
