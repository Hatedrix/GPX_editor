/**
 * Guardado en el dispositivo (IndexedDB). Nada sale del navegador.
 * tracks: { key, name, raw }  ·  edits: { key, name, edits, savedAt }
 */
const storage = {
    db: null,

    open() {
        this.db = this.db || new Promise((resolve, reject) => {
            const req = indexedDB.open('gpx-editor', 1);
            req.onupgradeneeded = () => {
                req.result.createObjectStore('tracks', { keyPath: 'key' });
                req.result.createObjectStore('edits', { keyPath: 'key' });
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
        return this.db;
    },

    /** Ejecuta fn dentro de una transacción y espera a que quede escrita. */
    async run(mode, fn) {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(['tracks', 'edits'], mode);
            const req = fn(tx.objectStore('tracks'), tx.objectStore('edits'));
            tx.oncomplete = () => resolve(req && req.result);
            tx.onerror = tx.onabort = () => reject(tx.error);
        });
    },

    /** Identifica una ruta por su nombre y contenido (FNV-1a). */
    keyFor(name, raw) {
        let h = 0x811c9dc5;
        const text = name + '\n' + raw;
        for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
        return `${(h >>> 0).toString(16)}-${raw.length}`;
    },

    saveTrack(key, name, raw) { return this.run('readwrite', tracks => tracks.put({ key, name, raw })); },
    saveEdits(key, name, edits) { return this.run('readwrite', (_, e) => e.put({ key, name, edits, savedAt: Date.now() })); },
    getTrack(key) { return this.run('readonly', tracks => tracks.get(key)); },
    getEdits(key) { return this.run('readonly', (_, e) => e.get(key)); },
    async list() { return (await this.run('readonly', (_, e) => e.getAll())).sort((a, b) => b.savedAt - a.savedAt); },
    remove(key) { return this.run('readwrite', (tracks, e) => { tracks.delete(key); e.delete(key); }); },
};
