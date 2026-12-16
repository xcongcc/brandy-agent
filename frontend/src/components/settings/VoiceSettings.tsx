import { Loader2, Square, Volume2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import {
  SPEECH_SPEED_DEFAULT,
  SPEECH_SPEED_MAX,
  SPEECH_SPEED_MIN,
  playSpeech,
  speechCapable,
  speechProblemText,
  speechReady,
  speechRequest,
} from "../../lib/speech";
import { SpeechPlayer } from "../../lib/speech-player";
import { toast } from "../../lib/toast";
import type { Provider, Speech, SpeechVoice } from "../../mygo";
import { Button } from "../ui/button";
import { CheckboxField } from "../ui/checkbox";
import { Field, TextInput } from "../ui/field";
import { FormSection } from "../ui/form-section";
import { Select } from "../ui/select";

/** The select value of a speech service that is not a provider. */
const OTHER = "__other__";
/** The select value shown while the typed voice is not in the list. */
const UNLISTED = "__unlisted__";

type Preview = "idle" | "preparing" | "playing";
type Voices = { key: string; list: SpeechVoice[]; note: string };

function sameSpeech(a: Speech, b: Speech): boolean {
  return (
    (a.providerId ?? "") === (b.providerId ?? "") &&
    (a.baseUrl ?? "") === (b.baseUrl ?? "") &&
    (a.keyEnv ?? "") === (b.keyEnv ?? "") &&
    (a.model ?? "") === (b.model ?? "") &&
    (a.voice ?? "") === (b.voice ?? "") &&
    a.speed === b.speed &&
    a.enabled === b.enabled
  );
}

/** The service a voice list belongs to: another service has other voices. */
function serviceKey(speech: Speech): string {
  return speech.providerId
    ? `provider:${speech.providerId}`
    : `url:${speech.baseUrl ?? ""}:${speech.keyEnv ?? ""}`;
}

/**
 * Settings → Voice: the speech service, model, voice, and speed, with a
 * preview. The draft is saved as a whole; the preview speaks the draft.
 */
export function VoiceSettings({ saved, onSaved }: { saved: Speech; onSaved: () => void }) {
  const [draft, setDraft] = useState<Speech>(saved);
  const [speedText, setSpeedText] = useState(String(saved.speed));
  const [providers, setProviders] = useState<Provider[]>([]);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<Preview>("idle");
  const [problem, setProblem] = useState("");
  const [voices, setVoices] = useState<Voices | null>(null);
  const [loadingVoices, setLoadingVoices] = useState(false);
  const run = useRef<{ player: SpeechPlayer; abort: AbortController } | null>(null);
  const voiceLoad = useRef<AbortController | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .piConfigInspect("")
      .then((snapshot) => {
        if (alive) setProviders((snapshot.providers ?? []).filter(speechCapable));
      })
      .catch(() => {});
    return () => {
      alive = false;
      stopPreview();
      voiceLoad.current?.abort();
    };
  }, []);

  const stopPreview = () => {
    const current = run.current;
    run.current = null;
    current?.abort.abort();
    current?.player.close();
    setPreview("idle");
  };

  const edit = (patch: Partial<Speech>) => {
    stopPreview();
    setProblem("");
    setDraft((current) => ({ ...current, ...patch }));
  };

  const serviceOptions = useMemo(() => {
    const options = providers.map((provider) => ({
      value: provider.id,
      label: provider.name ? `${provider.name} (${provider.id})` : provider.id,
    }));
    // A saved provider that is gone still shows, so the choice is not silently replaced.
    if (draft.providerId && !options.some((option) => option.value === draft.providerId)) {
      options.push({ value: draft.providerId, label: draft.providerId });
    }
    return [...options, { value: OTHER, label: t("Another address") }];
  }, [providers, draft.providerId]);

  const key = serviceKey(draft);
  const listed = voices?.key === key ? voices : null;
  const ready = speechReady(draft);
  const dirty = !sameSpeech(draft, saved);

  const save = async () => {
    setSaving(true);
    try {
      await api.setPreferences({ speech: draft });
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const loadVoices = async () => {
    voiceLoad.current?.abort();
    const abort = new AbortController();
    voiceLoad.current = abort;
    setLoadingVoices(true);
    try {
      const result = await api.speechVoices(speechRequest(draft, ""), abort.signal);
      if (abort.signal.aborted) return;
      const missing = result.problem === "not_found" || result.problem === "bad_response";
      setVoices({
        key,
        list: result.voices ?? [],
        note:
          missing || (!result.problem && (result.voices ?? []).length === 0)
            ? t("This service doesn't list its voices. Type a voice ID.")
            : result.problem
              ? speechProblemText(result)
              : "",
      });
    } catch {
      if (!abort.signal.aborted) {
        setVoices({ key, list: [], note: t("Couldn't load voices. Type a voice ID.") });
      }
    } finally {
      if (voiceLoad.current === abort) {
        voiceLoad.current = null;
        setLoadingVoices(false);
      }
    }
  };

  const startPreview = async () => {
    stopPreview();
    setProblem("");
    // The player is created here, inside the click, so the web view lets it sound.
    let player: SpeechPlayer;
    try {
      player = new SpeechPlayer();
    } catch {
      setProblem(t("This window can't play audio."));
      return;
    }
    const current = { player, abort: new AbortController() };
    run.current = current;
    player.onStart = () => {
      if (run.current === current) setPreview("playing");
    };
    setPreview("preparing");
    try {
      const result = await playSpeech(
        speechRequest(draft, t("Hello, this is the voice brandy reads replies in.")),
        player,
        current.abort.signal,
      );
      if (run.current !== current) return;
      if (result.problem) setProblem(speechProblemText(result));
    } catch {
      if (run.current !== current) return;
      setProblem(t("The preview failed."));
    }
    if (run.current === current) stopPreview();
  };

  return (
    <FormSection
      title={t("Voice")}
      description={t(
        "brandy sends the text to read to the speech service you choose here, at its POST /audio/speech endpoint. No other service receives it.",
      )}
    >
      <div className="flex max-w-[520px] flex-col gap-3">
        <Field
          label={t("Speech service")}
          hint={
            draft.providerId
              ? t(
                  "Uses this provider's base URL and key from models.json. The key is sent only to that address.",
                )
              : undefined
          }
        >
          <Select
            value={draft.providerId || OTHER}
            options={serviceOptions}
            onValueChange={(value) => edit({ providerId: value === OTHER ? "" : value })}
            ariaLabel={t("Speech service")}
          />
        </Field>

        {draft.providerId ? null : (
          <>
            <Field
              label={t("Base URL")}
              htmlFor="speech-base-url"
              hint={t("Include /v1, for example http://127.0.0.1:18124/v1.")}
            >
              <TextInput
                id="speech-base-url"
                value={draft.baseUrl ?? ""}
                onChange={(event) => edit({ baseUrl: event.target.value })}
                spellCheck={false}
                autoComplete="off"
              />
            </Field>
            <Field
              label={t("Key variable")}
              htmlFor="speech-key-env"
              hint={t(
                "The name of the environment variable that holds the key, such as TTS_API_KEY. brandy doesn't store the key. Leave it empty for a service on this machine that needs no key.",
              )}
            >
              <TextInput
                id="speech-key-env"
                value={draft.keyEnv ?? ""}
                onChange={(event) => edit({ keyEnv: event.target.value })}
                spellCheck={false}
                autoComplete="off"
              />
            </Field>
          </>
        )}

        <Field label={t("Speech model")} htmlFor="speech-model">
          <TextInput
            id="speech-model"
            value={draft.model ?? ""}
            onChange={(event) => edit({ model: event.target.value })}
            spellCheck={false}
            autoComplete="off"
          />
        </Field>

        <Field label={t("Voice ID")} htmlFor="speech-voice" hint={listed?.note || undefined}>
          <div className="flex gap-2">
            <TextInput
              id="speech-voice"
              value={draft.voice ?? ""}
              onChange={(event) => edit({ voice: event.target.value })}
              spellCheck={false}
              autoComplete="off"
            />
            <Button
              variant="outline"
              className="shrink-0"
              disabled={loadingVoices || !(draft.providerId || draft.baseUrl)}
              onClick={() => void loadVoices()}
            >
              {loadingVoices ? <Loader2 className="animate-spin" /> : null}
              {t("Load voices")}
            </Button>
          </div>
          {listed && listed.list.length > 0 ? (
            <Select
              value={
                listed.list.some((voice) => voice.id === draft.voice)
                  ? (draft.voice ?? "")
                  : UNLISTED
              }
              options={[
                { value: UNLISTED, label: t("Choose a listed voice") },
                // The name is what people recognise; the ID is what the request sends.
                ...listed.list.map((voice) => ({
                  value: voice.id,
                  label: voice.name ? `${voice.name} (${voice.id})` : voice.id,
                })),
              ]}
              onValueChange={(value) => {
                if (value !== UNLISTED) edit({ voice: value });
              }}
              ariaLabel={t("Voices from the service")}
            />
          ) : null}
        </Field>

        <Field
          label={t("Speed")}
          htmlFor="speech-speed"
          hint={t("From {min} to {max}; 1 is the normal speed.", {
            min: SPEECH_SPEED_MIN,
            max: SPEECH_SPEED_MAX,
          })}
        >
          <TextInput
            id="speech-speed"
            type="number"
            className="w-24"
            min={SPEECH_SPEED_MIN}
            max={SPEECH_SPEED_MAX}
            step={0.05}
            value={speedText}
            onChange={(event) => {
              setSpeedText(event.target.value);
              const speed = Number(event.target.value);
              if (speed >= SPEECH_SPEED_MIN && speed <= SPEECH_SPEED_MAX) edit({ speed });
            }}
            onBlur={() => {
              const speed = Number(speedText);
              if (!(speed >= SPEECH_SPEED_MIN && speed <= SPEECH_SPEED_MAX)) {
                setSpeedText(String(SPEECH_SPEED_DEFAULT));
                edit({ speed: SPEECH_SPEED_DEFAULT });
              }
            }}
          />
        </Field>

        <CheckboxField
          checked={draft.enabled}
          onCheckedChange={(enabled) => edit({ enabled })}
          className="flex items-start gap-2 text-label leading-4 text-subtle"
          checkboxClassName="mt-0.5"
          ariaLabel={t("Read replies aloud")}
        >
          <span>
            {t("Read replies aloud")}
            <span className="block text-micro text-faint">
              {t(
                "Adds a Read aloud button to each finished reply. The reply's text, without code blocks, goes to the speech service, which may charge for it.",
              )}
            </span>
          </span>
        </CheckboxField>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            disabled={!ready && preview === "idle"}
            aria-busy={preview === "preparing"}
            onClick={() => (preview === "idle" ? void startPreview() : stopPreview())}
          >
            {preview === "preparing" ? (
              <Loader2 className="animate-spin" />
            ) : preview === "playing" ? (
              <Square />
            ) : (
              <Volume2 />
            )}
            {preview === "idle" ? t("Preview voice") : t("Stop preview")}
          </Button>
          <Button disabled={!dirty || saving} onClick={() => void save()}>
            {t("Save voice settings")}
          </Button>
        </div>
        <p className="text-micro leading-4 text-faint">
          {t(
            "The preview sends one short sentence with the settings above, saved or not, and may incur usage charges.",
          )}
        </p>
        <p role="status" className="min-h-4 text-label leading-4 text-danger">
          {problem}
        </p>
      </div>
    </FormSection>
  );
}
