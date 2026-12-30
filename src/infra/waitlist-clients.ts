/** Use the verified bearer token only with configured services. Never follow redirects. */
export function waitlistClients(authorization: string, subject: string, correlationId: string) {
  const options = () => ({
    headers: { authorization },
    redirect: 'error' as const,
    signal: AbortSignal.timeout(5000),
  });
  return {
    async availableUnits(modelId: string) {
      const base = new URL(process.env.CATALOGUE_SERVICE_URL || 'http://localhost:7071');
      if (
        base.protocol !== 'https:' &&
        !(base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname))
      )
        throw new Error('Unsafe Catalogue URL');
      const url = new URL('/api/devices', base);
      url.searchParams.set('modelId', modelId);
      const response = await fetch(url, {
        ...options(),
        headers: { authorization, 'x-correlation-id': correlationId },
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error('Catalogue unavailable');
      const devices = await response.json();
      const model = Array.isArray(devices) && devices.length === 1 ? devices[0] : null;
      if (
        model?.modelId !== modelId ||
        !Number.isSafeInteger(model.availableUnits) ||
        model.availableUnits < 0
      )
        throw new Error('Invalid stock response');
      return model.availableUnits as number;
    },
    async profile() {
      const domain = process.env.AUTH0_DOMAIN?.trim();
      if (!domain || !/^[a-z0-9.-]+$/i.test(domain)) throw new Error('Invalid Auth0 domain');
      const response = await fetch('https://' + domain + '/userinfo', options());
      if (response.status === 401 || response.status === 403) return 'PROFILE_DENIED' as const;
      if (!response.ok) throw new Error('Auth0 unavailable');
      const profile = await response.json();
      if (profile?.sub !== subject) return 'PROFILE_DENIED' as const;
      if (profile.email_verified === false) return 'EMAIL_UNVERIFIED' as const;
      if (
        profile.email_verified !== true ||
        typeof profile.email !== 'string' ||
        !/^[^\s@]+@[^\s@]+$/.test(profile.email)
      )
        return 'EMAIL_UNAVAILABLE' as const;
      return {
        studentEmail: profile.email as string,
        studentName: typeof profile.name === 'string' ? profile.name.trim() : '',
      };
    },
  };
}
