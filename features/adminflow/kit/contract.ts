// PURPOSE: What AdminFlow sends and what HR Flow answers. Exact copy from the AdminFlow repo (connector-kit/src/contract.ts): change it there.

/** Sent to `/health`. Changes nothing. */
export interface HealthRequest {
  /** The application's key in AdminFlow, for example "expoflow". */
  application: string;
}
export interface HealthAnswer {
  application: string;
  /** Every part of the application a role can belong to now, such as its open departments. Left out where roles have no parts. */
  scopes?: string[];
  /** Every role a person can have there now. AdminFlow adds new ones by itself, and drops those that are gone once nobody holds them. */
  roles?: RoleListing[];
  /** Which employee details it takes over from AdminFlow. Left out when it keeps none. */
  details?: {
    fields: DetailField[];
    /** Only where departments are a fixed list there. A department that is not in it is not taken over. */
    departments?: string[];
  };
}
export type DetailField = 'fullName' | 'employeeId' | 'mobile' | 'joiningDate' | 'department' | 'designation' | 'photo';
export interface RoleListing {
  /** The value the application itself stores, which AdminFlow sends back in `/access`. */
  key: string;
  name: string;
  /** What the role may do, in a few words. Up to 140 characters. */
  description: string;
  /** 1 (least access) to 5 (full control). Only for the order on AdminFlow's screens. */
  level: number;
}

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
    /** Only when an Admin has switched this on for the application. It then replaces what the application has. */
    details?: PersonDetails;
  };
  /** `scope` is set where a role belongs to a part of the application, such as a department. */
  roles: { role: string; scope: string | null }[];
}
/** An empty text, or no photo, means AdminFlow does not know it. The application then keeps its own. */
export interface PersonDetails {
  employeeId: string;
  /** The work phone number, as it was typed: with or without spaces and a country code. */
  mobile: string;
  /** Such as 2026-12-08. */
  joiningDate: string;
  department: string;
  designation: string;
  /** `version` changes with every new picture, so the same one need not be stored again. At most 300 kB. */
  photo: { version: string; type: 'image/jpeg' | 'image/png' | 'image/webp'; base64: string } | null;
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

/** Sent to `/people` when an Admin presses Sync now. Changes nothing. */
export interface PeopleRequest { application: string }
export interface PeopleAnswer { people: PersonListing[] }
/** Someone who may use the application now. People without access are left out. */
export interface PersonListing {
  localId: string;
  email: string;
  fullName: string;
  roles: { role: string; scope: string | null }[];
  /** What the application has now, so an Admin can see beforehand what would change. */
  details?: Partial<Pick<PersonDetails, 'employeeId' | 'mobile' | 'joiningDate' | 'department' | 'designation'>>;
  /** Why this person's name stays as it is there, in words an Admin can read. Left out when it can change. */
  keepsName?: string;
}

/** Sent instead of an answer when the application says no. The wording is shown to an Admin. */
export interface RefusedAnswer { message: string }
