import { parentPort } from 'node:worker_threads';
import { Mp3Encoder } from '@breezystack/lamejs';

if (parentPort) {
  parentPort.on('message', (msg) => {
    const { id, samplesBuffer, sampleRate, bitrateKbps } = msg || {};
    try {
      if (!(samplesBuffer instanceof ArrayBuffer) || samplesBuffer.byteLength < 2) {
        parentPort.postMessage({ id, ok: false, error: 'Invalid PCM samples buffer' });
        return;
      }

      const samples = new Int16Array(samplesBuffer);
      const encoder = new Mp3Encoder(1, sampleRate, bitrateKbps);
      const mp3Chunks = [];
      const blockSize = 1152;

      for (let i = 0; i < samples.length; i += blockSize) {
        const slice = samples.subarray(i, Math.min(i + blockSize, samples.length));
        const encoded = encoder.encodeBuffer(slice);
        if (encoded.length > 0) {
          mp3Chunks.push(Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength));
        }
      }

      const flushed = encoder.flush();
      if (flushed.length > 0) {
        mp3Chunks.push(Buffer.from(flushed.buffer, flushed.byteOffset, flushed.byteLength));
      }

      if (mp3Chunks.length === 0) {
        parentPort.postMessage({ id, ok: false, error: 'Empty MP3 output' });
        return;
      }

      const out = Buffer.concat(mp3Chunks);
      const outArrayBuffer = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength);
      parentPort.postMessage({ id, ok: true, mp3Buffer: outArrayBuffer }, [outArrayBuffer]);
    } catch (err) {
      parentPort.postMessage({
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err || 'MP3 worker encode failed')
      });
    }
  });
}
