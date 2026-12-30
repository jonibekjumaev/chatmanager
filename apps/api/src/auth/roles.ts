import { CanActivate, ExecutionContext, ForbiddenException, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AuthContext } from './auth.types';

/**
 * Who may call a route. Put it after AuthGuard:
 *   @UseGuards(AuthGuard, RolesGuard) @Roles('owner')
 * Owner can do everything. Operator: Inbox, Leads, Customers and viewing products
 * (every other route must say @Roles('owner')).
 */
export const Roles = (...roles: AuthContext['role'][]) => SetMetadata('roles', roles);

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const roles = this.reflector.getAllAndOverride<AuthContext['role'][] | undefined>('roles', [context.getHandler(), context.getClass()]);
    if (!roles || roles.length === 0) return true;
    const auth = context.switchToHttp().getRequest<Request & { auth?: AuthContext }>().auth;
    if (!auth || !roles.includes(auth.role)) throw new ForbiddenException('Bu amal faqat do‘kon egasi uchun');
    return true;
  }
}
