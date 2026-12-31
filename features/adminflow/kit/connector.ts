// PURPOSE: Answer AdminFlow's requests after checking their signature. Exact copy from the AdminFlow repo (connector-kit/src/connector.ts): change it there.
import type { AccessAnswer, AccessRequest, DetailField, HealthAnswer, HealthRequest, PeopleAnswer, PeopleRequest, PersonListing, RefusedAnswer, RoleListing, SessionAnswer, SessionRequest } from './contract.ts';
import { checkSignature } from './signature.ts';

/** Throw this from an adapter to say no with wording an Admin may read. Other errors stay hidden. */
export class AdapterRefusal extends Error {}

/** The part each application writes itself. */
export interface Adapter {
  /** Makes the person's access in the application equal to the request. Must be safe to repeat. */
  setAccess(request: AccessRequest): Promise<AccessAnswer>;
  /** Logs one person in, without their password. Must refuse anyone who is switched off in the application. */
  startSession(localId: string): Promise<SessionAnswer>;
  /** Only where roles belong to a part of the application: the names of all open parts, so AdminFlow's list follows by itself. */
  listScopes?(): Promise<string[]>;
  /** The roles this application has, from the same place its own code reads them. */
  listRoles?(): Promise<RoleListing[]>;
  /** Which employee details this application takes over. `setAccess` must then store `person.details`. */
  detailsTaken?: { fields: DetailField[]; departments?: string[] };
  /** Everyone who may use this application now, with their roles. Answered only when an Admin asks. */
  listPeople?(): Promise<PersonListing[]>;
}

interface Options {
  /** AdminFlow's public key. Not a secret. */
  publicKey: string;
  /** By application key. Two applications that share a server, such as SalesFlow and MailFlow, share one connector. */
  adapters: Record<string, Adapter>;
  /** Remembers a one-time value for fifteen minutes, longer than a request can be valid. False when it was seen before. */
  useOnce(value: string): Promise<boolean>;
}

const json = (status: number, body: HealthAnswer | AccessAnswer | SessionAnswer | PeopleAnswer | RefusedAnswer) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export function createConnector({ publicKey, adapters, useOnce }: Options) {
  return async (request: Request): Promise<Response> => {
    const path = (['/health', '/access', '/session', '/people'] as const).find((p) => new URL(request.url).pathname.endsWith(p));
    if (request.method !== 'POST' || !path) return json(404, { message: 'Not found' });
    const body = await request.text();
    const once = await checkSignature(publicKey, request.headers, path, body);
    if (!once || !(await useOnce(once))) return json(401, { message: 'This request is not from AdminFlow.' });

    const input = JSON.parse(body) as HealthRequest | AccessRequest | SessionRequest | PeopleRequest;
    const adapter = Object.hasOwn(adapters, input.application) ? adapters[input.application] : undefined;
    if (!adapter) return json(404, { message: 'This connector belongs to another application.' });
    try {
      // The signature covers the address and the body together, so one always belongs to the other.
      if (path === '/session') return json(200, await adapter.startSession((input as SessionRequest).localId));
      if (path === '/people') return adapter.listPeople ? json(200, { people: await adapter.listPeople() }) : json(404, { message: 'This application does not list its people.' });
      if (path === '/health') return json(200, { application: input.application, ...(adapter.listScopes && { scopes: await adapter.listScopes() }), ...(adapter.listRoles && { roles: await adapter.listRoles() }), ...(adapter.detailsTaken && { details: adapter.detailsTaken }) });
      return json(200, await adapter.setAccess(input as AccessRequest));
    } catch (error) {
      if (error instanceof AdapterRefusal) return json(422, { message: error.message });
      // The reason goes to the application's own log only.
      console.error(error instanceof Error ? error.message : error);
      return json(500, { message: 'The application could not do this.' });
    }
  };
}
