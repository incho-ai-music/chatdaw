const DB_NAME = "music-cursor-audio";
const STORE = "blobs";

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

async function transaction(mode, apply) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      let value;
      tx.oncomplete = () => resolve(value);
      tx.onabort = () => reject(tx.error || new Error("音频存储事务已取消"));
      tx.onerror = () => {};
      try { apply(tx.objectStore(STORE), result => { value = result; }); }
      catch (error) { tx.abort(); reject(error); }
    });
  } finally { db.close(); }
}

export function audioStorageKey(file) {
  return file?.storageKey || file?.id;
}

export function idbPut(key, blob) {
  return idbPutBatch([{ key, blob }]);
}

export function idbPutBatch(entries) {
  if (!entries.length) return Promise.resolve();
  return transaction("readwrite", store => entries.forEach(({ key, blob }) => store.put(blob, key)));
}

export function idbGet(key) {
  return transaction("readonly", (store, setValue) => {
    const request = store.get(key);
    request.onsuccess = () => setValue(request.result || null);
  });
}

export function idbDel(key) {
  return idbDeleteBatch([key]);
}

export function idbDeleteBatch(keys) {
  if (!keys.length) return Promise.resolve();
  return transaction("readwrite", store => keys.forEach(key => store.delete(key)));
}
