import { setVoice, speak } from './voice-engine.js';
let line = Promise.resolve();
onmessage = ({ data: { id, op, args } }) => {
  line = line.then(async () => {
    try {
      if (op === 'voice') { await setVoice(args[0], p => postMessage({ id, p })); postMessage({ id, ok: 1 }); }
      else { const r = await speak(...args); postMessage({ id, ok: r }, [r.buf]); }
    } catch (e) { postMessage({ id, err: String(e?.message || e) }); }
  });
};
postMessage({ up: 1 });
