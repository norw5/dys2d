import { openCoreDb } from "./idb";

/**
 * The gate & wallet observability spine: every policy decision, DRYRUN sim,
 * approval resolution, send, receipt, and wallet transition lands here.
 * In-memory reactive bus + best-effort IndexedDB persistence (`dys2d-core`).
 * NEVER persists secret key material.
 */

export type ActorSlot = "player" | "companion";

export type JournalKind =
  | "gate.request"
  | "gate.policy"
  | "gate.sim"
  | "gate.approval"
  | "gate.send"
  | "gate.receipt"
  | "gate.error"
  | "gate.token-cap"
  | "wallet.mode"
  | "wallet.account"
  | "agent.turn"
  | "agent.tool"
  | "agent.deck"
  | "agent.spend"
  | "agent.error"
  | "agent.abort"
  | "agent.plan";

export interface JournalEvent {
  readonly id: number;
  readonly t: number;
  readonly actor: ActorSlot;
  readonly kind: JournalKind;
  /** Short human-readable line for the journal drawer. */
  readonly line: string;
  /** Structured non-secret metadata. */
  readonly detail?: Readonly<Record<string, unknown>>;
}

export interface Journal {
  subscribe(fn: (e: JournalEvent) => void): () => void;
  snapshot(): readonly JournalEvent[];
  emit(
    kind: JournalKind,
    line: string,
    detail?: Record<string, unknown>,
    actor?: ActorSlot,
  ): JournalEvent;
  wipe(): Promise<void>;
}

type Listener = (e: JournalEvent) => void;

const STORE = "journal";
const MAX_IN_MEMORY = 300;
const MAX_PERSISTED = 500;

export class JournalBus implements Journal {
  private readonly listeners = new Set<Listener>();
  private nextId = 1;
  private evts: JournalEvent[] = [];
  private db: IDBDatabase | null = null;
  private readonly dbReady: Promise<void>;

  constructor(persist = true) {
    this.dbReady = persist
      ? openCoreDb().then((db) => {
          this.db = db;
        })
      : Promise.resolve();
  }

  async loadRecent(): Promise<readonly JournalEvent[]> {
    await this.dbReady;
    if (!this.db) return [];
    return new Promise((resolve) => {
      try {
        const tx = this.db!.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).getAll();
        req.onsuccess = () => {
          const rows = (req.result as JournalEvent[]).sort((a, b) => a.id - b.id);
          const recent = rows.slice(-120).map((r) => ({
            ...r,
            actor: r.actor ?? ("player" as const),
          }));
          const existingIds = new Set(this.evts.map((x) => x.id));
          for (const r of recent) {
            if (!existingIds.has(r.id)) {
              this.evts.push(r);
            }
            this.nextId = Math.max(this.nextId, r.id + 1);
          }
          this.evts.sort((a, b) => a.id - b.id);
          if (this.evts.length > MAX_IN_MEMORY) {
            this.evts.splice(0, this.evts.length - MAX_IN_MEMORY);
          }
          resolve(rows);
        };
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  emit(
    kind: JournalKind,
    line: string,
    detail?: Record<string, unknown>,
    actor: ActorSlot = "player",
  ): JournalEvent {
    const base = { id: this.nextId++, t: Date.now(), actor, kind, line };
    const e: JournalEvent = detail === undefined ? base : { ...base, detail };
    this.evts.push(e);
    if (this.evts.length > MAX_IN_MEMORY) {
      this.evts.splice(0, this.evts.length - MAX_IN_MEMORY);
    }
    for (const fn of this.listeners) fn(e);
    void this.persist(e);
    return e;
  }

  private async persist(e: JournalEvent): Promise<void> {
    await this.dbReady;
    if (!this.db) return;
    try {
      const tx = this.db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      store.put(e);
      const countReq = store.count();
      countReq.onsuccess = () => {
        if (countReq.result > MAX_PERSISTED) {
          const cursorReq = store.openCursor(null, "next");
          let toDelete = countReq.result - MAX_PERSISTED;
          cursorReq.onsuccess = () => {
            const cursor = cursorReq.result;
            if (cursor && toDelete > 0) {
              cursor.delete();
              toDelete -= 1;
              cursor.continue();
            }
          };
        }
      };
    } catch {
      /* persistence is best-effort */
    }
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  snapshot(): readonly JournalEvent[] {
    return this.evts;
  }

  async wipe(): Promise<void> {
    this.evts = [];
    await this.dbReady;
    if (!this.db) return;
    try {
      this.db.transaction(STORE, "readwrite").objectStore(STORE).clear();
    } catch {
      /* best-effort */
    }
  }
}

/** Creates an actor-scoped view over a shared JournalBus so companion & player events stay tagged cleanly. */
export function scopedJournal(bus: Journal, actor: ActorSlot): Journal {
  return {
    subscribe: (fn) => bus.subscribe(fn),
    snapshot: () => bus.snapshot(),
    emit: (kind, line, detail, overrideActor) =>
      bus.emit(kind, line, detail, overrideActor ?? actor),
    wipe: () => bus.wipe(),
  };
}
