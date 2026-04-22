import type { OutputEvent } from './compressor.js';

export interface Publisher {
  publish(evt: OutputEvent): Promise<void> | void;
  close(): Promise<void> | void;
}

export class StdoutPublisher implements Publisher {
  publish(evt: OutputEvent): void {
    process.stdout.write(JSON.stringify(evt) + '\n');
  }
  close(): void {}
}

interface NatsLike {
  publish(subject: string, data: Uint8Array): void;
  drain(): Promise<void>;
}

export class NatsPublisher implements Publisher {
  constructor(private readonly nc: NatsLike) {}
  publish(evt: OutputEvent): void {
    this.nc.publish(evt.type, Buffer.from(JSON.stringify(evt)));
  }
  async close(): Promise<void> {
    await this.nc.drain();
  }
}

/**
 * Pull `user[:pass]@` out of a `nats://` / `tls://` URL and return the
 * sanitized server URL alongside the credentials. Passwords containing
 * `@` or `:` must be percent-encoded.
 */
export function splitNatsCredentials(url: string): {
  server: string;
  user?: string;
  pass?: string;
} {
  const m = url.match(/^(nats|tls):\/\/(?:([^@]*)@)?(.+)$/);
  if (!m) return { server: url };
  const [, scheme, userinfo, host] = m as [string, string, string | undefined, string];
  const server = `${scheme}://${host}`;
  if (!userinfo) return { server };
  const ci = userinfo.indexOf(':');
  if (ci < 0) return { server, user: decodeURIComponent(userinfo) };
  return {
    server,
    user: decodeURIComponent(userinfo.slice(0, ci)),
    pass: decodeURIComponent(userinfo.slice(ci + 1)),
  };
}

export async function createPublisher(target: string): Promise<Publisher> {
  if (target === 'stdout' || target === '-') return new StdoutPublisher();
  if (target.startsWith('nats://') || target.startsWith('tls://')) {
    const nats = await import('nats');
    const { server, user, pass } = splitNatsCredentials(target);
    const opts: Parameters<typeof nats.connect>[0] = { servers: server };
    if (user !== undefined) opts.user = user;
    if (pass !== undefined) opts.pass = pass;
    const nc = await nats.connect(opts);
    return new NatsPublisher(nc);
  }
  throw new Error(`unknown output target: ${target}`);
}
