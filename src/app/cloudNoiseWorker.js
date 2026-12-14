// Generates the cloud noise off the main thread (about a second of number crunching at start-up).
import { generateCloudNoise, generateVolumeNoise } from './cloudData.js';

const noise = generateCloudNoise();
const volume = generateVolumeNoise();
self.postMessage({ noise, volume }, [noise.buffer, volume.buffer]);
