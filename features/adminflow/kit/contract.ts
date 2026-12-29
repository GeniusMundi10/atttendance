// PURPOSE: What AdminFlow sends and what HR Flow answers. Exact copy from the AdminFlow repo (connector-kit/src/contract.ts): change it there.

/** Sent to `/health`. Changes nothing. */
export interface HealthRequest {
  /** The application's key in AdminFlow, for example "expoflow". */
  application: string;
}
export interface HealthAnswer { application: string }

/**
 * Sent to `/access`. Always the person's complete present access, never a single change, so repeating it is harmless.
 * No roles means the person may no longer use the application: switch them off and end their sessions, but keep their records.
 */
export interface AccessRequest {
  application: string;
  person: {
    centralId: string;
    /** Their ID inside the application, once known. Otherwise find them by email, or create them. */
    localId: string | null;
    email: string;
    fullName: string;
    /**
     * The scrambled (bcrypt) AdminFlow password, for an application whose phone app checks passwords itself. Usually null.
     * Store it as it is and never write it to a log.
     */
    passwordHash: string | null;
  };
  /** `scope` is set where a role belongs to a part of the application, such as a department. */
  roles: { role: string; scope: string | null }[];
}
/** `localId` is empty only when someone without access was never there. */
export interface AccessAnswer { localId: string | null }

/** Sent to `/session` when someone with access opens the application. The connector checks once more that they may. */
export interface SessionRequest {
  application: string;
  localId: string;
}
/** The application's own login, for its own website. It travels in answers only, never in an address. */
export interface SessionAnswer { accessToken: string; refreshToken: string }

/** Sent instead of an answer when the application says no. The wording is shown to an Admin. */
export interface RefusedAnswer { message: string }
