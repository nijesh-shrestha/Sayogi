import { SocialProvider } from '@prisma/client';
import { AuthError } from './errors.js';

export type SocialIdentity = {
  provider: SocialProvider;
  providerUserId: string;
  email?: string;
  emailVerified: boolean;
  fullName: string;
};

export async function resolveSocialIdentity(
  provider: SocialProvider,
  accessToken: string,
): Promise<SocialIdentity> {
  if (provider === SocialProvider.GOOGLE) {
    const response = await fetch(
      'https://openidconnect.googleapis.com/v1/userinfo',
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!response.ok) throw new AuthError('Google authentication failed', 401);
    const profile = (await response.json()) as {
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
    };
    if (!profile.sub || !profile.email || !profile.email_verified) {
      throw new AuthError('Google account email is not verified', 401);
    }
    return {
      provider,
      providerUserId: profile.sub,
      email: profile.email.toLowerCase(),
      emailVerified: true,
      fullName: profile.name?.trim() || 'KaamSathi user',
    };
  }

  const response = await fetch(
    `https://graph.facebook.com/me?fields=id,name,email&access_token=${encodeURIComponent(accessToken)}`,
  );
  if (!response.ok) throw new AuthError('Facebook authentication failed', 401);
  const profile = (await response.json()) as {
    id?: string;
    email?: string;
    name?: string;
    verified?: boolean;
  };
  if (!profile.id) throw new AuthError('Facebook identity is incomplete', 401);
  return {
    provider,
    providerUserId: profile.id,
    email: profile.email?.toLowerCase(),
    emailVerified: Boolean(profile.email && profile.verified),
    fullName: profile.name?.trim() || 'KaamSathi user',
  };
}
