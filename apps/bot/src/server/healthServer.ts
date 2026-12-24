import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import type { InfaClient } from '../client/InfaClient.js';
import { refreshLiveSlotlistMessage } from '../commands/scrims/scrims.js';

function verifyInternalSecret(req: IncomingMessage, expected: string | undefined): boolean {
  if (!expected || expected.length < 16) return false;
  const raw = req.headers['x-infa-internal-secret'];
  const provided = Array.isArray(raw) ? raw[0] : raw;
  if (!provided) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage, limitBytes = 64 * 1024): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > limitBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

export interface BotHealthServerHandle {
  server: Server;
  close: () => Promise<void>;
}

export function startBotHealthServer(
  client: InfaClient,
  options: {
    port: number;
    internalSecret?: string;
    onSyncRoles: (guildId: string) => Promise<number>;
  }
): BotHealthServerHandle {
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const method = req.method ?? 'GET';

    try {
      if ((method === 'GET' || method === 'HEAD') && url.pathname === '/health') {
        const isReady = client.isReady();
        if (method === 'HEAD') {
          res.writeHead(isReady ? 200 : 503, { 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        sendJson(res, isReady ? 200 : 503, {
          status: isReady ? 'ok' : 'connecting',
          service: 'infa-qt-bot',
          ready: isReady,
          wsStatus: client.ws.status,
          pingMs: Math.round(client.ws.ping),
          guilds: client.guilds.cache.size,
          commands: client.commands.size,
          uptimeSec: Math.floor(process.uptime()),
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (method === 'GET' && url.pathname === '/diag/music') {
        const snapshot = client.services.music.getStatusSnapshot();
        if (url.searchParams.get('probe') === '1') {
          const probe = await client.services.music.runLiveProbe();
          sendJson(res, 200, { ...snapshot, probe });
          return;
        }
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === 'GET' && url.pathname === '/ready') {
        const isReady = client.isReady();
        let dbOk = false;
        try {
          await client.services.db.$queryRaw`SELECT 1`;
          dbOk = true;
        } catch {
          dbOk = false;
        }
        const ok = isReady && dbOk;
        sendJson(res, ok ? 200 : 503, {
          status: ok ? 'ready' : 'not_ready',
          discordReady: isReady,
          databaseReady: dbOk,
        });
        return;
      }

      if (method === 'POST' && url.pathname.startsWith('/internal/')) {
        if (!verifyInternalSecret(req, options.internalSecret)) {
          sendJson(res, 401, { error: 'Unauthorized internal request.' });
          return;
        }

        const body = await readJsonBody(req);

        if (url.pathname === '/internal/refresh-slotlist') {
          const guildId = typeof body.guildId === 'string' ? body.guildId : '';
          const scrimId = typeof body.scrimId === 'string' ? body.scrimId : '';
          if (!guildId || !scrimId) {
            sendJson(res, 400, { error: 'guildId and scrimId are required.' });
            return;
          }
          await refreshLiveSlotlistMessage({ client }, guildId, scrimId);
          sendJson(res, 200, { ok: true, refreshed: scrimId });
          return;
        }

        if (url.pathname === '/internal/sync-roles') {
          const guildId = typeof body.guildId === 'string' ? body.guildId : '';
          if (!guildId) {
            sendJson(res, 400, { error: 'guildId is required.' });
            return;
          }
          const syncedCount = await options.onSyncRoles(guildId);
          sendJson(res, 200, { ok: true, syncedCount });
          return;
        }

        sendJson(res, 404, { error: 'Unknown internal endpoint.' });
        return;
      }

      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Internal server error';
      if (msg === 'INVALID_JSON') {
        sendJson(res, 400, { error: 'Invalid JSON body.' });
        return;
      }
      if (msg === 'PAYLOAD_TOO_LARGE') {
        sendJson(res, 413, { error: 'Payload too large.' });
        return;
      }
      client.services.logger.error({ err, path: url.pathname }, 'Bot health/internal server error');
      sendJson(res, 500, { error: 'Internal bot server error.' });
    }
  });

  server.listen(options.port, '0.0.0.0', () => {
    client.services.logger.info(
      { port: options.port, host: '0.0.0.0' },
      'Bot health & internal bridge server listening'
    );
  });

  return {
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
