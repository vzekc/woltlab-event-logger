export interface LogEntry {
  time: string;
  class: string;
  event: string;
  user?: { id: number; name: string };
  action?: string;
  objectType?: string;
  objectIDs?: number[];
  data?: Record<string, unknown>;
  newObjectID?: number;
  post?: { subject?: string };
  thread?: { id: number; title: string };
  /** Ancestor-to-leaf board path. Empty/absent if the post isn't in a board. */
  board?: Array<{ id: number; title: string }>;
  objectID?: number;
  reactionTypeID?: number;
}

export interface UserRef {
  id: number;
  name: string;
}

export interface OutputEvent {
  type: string;
  time: string;
  user?: UserRef;
  [k: string]: unknown;
}

export interface CompressorOptions {
  emit: (evt: OutputEvent) => void;
  inactivityMs?: number;
  threadWindowMs?: number;
  postCacheSize?: number;
  sweepIntervalMs?: number;
  lastSeenMaxAgeMs?: number;
  subjectPrefix?: string;
  /**
   * If true, the internal clock also advances with wall-clock time during idle
   * periods. Turn this off for historical replays so inactivity is derived from
   * log timestamps alone.
   */
  advanceFromWallClock?: boolean;
  wallClock?: () => number;
}

interface LastSeen {
  /** Log-time millis of the user's last observed action. */
  timeMs: number;
  name: string;
  active: boolean;
}

interface PendingPost {
  entry: LogEntry;
  threadID: number;
  /** Log-time millis at which to flush as reply if no ThreadAction.create arrives. */
  deadlineMs: number;
}

interface PostContext {
  thread?: { id: number; title: string };
  board?: Array<{ id: number; title: string }>;
  user?: UserRef;
}

export class Compressor {
  private readonly emit: (evt: OutputEvent) => void;
  private readonly inactivityMs: number;
  private readonly threadWindowMs: number;
  private readonly postCacheSize: number;
  private readonly sweepIntervalMs: number;
  private readonly lastSeenMaxAgeMs: number;
  private readonly subjectPrefix: string;
  private readonly advanceFromWallClock: boolean;
  private readonly wallClock: () => number;

  private lastSeen = new Map<number, LastSeen>();
  private pendingPosts: PendingPost[] = [];
  private recentThreadCreates = new Map<number, number>();
  private postContext = new Map<number, PostContext>();
  private sweepHandle: NodeJS.Timeout | null = null;

  /**
   * Monotonic log-time clock, in millis. Advances to each processed entry's
   * timestamp and (in live mode) to wall clock between entries.
   */
  private clockMs: number | null = null;

  constructor(opts: CompressorOptions) {
    this.emit = opts.emit;
    this.inactivityMs = opts.inactivityMs ?? 60_000;
    this.threadWindowMs = opts.threadWindowMs ?? 3_000;
    this.postCacheSize = opts.postCacheSize ?? 10_000;
    this.sweepIntervalMs = opts.sweepIntervalMs ?? 1_000;
    this.lastSeenMaxAgeMs = opts.lastSeenMaxAgeMs ?? 3_600_000;
    this.subjectPrefix = opts.subjectPrefix ?? '';
    this.advanceFromWallClock = opts.advanceFromWallClock ?? true;
    this.wallClock = opts.wallClock ?? (() => Date.now());
  }

  start(): void {
    if (this.sweepHandle) return;
    this.sweepHandle = setInterval(() => this.tick(), this.sweepIntervalMs);
  }

  stop(): void {
    if (this.sweepHandle) clearInterval(this.sweepHandle);
    this.sweepHandle = null;
    for (const p of this.pendingPosts) this.emitReply(p.entry);
    this.pendingPosts.length = 0;
  }

  handleLine(line: string): void {
    let entry: LogEntry;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    const t = Date.parse(entry.time);
    if (Number.isFinite(t)) this.advanceClock(t);
    this.sweep();
    this.process(entry);
  }

  /** Wall-clock tick: advance clock if in live mode, then sweep. */
  private tick(): void {
    if (this.advanceFromWallClock) this.advanceClock(this.wallClock());
    this.sweep();
  }

  private advanceClock(t: number): void {
    if (this.clockMs === null || t > this.clockMs) this.clockMs = t;
  }

  private process(e: LogEntry): void {
    if (e.user?.id) this.trackActivity(e);

    const cls = e.class;

    if (
      cls === 'wcf\\data\\user\\UserAction' &&
      e.action === 'create' &&
      e.event === 'finalizeAction'
    ) {
      this.emitUserRegistered(e);
      return;
    }

    if (e.event !== 'finalizeAction') return;

    // Forum replies and new-thread first posts both surface as triggerPublication.
    // PostAction.create fires for admin/import flows and is intentionally not handled
    // here to avoid double-emitting.
    if (cls === 'wbb\\data\\post\\PostAction' && e.action === 'triggerPublication') {
      this.handlePostCreate(e);
      return;
    }
    if (cls === 'wbb\\data\\thread\\ThreadAction' && e.action === 'create') {
      this.handleThreadCreate(e);
      return;
    }
    // Post reactions surface as ReactionAction.react (modern WoltLab) or
    // LikeAction.react (older). For both, data.objectType identifies what
    // was reacted to; only com.woltlab.wbb.likeablePost is a forum post.
    if (
      (cls === 'wcf\\data\\reaction\\ReactionAction' || cls === 'wcf\\data\\like\\LikeAction') &&
      e.action === 'react'
    ) {
      this.handleLike(e);
      return;
    }
  }

