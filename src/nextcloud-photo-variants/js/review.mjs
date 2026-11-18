// node_modules/@nextcloud/router/dist/index.mjs
function _generateUrlPath(url, params, options) {
  const allOptions = { escape: true, ...options || {} };
  const _build = function(text, vars) {
    vars = vars || {};
    return text.replace(/{([^{}]*)}/g, function(a, b) {
      const r = vars[b];
      if (allOptions.escape) {
        return typeof r === "string" || typeof r === "number" ? encodeURIComponent(r.toString()) : encodeURIComponent(a);
      } else {
        return typeof r === "string" || typeof r === "number" ? r.toString() : a;
      }
    });
  };
  if (url.charAt(0) !== "/") {
    url = "/" + url;
  }
  return _build(url, params || {});
}
function generateUrl(url, params, options) {
  const allOptions = { noRewrite: false, ...options || {} };
  ensureBaseUrlInNonDomEnvironment(allOptions);
  const baseOrRootURL = options?.baseURL ?? getRootUrl();
  if (!allOptions.noRewrite && typeof window !== "undefined" && window.OC?.config?.modRewriteWorking === true) {
    return baseOrRootURL + _generateUrlPath(url, params, options);
  }
  return baseOrRootURL + "/index.php" + _generateUrlPath(url, params, options);
}
function getRootUrl() {
  ensureDomEnvironment();
  let webroot = window._oc_webroot;
  if (typeof webroot === "undefined") {
    webroot = location.pathname;
    const pos = webroot.indexOf("/index.php/");
    if (pos !== -1) {
      webroot = webroot.slice(0, pos);
    } else {
      const index = webroot.indexOf("/", 1);
      webroot = webroot.slice(0, index > 0 ? index : void 0);
    }
  }
  return webroot;
}
function ensureDomEnvironment() {
  if (typeof window === "undefined") {
    throw new Error("This function is only available in a DOM environment");
  }
}
function ensureBaseUrlInNonDomEnvironment(options) {
  if (typeof window === "undefined" && !options?.baseURL) {
    throw new Error("This function requires baseURL option to be provided in non-DOM environments");
  }
}

