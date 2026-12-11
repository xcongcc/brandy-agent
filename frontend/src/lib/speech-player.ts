/** The part of Web Audio the player uses; tests pass a fake. */
export type SpeechAudioContext = Pick<
  AudioContext,
  "currentTime" | "destination" | "createBuffer" | "createBufferSource" | "decodeAudioData"
> & { resume(): Promise<void>; close(): Promise<void> };

/** Scheduled audio starts this far ahead of the clock, so its first samples are not cut. */
const LEAD_SECONDS = 0.08;
/**
 * A stream starts to play once this much of it has arrived, so a late part is
 * not heard as a stutter. Each time the queue still runs dry the amount
 * doubles, up to the maximum: a service slower than real time then pauses a
 * few times instead of all the time.
 */
const BUFFER_SECONDS = 0.4;
const BUFFER_SECONDS_MAX = 2;

/**
 * Plays speech as it arrives. Create it inside the click that starts
 * playback: a web view lets an audio context start only from a user gesture.
 *
 * PCM parts are buffered, then queued back to back; an MP3 or WAV file is
 * decoded and played whole. `flush` plays what is still buffered when a
 * stream ends. `finish` resolves when everything has played, and `close`
 * stops at once.
 */
export class SpeechPlayer {
  private readonly ctx: SpeechAudioContext;
  private readonly resumed: Promise<void>;
  private readonly sources = new Set<AudioBufferSourceNode>();
  private nextStart = 0;
  /** Parts held back until enough has arrived to play without running dry. */
  private held: AudioBuffer[] = [];
  private heldSeconds = 0;
  private buffer = BUFFER_SECONDS;
  private ranDry = false;
  private started = false;
  private closed = false;
  private idle: (() => void) | null = null;
  private readonly waits = new Set<{ timer: ReturnType<typeof setTimeout>; done: () => void }>();
  /** Called once, when the first audio is queued. */
  onStart: (() => void) | null = null;

  constructor(create: () => SpeechAudioContext = () => new AudioContext()) {
    this.ctx = create();
    this.resumed = this.ctx.resume();
    // Awaited through `ready`; an unread rejection must not be reported as unhandled.
    this.resumed.catch(() => {});
  }

  /** Rejects when the audio context could not start: nothing queued would then play. */
  ready(): Promise<void> {
    return this.resumed;
  }

  /** Queues 16-bit little-endian mono samples. A trailing odd byte is ignored. */
  pcm(bytes: Uint8Array, sampleRate: number): void {
    const count = bytes.byteLength >> 1;
    if (this.closed || count === 0) return;
    const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
    const buffer = this.ctx.createBuffer(1, count, sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < count; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    // While audio is still scheduled ahead, a new part joins it at once.
    if (this.held.length === 0 && this.nextStart > this.ctx.currentTime) {
      this.queue(buffer);
      return;
    }
    if (this.started && !this.ranDry) {
      this.ranDry = true;
      this.buffer = Math.min(this.buffer * 2, BUFFER_SECONDS_MAX);
    }
    this.held.push(buffer);
    this.heldSeconds += buffer.duration;
    // Durations are sums of fractions; a part short by rounding still fills the buffer.
    if (this.heldSeconds >= this.buffer - 1e-6) this.flush();
  }

  /** Plays what is buffered. Call it when a stream ends: a short one never fills the buffer. */
  flush(): void {
    const held = this.held;
    this.held = [];
    this.heldSeconds = 0;
    this.ranDry = false;
    if (this.closed) return;
    for (const buffer of held) this.queue(buffer);
  }

  /** Decodes and queues a whole MP3 or WAV file. Rejects when it cannot be decoded. */
  async encoded(bytes: Uint8Array): Promise<void> {
    if (this.closed) return;
    const copy = bytes.slice().buffer;
    const buffer = await this.ctx.decodeAudioData(copy);
    if (this.closed) return;
    this.flush();
    this.queue(buffer);
  }

  private queue(buffer: AudioBuffer): void {
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);
    // Audio still scheduled ahead is continued exactly where it ends: the lead
    // is for a start from silence, and adding it here would cut a gap.
    const at =
      this.nextStart > this.ctx.currentTime ? this.nextStart : this.ctx.currentTime + LEAD_SECONDS;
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

  /** When audio queued now would start: the end of what is queued or buffered, or now. */
  get end(): number {
    return Math.max(this.nextStart, this.ctx.currentTime) + this.heldSeconds;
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
    this.flush();
    if (this.closed || this.sources.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.idle = resolve;
    });
  }

  /** Stops playback and releases the audio context. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.held = [];
    this.heldSeconds = 0;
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
