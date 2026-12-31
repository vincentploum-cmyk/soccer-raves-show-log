// Travel times from someone's home to a venue, from Google's Routes API.
// The home address arrives in a POST body so it stays out of URLs and request logs. Never log it.
const KEY = () => process.env.GOOGLE_MAPS_API_KEY;

async function route(home, lat, lng, mode) {
  const response = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': KEY(),
      'X-Goog-FieldMask': 'routes.duration,geocodingResults.origin.partialMatch',
    },
    body: JSON.stringify({
      origin: { address: home },
      destination: { location: { latLng: { latitude: lat, longitude: lng } } },
      travelMode: mode,
      regionCode: 'us',
      ...(mode === 'DRIVE' && { routingPreference: 'TRAFFIC_AWARE' }),
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    const err = new Error('Google Routes ' + response.status);
    // A bad key is also a 400; its details carry a reason such as API_KEY_INVALID.
    err.reason = error?.details?.find(d => d.reason)?.reason || error?.status;
    err.status = response.status;
    throw err;
  }
  const data = await response.json();
  const seconds = parseInt(data.routes?.[0]?.duration, 10);
  return {
    minutes: Number.isFinite(seconds) ? Math.max(1, Math.round(seconds / 60)) : null,
    unsure: Boolean(data.geocodingResults?.origin?.partialMatch),
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  // Lets the page hide travel times until a key is set up.
  if (req.method === 'GET') return res.status(200).json({ ready: Boolean(KEY()) });
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!KEY()) return res.status(503).json({ error: 'Travel times are not set up' });

  // Each lookup counts against the Google quota, so only this site may ask, and only for NYC venues.
  let from = null;
  try { from = new URL(req.headers.origin).host; } catch {}
  if (!from || from !== req.headers.host) return res.status(403).json({ error: 'Not allowed' });
  const { home, lat, lng } = req.body || {};
  const address = typeof home === 'string' ? home.trim() : '';
  if (address.length < 5 || address.length > 200) return res.status(400).json({ error: 'Enter a full address' });
  if (!(lat > 40.4 && lat < 41 && lng > -74.3 && lng < -73.6)) return res.status(400).json({ error: 'Unknown venue' });

  const [drive, transit] = await Promise.allSettled([route(address, lat, lng, 'DRIVE'), route(address, lat, lng, 'TRANSIT')]);
  const failed = [drive, transit].filter(r => r.status === 'rejected').map(r => r.reason);
  for (const e of failed) console.error('[travel-time]', e.name, e.message, e.reason || '');
  if (failed.length === 2) {
    // Google answers 400 or 404 when it can't place the address; anything else is ours to fix.
    const badAddress = failed.every(e => e.status === 404 || (e.status === 400 && e.reason === 'INVALID_ARGUMENT'));
    return res.status(badAddress ? 422 : 502).json({ error: badAddress ? 'Address not found' : 'Lookup failed' });
  }
  const value = r => (r.status === 'fulfilled' ? r.value : {});
  return res.status(200).json({
    drive: value(drive).minutes ?? null,
    transit: value(transit).minutes ?? null,
    unsure: Boolean(value(drive).unsure || value(transit).unsure),
  });
}
