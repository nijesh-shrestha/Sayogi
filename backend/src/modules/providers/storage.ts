import { AuthError } from '../auth/errors.js';

const uploadExpirySeconds = 600;

function storageConfig() {
  const url = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const bucket = process.env.SUPABASE_PROVIDER_DOCUMENT_BUCKET;
  if (!url || !serviceRoleKey || !bucket) {
    throw new AuthError('Provider document storage is not configured', 503);
  }
  return {
    url: url.replace(/\/$/, ''),
    serviceRoleKey,
    bucket,
  };
}

function headers(serviceRoleKey: string) {
  return {
    Authorization: `Bearer ${serviceRoleKey}`,
    apikey: serviceRoleKey,
    'Content-Type': 'application/json',
  };
}

export async function createProviderDocumentUpload(objectKey: string) {
  const config = storageConfig();
  const response = await fetch(
    `${config.url}/storage/v1/object/upload/sign/${config.bucket}/${objectKey}`,
    {
      method: 'POST',
      headers: headers(config.serviceRoleKey),
      body: JSON.stringify({ expiresIn: uploadExpirySeconds }),
    },
  );
  if (!response.ok) {
    throw new AuthError('Unable to authorize document upload', 503);
  }
  const payload = (await response.json()) as { url?: string; token?: string };
  if (!payload.url || !payload.token) {
    throw new AuthError('Storage returned an invalid upload authorization', 503);
  }
  const signedUrl = payload.url.startsWith('http')
    ? payload.url
    : `${config.url}${payload.url}`;
  return {
    uploadUrl: `${signedUrl}${signedUrl.includes('?') ? '&' : '?'}token=${encodeURIComponent(payload.token)}`,
    expiresAt: new Date(Date.now() + uploadExpirySeconds * 1000),
  };
}

export async function verifyProviderDocumentUpload(
  objectKey: string,
  expected: { contentType: string; fileSizeBytes: number },
) {
  const config = storageConfig();
  const response = await fetch(
    `${config.url}/storage/v1/object/info/${config.bucket}/${objectKey}`,
    {
      headers: headers(config.serviceRoleKey),
    },
  );
  if (response.status === 404) {
    throw new AuthError('Uploaded document was not found', 409);
  }
  if (!response.ok) {
    throw new AuthError('Unable to verify uploaded document', 503);
  }
  const payload = (await response.json()) as {
    size?: number | string;
    contentType?: string;
    mimetype?: string;
  };
  const size = Number(payload.size);
  const contentType = payload.contentType ?? payload.mimetype;
  if (
    size !== expected.fileSizeBytes ||
    contentType !== expected.contentType
  ) {
    throw new AuthError('Uploaded document metadata does not match', 409);
  }
}
