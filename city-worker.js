// Builds the city off the main thread. Asked for 'city' or 'detail', replies in kind.
import { buildCity, buildDetail, buffers } from './city-model.js';

self.onmessage = async ({ data: part }) => {
  try {
    const result = await (part === 'city' ? buildCity() : buildDetail());
    self.postMessage({ part, result }, { transfer: buffers(result) });
  } catch (err) {
    self.postMessage({ part, error: String(err?.message || err) });
  }
};
self.postMessage({ part: 'ready' });
