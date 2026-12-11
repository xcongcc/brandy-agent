import type { Provider, Speech, SpeechRequest, SpeechResult } from "../mygo";
import { api } from "./api";
import { t, type MessageKey } from "./i18n";
import type { SpeechPlayer } from "./speech-player";

// Speed bounds mirror SpeechSpeedMin/Max in internal/settings/settings.go.
export const SPEECH_SPEED_MIN = 0.25;
export const SPEECH_SPEED_MAX = 4;
export const SPEECH_SPEED_DEFAULT = 1;

const DEFAULT_SAMPLE_RATE = 24000;

const PROBLEMS: Record<string, MessageKey> = {
  speech_incomplete: "Enter a model and a voice first.",
  provider_missing: "This provider is no longer in models.json. Choose another speech service.",
  key_required:
    "A speech service on another machine needs a key. Enter the name of the environment variable that holds it.",
  bad_audio: "The speech service didn't return audio brandy can play.",
  unsupported_api: "This provider's API type has no speech endpoint.",
  invalid_url:
    "Enter a base URL that starts with http:// or https:// and has no user name or password.",
  missing_env: "The environment variable {name} is not set in brandy's environment.",
  command_value: "This provider's key runs a command. brandy doesn't run it for speech.",
  invalid_key: "The API key contains characters that can't be sent.",
  bad_config: "A header in models.json is not valid. Fix it in models.json.",
  timeout: "The speech service didn't answer in time.",
  network: "Couldn't reach the speech service. Check the address and your network or proxy.",
  tls: "The speech service's certificate isn't trusted.",
  redirect: "The speech service redirected to another address. Use the final URL as the base URL.",
  unauthorized: "The speech service rejected the key (HTTP {status}).",
  not_found: "No speech endpoint at this address (HTTP {status}). Check the base URL.",
  http_error: "The speech service returned HTTP {status}.",
  too_large: "The speech service sent more audio than brandy plays at once.",
  speech_session: "The speech service stopped partway through.",
};

/** The message for a failed speech request. Unknown codes show as they are. */
export function speechProblemText(result: {
  problem?: string;
  status?: number;
  detail?: string;
}): string {
  const key = PROBLEMS[result.problem ?? ""];
  if (!key) return result.problem ?? "";
  return t(key, { name: result.detail ?? "", status: result.status ?? "" });
}

/** A provider whose address can serve the OpenAI speech endpoint. */
export function speechCapable(provider: Provider): boolean {
  const api = provider.api ?? "";
  return (
    Boolean(provider.baseUrl) &&
    (api === "" || api === "openai-completions" || api === "openai-responses")
  );
}

/** Whether a speech record names a service, a model, and a voice. */
export function speechReady(speech: Speech): boolean {
  return Boolean((speech.providerId || speech.baseUrl) && speech.model && speech.voice);
}

/** The request that speaks `text` with a speech record, as a turn of `session` when given. */
export function speechRequest(speech: Speech, text: string, session = ""): SpeechRequest {
  return {
    ...(session ? { session } : {}),
    providerId: speech.providerId ?? "",
    baseUrl: speech.providerId ? "" : (speech.baseUrl ?? ""),
    keyEnv: speech.providerId ? "" : (speech.keyEnv ?? ""),
    model: speech.model ?? "",
    voice: speech.voice ?? "",
    speed: speech.speed,
    text,
  };
}

export function base64Bytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** The audio of one request, kept so it can be played again without asking the service. */
export type SpeechAudio = {
  format: string;
  sampleRate: number;
  parts: Uint8Array[];
  bytes: number;
};

export function emptySpeechAudio(): SpeechAudio {
  return { format: "pcm", sampleRate: DEFAULT_SAMPLE_RATE, parts: [], bytes: 0 };
}

function joined(parts: Uint8Array[], size: number): Uint8Array {
  const whole = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    whole.set(part, offset);
    offset += part.byteLength;
  }
  return whole;
}

/** Queues kept audio on `player`. Rejects when an MP3 or WAV file cannot be decoded. */
export async function queueSpeech(audio: SpeechAudio, player: SpeechPlayer): Promise<void> {
  if (audio.format === "pcm") {
    for (const part of audio.parts) player.pcm(part, audio.sampleRate);
    player.flush();
    return;
  }
  if (audio.bytes > 0) await player.encoded(joined(audio.parts, audio.bytes));
}

/**
 * Asks for one text and queues its audio on `player` as it arrives, without
 * waiting for it to play. `audio` receives what was played. Resolves with the
 * problem that stopped it, if any. Aborting the signal cancels the request;
 * the promise then rejects, and the caller closes the player.
 */
export async function feedSpeech(
  req: SpeechRequest,
  player: SpeechPlayer,
  signal: AbortSignal,
  audio: SpeechAudio = emptySpeechAudio(),
): Promise<SpeechResult> {
  // Do not ask, or pay, for audio that cannot play.
  await player.ready();
  const result = await api.speak(
    req,
    (chunk) => {
      if (chunk.format) {
        audio.format = chunk.format;
        audio.sampleRate = chunk.sampleRate || DEFAULT_SAMPLE_RATE;
      }
      const bytes = base64Bytes(chunk.data ?? "");
      if (bytes.byteLength === 0) return;
      audio.parts.push(bytes);
      audio.bytes += bytes.byteLength;
      if (audio.format === "pcm") player.pcm(bytes, audio.sampleRate);
    },
    signal,
  );
  // The stream has ended: play what a short answer left in the player's buffer.
  player.flush();
  if (result.problem) return result;
  if (audio.format !== "pcm" && audio.bytes > 0) {
    try {
      await player.encoded(joined(audio.parts, audio.bytes));
    } catch {
      return { problem: "bad_audio" };
    }
  }
  return result;
}

/**
 * Speaks one text through `player` and resolves when it has played, or with
 * the problem that stopped it. Aborting the signal cancels the request; the
 * promise then rejects, and the caller closes the player.
 */
export async function playSpeech(
  req: SpeechRequest,
  player: SpeechPlayer,
  signal: AbortSignal,
): Promise<SpeechResult> {
  const result = await feedSpeech(req, player, signal);
  if (!result.problem) await player.finish();
  return result;
}
