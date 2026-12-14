// Installed windows and browser tabs can share the same cookie jar.
// Select the session for this window, even when the app is installed elsewhere.
export function isStandalone() {
  return navigator.standalone === true ||
    Boolean(window.matchMedia?.("(display-mode: standalone)")?.matches);
}

export function campusUrl(path) {
  if (!isStandalone()) return path;
  return path + (path.includes("?") ? "&" : "?") + "campus_app=1";
}
