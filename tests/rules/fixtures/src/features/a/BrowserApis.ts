export const load = () => fetch('/example');
export const open = () => window.indexedDB;
export const list = () => caches.keys();
