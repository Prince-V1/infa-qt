import pino from 'pino';

const REDACTED_PATHS = [
  'token',
  'discordToken',
  'password',
  'roomPassword',
  'roomId',
  'clientSecret',
  'apiKey',
  'authorization',
  'cookie',
  '*.token',
  '*.password',
  '*.roomPassword',
  '*.clientSecret',
  '*.apiKey',
  '*.authorization',
];

export function createLogger(service: string, level = process.env.LOG_LEVEL ?? 'info'): pino.Logger {
  return pino({
    name: `infa-qt:${service}`,
    level,
    redact: {
      paths: REDACTED_PATHS,
      censor: '[REDACTED]',
    },
    base: {
      service,
      env: process.env.NODE_ENV ?? 'development',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export type Logger = pino.Logger;
