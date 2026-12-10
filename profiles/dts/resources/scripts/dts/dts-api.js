/**
 * Helpers for talking to a DTS 1.0 server.
 * @see https://dtsapi.org/specifications/versions/v1.0/
 */

const JSON_LD = { Accept: 'application/ld+json, application/json' };

/** Read the page configuration from the #dts-config script tag. */
export function readConfig() {
    const el = document.getElementById('dts-config');
    if (!el) return {};
    try {
        return JSON.parse(el.textContent || '{}');
    } catch (e) {
        console.warn('DTS: invalid #dts-config JSON', e);
        return {};
    }
}

function encodeValue(value) {
    const s = String(value);
    try {
        // values taken from a server URL may already be encoded
        return s.includes('%') ? encodeURIComponent(decodeURIComponent(s)) : encodeURIComponent(s);
    } catch (_) {
        return encodeURIComponent(s);
    }
}

const isSet = (v) => v !== undefined && v !== null && v !== '';

/**
 * Expand the subset of RFC 6570 URI templates DTS servers use:
 * {var}, {?a,b} (query) and {&a,b} (query continuation). Unset variables are left out.
 */
export function expandTemplate(template, vars = {}) {
    if (!template) return '';
    return template.replace(/\{([?&]?)([^}]+)\}/g, (_, op, names) => {
        const list = names.split(',').map((n) => n.trim());
        if (!op) {
            return list.filter((n) => isSet(vars[n])).map((n) => encodeValue(vars[n])).join(',');
        }
        const pairs = list.filter((n) => isSet(vars[n])).map((n) => `${n}=${encodeValue(vars[n])}`);
        if (!pairs.length) return '';
        return (op === '?' ? '?' : '&') + pairs.join('&');
    });
}

/** Dublin Core values come as a string, an array of strings or an array of {value, lang}. */
export function dcValue(value) {
    if (value == null || value === '') return '';
    if (Array.isArray(value)) {
        return value
            .map((v) => (v && typeof v === 'object' ? v.value : v))
            .filter(isSet)
            .join('; ');
    }
    if (typeof value === 'object') return value.value ?? '';
    return String(value);
}

/**
 * Titles of citable units may be HTML fragments (ODD toc mode). Reduce them to plain text:
 * parsing with DOMParser runs no scripts, and only the text ends up in the page.
 */
export function plainText(value) {
    const s = dcValue(value);
    if (!s || !/[<&]/.test(s)) return s.trim();
    const doc = new DOMParser().parseFromString(s, 'text/html');
    return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
}

export function memberTitle(member) {
    return plainText(member?.title) || plainText(dublinCore(member).title) || member?.['@id'] || 'Untitled';
}

export async function getJSON(url) {
    const response = await fetch(url, { headers: JSON_LD });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText} (${url})`);
    return response.json();
}

/** Servers from the page configuration, then those installed on this eXist (/api/dts/list). */
export async function listServers(config) {
    const base = (config['base-path'] || '').replace(/\/+$/, '');
    let installed = [];
    try {
        installed = await getJSON(`${base}/api/dts/list`);
    } catch (e) {
        console.warn('DTS: could not load the list of local servers', e);
    }
    const seen = new Set();
    return [...(config.servers || []), ...(Array.isArray(installed) ? installed : [])].filter((s) => {
        if (!s?.entry || seen.has(s.entry)) return false;
        seen.add(s.entry);
        return true;
    });
}

/** Resolve a URL given by the server (may be relative) against the entry endpoint. */
export function resolveUrl(url, entryUrl) {
    try {
        return new URL(url, entryUrl || window.location.href).href;
    } catch (_) {
        return url;
    }
}

export const CITABLE_UNIT = 'CitableUnit';

/** The identifier of the default citation tree: the first one the resource lists. */
export function defaultTree(resource) {
    return resource?.citationTrees?.[0]?.identifier || null;
}

/** All citation tree ids a resource offers, in server order. */
export function treeIds(resource) {
    return (resource?.citationTrees || []).map((t) => t.identifier).filter(Boolean);
}

/** The tree parameter to send: none for the default tree, as the spec asks. */
export function treeParam(resource, tree) {
    return tree && tree !== defaultTree(resource) ? tree : undefined;
}

export function documentUrl(resource, { ref, tree, mediaType } = {}) {
    if (!resource?.document) return null;
    return expandTemplate(resource.document, {
        resource: resource['@id'],
        ref,
        tree: treeParam(resource, tree),
        mediaType
    });
}

export function navigationUrl(resource, { ref, tree, down, page } = {}) {
    if (!resource?.navigation) return null;
    return expandTemplate(resource.navigation, {
        resource: resource['@id'],
        ref,
        tree: treeParam(resource, tree),
        down,
        page
    });
}

/** Media types grouped into the formats offered to users, best HTML variant first. */
export function formats(mediaTypes) {
    const types = mediaTypes || [];
    const pick = (...wanted) => wanted.find((t) => types.includes(t));
    const out = [];
    const html = pick('text/html; charset=utf-8', 'text/html') || types.find((t) => t.startsWith('text/html') && !t.includes('print'));
    if (html) out.push({ label: 'HTML', mediaType: html });
    const print = types.find((t) => t.startsWith('text/html') && t.includes('media=print'));
    if (print) out.push({ label: 'HTML (print)', mediaType: print });
    const tei = pick('application/tei+xml', 'application/xml');
    out.push({ label: 'TEI/XML', mediaType: tei || 'application/tei+xml' });
    const pdf = types.find((t) => t.startsWith('application/pdf'));
    if (pdf) out.push({ label: 'PDF', mediaType: pdf });
    const epub = types.find((t) => t.startsWith('application/epub'));
    if (epub) out.push({ label: 'EPUB', mediaType: epub });
    return out;
}

/**
 * The media type to preview as HTML, or null if the server offers none.
 * When the resource does not list its media types, HTML is tried anyway.
 */
export function htmlMediaType(resource) {
    if (resource?.mediaTypes) return formats(resource.mediaTypes).find((f) => f.label === 'HTML')?.mediaType || null;
    // media types unknown: HTML can only be asked for if the document template takes a mediaType
    return /\{[?&][^}]*\bmediaType\b/.test(resource?.document || '') ? 'text/html' : null;
}

/** Dublin Core block of a member; some servers spell the key "dublincore". */
export function dublinCore(member) {
    return member?.dublinCore || member?.dublincore || {};
}
