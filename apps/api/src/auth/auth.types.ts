export interface AuthContext {
  userId: string;
  tenantId: string;
  role: 'owner' | 'agent';
}
/** JWT claims. `sub` is the user id, `tid` the tenant id. */
export interface JwtClaims {
  sub: string;
  tid: string;
  role: 'owner' | 'agent';
  exp: number;
}
