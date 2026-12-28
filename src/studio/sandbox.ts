/**
 * The preview frame's sandbox attribute: scripts only. No same-origin (the page gets an opaque
 * origin and cannot reach this app's cookies, storage or DOM), no popups, forms, top navigation,
 * modals or downloads. In its own file so the Studio shell's browser code can use it without
 * carrying the page renderer.
 */
export const SANDBOX = "allow-scripts";
