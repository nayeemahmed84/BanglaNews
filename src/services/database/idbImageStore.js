import { DatabaseError } from './errors.js';

export const DEFAULT_IDB_NAME = 'BanglaNews_SQLite';
export const DEFAULT_IDB_STORE = 'database';
export const DEFAULT_IDB_KEY = 'banglanews.db';
const IDB_VERSION = 1;

/**
 * IndexedDB persistence layer for the single exported SQLite binary image.
 * Application tables and rows are never stored as separate IndexedDB records.
 */
export class IndexedDbImageStore {
    constructor({
        dbName = DEFAULT_IDB_NAME,
        storeName = DEFAULT_IDB_STORE,
        key = DEFAULT_IDB_KEY,
        indexedDBFactory = null,
    } = {}) {
        this.dbName = dbName;
        this.storeName = storeName;
        this.key = key;
        this.indexedDBFactory = indexedDBFactory;
        this.db = null;
    }

    _getFactory() {
        const factory = this.indexedDBFactory ?? (typeof globalThis !== 'undefined' ? globalThis.indexedDB : null);
        if (!factory || typeof factory.open !== 'function') {
            throw new DatabaseError(
                'IndexedDB is unavailable in this browser environment. Persistent SQLite storage cannot initialize.',
                { code: 'DB_STORAGE_UNAVAILABLE' }
            );
        }
        return factory;
    }

    async open() {
        if (this.db) {
            return this.db;
        }
        const factory = this._getFactory();

        this.db = await new Promise((resolve, reject) => {
            let request;
            try {
                request = factory.open(this.dbName, IDB_VERSION);
            } catch (err) {
                reject(
                    new DatabaseError(
                        'Failed to open IndexedDB for SQLite persistence. Check browser storage permissions or private browsing mode.',
                        { code: 'DB_INIT_FAILED', cause: err }
                    )
                );
                return;
            }

            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                if (!db.objectStoreNames.contains(this.storeName)) {
                    db.createObjectStore(this.storeName);
                }
            };

            request.onsuccess = (event) => {
                const db = event.target.result;
                db.onversionchange = () => {
                    db.close();
                    this.db = null;
                };
                resolve(db);
            };

            request.onerror = (event) => {
                reject(
                    new DatabaseError(
                        'Failed to open IndexedDB for SQLite persistence. Browser storage may be blocked or corrupted.',
                        { code: 'DB_INIT_FAILED', cause: event.target?.error }
                    )
                );
            };

            request.onblocked = () => {
                reject(
                    new DatabaseError(
                        'IndexedDB upgrade is blocked by another open tab. Close other tabs and reload.',
                        { code: 'DB_INIT_BLOCKED' }
                    )
                );
            };
        });

        return this.db;
    }

    async readImage() {
        const db = await this.open();
        return new Promise((resolve, reject) => {
            try {
                const tx = db.transaction([this.storeName], 'readonly');
                const store = tx.objectStore(this.storeName);
                const req = store.get(this.key);

                req.onsuccess = () => {
                    const value = req.result;
                    if (value == null) {
                        resolve(null);
                        return;
                    }
                    if (value instanceof Uint8Array) {
                        resolve(value);
                        return;
                    }
                    if (value instanceof ArrayBuffer) {
                        resolve(new Uint8Array(value));
                        return;
                    }
                    if (ArrayBuffer.isView(value)) {
                        resolve(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
                        return;
                    }
                    reject(
                        new DatabaseError('Stored SQLite image in IndexedDB has an unexpected format.', {
                            code: 'DB_IMAGE_CORRUPT',
                        })
                    );
                };

                req.onerror = () => {
                    reject(
                        new DatabaseError('Failed to read persisted SQLite database image from IndexedDB.', {
                            code: 'DB_READ_IMAGE_FAILED',
                            cause: req.error,
                        })
                    );
                };
            } catch (err) {
                reject(
                    new DatabaseError('Failed to start IndexedDB read transaction for SQLite image.', {
                        code: 'DB_READ_IMAGE_FAILED',
                        cause: err,
                    })
                );
            }
        });
    }

    /**
     * Atomically replaces the stored SQLite image inside a single IndexedDB
     * readwrite transaction. If the transaction aborts or errors, the previous
     * image remains untouched.
     */
    async writeImage(bytes) {
        if (!(bytes instanceof Uint8Array)) {
            throw new DatabaseError('SQLite image must be a Uint8Array.', {
                code: 'DB_INVALID_IMAGE',
            });
        }
        const db = await this.open();
        // Copy bytes so the buffer cannot be mutated mid-transaction
        const copy = new Uint8Array(bytes);

        return new Promise((resolve, reject) => {
            try {
                const tx = db.transaction([this.storeName], 'readwrite');
                const store = tx.objectStore(this.storeName);
                store.put(copy, this.key);

                tx.oncomplete = () => resolve();
                tx.onerror = () => {
                    reject(
                        new DatabaseError(
                            'Failed to persist SQLite database image to IndexedDB. Storage quota may be exceeded.',
                            { code: 'DB_PERSIST_FAILED', cause: tx.error }
                        )
                    );
                };
                tx.onabort = () => {
                    reject(
                        new DatabaseError(
                            'Persisting SQLite database image to IndexedDB was aborted. Previous data was preserved.',
                            { code: 'DB_PERSIST_ABORTED', cause: tx.error }
                        )
                    );
                };
            } catch (err) {
                reject(
                    new DatabaseError('Failed to start IndexedDB write transaction for SQLite image.', {
                        code: 'DB_PERSIST_FAILED',
                        cause: err,
                    })
                );
            }
        });
    }

    async close() {
        if (this.db) {
            this.db.close();
            this.db = null;
        }
    }
}
