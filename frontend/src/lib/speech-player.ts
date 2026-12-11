/** The part of Web Audio the player uses; tests pass a fake. */
export type SpeechAudioContext = Pick<
  AudioContext,
  "currentTime" | "destination" | "createBuffer" | "createBufferSource" | "decodeAudioData"
> & { resume(): Promise<void>; close(): Promise<void> };

/** Audio starts this long after its first part arrives, so a short gap in the stream is not heard. */
const LEAD_SECONDS = 0.08;

/**
 * Plays speech as it arrives. Create it inside the click that starts
 * playback: a web view lets an audio context start only from a user gesture.
 *
 * PCM parts are queued back to back as they come; an MP3 or WAV file is
 * decoded and played whole. `finish` resolves when everything queued has
 * played, and `close` stops at once.
 */
export class SpeechPlayer {
  private readonly ctx: SpeechAudioContext;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  private started = false;
  private closed = false;
  private idle: (() => void) | null = null;
  private readonly waits = new Set<{ timer: ReturnType<typeof setTimeout>; done: () => void }>();
  /** Called once, when the first audio is queued. */
  onStart: (() => void) | null = null;

  constructor(create: () => SpeechAudioContext = () => new AudioContext()) {
    this.ctx = create();
    void this.ctx.resume().catch(() => {});
  }

  /** Queues 16-bit little-endian mono samples. A trailing odd byte is ignored. */
  pcm(bytes: Uint8Array, sampleRate: number): void {
    const count = bytes.byteLength >> 1;
    if (this.closed || count === 0) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
    const buffer = this.ctx.createBuffer(1, count, sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < count; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    this.queue(buffer);
  }

  /** Decodes and queues a whole MP3 or WAV file. Rejects when it cannot be decoded. */
  async encoded(bytes: Uint8Array): Promise<void> {
    if (this.closed) return;
    const copy = bytes.slice().buffer;
    const buffer = await this.ctx.decodeAudioData(copy);
    if (!this.closed) this.queue(buffer);
  }

  private queue(buffer: AudioBuffer): void {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);
    const at = Math.max(this.nextStart, this.ctx.currentTime + LEAD_SECONDS);
    this.nextStart = at + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      if (this.sources.size === 0) this.idle?.();
    };
    source.start(at);
    if (!this.started) {
      this.started = true;
      this.onStart?.();
    }
  }

  /** When audio queued now would start: the end of what is queued, or now. */
  get end(): number {
    return Math.max(this.nextStart, this.ctx.currentTime);
  }

  /** Resolves when playback reaches `time` on the context's clock, or at once after `close`. */
  reached(time: number): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        const left = time - this.ctx.currentTime;
        if (this.closed || left <= 0) {
          resolve();
          return;
        }
        const wait = {
          timer: setTimeout(() => {
            this.waits.delete(wait);
            check();
          }, left * 1000),
          done: resolve,
        };
        this.waits.add(wait);
      };
      check();
    });
  }

  /** Resolves when all queued audio has played, or at once after `close`. */
  finish(): Promise<void> {
    if (this.closed || this.sources.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.idle = resolve;
    });
  }

  /** Stops playback and releases the audio context. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // A source that never started cannot be stopped; closing the context ends it.
      }
    }
    this.sources.clear();
    this.idle?.();
    this.idle = null;
    for (const wait of this.waits) {
      clearTimeout(wait.timer);
      wait.done();
    }
    this.waits.clear();
    void this.ctx.close().catch(() => {});
  }
}
