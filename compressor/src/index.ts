#!/usr/bin/env node
import { Tail } from './tail.js';
import { Compressor } from './compressor.js';
import { createPublisher } from './publisher.js';

function usage(): never {
  process.stderr.write(
    'usage: woltlab-compressor <log-file> [--output stdout|nats://host[:port]]\n' +
      '                              [--from-start] [--inactivity-seconds N]\n' +
      '                              [--subject-prefix PFX]\n',
  );
  process.exit(2);
}

function requireArg(args: string[], i: number): string {
  const v = args[i];
  if (v === undefined) usage();
  return v;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let logFile: string | undefined;
  let output = 'stdout';
  let fromStart = false;
  let inactivitySeconds = 60;
  let subjectPrefix = '';

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--output' || a === '-o') {
      output = requireArg(args, ++i);
    } else if (a === '--from-start') {
      fromStart = true;
    } else if (a === '--inactivity-seconds') {
      inactivitySeconds = parseInt(requireArg(args, ++i), 10);
    } else if (a === '--subject-prefix') {
      subjectPrefix = requireArg(args, ++i);
    } else if (a === '-h' || a === '--help') {
      usage();
    } else if (!logFile) {
      logFile = a;
    } else {
      usage();
    }
  }
  if (!logFile || !Number.isFinite(inactivitySeconds) || inactivitySeconds <= 0) usage();

  const publisher = await createPublisher(output);
  const compressor = new Compressor({
    inactivityMs: inactivitySeconds * 1000,
    subjectPrefix,
    advanceFromWallClock: !fromStart,
    emit: (evt) => {
      Promise.resolve(publisher.publish(evt)).catch((err) => {
        process.stderr.write('publish error: ' + err + '\n');
      });
    },
  });
  compressor.start();

  const tail = new Tail({
    path: logFile,
    fromStart,
    onLine: (line) => compressor.handleLine(line),
    onError: (err) => process.stderr.write('tail error: ' + err + '\n'),
  });
  await tail.start();

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    await tail.stop();
    compressor.stop();
    await publisher.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  process.stderr.write('fatal: ' + (err?.stack ?? err) + '\n');
  process.exit(1);
});
