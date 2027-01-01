/*
 * This file contains the javascript code, which connects the various elements of the
 * user interface for the annotation editor.
 *
 * You should not need to change this unless you want to add new features.
 */

/**
 * Renders a "<pb-i18n key="..."/> <text>" style status line without ever putting
 * caller-supplied text through innerHTML - `text` is appended as a real text node, so a
 * value containing "<"/">"/"&" (e.g. a document-editable @ref value, or a connector's raw
 * error message) can never be interpreted as markup. Fixes a real, confirmed stored-XSS
 * class of bug: this exact pattern used to build its "<pb-i18n .../> ${ref}..." string via
 * a template literal assigned straight to innerHTML, and `ref` here is a `.form-ref`
 * input's value, which is pre-populated from the document's own @ref/@key attribute when
 * opening an already-tagged entity - so a malicious @ref in a document would have fired
 * for any user who later opened that entity's panel, not just someone typing it themselves.
 */
function setStatusMessage(container, i18nKey, text) {
	container.textContent = "";
	const i18n = document.createElement("pb-i18n");
	i18n.setAttribute("key", i18nKey);
	container.appendChild(i18n);
	container.appendChild(document.createTextNode(` ${text}`));
}

function randomUUID() {
	if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
		return crypto.randomUUID();
	}
	return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
		const r = (Math.random() * 16) | 0;
		const v = c === "x" ? r : (r & 0x3) | 0x8;
		return v.toString(16);
	});
}

function disableButtons(disable, range) {
	document
		.querySelectorAll(".annotation-action:not([data-type=edit])")
		.forEach((button) => {
			button.disabled = disable;
		});
	const editBtn = document.querySelector(".annotation-action[data-type=edit]");
	if (
		!disable &&
		range.startContainer === range.endContainer &&
		range.startContainer.nodeType === Node.TEXT_NODE
	) {
		editBtn.disabled = false;
	} else {
		editBtn.disabled = true;
	}
}

/**
 * Create a handle to a new (text) file on the local file system.
 *
 * @return {!Promise<FileSystemFileHandle>} Handle to the new file.
 */
function getNewFileHandle(name) {
	const opts = {
		suggestedName: name,
		types: [
			{
				description: "XML Document",
				accept: { "application/xml": [".xml"] },
			},
		],
	};
	return window.showSaveFilePicker(opts);
}

/**
 * Writes the contents to disk.
 *
 * @param {FileSystemFileHandle} fileHandle File handle to write to.
 * @param {string} contents Contents to write.
 */
async function writeFile(fileHandle, contents) {
	// For Chrome 83 and later.
	// Create a FileSystemWritableFileStream to write to.
	const writable = await fileHandle.createWritable();
	// Write the contents of the file to the stream.
	await writable.write(contents);
	// Close the file and write the contents to disk.
	await writable.close();
}

/**
 * Verify the user has granted permission to read or write to the file, if
 * permission hasn't been granted, request permission.
 *
 * @param {FileSystemFileHandle} fileHandle File handle to check.
 * @param {boolean} withWrite True if write permission should be checked.
 * @return {boolean} True if the user has granted read/write permission.
 */
async function verifyPermission(fileHandle, withWrite) {
	const opts = {};
	if (withWrite) {
		opts.writable = true;
		// For Chrome 86 and later...
		opts.mode = "readwrite";
	}
	// Check if we already have permission, if so, return true.
	if ((await fileHandle.queryPermission(opts)) === "granted") {
		return true;
	}
	// Request permission to the file, if the user grants permission, return true.
	if ((await fileHandle.requestPermission(opts)) === "granted") {
		return true;
	}
	// The user did nt grant permission, return false.
	return false;
}

