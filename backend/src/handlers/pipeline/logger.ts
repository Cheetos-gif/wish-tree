import type { LogLevel, LogMeta, Logger } from './types';

export interface LogSink {
  log: (line: string) => void;
  error: (line: string) => void;
}

const REDACTED = '[redacted]';
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const PRESIGNED_QUERY_RE = /\?[^\s"']*X-Amz-[^\s"']*/gi;

const SENSITIVE_KEYS = new Set<string>([
  'name',
  'childname',
  'parentname',
  'donorname',
  'username',
  'email',
  'to',
  'from',
  'recipient',
  'destination',
  'address',
  'ngoaddress',
  'homeaddress',
  'school',
  'schoolname',
  'phone',
  'phonenumber',
  'lettertext',
  'wishtext',
  'rawtext',
  'text',
  'body',
  'subject',
  'letter',
  'transcription',
  'rawresponse',
  'token',
  'authorization',
  'presignedurl',
  'originalletterurl',
  'claims',
  'event',
  'request',
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, '');
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEYS.has(normalizeKey(key));
}

function scrubString(value: string): string {
  return value.replace(PRESIGNED_QUERY_RE, '?[redacted-query]').replace(EMAIL_RE, '[email]');
}

function serializeError(err: Error, seen: WeakSet<object>): Record<string, unknown> {
  if (seen.has(err)) {
    return { name: err.name, message: '[Circular]' };
  }
  seen.add(err);
  try {
    const out: Record<string, unknown> = {
      name: err.name,
      message: scrubString(err.message),
    };
    const errorWithCode = err as Error & { code?: unknown };
    if (errorWithCode.code !== undefined) {
      out.code =
        typeof errorWithCode.code === 'string'
          ? scrubString(errorWithCode.code)
          : scrubValue(errorWithCode.code, seen);
    }
    return out;
  } finally {
    seen.delete(err);
  }
}

function scrubValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    return scrubString(value);
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (typeof value === 'symbol' || typeof value === 'function') {
    return String(value);
  }

  if (value instanceof Error) {
    return serializeError(value, seen);
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }

  if (ArrayBuffer.isView(value)) {
    return `[Binary(${value.byteLength})]`;
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);
    try {
      return value.map((item) => scrubValue(item, seen));
    } finally {
      seen.delete(value);
    }
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);
    try {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value)) {
        if (isSensitiveKey(k)) {
          out[k] = REDACTED;
        } else {
          out[k] = scrubValue(v, seen);
        }
      }
      return out;
    } finally {
      seen.delete(value);
    }
  }

  return String(value);
}

export function scrubPii(value: unknown): unknown {
  return scrubValue(value, new WeakSet<object>());
}

const DEFAULT_SINK: LogSink = {
  log: (line: string) => console.log(line),
  error: (line: string) => console.error(line),
};

export function createLogger(sink: LogSink = DEFAULT_SINK): Logger {
  function write(level: LogLevel, message: string, meta?: LogMeta): void {
    const scrubbedMeta =
      meta !== undefined ? (scrubPii(meta) as Record<string, unknown>) : undefined;

    const record: Record<string, unknown> = {
      level,
      timestamp: new Date().toISOString(),
      message: scrubString(message),
    };

    if (scrubbedMeta && typeof scrubbedMeta === 'object') {
      for (const [k, v] of Object.entries(scrubbedMeta)) {
        if (k === 'level' || k === 'timestamp' || k === 'message') {
          continue;
        }
        record[k] = v;
      }
    }

    const line = JSON.stringify(record);
    if (level === 'error') {
      sink.error(line);
    } else {
      sink.log(line);
    }
  }

  return {
    info: (message: string, meta?: LogMeta) => write('info', message, meta),
    warn: (message: string, meta?: LogMeta) => write('warn', message, meta),
    error: (message: string, meta?: LogMeta) => write('error', message, meta),
  };
}
