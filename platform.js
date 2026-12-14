const host = window.chrome?.webview;
const pending = new Map();
let number = 0;
const dbName = 'quaderno-matematico';

host?.addEventListener('message', ({ data }) => {
  const request = pending.get(data.id);
  if (!request) return;
  pending.delete(data.id);
  if (data.error) request.reject(Error(data.error));
  else request.resolve(data.result);
});

export const native = !!host;

export function request(action, payload = {}) {
  const id = ++number;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    host.postMessage({ id, action, ...payload });
  });
}

let dbPromise;
function database() {
  dbPromise ??= new Promise((resolve, reject) => {
    const open = indexedDB.open(dbName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('local');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  return dbPromise;
}

export async function localData(key, value) {
  const db = await database();
  const writing = value !== undefined;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('local', writing ? 'readwrite' : 'readonly');
    const store = transaction.objectStore('local');
    const operation = writing ? store.put(value, key) : store.get(key);
    transaction.oncomplete = () => resolve(operation.result);
    transaction.onabort = () => reject(transaction.error);
    transaction.onerror = () => reject(transaction.error);
  });
}

export async function digest(pin) {
  const data = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pin));
  return [...new Uint8Array(data)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export function download(data, fileName) {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