document.addEventListener("pb-page-loaded", () => {
	/**
	 * @type {HTMLFormElement}
	 */
	const form = document.getElementById("edit-form");

	form.addEventListener("change", () => {
		save();
	});
	let selection = null;
	let activeSpan = null;
	const view = document.getElementById("view1");
	const occurDiv = document.getElementById("occurrences");
	const occurrences = occurDiv.querySelector("ul");
	const saveBtn = document.getElementById("form-save");
	const refInput = document.querySelectorAll(".form-ref");
	const nerDialog = document.getElementById("ner-dialog");
	const trackHistory = document
		.getElementById("commit")
		.hasAttribute("track-history");

	let autoSave = false;
	let type = "";
	/**
	 * Which attribute the annotation currently being edited stores its id in, as opposed to
	 * the one this application writes (see pb-view-annotate's getIdAttribute). Reset every
	 * time the form is shown, so a new annotation always uses the configured attribute.
	 */
	let idAttribute = null;
	let emptyElement = false;
	let elementPosition = "around"; //default position of the annotation element to be inserted; can be also "before" (for <pb/>) or "after" (for <note>)
	let text = "";
	let currentEntityInfo = null;
	let previewOdd = "teipublisher";
	let currentUser = null;
	const doc = view.getDocument();
	const editorVisitId = randomUUID();
	const editPanel = document.querySelector("fx-fore.edit-panel");

	function setForeValue(name, value) {
		const node = editPanel?.querySelector(
			`fx-instance#i-default > data > ${name}`,
		);
		if (node) {
			node.textContent = String(value);
		}
	}

	function runForeAction(id) {
		const action = editPanel?.querySelector(`#${id}`);
		if (typeof action?.perform === "function") {
			action.perform();
			return;
		}
		document.dispatchEvent(new CustomEvent(id, { bubbles: true }));
	}

	function resetAnnotationPanels() {
		setForeValue("annotation", false);
		setForeValue("authority", false);
		setForeValue("occurrences", false);
		runForeAction("reset-panels");
		document.dispatchEvent(new CustomEvent("hide-authority", { bubbles: true }));
		currentEntityInfo = null;
		document.getElementById("annotation")?.setAttribute("hidden", "");
	}

	function closeAnnotationPanel() {
		resetAnnotationPanels();
	}

	function annotationSessionKey(docPath) {
		return `tei-publisher.annotations.session.${docPath}`;
	}

	function annotationDeclinedKey(docPath) {
		return `tei-publisher.annotations.declined.${docPath}`;
	}

	function clearAnnotationSession(docPath) {
		window.sessionStorage.removeItem(annotationSessionKey(docPath));
		window.sessionStorage.removeItem(annotationDeclinedKey(docPath));
	}

	function restoreAnnotations(doc, annotations) {
		console.log("loading annotations from local storage: %o", annotations);
		view.annotations = annotations;
		const history = window.localStorage.getItem(
			`tei-publisher.annotations.${doc.path}.history`,
		);
		if (history) {
			view.clearHistory(JSON.parse(history));
		}
		window.localStorage.removeItem(`tei-publisher.annotations.${doc.path}`);
		window.localStorage.removeItem(
			`tei-publisher.annotations.${doc.path}.history`,
		);
		preview(annotations);
	}

	// check if annotations were saved to local storage
	pbEvents.subscribe("pb-annotations-loaded", "transcription", () => {
		if (doc && doc.path) {
			const ranges = window.localStorage.getItem(
				`tei-publisher.annotations.${doc.path}`,
			);
			if (ranges) {
				const annotations = JSON.parse(ranges);
				if (annotations.length > 0) {
					const params = new URL(document.location).searchParams;
					const sessionKey = annotationSessionKey(doc.path);
					const declinedKey = annotationDeclinedKey(doc.path);
					if (params.has("apply")) {
						restoreAnnotations(doc, annotations);
					} else if (window.sessionStorage.getItem(declinedKey) === ranges) {
						// user declined restore for this local storage snapshot
					} else if (
						window.sessionStorage.getItem(sessionKey) === editorVisitId
					) {
						// in-editor page navigation within the same visit
					} else {
						document
							.getElementById("restore-dialog")
							.confirm()
							.then(() => {
								window.sessionStorage.removeItem(declinedKey);
								window.sessionStorage.setItem(sessionKey, editorVisitId);
								restoreAnnotations(doc, annotations);
							})
							.catch(() => {
								window.sessionStorage.setItem(declinedKey, ranges);
							});
					}
				}
			}
		}
	});

	/**
	 * Set every form field named in `data` to its corresponding value: a checkbox group gets
	 * `checked` toggled per matching value(s), anything else gets `.value` set and an "input"
	 * event dispatched (so e.g. the .form-ref field's own lookup-on-change listener still fires
	 * exactly as if the user had typed it). A key with no matching named field in the form is
	 * silently skipped, not an error - lets a `fields` mapping (see the tei-publisher-components
	 * Registry.buildProperties docs) name a property with no corresponding input for this
	 * annotation type without failing the whole update.
	 *
	 * With `createMissing` set, a hidden input is created for such a target first. The form
	 * template only declares the id field itself (see annotate-tei.html): which other targets an
	 * entity annotation gets is decided by the connectors' `fields` mapping, so those inputs only
	 * exist once a match actually produced a value for them. Creating them here keeps
	 * clearAuthorityFields() honest at the same time - it clears every named field in the
	 * container, so a value written for one match cannot linger after selecting another which has
	 * no such property.
	 *
	 * @param {Object} data the properties to write, name -> value
	 * @param {boolean} [createMissing] whether to create a hidden input for an unknown target
	 */
	function applyFieldValues(data, createMissing = false) {
		Object.keys(data).forEach((key) => {
			let field = form.querySelector(`[name="${key}"]`);
			if (!field && createMissing) {
				field = document.createElement("input");
				field.type = "hidden";
				field.name = key;
				(refInput[0]?.parentElement || form).appendChild(field);
			}
			if (field) {
				if (field.type === "checkbox") {
					const values = Array.isArray(data[key])
						? data[key]
						: data[key].split(/\s+/);
					form.querySelectorAll(`[name="${key}"]`).forEach((input) => {
						input.checked = values.indexOf(input.value) != -1;
					});
				} else {
					field.value = data[key];
					field.dispatchEvent(new Event("input"));
				}
			}
		});
	}

	/**
	 * Clear the authority form's identifier fields (the .form-ref input plus the hidden
	 * `key`/`gnd`/`link` ones next to it), then let listeners react as if the user had
	 * emptied them.
	 *
	 * Needed because a `fields` mapping only writes the targets it actually resolved for the
	 * *current* candidate: everything else would silently keep the value a previously selected
	 * match put there. Observed live as brand-new annotations inheriting key="Madrid" or
	 * key="Sailer-Hieronymus" from the entity selected before them (the "key" input is hidden,
	 * so the stale text was invisible until it ended up in the document).
	 */
	function clearAuthorityFields() {
		refInput.forEach((input) => {
			const container = input.parentElement;
			container.querySelectorAll("input, select, textarea").forEach((field) => {
				if (field.name) {
					field.value = "";
					field.dispatchEvent(new Event("input"));
				}
			});
		});
	}

	/**
	 * The id an annotation (or an occurrence record) stores, and the attribute holding it.
	 *
	 * `pb-view-annotate` exposes getId()/getIdAttribute() once the id attribute is configurable;
	 * a *released* build served from the CDN (this image can switch to that - see
	 * docker/README.md, "The self-hosted vs. CDN switch") does not. Falling back to the
	 * configured attribute is correct for such a build: it writes nothing else, so that is the
	 * only place its ids can be.
	 *
	 * @param {any} data properties of an annotation or of an occurrence
	 * @param {string} t the annotation type
	 */
	const idOf = (data, t) =>
		typeof view.getId === "function" ? view.getId(data, t) : data[view.getKey(t)];

	/**
	 * Show an existing annotation's id in the form's single visible id field even when the
	 * annotation stores it in a *different* attribute than the one this application writes.
	 *
	 * The field's `name` is the configured id attribute (the page template derives it), so the
	 * id has to be moved into that field for the user to see and edit it. save() moves it back
	 * to the attribute the annotation already uses - which is why editing never migrates a
	 * document from one convention (@key) to the other (@ref) or back. A document may have been
	 * written by another project, another collection, or before `key`/`label` were configurable.
	 *
	 * @param {string} type the annotation type
	 * @param {any} data properties of the annotation
	 */
	function syncIdAttribute(type, data) {
		const configured = view.getKey(type);
		idAttribute =
			typeof view.getIdAttribute === "function"
				? view.getIdAttribute(data, type)
				: configured;
		if (idAttribute === configured) {
			return;
		}
		form
			.querySelectorAll(`.annotation-form.${type} input[name="${idAttribute}"]`)
			.forEach((field) => {
				field.value = "";
			});
		const visible = form.querySelector(
			`.annotation-form.${type} input[name="${configured}"]`,
		);
		if (visible) {
			visible.value = idOf(data, type) || "";
		}
	}

	/**
	 * Display the main form
	 *
	 * @param {string} type the annotation type
	 * @param {any} data properties of the annotation (if any); used to prefill the form
	 */
	function showForm(type, data) {
		document.getElementById("annotation")?.removeAttribute("hidden");
		form.reset();
		refInput.forEach((input) => {
			input.dispatchEvent(new Event("input"));
		});
		if (autoSave) {
			saveBtn.style.display = "none";
		} else {
			saveBtn.style.display = "";
		}
		form.style.display = "";
		form.querySelectorAll(`.annotation-form:not(.${type})`).forEach((elem) => {
			elem.style.display = "none";
		});
		form.querySelectorAll(`.annotation-form.${type}`).forEach((elem) => {
			elem.style.display = "";
		});
		if (autoSave) {
			occurDiv.style.display = "";
		} else {
			occurDiv.style.display = "none";
			occurrences.innerHTML = "";
			document.querySelector("#occurrences .messages").innerHTML = "";
		}

		idAttribute = view.getKey(type);
		if (data) {
			applyFieldValues(data);
			syncIdAttribute(type, data);
			form
				.querySelectorAll("pb-repeat")
				.forEach((repeat) => repeat.setData(data));
		} else if (type === "edit") {
			form.querySelector(".annotation-form.edit [name=content]").value =
				selection;
		}
	}

	function hideForm({ closePanel = true } = {}) {
		if (closePanel) {
			closeAnnotationPanel();
		} else {
			form.style.display = "none";
		}
		occurDiv.style.display = "none";
	}

	/**
	 * The user selected an authority entry.
	 *
	 * @param {Object} properties the mapped properties from the pb-authority-select event (see
	 *   tei-publisher-components' Registry.buildProperties/parseFieldsConfig) - one entry per
	 *   configured `fields` target, e.g. {key: "Thurneysen-Eduard", ref: "kbga-actors-403"} rather
	 *   than always just a single bare id. Applied the same way showForm() already pre-fills an
	 *   existing annotation's fields, so every mapped property with a matching named input in the
	 *   current annotation-form gets written, not only the one reference/key field this used to be
	 *   hardcoded to.
	 */
	function authoritySelected(properties) {
		// Apply the mapped properties onto a clean slate (see clearAuthorityFields): only the
		// targets this particular candidate actually resolved are written, so any other
		// identifier the form still holds is by definition left over from an earlier selection.
		// Targets the form template does not declare are created as hidden inputs - which ones
		// exist depends entirely on the connectors' `fields` mapping, so the page cannot list
		// them up front.
		clearAuthorityFields();
		applyFieldValues(properties, true);

		if (autoSave) {
			save();
		}
	}

	/**
	 * Called if user selects or deselects an occurrence
	 *
	 * @param {any} data form data
	 * @param {any} o range data associated with the selected occurrence
	 * @param {boolean} inBatch true if this is a batch operation
	 * @returns
	 */
	function selectOccurrence(data, o, inBatch) {
		try {
			if (!o.annotated) {
				const teiRange = {
					type,
					properties: data,
					context: o.context,
					start: o.start,
					end: o.end,
					text: o.text,
				};
				return view.updateAnnotation(teiRange, inBatch);
			} else if (idOf(data, type) !== idOf(o, type)) {
				view.editAnnotation(o.textNode.parentNode, data);
			} else {
				view.deleteAnnotation(o.textNode.parentNode);
			}
		} catch (e) {
			console.error(e);
			return false;
		}
	}

	/**
	 * Search the text for other potential occurrences of an authority entry
	 *
	 * @param {any} info details of the selected authority entry
	 */
	function findOther(info) {
		let strings = "";
		if (info) {
			strings = info.strings || [];
			strings.push(text);
		} else {
			strings = [text];
		}
		try {
			const occur = view.search(type, strings);
			occurrences.innerHTML = "";
			document.querySelector("#occurrences .messages").innerHTML = "";
			occur.forEach((o) => {
				const li = document.createElement("li");
				const cb = document.createElement("input");
				cb.type = "checkbox";
				cb._options = o;
				cb._info = info;
				if (o.annotated && idOf(o, type) === info.id) {
					cb.setAttribute("checked", "checked");
				}
				cb.addEventListener("click", () => {
					const data = form.serializeForm();
					view.saveHistory();
					selectOccurrence(data, o);
					findOther(info);
				});

				li.appendChild(cb);
				const span = document.createElement("span");
				const occurrenceId = idOf(o, type);
				if (info.id && occurrenceId && occurrenceId !== info.id) {
					span.className = "id-warning";
				}
				span.innerHTML = o.kwic;
				li.appendChild(span);
				occurrences.appendChild(li);

				const mark = span.querySelector("mark");
				mark.addEventListener("mouseenter", () => {
					view.scrollTo(o);
				});
				mark.addEventListener("mouseleave", () => {
					view.hideMarker();
				});
			});
		} catch (e) {
			console.error(e);
		}
	}

	/**
	 * Apply the current annotation.
	 *
	 * @param {{ hideAfter?: boolean }} [options]
	 */
	function save({ hideAfter = false } = {}) {
		view.saveHistory();
		const data = form.serializeForm();
		form
			.querySelectorAll(`.annotation-form.${type} jinn-xml-editor`)
			.forEach((editor) => {
				const value = editor.content;
				if (value) {
					data[editor.getAttribute("name")] = value;
				}
			});
		// The visible id field is named after the configured attribute; an existing annotation
		// whose id lives elsewhere keeps it there (see syncIdAttribute). Handing the server only
		// the attribute the annotation actually has means every other attribute - including the
		// id/label one of the opposite convention - is preserved untouched.
		const configuredKey = view.getKey(type);
		if (activeSpan && idAttribute && idAttribute !== configuredKey && configuredKey in data) {
			data[idAttribute] = data[configuredKey];
			delete data[configuredKey];
		}
		if (hideAfter) {
			hideForm({ closePanel: true });
		}
		if (activeSpan) {
			window.pbEvents.emit("pb-edit-annotation", "transcription", {
				target: activeSpan,
				properties: data,
			});
		} else {
			try {
				const newSpan = view.addAnnotation({
					type,
					properties: data,
					before: emptyElement,
					position: elementPosition,
				});

				activeSpan = newSpan;
			} catch (e) {
				document.getElementById("runtime-error-dialog").show("Error", e);
			}
		}
	}

	/**
	 * Preview the current document with annotations merged in.
	 *
	 * @param {any} annotations the current list of annotations
	 */
	function preview(annotations, doStore, changeLog) {
		if (doStore) {
			resetAnnotationPanels();
		}
		const endpoint = document.querySelector("pb-page").getEndpoint();
		const doc = document.getElementById("document1");
		document.getElementById("output").code = "";

		const data = {
			annotations,
			log: changeLog,
		};
		return new Promise((resolve, reject) => {
			fetch(`${endpoint}/api/annotations/merge/${doc.path}`, {
				method: doStore ? "PUT" : "POST",
				mode: "cors",
				credentials: "same-origin",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify(data),
			})
				.then(async (response) => {
					if (response.ok) {
						return response.json();
					}
					await showSaveError(response);
					throw new Error(response.statusText);
				})
				.then((json) => {
					const changeList = document.getElementById("changes");
					changeList.innerHTML = "";
					document.getElementById("json").innerText = "";
					document.getElementById("output").code = json.content;
					if (doStore) {
						clearAnnotationSession(doc.path);
						window.localStorage.removeItem(
							`tei-publisher.annotations.${doc.path}`,
						);
						window.localStorage.removeItem(
							`tei-publisher.annotations.${doc.path}.history`,
						);
						view.clearHistory();
						hideForm();
						window.pbEvents.emit("pb-refresh", "transcription", {
							preserveScroll: true,
						});
					} else {
						document.getElementById("json").innerText = JSON.stringify(
							annotations,
							null,
							2,
						);
						json.changes.forEach((change) => {
							const pre = document.createElement("pb-code-highlight");
							pre.setAttribute("language", "xml");
							pre.textContent = change;
							changeList.appendChild(pre);
						});
					}
					resolve(json.content);
					fetch(
						`${endpoint}/api/preview?odd=${previewOdd}.odd&base=${encodeURIComponent(
							endpoint,
						)}%2F`,
						{
							method: "POST",
							mode: "cors",
							credentials: "same-origin",
							headers: {
								"Content-Type": "application/xml",
							},
							body: json.content,
						},
					)
						.then((response) => response.text())
						.then((html) => {
							const iframe = document.getElementById("html");
							iframe.srcdoc = html;
						});
				})
				.catch((err) => {
					if (err?.name === "TypeError") {
						showNetworkError();
					}
					reject(err);
				});
		});
	}

	/**
	 * Handler called if user clicks on an annotation action.
	 *
	 * @param {HTMLButton} button the button
	 * @returns
	 */
	function actionHandler(button) {
		if (selection) {
			type = button.getAttribute("data-type");
			elementPosition = "around";
			if (button.classList.contains("after")) {
				elementPosition = "after";
			}
			if (button.classList.contains("before")) {
				elementPosition = "before";
			}
			// if class contains 'before' or 'after' value, it's an empty element
			emptyElement = elementPosition == "before";
			if (button.classList.contains("toggle")) {
				save({ hideAfter: true });
				return;
			}
			resetAnnotationPanels();
			autoSave = false;
			if (button.classList.contains("authority")) {
				autoSave = true;
				window.pbEvents.emit("pb-authority-lookup", "transcription", {
					type,
					query: selection,
				});
			} else {
				runForeAction("show-annotation");
			}
			showForm(type);
			text = selection;
			activeSpan = null;
		}
		disableButtons(true);
	}

	/**
	 * Handler called if user clicks the mark-all occurrences button.
	 *
	 * @param {Event} ev event
	 */
	function markAll(ev) {
		ev.preventDefault();
		ev.stopPropagation();
		window.pbEvents.emit("pb-start-update", "transcription", {});
		const data = form.serializeForm();
		const checkboxes = document.querySelectorAll(
			"#occurrences li input[type='checkbox']:not([checked])",
		);
		if (checkboxes.length > 0) {
			view.saveHistory();
			try {
				checkboxes.forEach((cb) => {
					cb.checked = selectOccurrence(data, cb._options, true) !== null;
				});
				view.refreshMarkers();
			} catch (e) {
				console.error(e);
			}
			findOther(checkboxes[0]._info);
			preview(view.annotations);
		}
		window.pbEvents.emit("pb-end-update", "transcription", {});
	}

	/*
	 * Search entire collection for other occurrences
	 */
	function searchCollection(saveAll) {
		window.pbEvents.emit("pb-start-update", "transcription", {});
		const endpoint = document.querySelector("pb-page").getEndpoint();
		let strings = "";
		if (currentEntityInfo) {
			strings = currentEntityInfo.strings || [];
			strings.push(text);
		} else {
			strings = [text];
		}
		const doc = view.getDocument();
		const params = new URLSearchParams();
		params.set("type", type);
		params.set("properties", JSON.stringify(form.serializeForm()));
		params.set("exclude", doc.path);
		params.set("format", saveAll ? "annotations" : "offsets");
		strings.forEach((s) => params.append("string", s));

		fetch(
			`${endpoint}/api/nlp/strings/${doc.getCollection()}?${params.toString()}`,
			{
				method: "GET",
				mode: "cors",
				credentials: "same-origin",
			},
		)
			.then((response) => {
				window.pbEvents.emit("pb-end-update", "transcription", {});
				if (response.ok) {
					return response.json();
				}
			})
			.then((json) => {
				const docs = Object.keys(json);
				document.querySelector("#occurrences .messages").innerHTML = 
					`<pb-i18n key="annotations.other-occ1">Found matches in </pb-i18n> ${docs.length} <pb-i18n key="annotations.other-occ2">other documents</pb-i18n>`;				    
				if (saveAll) {
					saveOccurrences(json);
				} else {
					review(docs, json, strings, currentUser);
				}
			})
			.catch(() => window.pbEvents.emit("pb-end-update", "transcription", {}));
	}

	/**
	 * Save and merge all occurrences
	 *
	 */
	function saveOccurrences(data) {
		const endpoint = document.querySelector("pb-page").getEndpoint();
		window.pbEvents.emit("pb-start-update", "transcription", {});
		fetch(`${endpoint}/api/annotations/merge`, {
			method: "PUT",
			mode: "cors",
			credentials: "same-origin",
			headers: {
				"Content-Type": "application/json",
			},
			body: JSON.stringify(data),
		}).then(async (response) => {
			window.pbEvents.emit("pb-end-update", "transcription", {});
			if (response.ok) {
				reviewDialog.close();
				return;
			}
			await showSaveError(response);
			throw new Error(response.statusText);
		});
	}

	function checkNERAvailable() {
		const endpoint = document.querySelector("pb-page").getEndpoint();
		fetch(`${endpoint}/api/nlp/status`, {
			method: "GET",
			mode: "cors",
			credentials: "same-origin",
		})
			.then((response) => {
				if (response.ok) {
					document.getElementById("ner-action").style.display = "inline-block";
					response
						.json()
						.then((json) =>
							console.log(`NER: found spaCy version ${json.spacy_version}.`),
						);
				} else {
					console.error("NER endpoint not available");
				}
			})
			.catch(() => console.error("NER endpoint not available"));
	}

	function ner() {
		const endpoint = document.querySelector("pb-page").getEndpoint();
		fetch(`${endpoint}/api/nlp/status/models`, {
			method: "GET",
			mode: "cors",
			credentials: "same-origin",
		})
			.then((response) => {
				if (response.ok) {
					return response.json();
				}
			})
			.then((json) => {
				const list = [];
				json.forEach((item) => {
					list.push(`<paper-item>${item}</paper-item>`);
				});
				nerDialog.querySelector("paper-listbox").innerHTML = list.join("\n");
				nerDialog.open();
			});
	}

	function runNER() {
		const endpoint = document.querySelector("pb-page").getEndpoint();
		const cb = nerDialog.querySelector("paper-checkbox");
		let url;
		if (cb && cb.checked) {
			const lang = nerDialog.querySelector("paper-input").value;
			url = `${endpoint}/api/nlp/patterns/${doc.path}?lang=${lang}`;
		} else {
			const model = nerDialog.querySelector(
				"paper-dropdown-menu",
			).selectedItemLabel;
			console.log("Using model %s", model);
			url = `${endpoint}/api/nlp/entities/${doc.path}?model=${model}`;
		}
		window.pbEvents.emit("pb-start-update", "transcription", {});
		fetch(url, {
			method: "GET",
			mode: "cors",
			credentials: "same-origin",
		})
			.then((response) => {
				if (response.ok) {
					return response.json();
				}
			})
			.then((json) => {
				view.annotations = json[doc.path];
				window.pbEvents.emit("pb-end-update", "transcription", {});
				preview(view.annotations);
			});
	}

	hideForm();

	// apply annotation action
	saveBtn.addEventListener("click", () => save({ hideAfter: true }));

	const nerActionButton = document.getElementById("ner-action");
	if (nerActionButton) {
		nerActionButton.addEventListener("click", () => {
			if (view.annotations.length > 0) {
				document.getElementById("ner-denied-dialog").show();
			} else {
				ner();
			}
		});
	}

	const nerRunButton = document.getElementById("ner-run");
	if (nerRunButton) {
		document
			.getElementById("ner-run")
			.addEventListener("click", () => runNER());
	}

	// reload source TEI, discarding current annotations
	document.getElementById("reload-all").addEventListener("click", () => {
		function reload() {
			window.pbEvents.emit("pb-refresh", "transcription", {
				preserveScroll: true,
			});
			hideForm();
			resetAnnotationPanels();
		}
		if (view.annotations.length > 0) {
			document.getElementById("confirm-reload-dialog").confirm().then(reload);
		} else {
			reload();
		}
	});
	// reload the preview action
	document
		.getElementById("reload-preview")
		.addEventListener("click", () => preview(view.annotations));
	// undo action
	document.getElementById("undo-history").addEventListener("click", () => {
		hideForm();
		view.popHistory();
	});

	// ---- START: save and export ----

	// save document action
	const saveDocBtn = document.getElementById("document-save");
	saveDocBtn.addEventListener("click", () => {
		if (trackHistory) {
			document.dispatchEvent(
				new CustomEvent("pb-before-save", {
					detail: {
						user: currentUser,
						export: false,
					},
				}),
			);
			setTimeout(
				() =>
					// This event opened the save dialog. Make sure it is scrolled into view.
					document.getElementById("commit").scrollIntoView(),
				100,
			);
		} else {
			preview(view.annotations, true);
		}
	});
	if (saveDocBtn.dataset.shortcut) {
		window.hotkeys(saveDocBtn.dataset.shortcut, () =>
			preview(view.annotations, true),
		);
	}

	function _saveOrExport(exportFile = false, details) {
		if (exportFile) {
			const doc = document.getElementById("document1");
			getNewFileHandle(doc.getFileName()).then((fh) => {
				if (verifyPermission(fh, true)) {
					preview(view.annotations, true, details).then((xml) => {
						writeFile(fh, xml);
					});
				} else {
					alert("Permission denied to store files locally");
				}
			});
		} else {
			preview(view.annotations, true, details);
		}
	}

	document.getElementById("commit").addEventListener("pb-commit", (ev) => {
		const exportFile = ev.detail.export === "true";
		if (ev.detail.message !== "") {
			_saveOrExport(exportFile, {
				user: ev.detail.user,
				message: ev.detail.message,
				status: ev.detail.status,
			});
		} else {
			_saveOrExport(exportFile);
		}
	});

	// save and download merged TEI to local file
	const downloadBtn = document.getElementById("document-download");
	if ("showSaveFilePicker" in window) {
		downloadBtn.addEventListener("click", () => {
			if (trackHistory) {
				document.dispatchEvent(
					new CustomEvent("pb-before-save", {
						detail: {
							user: currentUser,
							export: true,
						},
					}),
				);
				setTimeout(
					() =>
						// This event opened the save dialog. Make sure it is scrolled into view.
						document.getElementById("commit").scrollIntoView(),
					100,
				);
			} else {
				_saveOrExport(true);
			}
		});
	} else {
		downloadBtn.style.display = "none";
	}
	// ---- END: save and export ----

	// mark-all occurrences action
	const markAllBtn = document.getElementById("mark-all");
	if (markAllBtn.dataset.shortcut) {
		window.hotkeys(markAllBtn.dataset.shortcut, markAll);
	}
	markAllBtn.addEventListener("click", markAll);

	// search occurrences across entire collection
	const searchBtn = document.getElementById("search-collection");
	searchBtn.addEventListener("click", () => {
		searchCollection(false);
	});

	const searchSaveBtn = document.getElementById("save-all");
	searchSaveBtn.addEventListener("click", () => {
		searchCollection(true);
	});

	// display configured keyboard shortcuts on mouseover
	document.addEventListener(
		"pb-page-ready",
		() => {
			document.querySelectorAll("[data-shortcut]").forEach((elem) => {
				const shortcut = elem.dataset.shortcut;
				const keys = shortcut.split(/\s*,\s*/);
				let output = keys[0];
				if (navigator.userAgent.indexOf("Mac OS X") === -1) {
					output = keys[1];
				}
				const title = elem.getAttribute("title") || "";
				elem.title = `${title} [${output.replaceAll("+", " ")}]`;
			});
			checkNERAvailable();
		},
		{
			once: true,
		},
	);

	// todo: what's this for? -> fishes the type and query params from iron-form and opens dialog
	document.querySelectorAll('.form-ref [slot="prefix"]').forEach((elem) => {
		elem.addEventListener("click", () => {
			window.pbEvents.emit("pb-authority-lookup", "transcription", {
				type,
				query: text,
			});
			// todo:
			// authorityDialog.open();
			window.pbEvents.emit("show-annotation", "transcription", {});
		});
	});

	/**
	 * Reference changed: update authority information and search for other occurrences
	 */
	refInput.forEach((input) => {
		input.addEventListener("input", () => {
			const ref = input.value;
			const authorityInfo =
				input.parentElement.querySelector(".authority-info");
			if (ref && ref.length > 0) {
				setStatusMessage(authorityInfo, "annotations.loading", `${ref}...`);
				document
					.querySelector("pb-authority-lookup")
					.lookup(type, input.value, authorityInfo)
					.then((info) => {
                        const editButton = document.getElementById("edit-entity");
                        if (editButton) {
                            document.getElementById("edit-entity").style.display = info.editable
                                ? "block"
                                : "none";
                        }
						currentEntityInfo = info;
						findOther(info);
					})
					.catch((msg) => {
						setStatusMessage(authorityInfo, "annotations.loading-failed", `${ref}: ${msg}`);
					});
			} else {
				authorityInfo.innerHTML = "";
			}
		});
	});

	const editEntity = document.getElementById("edit-entity");
	editEntity?.addEventListener("click", () => {
		const ref = editEntity.parentNode.parentNode.querySelector(".form-ref");
		document.dispatchEvent(
			new CustomEvent("pb-authority-edit-entity", {
				detail: { id: ref.value, type },
			}),
		);
	});

	const authEditor = document.getElementById("authority-editor");
	authEditor.addEventListener("geolocation", (ev) => {
		const coords = ev.detail.coordinates.split(/\s+/);

		pbEvents.ifReady(document.querySelector("pb-leaflet-map")).then(() =>
			pbEvents.emit("pb-geolocation", null, {
				coordinates: {
					latitude: coords[0],
					longitude: coords[1],
				},
				label: ev.detail.name,
				clear: true,
			}),
		);
	});

	/**
	 * Handle click on one of the toolbar buttons for adding a new annotation.
	 */
	document.querySelectorAll(".annotation-action").forEach((button) => {
		const shortcut = button.getAttribute("data-shortcut");
		if (shortcut) {
			window.hotkeys(shortcut, (ev) => {
				ev.preventDefault();
				ev.stopPropagation();
				actionHandler(button);
			});
		}
		button.addEventListener("click", () => {
			actionHandler(button);
		});
	});

	/**
	 * handle button to toggle the tabcontainer to display at the bottom of the window versus on the right side
	 */
	document.querySelector("#toggle-markup").addEventListener("click", (ev) => {
		const markupPanel = document.querySelector("#markupPanel");
		if (markupPanel.classList.contains("on")) {
			markupPanel.classList.remove("on");
			ev.target.setAttribute("icon", "icons:visibility-off");
		} else {
			markupPanel.classList.add("on");
			ev.target.setAttribute("icon", "icons:visibility");
			preview(view.annotations);
		}
	});

	window.pbEvents.subscribe("pb-login", null, (ev) => {
		currentUser = ev.detail.user;
	});
	window.pbEvents.subscribe("pb-authority-select", "transcription", (ev) =>
		authoritySelected(ev.detail.properties),
	);
	// Opening the "create new entry" editor: clear the identifier fields immediately, so the
	// entry being created cannot inherit the label/ids of whichever match was selected before.
	// The new entry's own id is applied again when the editor reports "authority-created".
	window.pbEvents.subscribe("pb-authority-new-entity", "transcription", () =>
		clearAuthorityFields(),
	);
	// authority-created only ever carries a single new entity id (from the person/place/
	// organization/work "create new entry" editor forms - see e.g. person-editor.html's
	// <fx-dispatch name="authority-created"><fx-property name="ref" .../>), not a full mapped
	// properties object the way pb-authority-select does. Write it under whichever field name is
	// actually configured as the reference/key field (read directly off the .form-ref input
	// itself, same one refInput/applyFieldValues already targets) rather than hardcoding "ref"
	// again, so a newly-created local entity ends up in the exact same output attribute a
	// reconciled match's id would.
	document.addEventListener("authority-created", (ev) => {
		const properties = {};
		if (refInput.length > 0) {
			properties[refInput[0].name] = ev.detail.ref;
		}
		authoritySelected(properties);
	});

	window.pbEvents.subscribe("pb-selection-changed", "transcription", (ev) => {
		disableButtons(!ev.detail.hasContent, ev.detail.range);
		if (ev.detail.hasContent) {
			selection = ev.detail.range
				.cloneContents()
				.textContent.replace(/\s+/g, " ");
		}
	});
	/* Annotations changed: reload the preview panels */
	window.pbEvents.subscribe("pb-annotations-changed", "transcription", (ev) => {
		const doc = view.getDocument();
		if (doc && doc.path) {
			window.sessionStorage.removeItem(annotationDeclinedKey(doc.path));
			window.sessionStorage.setItem(
				annotationSessionKey(doc.path),
				editorVisitId,
			);
			window.localStorage.setItem(
				`tei-publisher.annotations.${doc.path}`,
				JSON.stringify(ev.detail.ranges),
			);
		}
	});
	window.pbEvents.subscribe("pb-annotations-history", "transcription", (ev) => {
		const doc = view.getDocument();
		if (doc && doc.path) {
			window.localStorage.setItem(
				`tei-publisher.annotations.${doc.path}.history`,
				JSON.stringify(view.getHistory()),
			);
		}
	});

	window.pbEvents.subscribe("pb-annotation-edit", "transcription", (ev) => {
		activeSpan = ev.detail.target;
		text = activeSpan.textContent.replace(/\s+/g, " ");
		type = ev.detail.type;
		resetAnnotationPanels();
		autoSave = false;
		const trigger = document.querySelector(`[data-type=${type}]`);
		if (trigger && trigger.classList.contains("authority")) {
			autoSave = true;
			window.pbEvents.emit("pb-authority-lookup", "transcription", {
				type,
				query: text,
			});
		} else {
			runForeAction("show-annotation");
		}
		window.pbEvents.emit("annotation-edit", "transcription", {
			ref: idOf(ev.detail.properties, type) || "",
		});

		showForm(type, ev.detail.properties);
	});

	/*
	document.addEventListener("show-annotation-form", (ev) => {
		showForm('edit');
	});
*/

	window.pbEvents.subscribe("pb-annotation-detail", "transcription", (ev) => {
		switch (ev.detail.type) {
			case "note":
				const data = JSON.parse(ev.detail.span.dataset.annotation);
				// Plain document text (the ODD's own [[note]] template interpolation), not
				// pre-sanitized markup - textContent, not innerHTML, so a note containing
				// "<"/">"/"&" characters can't be interpreted as HTML.
				ev.detail.container.textContent = data.properties.note;
				ev.detail.ready();
				break;
			default:
				document
					.querySelector("pb-authority-lookup")
					.lookup(ev.detail.type, ev.detail.id, ev.detail.container)
					.then(() => ev.detail.ready())
					.catch((msg) => {
						const div = document.createElement("div");
						const h = document.createElement("h3");
						if (msg) {
							h.textContent = msg;
						} else {
							const i18n = document.createElement("pb-i18n");
							i18n.setAttribute("key", "annotations.not-found");
							h.appendChild(i18n);
						}
						div.appendChild(h);
						const pre = document.createElement("pre");
						pre.className = "error-notFound";
						const json = JSON.parse(ev.detail.span.dataset.annotation);
						pre.innerText = JSON.stringify(json, null, 2);
						div.appendChild(pre);
						ev.detail.container.innerHTML = "";
						ev.detail.container.appendChild(div);
						ev.detail.ready();
					});
				break;
		}
	});

	window.pbEvents.subscribe("pb-annotation-colors", "transcription", (ev) => {
		const colors = ev.detail.colors;
		const styles = [];
		colors.forEach((color, type) => {
			styles.push(`
				.annotation-action[data-type=${type}] {
					color: ${color.color};
				}
			`);
		});

		let css = document.head.querySelector("#annotation_colors");
		if (!css) {
			css = document.createElement("style");
			css.id = "annotation_colors";
			document.head.appendChild(css);
		}
		css.innerHTML = styles.join("\n");
	});

	// wire the ODD selector for the preview
	const oddSelector = document.querySelector("pb-select-odd");
	oddSelector.odd = previewOdd;
	window.pbEvents.subscribe("pb-refresh", "preview", (ev) => {
		previewOdd = ev.detail.odd;
		preview(view.annotations);
	});
});
