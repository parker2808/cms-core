import type { DefaultSession } from 'next-auth';

export type StudioProjectRoles = Record<string, 'editor' | 'viewer'>;

declare module 'next-auth' {
  interface Session {
    user: DefaultSession['user'] & {
      id?: string;
      memberId?: string;
      role?: 'owner' | 'member';
      githubId?: string;
      login?: string;
      projects?: StudioProjectRoles;
    };
  }
}