/**
 * DTS Client - Distributed Text Services API Client (DTS 1.0)
 * Handles connection to DTS Entry Endpoint and displays server information.
 * @see https://dtsapi.org/specifications/versions/v1.0/
 */

function initializeDTSClient() {
    const connectButton = document.getElementById('dts-connect');
    const serverListSelect = document.getElementById('dts-server-list');
    const serverInfoDiv = document.getElementById('dts-server-info');
    const collectionTable = document.getElementById('dts-collection');
    const rawResponseDetails = document.getElementById('dts-raw-response');
    const rawJsonCode = document.getElementById('dts-raw-json');
    const paginationNav = document.getElementById('dts-pagination');
    const paginationFirst = document.getElementById('dts-pagination-first');
    const paginationPrevious = document.getElementById('dts-pagination-previous');
    const paginationInfo = document.getElementById('dts-pagination-info');
    const paginationNext = document.getElementById('dts-pagination-next');
    const paginationLast = document.getElementById('dts-pagination-last');
    const breadcrumbsNav = document.getElementById('dts-breadcrumbs');
    const breadcrumbsList = breadcrumbsNav ? breadcrumbsNav.querySelector('ul') : null;

    if (!connectButton || !serverListSelect || !serverInfoDiv || !collectionTable || !rawResponseDetails || !rawJsonCode) {
        console.error('DTS Client: Core elements not found in DOM');
        return;
    }
    if (!paginationNav || !paginationFirst || !paginationPrevious || !paginationInfo || !paginationNext || !paginationLast) {
        console.error('DTS Client: Pagination elements not found in DOM');
        return;
    }
    if (!breadcrumbsNav || !breadcrumbsList) {
        console.error('DTS Client: Breadcrumbs elements not found in DOM');
        return;
    }

    let serverConfig = null;
    const dtsConfig = readDTSConfig();

    // Collection navigation state — history entries are { id, title, url }
    let currentCollectionId = null;
    let currentCollectionTitle = null;
    let currentCollectionUrl = null;
    let collectionHistory = [];
    let collectionUriTemplate = null;

    // Pagination state
    let currentPagination = null;
    let currentPage = 1;

    connectButton.addEventListener('click', function() {
        connectToDTS();
    });

    // Auto-connect when the user changes the server dropdown
    serverListSelect.addEventListener('change', function() {
        if (serverListSelect.value) connectToDTS();
    });

    paginationFirst.addEventListener('click', () => navigateToPage(1));
    paginationPrevious.addEventListener('click', () => navigateToPage(currentPage - 1));
    paginationNext.addEventListener('click', () => navigateToPage(currentPage + 1));
    paginationLast.addEventListener('click', () => navigateToPage(getLastPageNumber()));

    loadDTSServers();

    function readDTSConfig() {
        const el = document.getElementById('dts-config');
        if (!el || el.getAttribute('type') !== 'application/json') return {};
        try {
            return JSON.parse(el.textContent || '{}');
        } catch (e) {
            console.warn('DTS Client: Invalid #dts-config JSON', e);
            return {};
        }
    }

    function getDTSListUrl(relativePath) {
        const base = (dtsConfig['base-path'] || '').replace(/\/+$/, '');
        const path = (relativePath || '').replace(/^\/+/, '');
        return base ? `${base}/${path}` : path || '';
    }

    async function loadDTSServers() {
        const listUrl = getDTSListUrl('api/dts/list');
        try {
            const response = await fetch(listUrl, { method: 'GET', headers: { 'Accept': 'application/json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            const servers = await response.json();
            populateServerList(servers);
        } catch (error) {
            console.error('DTS Client: Failed to load server list:', error);
            serverListSelect.innerHTML = '<option value="">No servers available</option>';
        }
    }

    function populateServerList(servers) {
        serverListSelect.innerHTML = '';

        const defaultOption = document.createElement('option');
        defaultOption.value = '';
        defaultOption.textContent = 'Select a DTS server...';
        serverListSelect.appendChild(defaultOption);

        const seen = new Set();
        const addOption = (server) => {
            const entry = server?.entry;
            if (!entry || seen.has(entry)) return;
            seen.add(entry);
            const option = document.createElement('option');
            option.value = entry;
            option.textContent = server.title ?? entry;
            serverListSelect.appendChild(option);
        };

        const configServers = Array.isArray(dtsConfig.servers) ? dtsConfig.servers : [];
        configServers.forEach(addOption);
        (Array.isArray(servers) ? servers : []).forEach(addOption);

        // Auto-select and connect if there is exactly one server
        const realOptions = Array.from(serverListSelect.options).filter(o => o.value);
        if (realOptions.length === 1) {
            serverListSelect.value = realOptions[0].value;
            connectToDTS();
        }
    }

    async function connectToDTS() {
        const serverUrl = serverListSelect.value;
        if (!serverUrl) {
            displayError('Please select a server from the dropdown');
            return;
        }

        setLoadingState(true);
        clearServerInfo();
        clearRawResponse();

        // Hide welcome state on first connect
        const welcomeDiv = document.getElementById('dts-welcome');
        if (welcomeDiv) welcomeDiv.hidden = true;

        try {
            const response = await fetch(serverUrl, { method: 'GET', headers: { 'Accept': 'application/ld+json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            const data = await response.json();
            serverConfig = data;
            displayServerInfo(data);
            displayRawResponse(data, 'Entry Endpoint');
            await fetchRootCollection();
        } catch (error) {
            console.error('DTS Client Error:', error);
            displayError(`Failed to connect to DTS server: ${error.message}`);
        } finally {
            setLoadingState(false);
        }
    }

    function displayServerInfo(data) {
        const documentUrl = data.document ?? data.documents ?? '#';
        const dtsVersion = data.dtsVersion ? `<p><strong>DTS Version:</strong> ${data.dtsVersion}</p>` : '';
        serverInfoDiv.innerHTML = `
            ${dtsVersion}
            <details>
                <summary>Endpoints</summary>
                <p><strong>Collection:</strong> <a href="${data.collection || '#'}" target="_blank">${data.collection || 'N/A'}</a></p>
                <p><strong>Document:</strong> <a href="${documentUrl}" target="_blank">${documentUrl === '#' ? 'N/A' : documentUrl}</a></p>
                <p><strong>Navigation:</strong> <a href="${data.navigation || '#'}" target="_blank">${data.navigation || 'N/A'}</a></p>
            </details>
        `;
    }

    function displayError(message) {
        serverInfoDiv.innerHTML = `<div class="dts-error"><strong>Error:</strong> ${message}</div>`;
    }

    function clearServerInfo() {
        serverInfoDiv.innerHTML = '';
    }

    async function fetchRootCollection() {
        if (!serverConfig || !serverConfig.collection) {
            console.error('DTS Client: No server configuration or collection URL available');
            return;
        }

        try {
            clearCollectionTable();
            hideDocumentAside();
            currentCollectionId = null;
            currentCollectionTitle = null;
            currentCollectionUrl = null;
            collectionHistory = [];
            collectionUriTemplate = serverConfig.collection;
            currentPagination = null;
            currentPage = 1;
            hidePagination();

            const rootCollectionUrl = expandUriTemplate(serverConfig.collection, {});
            const response = await fetch(rootCollectionUrl, { method: 'GET', headers: { 'Accept': 'application/ld+json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);

            const collectionData = await response.json();
            const rootTitle = resolveDublinCoreValue(collectionData.title) || 'Root Collection';
            displayCollectionTable(collectionData, rootTitle);
            displayRawResponse(collectionData, rootTitle);
            handlePagination(collectionData);

        } catch (error) {
            console.error('DTS Collection Error:', error);
            displayCollectionError(`Failed to fetch collection: ${error.message}`);
        }
    }

    /**
     * Generate action buttons — HTML first for user-friendliness, then TEI/XML, PDF, EPUB.
     */
    function generateActionButtons(member) {
        const mediaTypes = member.mediaTypes || [];
        let buttons = '<span role="group" class="dts-action-group">';

        // HTML (most user-friendly — show first)
        const hasHtmlWeb = mediaTypes.includes('text/html; charset=utf-8');
        const hasHtmlPrint = mediaTypes.includes('text/html; charset=utf-8; media=print');
        if (hasHtmlWeb || hasHtmlPrint) {
            const htmlMediaType = hasHtmlWeb ? 'text/html; charset=utf-8' : 'text/html; charset=utf-8; media=print';
            buttons += `<button class="dts-action-btn view-document" data-media-type="${htmlMediaType}" data-tooltip="View as HTML">
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" class="bi bi-filetype-html" viewBox="0 0 16 16">
                    <path fill-rule="evenodd" d="M14 4.5V11h-1V4.5h-2A1.5 1.5 0 0 1 9.5 3V1H4a1 1 0 0 0-1 1v9H2V2a2 2 0 0 1 2-2h5.5zm-9.736 7.35v3.999h-.791v-1.714H1.79v1.714H1V11.85h.791v1.626h1.682V11.85h.79Zm2.251.662v3.337h-.794v-3.337H4.588v-.662h3.064v.662zm2.176 3.337v-2.66h.038l.952 2.159h.516l.946-2.16h.038v2.661h.715V11.85h-.8l-1.14 2.596H9.93L8.79 11.85h-.805v3.999zm4.71-.674h1.696v.674H12.61V11.85h.79v3.325Z"/>
                </svg></button>`;
        }

        // TEI/XML
        const defaultTeiType = mediaTypes.includes('application/tei+xml') ? 'application/tei+xml' : 'application/xml';
        buttons += `<button class="dts-action-btn view-document" data-media-type="${defaultTeiType}" data-tooltip="View as TEI/XML">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" class="bi bi-filetype-xml" viewBox="0 0 16 16">
                <path fill-rule="evenodd" d="M14 4.5V14a2 2 0 0 1-2 2v-1a1 1 0 0 0 1-1V4.5h-2A1.5 1.5 0 0 1 9.5 3V1H4a1 1 0 0 0-1 1v9H2V2a2 2 0 0 1 2-2h5.5zM3.527 11.85h-.893l-.823 1.439h-.036L.943 11.85H.012l1.227 1.983L0 15.85h.861l.853-1.415h.035l.85 1.415h.908l-1.254-1.992zm.954 3.999v-2.66h.038l.952 2.159h.516l.946-2.16h.038v2.661h.715V11.85h-.8l-1.14 2.596h-.025L4.58 11.85h-.806v3.999zm4.71-.674h1.696v.674H8.4V11.85h.791z"/>
            </svg></button>`;

        // PDF
        const hasPdfLatex = mediaTypes.includes('application/pdf; media=latex');
        const hasPdfFo = mediaTypes.includes('application/pdf; media=fo');
        if (hasPdfLatex || hasPdfFo) {
            const pdfMediaType = hasPdfLatex ? 'application/pdf; media=latex' : 'application/pdf; media=fo';
            buttons += `<button class="dts-action-btn view-document" data-media-type="${pdfMediaType}" data-tooltip="Download as PDF">
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" class="bi bi-filetype-pdf" viewBox="0 0 16 16">
                    <path fill-rule="evenodd" d="M14 4.5V14a2 2 0 0 1-2 2h-1v-1h1a1 1 0 0 0 1-1V4.5h-2A1.5 1.5 0 0 1 9.5 3V1H4a1 1 0 0 0-1 1v9H2V2a2 2 0 0 1 2-2h5.5zM1.6 11.85H0v3.999h.791v-1.342h.803q.43 0 .732-.173.305-.175.463-.474a1.4 1.4 0 0 0 .161-.677q0-.375-.158-.677a1.2 1.2 0 0 0-.46-.477q-.3-.18-.732-.179m.545 1.333a.8.8 0 0 1-.085.38.57.57 0 0 1-.238.241.8.8 0 0 1-.375.082H.788V12.48h.66q.327 0 .512.181.185.183.185.522m1.217-1.333v3.999h1.46q.602 0 .998-.237a1.45 1.45 0 0 0 .595-.689q.196-.45.196-1.084 0-.63-.196-1.075a1.43 1.43 0 0 0-.589-.68q-.396-.234-1.005-.234zm.791.645h.563q.371 0 .609.152a.9.9 0 0 1 .354.454q.118.302.118.753a2.3 2.3 0 0 1-.068.592 1.1 1.1 0 0 1-.196.422.8.8 0 0 1-.334.252 1.3 1.3 0 0 1-.483.082h-.563zm3.743 1.763v1.591h-.79V11.85h2.548v.653H7.896v1.117h1.606v.638z"/>
                </svg></button>`;
        }

        // EPUB
        if (mediaTypes.includes('application/epub+zip; media=epub')) {
            buttons += `<button class="dts-action-btn view-document" data-media-type="application/epub+zip; media=epub" data-tooltip="Download as EPUB">
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" class="bi bi-book" viewBox="0 0 16 16">
                    <path d="M1 2.828c.885-.37 2.154-.769 3.388-.893 1.33-.134 2.458.063 3.112.752v9.746c-.935-.53-2.12-.603-3.213-.493-1.18.12-2.37.461-3.287.811zm7.5-.141c.654-.689 1.782-.886 3.112-.752 1.234.124 2.503.523 3.388.893v9.923c-.918-.35-2.107-.692-3.287-.81-1.094-.111-2.278-.039-3.213.492zM8 1.783C7.015.936 5.587.81 4.287.94c-1.514.153-3.042.672-3.994 1.105A.5.5 0 0 0 0 2.5v11a.5.5 0 0 0 .707.455c.882-.4 2.303-.881 3.68-1.02 1.409-.142 2.59.087 3.223.877a.5.5 0 0 0 .78 0c.633-.79 1.814-1.019 3.222-.877 1.378.139 2.8.62 3.681 1.02A.5.5 0 0 0 16 13.5v-11a.5.5 0 0 0-.293-.455c-.952-.433-2.48-.952-3.994-1.105C10.413.809 8.985.936 8 1.783"/>
                </svg></button>`;
        }

        return buttons + '</span>';
    }

    function displayCollectionTable(collectionData, collectionTitle = 'Collection') {
        updateBreadcrumbs(collectionTitle);

        const tableHeader = `
            <thead>
                <tr>
                    <th>Type</th>
                    <th>Title</th>
                    <th>Actions</th>
                </tr>
            </thead>
        `;

        let tableBody = '<tbody>';

        if (collectionData.member && Array.isArray(collectionData.member)) {
            collectionData.member.forEach(member => {
                const memberType = member['@type'] || 'Unknown';
                const memberTitle = resolveDublinCoreValue(member.title) || member.label || 'Untitled';
                const memberId = member['@id'] || member.id || '';
                const rawDesc = resolveDublinCoreValue(member.description || member?.dublinCore?.description);
                const memberDesc = rawDesc && rawDesc.length > 120 ? rawDesc.slice(0, 120) + '…' : rawDesc;
                const isCollection = memberType.toLowerCase().includes('collection');
                const actionButtons = isCollection ? '' : generateActionButtons(member);

                tableBody += `
                    <tr>
                        <td><span class="badge ${isCollection ? 'collection' : 'document'}">${isCollection ? 'Collection' : 'Document'}</span></td>
                        <td>
                            <strong class="dts-title-clickable">${memberTitle}</strong><br>
                            <code>${memberId}</code>
                            ${memberDesc ? `<br><small class="member-description">${memberDesc}</small>` : ''}
                        </td>
                        <td>${actionButtons}</td>
                    </tr>
                `;
            });
        } else {
            tableBody += '<tr><td colspan="3">No collection members found</td></tr>';
        }

        tableBody += '</tbody>';
        collectionTable.innerHTML = tableHeader + tableBody;

        addTitleClickHandlers(collectionData);
        addDocumentActionHandlers(collectionData);
    }

    function addTitleClickHandlers(collectionData) {
        const titleElements = collectionTable.querySelectorAll('.dts-title-clickable');
        titleElements.forEach((titleElement, index) => {
            const member = collectionData.member[index];
            if (!member) return;

            const memberType = member['@type'] || 'Unknown';
            const memberId = member['@id'] || member.id || '';
            const memberTitle = resolveDublinCoreValue(member.title) || member.label || 'Untitled';
            const memberCollectionUrl = member.collection || '';
            const memberNavigationUrl = member.navigation || '';
            const isCollection = memberType.toLowerCase().includes('collection');

            titleElement.addEventListener('click', function() {
                if (isCollection) {
                    if (memberCollectionUrl) {
                        navigateToCollection(memberId, memberTitle, memberCollectionUrl);
                    } else {
                        console.error('DTS Client: No collection URL available for member:', memberId);
                    }
                } else {
                    if (memberNavigationUrl) {
                        fetchDocumentMetadata(memberId, memberNavigationUrl);
                    } else {
                        console.error('DTS Client: No navigation URL available for member:', memberId);
                    }
                }
            });
        });
    }

    const DEFAULT_STRUCTURE_TREE = 'pb-division';
    const STRUCTURE_TREE_DEPTH = 3;

    async function fetchDocumentMetadata(documentId, navigationUrlTemplate) {
        if (!navigationUrlTemplate) {
            console.error('DTS Client: No navigation URL template provided');
            return;
        }

        try {
            // Default tree only — alternate trees are fetched on demand from the structure panel
            const divisionUrl = expandUriTemplate(navigationUrlTemplate, {
                resource: documentId,
                down: STRUCTURE_TREE_DEPTH
            });
            const response = await fetch(divisionUrl, { method: 'GET', headers: { 'Accept': 'application/ld+json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);

            const navigationData = await response.json();
            window.currentNavigationUrlTemplate = navigationUrlTemplate;
            window.currentDocumentId = documentId;
            window.currentDocumentResource = navigationData.resource || {};
            window.knownStructureTreeIds = availableStructureTreeIds(navigationData);
            window.loadedStructureTrees = {
                [DEFAULT_STRUCTURE_TREE]: (navigationData.member || []).filter((m) => m['@type'] === 'CitableUnit')
            };

            displayDocumentStructure();
            displayRawResponse(navigationData, 'Navigation Endpoint');

        } catch (error) {
            console.error('DTS Navigation Error:', error);
            displayError(`Failed to fetch document metadata: ${error.message}`);
        }
    }

    function availableStructureTreeIds(navigationData) {
        const fromResponse = (navigationData?.resource?.citationTrees || [])
            .map((t) => t.identifier)
            .filter(Boolean);
        if (fromResponse.length) return fromResponse;
        return [DEFAULT_STRUCTURE_TREE];
    }

    async function loadStructureTree(treeId) {
        const navigationUrlTemplate = window.currentNavigationUrlTemplate;
        const documentId = window.currentDocumentId;
        if (!navigationUrlTemplate || !documentId || !treeId) return;

        const button = document.querySelector(`.structure-load-tree[data-tree="${CSS.escape(treeId)}"]`);
        if (button) {
            button.disabled = true;
            button.textContent = `Loading ${treeId}…`;
        }

        try {
            const variables = { resource: documentId, down: STRUCTURE_TREE_DEPTH };
            if (treeId !== DEFAULT_STRUCTURE_TREE) variables.tree = treeId;
            const url = expandUriTemplate(navigationUrlTemplate, variables);
            const response = await fetch(url, { method: 'GET', headers: { 'Accept': 'application/ld+json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);

            const navigationData = await response.json();
            const members = (navigationData.member || []).filter((m) => m['@type'] === 'CitableUnit');
            window.loadedStructureTrees = {
                ...(window.loadedStructureTrees || {}),
                [treeId]: members
            };
            // Merge newly advertised tree ids (if any) without replacing document metadata
            const extraIds = availableStructureTreeIds(navigationData);
            window.knownStructureTreeIds = Array.from(new Set([
                ...(window.knownStructureTreeIds || []),
                ...extraIds
            ]));
            displayDocumentStructure();
            displayRawResponse(navigationData, `Navigation Endpoint (${treeId})`);
        } catch (error) {
            console.error('DTS Client: Failed to load citation tree:', treeId, error);
            if (button) {
                button.disabled = false;
                button.textContent = `Show ${treeId}`;
            }
            displayError(`Failed to load citation tree ${treeId}: ${error.message}`);
        }
    }

    function resolveDublinCoreValue(value) {
        if (value == null || value === '') return '';
        if (Array.isArray(value)) {
            const first = value[0];
            if (first && typeof first === 'object' && 'value' in first) return first.value;
            if (typeof first === 'string') return first;
            return '';
        }
        return String(value);
    }

    function displayDocumentStructure() {
        const asideElement = document.getElementById('dts-aside');
        if (!asideElement) return;

        const resource = window.currentDocumentResource || {};
        const title = resolveDublinCoreValue(resource.title) || 'Unknown Title';
        const dublinCore = resource.dublinCore || {};

        if (resource.document) {
            window.currentDocumentUrlTemplate = resource.document;
        }

        const loaded = window.loadedStructureTrees || {};
        const knownIds = window.knownStructureTreeIds || Object.keys(loaded);
        const treesWithMembers = knownIds
            .filter((id) => (loaded[id] || []).length > 0)
            .map((id) => ({ id, members: loaded[id] }));
        const pendingIds = knownIds.filter((id) => !(id in loaded));

        let structureHtml = '';
        if (treesWithMembers.length > 0 || pendingIds.length > 0) {
            const treeSections = treesWithMembers.map((tree) => `
                <section class="structure-tree" data-tree="${escapeHtml(tree.id)}">
                    <h5 class="structure-tree-id">${escapeHtml(tree.id)}</h5>
                    ${buildHierarchicalStructure(tree.members, tree.id)}
                </section>
            `).join('');
            const loadButtons = pendingIds.map((id) => `
                <button type="button" class="structure-load-tree" data-tree="${escapeHtml(id)}">
                    Show ${escapeHtml(id)}
                </button>
            `).join('');
            structureHtml = `
                <div class="document-structure">
                    <h4>Document Structure</h4>
                    ${treeSections || '<p>No structure information available</p>'}
                    ${loadButtons ? `<div class="structure-tree-actions">${loadButtons}</div>` : ''}
                </div>
            `;
        } else {
            structureHtml = '<div class="document-structure"><p>No structure information available</p></div>';
        }

        const metadataItems = Object.entries(dublinCore)
            .filter(([, value]) => value !== null && value !== undefined && value !== '')
            .map(([key, value]) => {
                const displayValue = resolveDublinCoreValue(value);
                if (!displayValue) return '';
                return `<div class="metadata-item"><strong>${key.charAt(0).toUpperCase() + key.slice(1)}:</strong> ${displayValue}</div>`;
            }).filter(Boolean).join('');

        asideElement.hidden = false;
        asideElement.innerHTML = `
            <div class="dts-document-metadata">
                <h3>Document Information</h3>
                <div class="metadata-item"><strong>Title:</strong> ${title}</div>
                ${metadataItems}
                ${structureHtml}
            </div>
        `;
        bindStructureActions(asideElement);
        bindStructureTreeLoaders(asideElement);
    }

    function bindStructureTreeLoaders(root) {
        root.querySelectorAll('.structure-load-tree[data-tree]').forEach((btn) => {
            btn.addEventListener('click', (event) => {
                event.preventDefault();
                loadStructureTree(btn.getAttribute('data-tree'));
            });
        });
    }

    function escapeHtml(value) {
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    const STRUCTURE_HTML_MEDIA_TYPE = 'text/html; charset=utf-8';

    function structureIdentifierControls(identifier, treeId) {
        if (!identifier) return '';
        const safeId = escapeHtml(identifier);
        const safeTree = treeId && treeId !== 'pb-division' ? escapeHtml(treeId) : '';
        const treeAttr = safeTree ? ` data-tree="${safeTree}"` : '';
        return `
            <span class="structure-identifier" data-ref="${safeId}"${treeAttr} title="Click to view fragment">${safeId}</span>
            <button type="button" class="structure-action-btn structure-html-btn" data-identifier="${safeId}"${treeAttr} title="View as HTML" aria-label="View ${safeId} as HTML">
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 16 16" aria-hidden="true">
                    <path fill-rule="evenodd" d="M14 4.5V11h-1V4.5h-2A1.5 1.5 0 0 1 9.5 3V1H4a1 1 0 0 0-1 1v9H2V2a2 2 0 0 1 2-2h5.5zm-9.736 7.35v3.999h-.791v-1.714H1.79v1.714H1V11.85h.791v1.626h1.682V11.85h.79Zm2.251.662v3.337h-.794v-3.337H4.588v-.662h3.064v.662zm2.176 3.337v-2.66h.038l.952 2.159h.516l.946-2.16h.038v2.661h.715V11.85h-.8l-1.14 2.596H9.93L8.79 11.85h-.805v3.999zm4.71-.674h1.696v.674H12.61V11.85h.79v3.325Z"/>
                </svg>
            </button>
            <button type="button" class="structure-action-btn structure-copy-btn" data-identifier="${safeId}"${treeAttr} title="Copy document request URL" aria-label="Copy document request for ${safeId}">
                <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/>
                </svg>
            </button>
        `;
    }

    function buildDocumentFragmentUrl(identifier, treeId, mediaType = 'application/tei+xml') {
        if (!window.currentDocumentUrlTemplate || !identifier) return null;
        const resourceMatch = window.currentDocumentUrlTemplate.match(/resource=([^&{]+)/);
        if (!resourceMatch) return null;
        const variables = {
            resource: resourceMatch[1],
            ref: identifier,
            mediaType: mediaType
        };
        if (treeId && treeId !== 'pb-division') {
            variables.tree = treeId;
        }
        const expandedUrl = expandUriTemplate(window.currentDocumentUrlTemplate, variables);
        return new URL(expandedUrl, window.location.origin).href;
    }

    function bindStructureActions(root) {
        root.querySelectorAll('.structure-identifier[data-ref]').forEach((el) => {
            el.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                requestDocumentFragment(el.getAttribute('data-ref'), el.getAttribute('data-tree'));
            });
        });
        root.querySelectorAll('.structure-html-btn[data-identifier]').forEach((btn) => {
            btn.addEventListener('click', (event) => {
                event.preventDefault();
                event.stopPropagation();
                requestDocumentFragment(
                    btn.getAttribute('data-identifier'),
                    btn.getAttribute('data-tree'),
                    STRUCTURE_HTML_MEDIA_TYPE
                );
            });
        });
        root.querySelectorAll('.structure-copy-btn[data-identifier]').forEach((btn) => {
            btn.addEventListener('click', async (event) => {
                event.preventDefault();
                event.stopPropagation();
                const identifier = btn.getAttribute('data-identifier');
                const url = buildDocumentFragmentUrl(identifier, btn.getAttribute('data-tree'));
                if (!url) return;
                try {
                    await navigator.clipboard.writeText(url);
                    btn.classList.add('copied');
                    btn.title = 'Copied!';
                    setTimeout(() => {
                        btn.classList.remove('copied');
                        btn.title = 'Copy document request URL';
                    }, 1200);
                } catch (error) {
                    console.error('DTS Client: Failed to copy document request:', error);
                }
            });
        });
    }

    function buildHierarchicalStructure(citableUnits, treeId = 'pb-division') {
        if (!citableUnits.length) return '<p>No structure information available</p>';

        const byParent = new Map();
        const ids = new Set(citableUnits.map((unit) => unit.identifier).filter(Boolean));
        citableUnits.forEach((unit) => {
            const parentKey = unit.parent && ids.has(unit.parent) ? unit.parent : null;
            if (!byParent.has(parentKey)) byParent.set(parentKey, []);
            byParent.get(parentKey).push(unit);
        });

        function renderUnits(units) {
            if (!units || units.length === 0) return '';
            let html = '';
            units.forEach((unit) => {
                // Titles are HTML fragments from ODD toc mode — insert as markup, not escaped text
                const title = resolveDublinCoreValue(unit.dublinCore?.title) || 'Untitled';
                const identifier = unit.identifier || '';
                const level = unit.level || 1;
                const children = identifier ? (byParent.get(identifier) || []) : [];
                const idControls = structureIdentifierControls(identifier, treeId);
                if (children.length > 0) {
                    html += `
                    <details class="structure-details level-${level}">
                        <summary class="structure-summary">
                            <span class="structure-title">${title}</span>
                            ${idControls}
                        </summary>
                        <div class="structure-children">${renderUnits(children)}</div>
                    </details>
                `;
                } else {
                    html += `
                    <div class="structure-item level-${level}">
                        <span class="structure-title">${title}</span>
                        ${idControls}
                    </div>
                `;
                }
            });
            return html;
        }

        return renderUnits(byParent.get(null) || []);
    }

    function addDocumentActionHandlers(collectionData) {
        const actionButtons = collectionTable.querySelectorAll('.dts-action-btn.view-document');
        actionButtons.forEach((button) => {
            const row = button.closest('tr');
            if (!row) return;
            const rows = collectionTable.querySelectorAll('tbody tr');
            const rowIndex = Array.from(rows).indexOf(row);
            const member = collectionData.member[rowIndex];
            if (!member) return;

            const memberId = member['@id'] || member.id || '';
            const memberDocumentUrl = member.document || '';
            const mediaType = button.getAttribute('data-media-type') || 'application/tei+xml';

            button.addEventListener('click', function() {
                if (memberDocumentUrl) {
                    viewDocument(memberId, memberDocumentUrl, mediaType);
                } else {
                    console.error('DTS Client: No document URL available for member:', memberId);
                }
            });
        });
    }

    function viewDocument(documentId, documentUrl, mediaType = 'application/tei+xml') {
        if (!documentUrl) return;
        try {
            const expandedUrl = expandUriTemplate(documentUrl, { resource: documentId, mediaType: mediaType });
            window.open(expandedUrl, '_blank');
        } catch (error) {
            console.error('DTS Client: Error opening document:', error);
        }
    }

    window.requestDocumentFragment = function(identifier, treeId, mediaType) {
        try {
            const url = buildDocumentFragmentUrl(identifier, treeId, mediaType);
            if (!url) return;
            window.open(url, '_blank');
        } catch (error) {
            console.error('DTS Client: Error requesting document fragment:', error);
        }
    };

    /**
     * Navigate into a sub-collection, pushing the current collection onto the history stack.
     */
    async function navigateToCollection(collectionId, collectionTitle, collectionUrl = null) {
        if (!collectionUrl) {
            console.error('DTS Client: No collection URL provided');
            return;
        }

        hideDocumentAside();

        if (currentCollectionId !== null) {
            collectionHistory.push({ id: currentCollectionId, title: currentCollectionTitle, url: currentCollectionUrl });
        }

        currentCollectionId = collectionId;
        currentCollectionTitle = collectionTitle;
        currentCollectionUrl = collectionUrl;

        try {
            const expandedUrl = expandUriTemplate(collectionUrl, {});
            const response = await fetch(expandedUrl, { method: 'GET', headers: { 'Accept': 'application/ld+json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);

            const collectionData = await response.json();
            const fetchedTitle = resolveDublinCoreValue(collectionData.title) || collectionData.label || collectionTitle;
            currentCollectionTitle = fetchedTitle;
            displayCollectionTable(collectionData, fetchedTitle);
            displayRawResponse(collectionData, fetchedTitle);
            handlePagination(collectionData);

        } catch (error) {
            console.error('DTS Collection Navigation Error:', error);
            displayCollectionError(`Failed to navigate to collection: ${error.message}`);
        }
    }

    function encodeUriValue(value) {
        if (value == null || value === '') return '';
        const s = String(value);
        try {
            return s.includes('%') ? encodeURIComponent(decodeURIComponent(s)) : encodeURIComponent(s);
        } catch (_) {
            return encodeURIComponent(s);
        }
    }

    function expandUriTemplate(template, variables = {}) {
        let url = template;

        Object.keys(variables).forEach(key => {
            const value = encodeUriValue(variables[key]);
            url = url.replace(new RegExp(`\\{${key}\\}`, 'g'), value);
        });

        url = url.replace(/\{&([^}]+)\}/g, (match, params) => {
            const paramList = params.split(',').map(p => p.trim());
            const queryParams = [];
            paramList.forEach(param => {
                if (variables[param] !== undefined) {
                    queryParams.push(`${param}=${encodeUriValue(variables[param])}`);
                }
            });
            return queryParams.length > 0 ? '&' + queryParams.join('&') : '';
        });

        url = url.replace(/\{[^}]+\}/g, '');
        return url;
    }

    function updateBreadcrumbs(currentTitle) {
        breadcrumbsList.innerHTML = '';

        const rootLi = document.createElement('li');
        const rootLink = document.createElement('a');
        rootLink.className = 'dts-breadcrumb-item';
        rootLink.setAttribute('data-action', 'navigate');
        rootLink.setAttribute('data-target', 'root');
        rootLink.href = '#';
        rootLink.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" fill="currentColor" viewBox="0 0 16 16"><path d="M8.707 1.5a1 1 0 0 0-1.414 0L.646 8.146a.5.5 0 0 0 .708.708L2 8.207V13.5A1.5 1.5 0 0 0 3.5 15h9a1.5 1.5 0 0 0 1.5-1.5V8.207l.646.647a.5.5 0 0 0 .708-.708L13 5.793V2.5a.5.5 0 0 0-.5-.5h-1a.5.5 0 0 0-.5.5v1.293zM13 7.207V13.5a.5.5 0 0 1-.5.5h-9a.5.5 0 0 1-.5-.5V7.207l5-5z"/></svg> Root';
        rootLi.appendChild(rootLink);
        breadcrumbsList.appendChild(rootLi);

        collectionHistory.forEach((entry, index) => {
            const historyLi = document.createElement('li');
            const historyButton = document.createElement('button');
            historyButton.className = 'dts-breadcrumb-item';
            historyButton.setAttribute('data-action', 'navigate');
            historyButton.setAttribute('data-target', 'history');
            historyButton.setAttribute('data-index', index);
            historyButton.textContent = entry.title || `Collection ${index + 1}`;
            historyLi.appendChild(historyButton);
            breadcrumbsList.appendChild(historyLi);
        });

        if (currentCollectionId) {
            const currentLi = document.createElement('li');
            const currentSpan = document.createElement('span');
            currentSpan.className = 'dts-breadcrumb-current';
            currentSpan.textContent = currentTitle;
            currentLi.appendChild(currentSpan);
            breadcrumbsList.appendChild(currentLi);
        }

        addBreadcrumbHandlers();
    }

    function hideDocumentAside() {
        const asideElement = document.getElementById('dts-aside');
        if (asideElement) {
            asideElement.hidden = true;
            asideElement.innerHTML = '';
        }
        window.currentNavigationUrlTemplate = null;
        window.currentDocumentId = null;
        window.currentDocumentResource = null;
        window.loadedStructureTrees = null;
        window.knownStructureTreeIds = null;
    }

    async function navigateToRoot() {
        currentCollectionId = null;
        currentCollectionTitle = null;
        currentCollectionUrl = null;
        collectionHistory = [];
        hideDocumentAside();
        await fetchRootCollection();
    }

    /**
     * Navigate back to a collection stored in history at the given index.
     * After navigation, that entry becomes current and everything after it is discarded.
     */
    async function navigateToHistory(index) {
        if (index < 0 || index >= collectionHistory.length) return;
        const target = collectionHistory[index];
        collectionHistory = collectionHistory.slice(0, index);
        currentCollectionId = target.id;
        currentCollectionTitle = target.title;
        currentCollectionUrl = target.url;
        hideDocumentAside();

        try {
            const expandedUrl = expandUriTemplate(target.url, {});
            const response = await fetch(expandedUrl, { method: 'GET', headers: { 'Accept': 'application/ld+json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);
            const collectionData = await response.json();
            const fetchedTitle = resolveDublinCoreValue(collectionData.title) || collectionData.label || target.title;
            currentCollectionTitle = fetchedTitle;
            displayCollectionTable(collectionData, fetchedTitle);
            displayRawResponse(collectionData, fetchedTitle);
            handlePagination(collectionData);
        } catch (error) {
            console.error('DTS Collection Navigation Error:', error);
            displayCollectionError(`Failed to navigate: ${error.message}`);
        }
    }

    function addBreadcrumbHandlers() {
        const breadcrumbItems = breadcrumbsList.querySelectorAll('.dts-breadcrumb-item');
        breadcrumbItems.forEach(item => item.replaceWith(item.cloneNode(true)));

        breadcrumbsList.querySelectorAll('.dts-breadcrumb-item').forEach(item => {
            item.addEventListener('click', function(event) {
                event.preventDefault();
                const action = this.getAttribute('data-action');
                const target = this.getAttribute('data-target');
                if (action === 'navigate') {
                    if (target === 'root') {
                        navigateToRoot();
                    } else if (target === 'history') {
                        navigateToHistory(parseInt(this.getAttribute('data-index')));
                    }
                }
            });
        });
    }

    function displayCollectionError(message) {
        collectionTable.innerHTML = `
            <thead><tr><th>Type</th><th>Title</th><th>Actions</th></tr></thead>
            <tbody><tr><td colspan="3" class="error-message"><strong>Error:</strong> ${message}</td></tr></tbody>
        `;
    }

    function clearCollectionTable() {
        collectionTable.innerHTML = '';
    }

    function displayRawResponse(data, requestType = 'API Response') {
        rawJsonCode.textContent = JSON.stringify(data, null, 2);
        rawResponseDetails.querySelector('summary').textContent = `Raw JSON Response (${requestType})`;
        rawResponseDetails.open = false;
    }

    function clearRawResponse() {
        rawJsonCode.textContent = '';
        rawResponseDetails.querySelector('summary').textContent = 'Raw JSON Response';
        rawResponseDetails.open = false;
    }

    function handlePagination(collectionData) {
        if (collectionData.view && collectionData.view['@type'] === 'Pagination') {
            currentPagination = collectionData.view;
            showPagination();
            updatePaginationControls();
        } else {
            hidePagination();
        }
        if (collectionData.collection) {
            collectionUriTemplate = collectionData.collection;
        }
    }

    function showPagination() { paginationNav.style.display = 'block'; }
    function hidePagination() { paginationNav.style.display = 'none'; }

    function updatePaginationControls() {
        if (!currentPagination) { hidePagination(); return; }

        const currentPageNum = extractPageFromUrl(currentPagination['@id']) || 1;
        const firstPageNum = extractPageFromUrl(currentPagination.first) || 1;
        const lastPageNum = extractPageFromUrl(currentPagination.last) || 1;
        const previousPageNum = currentPagination.previous ? extractPageFromUrl(currentPagination.previous) : null;
        const nextPageNum = currentPagination.next ? extractPageFromUrl(currentPagination.next) : null;

        currentPage = currentPageNum;
        paginationFirst.disabled = currentPageNum <= firstPageNum;
        paginationPrevious.disabled = !previousPageNum || currentPageNum <= firstPageNum;
        paginationNext.disabled = !nextPageNum || currentPageNum >= lastPageNum;
        paginationLast.disabled = currentPageNum >= lastPageNum;
        paginationInfo.textContent = `Page ${currentPageNum} of ${lastPageNum}`;
    }

    function extractPageFromUrl(url) {
        if (!url) return null;
        const match = url.match(/[?&]page=(\d+)/);
        return match ? parseInt(match[1]) : null;
    }

    function getLastPageNumber() {
        if (!currentPagination || !currentPagination.last) return 1;
        return extractPageFromUrl(currentPagination.last) || 1;
    }

    async function navigateToPage(pageNumber) {
        if (!currentPagination || !collectionUriTemplate) return;
        if (pageNumber < 1 || pageNumber > getLastPageNumber()) return;

        try {
            const variables = { page: pageNumber };
            if (currentCollectionId) variables.id = currentCollectionId;
            const pageUrl = expandUriTemplate(collectionUriTemplate, variables);

            const response = await fetch(pageUrl, { method: 'GET', headers: { 'Accept': 'application/ld+json' } });
            if (!response.ok) throw new Error(`HTTP ${response.status}: ${response.statusText}`);

            const collectionData = await response.json();
            const collectionTitle = resolveDublinCoreValue(collectionData.title) || collectionData.label ||
                (currentCollectionId ? `Collection: ${currentCollectionId}` : 'Root Collection');
            displayCollectionTable(collectionData, collectionTitle);
            displayRawResponse(collectionData, `Page ${pageNumber}`);
            handlePagination(collectionData);

        } catch (error) {
            console.error('DTS Pagination Error:', error);
            displayCollectionError(`Failed to navigate to page ${pageNumber}: ${error.message}`);
        }
    }

    function setLoadingState(loading) {
        if (loading) {
            connectButton.disabled = true;
            connectButton.textContent = 'Connecting...';
            collectionTable.classList.add('loading');
        } else {
            connectButton.disabled = false;
            connectButton.textContent = 'Connect';
            collectionTable.classList.remove('loading');
        }
    }
}

document.addEventListener('DOMContentLoaded', initializeDTSClient);
