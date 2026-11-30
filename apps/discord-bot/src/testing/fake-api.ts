import type { Actor, ActorApi, QueryParams } from '../api/actor-api.js';
import { ApiError, type ConditionalResult } from '../api/client.js';

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface RecordedCall {
  method: Method;
  path: string;
  params?: QueryParams;
  body?: unknown;
}

type Responder = (call: RecordedCall) => unknown | Promise<unknown>;

interface Route {
  method: Method;
  pattern: RegExp;
  respond: Responder;
}

function toPattern(path: string | RegExp): RegExp {
  if (path instanceof RegExp) return path;
  // `api/warns/{id}/revoke` matches any single segment where `{…}` is.
  const escaped = path.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{[^}]*\\?\}/g, '[^/]+');
  return new RegExp(`^${escaped}$`);
}

/**
 * An {@link ActorApi} that answers from routes registered with {@link on} and records every call.
 * A call without a route fails with a 500 `ApiError`, so a test notices an unexpected request.
 *
 * @example
 * const api = new FakeActorApi().on('POST', 'api/warns', { id: 57, ... });
 * ...
 * assert.equal(api.writes().length, 1);
 */
export class FakeActorApi implements ActorApi {
  readonly calls: RecordedCall[] = [];
  private readonly routes: Route[] = [];

  constructor(
    readonly actor: Actor = { discordId: '100000000000000001', roleIds: ['200000000000000001'], username: 'officer' },
    readonly guildId = '300000000000000001',
  ) {}

  /** Answers `method path` with `response`, or with what `response(call)` returns or throws. */
  on(method: Method, path: string | RegExp, respond: Responder): this;
  on(method: Method, path: string | RegExp, response: unknown): this;
  on(method: Method, path: string | RegExp, response: unknown): this {
    const respond: Responder = typeof response === 'function' ? (response as Responder) : () => structuredClone(response);
    this.routes.unshift({ method, pattern: toPattern(path), respond });
    return this;
  }

  /** Answers with an `ApiError` (`status`, optional `code` and `details`). */
  fail(method: Method, path: string | RegExp, status: number, code?: string, details?: Record<string, unknown>): this {
    return this.on(method, path, () => {
      throw new ApiError(status, `fake ${status}`, code, details);
    });
  }

  /** Calls that change something (everything but `GET`). */
  writes(): RecordedCall[] {
    return this.calls.filter((call) => call.method !== 'GET');
  }

  private async send(call: RecordedCall): Promise<unknown> {
    this.calls.push(call);
    const route = this.routes.find((r) => r.method === call.method && r.pattern.test(call.path));
    if (!route) throw new ApiError(500, `no fake route for ${call.method} ${call.path}`);
    return route.respond(call);
  }

  async get<T>(path: string, params?: QueryParams): Promise<T> {
    return (await this.send({ method: 'GET', path, params })) as T;
  }

  async post<T>(path: string, body: unknown = {}): Promise<T> {
    return (await this.send({ method: 'POST', path, body })) as T;
  }

  async put<T>(path: string, body: unknown = {}): Promise<T> {
    return (await this.send({ method: 'PUT', path, body })) as T;
  }

  async patch<T>(path: string, body: unknown = {}): Promise<T> {
    return (await this.send({ method: 'PATCH', path, body })) as T;
  }

  async delete<T>(path: string): Promise<T | null> {
    return (await this.send({ method: 'DELETE', path })) as T | null;
  }

  async getConditional<T>(path: string, etag?: string): Promise<ConditionalResult<T>> {
    const data = (await this.send({ method: 'GET', path, params: etag ? { etag } : undefined })) as
      | T
      | { notModified: true; etag?: string };
    if (data && typeof data === 'object' && 'notModified' in data && data.notModified === true) {
      return { notModified: true, etag: data.etag };
    }
    return { notModified: false, data: data as T, etag: '"fake"' };
  }
}
