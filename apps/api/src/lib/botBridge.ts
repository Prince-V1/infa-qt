import type { Logger } from '@infa-qt/shared';

export interface BotHealthStatus {
  status: 'connected' | 'connecting' | 'unreachable' | 'not_configured';
  ready?: boolean;
  pingMs?: number;
  guilds?: number;
  commands?: number;
  uptimeSec?: number;
  error?: string;
}

export class BotBridgeClient {
  constructor(
    private readonly baseUrl: string | undefined,
    private readonly internalSecret: string | undefined,
    private readonly logger: Logger
  ) {}

  private normalizeUrl(path: string): string | null {
    if (!this.baseUrl) return null;
    return `${this.baseUrl.replace(/\/$/, '')}${path}`;
  }

  public async checkHealth(): Promise<BotHealthStatus> {
    const url = this.normalizeUrl('/health');
    if (!url) return { status: 'not_configured' };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(url, { signal: controller.signal });
      const data = (await res.json()) as {
        ready?: boolean;
        pingMs?: number;
        guilds?: number;
        commands?: number;
        uptimeSec?: number;
      };
      return {
        status: data.ready ? 'connected' : 'connecting',
        ready: Boolean(data.ready),
        pingMs: data.pingMs,
        guilds: data.guilds,
        commands: data.commands,
        uptimeSec: data.uptimeSec,
      };
    } catch (err) {
      return {
        status: 'unreachable',
        error: err instanceof Error ? err.message : 'Connection failed',
      };
    } finally {
      clearTimeout(timer);
    }
  }

  public async notifySlotlistRefresh(guildId: string, scrimId: string): Promise<boolean> {
    const url = this.normalizeUrl('/internal/refresh-slotlist');
    if (!url || !this.internalSecret) return false;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-infa-internal-secret': this.internalSecret,
        },
        body: JSON.stringify({ guildId, scrimId }),
        signal: controller.signal,
      });
      return res.ok;
    } catch (err) {
      this.logger.warn({ err, guildId, scrimId }, 'Failed to notify bot for slotlist refresh');
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  public async triggerRoleSync(guildId: string): Promise<boolean> {
    const url = this.normalizeUrl('/internal/sync-roles');
    if (!url || !this.internalSecret) return false;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-infa-internal-secret': this.internalSecret,
        },
        body: JSON.stringify({ guildId }),
        signal: controller.signal,
      });
      return res.ok;
    } catch (err) {
      this.logger.warn({ err, guildId }, 'Failed to trigger bot role sync');
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
