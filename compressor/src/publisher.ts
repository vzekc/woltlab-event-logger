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

export async function createPublisher(target: string): Promise<Publisher> {
  if (target === 'stdout' || target === '-') return new StdoutPublisher();
  if (target.startsWith('nats://') || target.startsWith('tls://')) {
    const nats = await import('nats');
    const nc = await nats.connect({ servers: target });
    return new NatsPublisher(nc);
  }
  throw new Error(`unknown output target: ${target}`);
}