// src/variants-ui.js
function formatFileSize(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size < 0) return "Unknown size";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unit = size < 1e3 ? 0 : Math.min(Math.floor(Math.log(size) / Math.log(1e3)), units.length - 1);
  const value = size / 1e3 ** unit;
  return `${new Intl.NumberFormat(void 0, { maximumFractionDigits: unit === 0 ? 0 : value < 10 ? 2 : 1 }).format(value)} ${units[unit]}`;
}
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}
async function api(path, data, signal) {
  const response = await fetch(generateUrl(`/apps/photo_variants${path}`), {
    method: data ? "POST" : "GET",
    credentials: "same-origin",
    signal,
    headers: { Accept: "application/json", ...data ? {
      "Content-Type": "application/json",
      requesttoken: globalThis.OC?.requestToken || document.head?.dataset.requesttoken || ""
    } : {} },
    ...data ? { body: JSON.stringify(data) } : {}
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || "Unable to load photo variants");
  return result;
}
function button(label, action, className) {
  const element = node("button", label, className);
  element.type = "button";
  element.addEventListener("click", action);
  return element;
}
function openDialog(title) {
  const dialog = node("dialog", null, "pv-dialog");
  dialog.setAttribute("aria-label", title);
  const header = node("header");
  header.append(node("h2", title), button("Close", () => dialog.close()));
  dialog.append(header);
  dialog.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      dialog.close();
    }
  });
  dialog.addEventListener("keyup", (event) => event.stopPropagation());
  const previous = document.activeElement;
  const escape = (event) => {
    const open = [...document.querySelectorAll("dialog.pv-dialog[open]")];
    if (event.key === "Escape" && open.at(-1) === dialog) {
      event.preventDefault();
      event.stopImmediatePropagation();
      dialog.close();
    }
  };
  document.addEventListener("keydown", escape, true);
  dialog.addEventListener("close", () => {
    document.removeEventListener("keydown", escape, true);
    dialog.remove();
    if (previous?.isConnected) previous.focus();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
function photoCard(photo, preferred = false) {
  const card = node("article", null, "pv-photo");
  const image = node("img");
  image.src = photo.preview;
  image.alt = photo.name;
  image.loading = "lazy";
  const zoom = button("", () => {
    const dialog = openDialog(photo.name);
    const large = node("img", null, "pv-large-image");
    large.src = photo.preview;
    large.alt = photo.name;
    dialog.append(large, node("p", photo.path));
  }, "pv-preview-button");
  zoom.setAttribute("aria-label", `Enlarge ${photo.name}`);
  zoom.append(image);
  image.addEventListener("error", () => {
    zoom.replaceChildren(node("span", "Preview unavailable \u2014 original is still downloadable"));
  }, { once: true });
  card.append(zoom, node("h3", photo.name));
  if (preferred) card.append(node("strong", "Displayed version", "pv-badge"));
  const size = node("p", `${photo.isRaw ? "RAW \xB7 " : ""}${photo.format} \xB7 ${formatFileSize(photo.size)}`);
  size.title = `${new Intl.NumberFormat().format(photo.size)} bytes`;
  card.append(size);
  if (photo.width && photo.height) card.append(node("p", `${photo.width} \xD7 ${photo.height}`));
  if (photo.captureTime) card.append(node("p", new Date(photo.captureTime * 1e3).toLocaleString()));
  card.append(node("p", photo.path, "pv-path"));
  const download = node("a", photo.isRaw ? "Download original RAW" : "Download this version");
  download.href = photo.download;
  download.download = photo.name;
  card.append(download);
  return card;
}
async function showStack(fileId) {
  const dialog = openDialog("Photo variants");
  const content = node("div", "Loading variants\u2026");
  dialog.append(content);
  let stack;
  let busy = false;
  const render = () => {
    content.replaceChildren(node("p", "Every file is preserved. Changing the displayed version updates the gallery after refresh."));
    const grid = node("div", null, "pv-grid");
    for (const photo of stack.members) {
      const card = photoCard(photo, photo.id === stack.preferredId);
      if (photo.canPrefer && photo.id !== stack.preferredId) card.append(button("Display this version", () => change("prefer", photo.id)));
      if (photo.id !== stack.preferredId) card.append(button("Unlink from stack", () => change("unlink", stack.preferredId, photo.id)));
      grid.append(card);
    }
    content.append(grid);
    const review = node("a", "Review suggested variants");
    review.href = generateUrl("/apps/photo_variants/");
    content.append(review);
  };
  const change = async (action, preferredId, removeId = 0) => {
    if (busy) return;
    if (action === "unlink" && !window.confirm("Unlink this version? Both files will remain, and it will appear separately in the gallery.")) return;
    busy = true;
    for (const control of content.querySelectorAll("button")) control.disabled = true;
    try {
      stack = await api(`/stacks/${fileId}`, { revision: stack.revision, action, preferredId, removeId });
      fileId = stack.preferredId;
      if (!dialog.isConnected) return;
      render();
      dialog.querySelector("header button")?.focus();
      document.dispatchEvent(new CustomEvent("photo-variants:changed"));
    } catch (error) {
      if (dialog.isConnected) content.prepend(node("p", error.message, "pv-error"));
    } finally {
      busy = false;
      for (const control of content.querySelectorAll("button")) control.disabled = false;
    }
  };
  try {
    stack = await api(`/stacks/${fileId}`);
    if (dialog.isConnected) render();
  } catch (error) {
    if (dialog.isConnected) content.textContent = error.message;
  }
}

// src/review.js
var root = document.getElementById("pv-review-app");
var status = "pending";
var offset = 0;
var generation = 0;
var toolbar = node("div", null, "pv-toolbar");
var filter = node("select");
filter.setAttribute("aria-label", "Review status");
for (const [value, label] of [["pending", "Suggested"], ["skipped", "Skipped"], ["rejected", "Different photos"], ["confirmed", "Confirmed suggestions"]]) {
  const option = node("option", label);
  option.value = value;
  filter.append(option);
}
filter.addEventListener("change", () => {
  status = filter.value;
  offset = 0;
  void load();
});
toolbar.append(filter, button("Refresh", () => {
  offset = 0;
  void load();
}));
var progress = node("p");
var message = node("p", null, "pv-message");
var list = node("div");
var navigation = node("div", null, "pv-toolbar");
root.replaceChildren(toolbar, progress, message, list, navigation);
function suggestion(item) {
  const card = node("section", null, "pv-suggestion");
  card.dataset.reviewKey = `${item.a.id}:${item.b.id}`;
  card.append(
    node("h2", status === "pending" ? "Possible versions of the same photo" : "Reviewed suggestion"),
    node("p", `${item.reason}. Visual fingerprint difference: ${item.distance}/64 bits. This is a suggestion, not proof.`)
  );
  const grid = node("div", null, "pv-grid");
  const members = [...new Map([...item.left.members, ...item.right.members].map((photo) => [photo.id, photo])).values()];
  const groupName = `preferred-${item.a.id}-${item.b.id}`;
  let preferredId = members.find((photo) => photo.canPrefer)?.id || 0;
  for (const photo of members) {
    const member = photoCard(photo);
    if (status === "pending" && photo.canPrefer) {
      const label = node("label", null, "pv-preference");
      const radio = node("input");
      radio.type = "radio";
      radio.name = groupName;
      radio.value = String(photo.id);
      radio.checked = preferredId === photo.id;
      radio.addEventListener("change", () => {
        preferredId = photo.id;
      });
      label.append(radio, document.createTextNode(" Display this version after linking"));
      member.append(label);
    }
    grid.append(member);
  }
  card.append(grid);
  const actions = node("div", null, "pv-toolbar");
  const decide = async (action) => {
    for (const control of card.querySelectorAll("button, input")) control.disabled = true;
    try {
      await api("/suggestions", {
        a: item.a.id,
        b: item.b.id,
        etagA: item.a.etag,
        etagB: item.b.etag,
        revisionA: item.left.revision,
        revisionB: item.right.revision,
        action,
        preferredId
      });
      offset = 0;
      await load();
    } catch (error) {
      card.prepend(node("p", error.message, "pv-error"));
      for (const control of card.querySelectorAll("button, input")) control.disabled = false;
    }
  };
  if (status === "pending") actions.append(
    button("Link as variants", () => decide("confirm"), "primary"),
    button("Different photos", () => decide("reject")),
    button("Skip", () => decide("skip"))
  );
  else if (status === "confirmed") actions.append(button("View stack", () => showStack(item.a.id)));
  else actions.append(button("Review again", () => decide("restore")));
  card.append(actions);
  return card;
}
async function load() {
  const request = ++generation;
  message.textContent = "Loading\u2026";
  try {
    const data = await api(`/suggestions?status=${status}&offset=${offset}`);
    if (request !== generation) return;
    list.replaceChildren(...data.items.map(suggestion));
    message.textContent = data.items.length ? `${data.items.length} suggestions on this page. Linking never deletes files.` : data.hasMore ? "No current suggestions on this page. Continue to the next page." : "No suggestions here. New matches appear as background indexing progresses.";
    progress.textContent = `${data.detector.indexed || 0} images processed${data.detector.unavailable ? ` \xB7 ${data.detector.unavailable} previews unavailable` : ""}. ${data.detector.initialIndexComplete ? "Initial index complete." : "Background indexing continues."}`;
    navigation.replaceChildren();
    if (offset > 0) navigation.append(button("Previous", () => {
      offset = Math.max(0, offset - 25);
      void load();
    }));
    if (data.hasMore) navigation.append(button("Next", () => {
      offset = data.nextOffset;
      void load();
    }));
  } catch (error) {
    if (request === generation) message.textContent = error.message;
  }
}
void load();
/*! For license information please see review.mjs.LEGAL.txt */
