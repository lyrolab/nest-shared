export interface KeycloakUser {
  id: string
  username: string
  email?: string
  emailVerified: boolean
  firstName?: string
  lastName?: string
  enabled: boolean
  createdTimestamp?: number
  attributes: Record<string, string[]>
  requiredActions: string[]
}

/**
 * Fields to change on a user; omitted fields keep their value. `attributes` is
 * merged into the user's attributes key by key, and an empty list removes one.
 */
export interface KeycloakUserPatch {
  username?: string
  email?: string
  emailVerified?: boolean
  firstName?: string
  lastName?: string
  attributes?: Record<string, string[]>
}

export interface KeycloakCredential {
  id: string
  type: string
  userLabel?: string
  createdDate?: number
}

/** A user's account at an identity provider, which lets them sign in with it. */
export interface KeycloakIdentityLink {
  /** Alias of the identity provider in the realm. */
  identityProvider: string
  /** The user's id at the identity provider, not in this realm. */
  userId: string
  /** The user's name at the identity provider. */
  userName?: string
}

export interface ListUsersOptions {
  /** Number of users to skip (default `0`). */
  first?: number
  /** Page size (default `100`). */
  max?: number
}

export interface ExecuteActionsEmailOptions {
  /** Client the link returns to after the actions. */
  clientId?: string
  /** Where the link returns to; must be a valid redirect URI of `clientId`. */
  redirectUri?: string
  /** Link lifetime in seconds. */
  lifespan?: number
}
