// Helper runs the lobby in a child frame. WebKit may resolve root-relative
// imports in a constructed function against the frame's blob, not the page.
// Resolve fixed module paths on the Tavern page and import in that same realm
// so chat, settings and the browser's module registry are shared with Tavern.
export function tavernModules(host,...paths){
 const base=host.location.href;
 const load=host.Function('url','return import(url)');
 return Promise.all(paths.map(path=>load(new URL(path,base).href)));
}
