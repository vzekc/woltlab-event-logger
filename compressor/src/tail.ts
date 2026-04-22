import * as fs from 'node:fs/promises';

export interface TailOptions {
  path: string;
  pollIntervalMs?: number;
  fromStart?: boolean;
  onLine: (line: string) => void;
  onError?: (err: unknown) => void;
}

export class Tail {
  private readonly path: string;
  private readonly pollIntervalMs: number;
  private readonly fromStart: boolean;
  private readonly onLine: (line: string) => void;
  private readonly onError: (err: unknown) => void;

  private fd: fs.FileHandle | null = null;
  private inode: number | null = null;
  private position = 0;
  private buffer = '';
  private stopped = false;
  private pollHandle: NodeJS.Timeout | null = null;

  constructor(opts: TailOptions) {
    this.path = opts.path;
    this.pollIntervalMs = opts.pollIntervalMs ?? 500;
    this.fromStart = opts.fromStart ?? false;
    this.onLine = opts.onLine;
    this.onError = opts.onError ?? (() => {});
  }

  async start(): Promise<void> {
    await this.tryOpen();
    this.schedule();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.pollHandle) clearTimeout(this.pollHandle);
    if (this.fd) {
      await this.fd.close();
      this.fd = null;
    }
  }

  private async tryOpen(): Promise<void> {
    try {
      const st = await fs.stat(this.path);
      const fd = await fs.open(this.path, 'r');
      this.fd = fd;
      this.inode = st.ino;
      this.position = this.fromStart ? 0 : st.size;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw err;
    }
  }

  private schedule(): void {
    if (this.stopped) return;
    this.pollHandle = setTimeout(() => {
      this.poll().finally(() => this.schedule());
    }, this.pollIntervalMs);
  }

  private async poll(): Promise<void> {
    try {
      let st: Awaited<ReturnType<typeof fs.stat>>;
      try {
        st = await fs.stat(this.path);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          if (this.fd) {
            await this.fd.close();
            this.fd = null;
            this.inode = null;
          }
          return;
        }
        throw err;
      }

      if (!this.fd || this.inode !== st.ino) {
        if (this.fd) {
          await this.fd.close();
          this.fd = null;
        }
        this.fd = await fs.open(this.path, 'r');
        this.inode = st.ino;
        this.position = 0;
      } else if (st.size < this.position) {
        // copytruncate-style rotation leaves the inode intact but shrinks the file
        this.position = 0;
      }

      if (st.size > this.position) {
        await this.readNewData(st.size);
      }
    } catch (err) {
      this.onError(err);
    }
  }

  private async readNewData(until: number): Promise<void> {
    if (!this.fd) return;
    const len = until - this.position;
    const buf = Buffer.alloc(len);
    const { bytesRead } = await this.fd.read(buf, 0, len, this.position);
    this.position += bytesRead;
    this.buffer += buf.subarray(0, bytesRead).toString('utf8');
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (line.length > 0) this.onLine(line);
    }
  }
}