  private trackActivity(e: LogEntry): void {
    const user = e.user!;
    const rec = this.lastSeen.get(user.id);
    const wasActive = rec?.active ?? false;
    const t = Date.parse(e.time);
    this.lastSeen.set(user.id, {
      timeMs: Number.isFinite(t) ? t : (this.clockMs ?? this.wallClock()),
      name: user.name,
      active: true,
    });
    if (!wasActive) {
      this.publish({ type: 'user.active', time: e.time, user });
    }
  }

  private handlePostCreate(e: LogEntry): void {
    const threadID =
      e.thread?.id ??
      (typeof e.data?.threadID === 'number' ? (e.data.threadID as number) : undefined);
    const postID = e.newObjectID ?? e.objectIDs?.[0];

    if (postID !== undefined && (e.thread || e.board)) {
      this.cachePost(postID, { thread: e.thread, board: e.board, user: e.user });
    }

    if (threadID === undefined) {
      this.emitReply(e);
      return;
    }

    if (this.recentThreadCreates.delete(threadID)) {
      this.emitNewPost(e);
      return;
    }

    const t = Date.parse(e.time);
    const base = Number.isFinite(t) ? t : (this.clockMs ?? this.wallClock());
    this.pendingPosts.push({
      entry: e,
      threadID,
      deadlineMs: base + this.threadWindowMs,
    });
  }

  private handleThreadCreate(e: LogEntry): void {
    const threadID = e.newObjectID ?? e.objectIDs?.[0] ?? e.thread?.id;
    if (threadID === undefined) return;

    const idx = this.pendingPosts.findIndex((p) => p.threadID === threadID);
    if (idx >= 0) {
      const p = this.pendingPosts.splice(idx, 1)[0]!;
      this.emitNewPost(p.entry);
      return;
    }

    const t = Date.parse(e.time);
    this.recentThreadCreates.set(
      threadID,
      Number.isFinite(t) ? t : (this.clockMs ?? this.wallClock()),
    );
  }

  private handleLike(e: LogEntry): void {
    // Post id and target object-type can live either at the top level (older
    // LikeAction) or nested inside `data` (ReactionAction). Pick whichever is set.
    const data = e.data ?? {};
    const postID =
      e.objectID ?? (typeof data.objectID === 'number' ? (data.objectID as number) : undefined);
    const targetType =
      typeof e.objectType === 'string' && e.objectType.startsWith('com.woltlab.')
        ? e.objectType
        : typeof data.objectType === 'string'
          ? (data.objectType as string)
          : undefined;
    if (targetType !== 'com.woltlab.wbb.likeablePost') return;

    // Prefer the context the PHP listener enriched onto the log line; fall back
    // to our post cache for logs produced by older listener versions.
    const ctx = postID !== undefined ? this.postContext.get(postID) : undefined;
    this.publish({
      type: 'forum.post.liked',
      time: e.time,
      user: e.user,
      post: { id: postID, subject: e.post?.subject },
      thread: e.thread ?? ctx?.thread,
      board: e.board ?? ctx?.board,
      author: ctx?.user,
      reactionTypeID: e.reactionTypeID,
    });
  }

  private emitNewPost(e: LogEntry): void {
    this.publish({
      type: 'forum.post.created',
      time: e.time,
      user: e.user,
      post: this.postPayload(e),
      thread: e.thread,
      board: e.board,
    });
  }

  private emitReply(e: LogEntry): void {
    this.publish({
      type: 'forum.reply.created',
      time: e.time,
      user: e.user,
      post: this.postPayload(e),
      thread: e.thread,
      board: e.board,
    });
  }

  private postPayload(e: LogEntry) {
    return {
      id: e.newObjectID ?? e.objectIDs?.[0],
      subject:
        typeof e.data?.subject === 'string' ? (e.data.subject as string) : e.post?.subject,
      message: typeof e.data?.message === 'string' ? (e.data.message as string) : undefined,
    };
  }

  private emitUserRegistered(e: LogEntry): void {
    const data = e.data ?? {};
    const user =
      e.user ??
      (e.newObjectID !== undefined && typeof data.username === 'string'
        ? { id: e.newObjectID, name: data.username as string }
        : undefined);
    this.publish({ type: 'user.registered', time: e.time, user });
  }

  private cachePost(id: number, ctx: PostContext): void {
    if (this.postContext.has(id)) this.postContext.delete(id);
    this.postContext.set(id, ctx);
    while (this.postContext.size > this.postCacheSize) {
      const first = this.postContext.keys().next().value;
      if (first === undefined) break;
      this.postContext.delete(first);
    }
  }

  private sweep(): void {
    if (this.clockMs === null) return;
    const now = this.clockMs;

    while (this.pendingPosts.length > 0 && this.pendingPosts[0]!.deadlineMs <= now) {
      const p = this.pendingPosts.shift()!;
      this.emitReply(p.entry);
    }

    for (const [tid, t] of this.recentThreadCreates) {
      if (now - t > this.threadWindowMs) this.recentThreadCreates.delete(tid);
    }

    for (const [uid, rec] of this.lastSeen) {
      if (rec.active && now - rec.timeMs >= this.inactivityMs) {
        rec.active = false;
        this.publish({
          type: 'user.inactive',
          time: new Date(rec.timeMs + this.inactivityMs).toISOString(),
          user: { id: uid, name: rec.name },
        });
      }
      if (now - rec.timeMs > this.lastSeenMaxAgeMs) this.lastSeen.delete(uid);
    }
  }

  private publish(evt: OutputEvent): void {
    if (this.subjectPrefix) evt.type = this.subjectPrefix + '.' + evt.type;
    this.emit(evt);
  }
}
