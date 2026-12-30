export interface AuthContext {
  userId: string;
  tenantId: string;
  /** The person's place in this shop (the session belongs to it). */
  membershipId: string;
  role: 'owner' | 'operator';
}
/** JWT claims. `sub` is the user id, `tid` the tenant id, `mid` the membership id. */
export interface JwtClaims {
  sub: string;
  tid: string;
  mid: string;
  role: 'owner' | 'operator';
  iat: number;
  exp: number;
}
